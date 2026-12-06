//! Servidor MCP do app, para o Claude das sessões conversar com o Claude
//! Workspace: listar projetos e sessões, abrir tarefas, ler e salvar a
//! receita de preparo.
//!
//! Roda em HTTP só em 127.0.0.1, numa porta livre, e exige um token gerado
//! a cada execução do app. Cada sessão recebe a configuração com
//! `claude --mcp-config`, junto com o id da sessão num cabeçalho. As
//! ferramentas são executadas pelo frontend (que tem o estado do app): o
//! servidor repassa a chamada em `mcp://call` e espera `mcp_respond`.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

pub const SERVER_NAME: &str = "claude-workspace";
const SESSION_HEADER: &str = "X-Claude-Workspace-Session";

/// Chamadas esperando o frontend: id -> canal da resposta (sucesso, texto).
type Pending = Arc<Mutex<HashMap<u64, Sender<(bool, String)>>>>;

#[derive(Default)]
pub struct McpState {
    pub port: Mutex<Option<u16>>,
    pub token: String,
    pending: Pending,
}

impl McpState {
    pub fn new() -> Self {
        Self { token: random_token(), ..Default::default() }
    }
}

fn random_token() -> String {
    let s = std::collections::hash_map::RandomState::new();
    let mut a = s.build_hasher();
    a.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    a.write_u32(std::process::id());
    let mut b = std::collections::hash_map::RandomState::new().build_hasher();
    b.write_u64(a.finish());
    format!("{:016x}{:016x}", a.finish(), b.finish())
}

/// Configuração para `claude --mcp-config`.
pub fn mcp_config(port: u16, token: &str, session_id: &str) -> String {
    json!({ "mcpServers": { SERVER_NAME: {
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": { "Authorization": format!("Bearer {token}"), SESSION_HEADER: session_id },
    }}})
    .to_string()
}

/// Ferramentas oferecidas ao Claude. Os nomes ficam em inglês (padrão do
/// MCP); as descrições, em português.
pub fn tools() -> Value {
    let project = json!({ "type": "string", "description": "Nome ou caminho do projeto. Padrão: o projeto desta sessão." });
    json!([
        {
            "name": "list_projects",
            "description": "Lista os projetos (repositórios) abertos no Claude Workspace, com caminho e se têm receita de preparo de worktree.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "list_sessions",
            "description": "Lista as sessões abertas no Claude Workspace: projeto, título, estado, resumo do último pedido, branch, pasta e card do ME.PRO.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "create_task",
            "description": "Abre uma tarefa nova no Claude Workspace, numa aba própria com o Claude Code. Por padrão cria uma worktree (pasta e branch novas) e roda a receita de preparo do projeto. Use quando o usuário pedir para abrir/começar outra tarefa, card ou worktree.",
            "inputSchema": { "type": "object", "properties": {
                "project": project,
                "from": { "type": "string", "description": "Opcional. Chave ou link de card do ME.PRO (ex.: PF-123), branch existente, #issue ou link." },
                "name": { "type": "string", "description": "Opcional. Nome curto da tarefa." },
                "where": { "type": "string", "enum": ["worktree", "main"], "description": "worktree (padrão) ou main (pasta principal do projeto)." }
            }}
        },
        {
            "name": "get_recipe",
            "description": "Mostra a receita de preparo de worktree do projeto: pasta das worktrees, o que copiar e ligar (junction) do checkout principal, variáveis e comandos. Diz se ela vem do .claude-workspace.json do repositório.",
            "inputSchema": { "type": "object", "properties": { "project": project } }
        },
        {
            "name": "save_recipe",
            "description": "Salva a receita de preparo de worktree do projeto. Campos omitidos ficam como estão. Por padrão grava no .claude-workspace.json do repositório (versionado). Confirme com o usuário antes de salvar.",
            "inputSchema": { "type": "object", "properties": {
                "project": project,
                "path": { "type": "string", "description": "Modelo da pasta, com {tarefa} e {repo}. Ex.: C:/wt/{tarefa}/{repo}" },
                "copy": { "type": "array", "items": { "type": "string" }, "description": "Caminhos relativos copiados do checkout principal." },
                "link": { "type": "array", "items": { "type": "string" }, "description": "Caminhos relativos ligados ao checkout principal (junction)." },
                "env": { "type": "object", "additionalProperties": { "type": "string" }, "description": "Variáveis da sessão; aceitam {worktree}, {main}, {raiz} e {tarefa}." },
                "setup": { "type": "array", "items": { "type": "string" }, "description": "Comandos rodados na worktree depois de preparar." },
                "in_repo": { "type": "boolean", "description": "true (padrão): grava no .claude-workspace.json; false: só no app." }
            }}
        },
        {
            "name": "rename_session",
            "description": "Muda o título desta sessão (a aba) no Claude Workspace.",
            "inputSchema": { "type": "object", "properties": { "title": { "type": "string" } }, "required": ["title"] }
        }
    ])
}

/// Responde uma mensagem JSON-RPC. `call` executa uma ferramenta e devolve
/// (sucesso, texto). Notificações não têm resposta (`None`).
pub fn handle_rpc(msg: &Value, call: impl FnOnce(&str, &Value) -> (bool, String)) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    match method {
        "initialize" => {
            let version = msg.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18");
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Ferramentas do Claude Workspace, o app onde esta sessão roda. Use para abrir tarefas/worktrees novas, ver as outras sessões e ajustar a receita de preparo das worktrees."
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools() })),
        "tools/call" => {
            let name = msg.pointer("/params/name").and_then(Value::as_str).unwrap_or("");
            let args = msg.pointer("/params/arguments").cloned().unwrap_or_else(|| json!({}));
            let (success, text) = call(name, &args);
            ok(json!({ "content": [{ "type": "text", "text": text }], "isError": !success }))
        }
        _ => Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Método desconhecido: {method}") } })),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CallEvent {
    request_id: u64,
    session_id: String,
    tool: String,
    args: Value,
}

/// Executa uma ferramenta: (sessão que chamou, ferramenta, argumentos).
pub type ToolCall = Arc<dyn Fn(&str, &str, &Value) -> (bool, String) + Send + Sync>;

/// Atende o servidor HTTP: confere o token, lê o JSON-RPC e responde.
pub fn serve(server: Arc<tiny_http::Server>, token: String, call: ToolCall) {
    for mut req in server.incoming_requests() {
        let (token, call) = (token.clone(), call.clone());
        std::thread::spawn(move || {
            let header = |name: &str| {
                req.headers()
                    .iter()
                    .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
                    .map(|h| h.value.as_str().to_string())
            };
            let respond = |req: tiny_http::Request, code: u16, body: Option<Value>| {
                let mut r = tiny_http::Response::from_string(body.map(|b| b.to_string()).unwrap_or_default()).with_status_code(code);
                if let Ok(h) = tiny_http::Header::from_bytes("Content-Type", "application/json") {
                    r = r.with_header(h);
                }
                let _ = req.respond(r);
            };
            if header("Authorization").as_deref() != Some(&format!("Bearer {token}")) {
                return respond(req, 401, None);
            }
            if req.method() != &tiny_http::Method::Post {
                return respond(req, 405, None);
            }
            let session = header(SESSION_HEADER).unwrap_or_default();
            let mut body = String::new();
            if req.as_reader().read_to_string(&mut body).is_err() {
                return respond(req, 400, None);
            }
            let Ok(msg) = serde_json::from_str::<Value>(&body) else {
                return respond(req, 400, None);
            };
            match handle_rpc(&msg, |tool, args| call(&session, tool, args)) {
                Some(r) => respond(req, 200, Some(r)),
                None => respond(req, 202, None),
            }
        });
    }
}

/// Sobe o servidor numa porta livre de 127.0.0.1. As ferramentas rodam no
/// frontend: a chamada vai em `mcp://call` e a resposta volta por `mcp_respond`.
pub fn start(app: AppHandle, state: &McpState) {
    let Ok(server) = tiny_http::Server::http("127.0.0.1:0") else {
        return; // sem MCP, o resto do app segue normal
    };
    *state.port.lock().unwrap() = server.server_addr().to_ip().map(|a| a.port());
    let pending = state.pending.clone();
    let next = AtomicU64::new(1);
    let call: ToolCall = Arc::new(move |session, tool, args| {
        let request_id = next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = channel();
        pending.lock().unwrap().insert(request_id, tx);
        let event = CallEvent { request_id, session_id: session.into(), tool: tool.into(), args: args.clone() };
        let _ = app.emit("mcp://call", event);
        let answer = rx
            .recv_timeout(Duration::from_secs(120))
            .unwrap_or((false, "O Claude Workspace não respondeu a tempo.".into()));
        pending.lock().unwrap().remove(&request_id);
        answer
    });
    let token = state.token.clone();
    std::thread::spawn(move || serve(Arc::new(server), token, call));
}

/// Resposta do frontend para uma chamada de ferramenta.
#[tauri::command]
pub fn mcp_respond(state: State<'_, McpState>, request_id: u64, ok: bool, text: String) {
    if let Some(tx) = state.pending.lock().unwrap().remove(&request_id) {
        let _ = tx.send((ok, text));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocolo_basico() {
        let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}});
        let r = handle_rpc(&init, |_, _| unreachable!()).unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(r["result"]["serverInfo"]["name"], SERVER_NAME);

        assert!(handle_rpc(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}), |_, _| unreachable!()).is_none());

        let list = handle_rpc(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}), |_, _| unreachable!()).unwrap();
        let names: Vec<_> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["list_projects", "list_sessions", "create_task", "get_recipe", "save_recipe", "rename_session"]);

        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"x"}}});
        let r = handle_rpc(&call, |name, args| (name == "rename_session" && args["title"] == "x", "ok".into())).unwrap();
        assert_eq!(r["result"]["isError"], false);
        assert_eq!(r["result"]["content"][0]["text"], "ok");

        let r = handle_rpc(&json!({"jsonrpc":"2.0","id":4,"method":"outro"}), |_, _| unreachable!()).unwrap();
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn config_por_sessao() {
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1")).unwrap();
        let s = &v["mcpServers"][SERVER_NAME];
        assert_eq!(s["type"], "http");
        assert_eq!(s["url"], "http://127.0.0.1:4321/mcp");
        assert_eq!(s["headers"]["Authorization"], "Bearer tok");
        assert_eq!(s["headers"][SESSION_HEADER], "s1");
        assert_ne!(random_token(), random_token());
        assert_eq!(random_token().len(), 32);
    }

    /// Requisição HTTP simples, sem dependências.
    fn post(port: u16, token: &str, body: &str) -> (u16, String) {
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            s,
            "POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n{SESSION_HEADER}: sess-1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        let code = out[9..12].parse().unwrap();
        (code, out.split("\r\n\r\n").nth(1).unwrap_or("").to_string())
    }

    #[test]
    fn servidor_http_de_verdade() {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let call: ToolCall = Arc::new(|session, tool, args| (true, format!("{session}:{tool}:{}", args["title"])));
        std::thread::spawn(move || serve(server, "segredo".into(), call));

        assert_eq!(post(port, "errado", "{}").0, 401);
        let (code, body) = post(port, "segredo", r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"Novo"}}}"#);
        assert_eq!(code, 200);
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["result"]["content"][0]["text"], "sess-1:rename_session:\"Novo\"");
        assert_eq!(post(port, "segredo", r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, 202);
    }

    /// Teste manual com o Claude Code de verdade: `cargo test servidor_manual -- --ignored --nocapture`
    /// sobe o servidor por 60 s na porta de CW_MCP_PORT com o token "manual".
    #[test]
    #[ignore]
    fn servidor_manual() {
        let port: u16 = std::env::var("CW_MCP_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47999);
        let server = Arc::new(tiny_http::Server::http(("127.0.0.1", port)).unwrap());
        let call: ToolCall = Arc::new(|session, tool, args| (true, format!("ok {session} {tool} {args}")));
        std::thread::spawn(move || serve(server, "manual".into(), call));
        println!("{}", mcp_config(port, "manual", "sess-manual"));
        std::thread::sleep(Duration::from_secs(60));
    }
}
