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
pub const SESSION_HEADER: &str = "X-Claude-Workspace-Session";

// add_project pode clonar um repositório grande. Os clientes precisam esperar
// o suficiente para receber também o aviso de expiração do próprio Maestro.
const MCP_RESPONSE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
pub(crate) const MCP_CLIENT_TIMEOUT: Duration = Duration::from_secs(MCP_RESPONSE_TIMEOUT.as_secs() + 60);

/// Chamadas esperando o frontend: id -> canal da resposta (sucesso, texto).
type Pending = Arc<Mutex<HashMap<u64, Sender<(bool, String)>>>>;

#[derive(Default)]
pub struct McpState {
    pub port: Mutex<Option<u16>>,
    pub token: String,
    pending: Pending,
    /// Pedidos de permissão segurados para o chat responder.
    pub permissions: Arc<crate::permission::Permissions>,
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
pub fn mcp_config(port: u16, token: &str, session_id: &str, external: &[ExternalMcp]) -> String {
    let mut servers = serde_json::Map::new();
    servers.insert(
        SERVER_NAME.into(),
        json!({
            "type": "http",
            "url": format!("http://127.0.0.1:{port}/mcp"),
            "timeout": MCP_CLIENT_TIMEOUT.as_millis(),
            "headers": { "Authorization": format!("Bearer {token}"), SESSION_HEADER: session_id },
        }),
    );
    for e in external {
        servers.insert(e.name.clone(), e.server(port, token));
    }
    json!({ "mcpServers": servers }).to_string()
}

/// MCP oficial de um serviço, dado ao Claude da sessão.
/// - GitHub: servidor remoto do GitHub com o token do cofre. O token não vai
///   para o arquivo: o `headersHelper` pede o cabeçalho ao app na hora de conectar.
/// - GitLab e Jira (Atlassian): login OAuth do próprio Claude Code, feito uma
///   vez pelo `/mcp` da sessão.
#[derive(Debug, Clone, PartialEq)]
pub struct ExternalMcp {
    pub name: String,
    pub url: String,
    /// URL base do GitHub cujo token o app entrega (só no GitHub).
    pub github_base: Option<String>,
}

impl ExternalMcp {
    /// O MCP de um serviço conectado, se houver um para ele.
    pub fn for_kind(kind: &str, base_url: &str) -> Option<Self> {
        let base = base_url.trim_end_matches('/');
        match kind {
            // O servidor remoto atende o github.com; Enterprise Server fica de fora.
            "github" if crate::gitlab::host_of(base) == "github.com" => {
                Some(ExternalMcp { name: "github".into(), url: "https://api.githubcopilot.com/mcp/".into(), github_base: Some(base.into()) })
            }
            "gitlab" if !base.is_empty() => Some(ExternalMcp { name: "gitlab".into(), url: format!("{base}/api/v4/mcp"), github_base: None }),
            "jira" => Some(ExternalMcp { name: "atlassian".into(), url: "https://mcp.atlassian.com/v2/mcp".into(), github_base: None }),
            _ => None,
        }
    }

    fn server(&self, port: u16, token: &str) -> Value {
        match &self.github_base {
            Some(base) => json!({
                "type": "http",
                "url": self.url,
                // Roda no shell (Git Bash no Windows); curl existe nos dois.
                "headersHelper": format!(
                    "curl -sf -H \"Authorization: Bearer {token}\" \"http://127.0.0.1:{port}/headers/github?base={}\"",
                    crate::github::encode(base)
                ),
            }),
            None => json!({ "type": "http", "url": self.url }),
        }
    }
}

/// Cabeçalhos que o `headersHelper` pede: `GET /headers/github?base=...`.
fn helper_headers(path: &str) -> Value {
    let Some(rest) = path.strip_prefix("/headers/github") else { return json!({}) };
    let base = rest
        .strip_prefix("?base=")
        .map(decode)
        .unwrap_or_else(|| "https://github.com".into());
    match crate::github::stored_token(&base) {
        Ok(t) => json!({ "Authorization": format!("Bearer {t}") }),
        Err(_) => json!({}),
    }
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Ferramentas oferecidas ao Claude. Os nomes ficam em inglês (padrão do
/// MCP); as descrições, em português.
pub fn tools() -> Value {
    let project = json!({ "type": "string", "description": "Nome ou caminho do projeto. Padrão: o projeto desta sessão." });
    json!([
        {
            "name": "list_projects",
            "description": "Lista os projetos (repositórios) abertos no Maestro, com caminho e se têm receita de preparo de worktree.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "list_sessions",
            "description": "Lista as sessões abertas no Maestro: projeto, título, estado, resumo do último pedido, branch, pasta, card do ME.PRO, tarefa mãe (parent), raia no quadro, o agente da aba (Claude ou Codex) e o PR/MR (CI, review, conflito). Use para acompanhar as subtarefas de uma PI.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "read_session",
            "description": "Lê outra sessão do Maestro: estado, PR/MR e as últimas mensagens da conversa (pedidos, respostas e ferramentas usadas; numa aba do Codex, o último pedido e a última resposta). Use para saber em que pé está uma subtarefa antes de responder sobre ela.",
            "inputSchema": { "type": "object", "properties": {
                "session": { "type": "string", "description": "Chave do card (ex.: PF-123), título ou parte do título da sessão." },
                "last": { "type": "integer", "description": "Quantos itens da conversa trazer (padrão 12, máximo 60)." }
            }, "required": ["session"] }
        },
        {
            "name": "send_to_session",
            "description": "Manda uma mensagem ao agente de outra sessão (Claude Code ou Codex; veja `agent` em list_sessions). Ela chega colada e marcada como vinda desta aba, e o agente de lá a trata como pedido de outro agente, não do usuário. Só funciona com a sessão parada (não trabalhando nem esperando o usuário). Use para avisar uma subtarefa de algo que mudou (ex.: contrato de API combinado) ou pedir trabalho que o usuário já aprovou. Não escreva que o usuário autorizou algo: a outra sessão não tem como conferir. O que precisa do usuário (push, abrir MR, gravar em ambiente compartilhado, mudar status de card, usar credenciais) ele pede na própria aba.",
            "inputSchema": { "type": "object", "properties": {
                "session": { "type": "string", "description": "Chave do card, título ou parte do título da sessão." },
                "message": { "type": "string", "description": "O texto a mandar." }
            }, "required": ["session", "message"] }
        },
        {
            "name": "commit_info",
            "description": "Começo da mensagem de commit no padrão do time para o card desta sessão: '[SIGLA] ME.PRO PI-123 - Tempo HHhMM - ', com o tempo em que o Claude desta aba trabalhou desde o último commit. Use antes de cada commit e mostre a mensagem ao usuário para ele ajustar o tempo. Depois de commitar, chame de novo com committed: true para zerar a contagem.",
            "inputSchema": { "type": "object", "properties": {
                "committed": { "type": "boolean", "description": "true depois que o commit foi feito: zera a contagem de tempo." }
            }}
        },
        {
            "name": "mepro_comment",
            "description": "Posta um comentário no card do ME.PRO desta sessão (ex.: a evidência de teste para o QA ou a resposta a um Retorno QA). O app mostra o texto ao usuário numa janela e só envia se ele aprovar. Mostre o texto no chat antes. Mande uma vez só: o ME.PRO não deixa editar nem apagar comentário. Não serve para mudar status.",
            "inputSchema": { "type": "object", "properties": {
                "body": { "type": "string", "description": "O comentário, em wiki do Jira (*negrito*, h3. título, # lista numerada)." },
                "key": { "type": "string", "description": "Opcional. Chave do card (ex.: PF-123). Padrão: o card desta sessão." }
            }, "required": ["body"] }
        },
        {
            "name": "mr_reply",
            "description": "Responde fios de revisão do MR desta sessão no GitLab e, se pedido, marca como resolvidos. Use depois do push, com as respostas que você já mostrou no chat. O app mostra tudo ao usuário numa janela e só envia se ele aprovar. Resolva só os fios que você ajustou; quando discordar ou precisar de decisão, responda sem resolver. O id de cada fio está na nota dos comentários (\"fio <id>\").",
            "inputSchema": { "type": "object", "properties": {
                "replies": { "type": "array", "description": "Uma resposta por fio.", "items": { "type": "object", "properties": {
                    "thread": { "type": "string", "description": "Id do fio (da nota dos comentários)." },
                    "body": { "type": "string", "description": "A resposta, em Markdown do GitLab, curta: o que mudou ou por que não mudou." },
                    "resolve": { "type": "boolean", "description": "true para marcar o fio como resolvido depois de responder." }
                }, "required": ["thread", "body"] } }
            }, "required": ["replies"] }
        },
        {
            "name": "close_task",
            "description": "Pede para fechar outra sessão do Maestro (ex.: subtarefa com MR mergeado). O usuário sempre confirma na janela do app; numa worktree, ele também decide se remove a pasta, depois de o app mostrar o que se perderia. A branch e os commits ficam.",
            "inputSchema": { "type": "object", "properties": {
                "session": { "type": "string", "description": "Chave do card, título ou parte do título da sessão." }
            }, "required": ["session"] }
        },
        {
            "name": "create_task",
            "description": "Abre uma tarefa nova no Maestro, numa aba própria com o Claude Code. Por padrão cria uma worktree (pasta e branch novas) e roda a receita de preparo do projeto. Use quando o usuário pedir para abrir/começar outra tarefa, card ou worktree, ou para abrir as subtarefas de uma PI depois que ele aprovar a divisão. A tarefa nova fica como subtarefa da tarefa desta sessão (o card dela, ou a mãe dela), a menos que parent diga outra. Projeto que ainda não está no Maestro: use add_project antes.",
            "inputSchema": { "type": "object", "properties": {
                "project": project,
                "from": { "type": "string", "description": "Opcional. Chave ou link de card do ME.PRO (ex.: PF-123), branch existente, #issue ou link." },
                "bug": { "type": "string", "description": "Opcional, no lugar de from. Chave de um Bug do ME.PRO (ex.: PF-95129): cria (ou reusa) a tarefa do projeto sob o Bug e abre a aba nela. Use depois que o usuário confirmar em qual repositório está a correção; where aceita worktree (padrão) ou main." },
                "name": { "type": "string", "description": "Opcional. Nome curto da tarefa." },
                "where": { "type": "string", "description": "worktree (padrão: worktree e branch novas), main (pasta principal do projeto) ou o caminho/branch de uma worktree que já existe (ex.: uma criada pelo Orca)." },
                "parent": { "type": "string", "description": "Opcional. Chave do card da tarefa mãe (ex.: PI-6024), para agrupar as subtarefas. Padrão: a tarefa desta sessão." },
                "base": { "type": "string", "description": "Opcional. Branch de onde a branch nova nasce (ex.: a de uma tarefa irmã ainda não mergeada). Padrão: a branch padrão do remoto." },
                "instructions": { "type": "string", "description": "Opcional. Contexto para o Claude da aba nova (markdown): o que foi decidido na análise, o escopo desta subtarefa, o que não é com ela, contratos combinados com as outras." }
            }}
        },
        {
            "name": "add_project",
            "description": "Adiciona um repositório ao Maestro, por uma pasta local ou clonando um endereço do GitLab/GitHub. Se clone_url for dado, clona na pasta onde os outros projetos já estão (ou em folder). Confirme com o usuário antes de clonar.",
            "inputSchema": { "type": "object", "properties": {
                "path": { "type": "string", "description": "Pasta local de um repositório git que já existe." },
                "clone_url": { "type": "string", "description": "Endereço https ou ssh para clonar (ex.: https://gitlab.miisy.me/meweb/meweb-preferences-api.git)." },
                "folder": { "type": "string", "description": "Opcional, com clone_url: pasta onde criar o clone. Padrão: a pasta dos projetos atuais." }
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
            "description": "Muda o título desta sessão (a aba) no Maestro.",
            "inputSchema": { "type": "object", "properties": { "title": { "type": "string" } }, "required": ["title"] }
        }
    ])
}

/// Passo a passo do `/quebrar-pi`, no padrão que o time já usa no ME.PRO:
/// Iniciativa → histórias (Tarefa, "Como… quero… para" e critérios de aceite)
/// → uma Tarefa por repositório, com o título `[repo] [camada] descrição`.
pub fn quebrar_pi(card: &str) -> String {
    let card = if card.is_empty() { "a PI que eu indicar" } else { card };
    [
        format!("Vamos quebrar {card} em tarefas, no padrão do time no ME.PRO."),
        String::new(),
        format!("1. Leia {card} pelo MCP do ME.PRO (getIssue com as abas campos, comentarios e anexos; getIssueChildren para os filhos que já existem). Se for uma história (Tarefa filha de uma Iniciativa), leia também a Iniciativa mãe para o contexto."),
        "2. Descubra quais repositórios a mudança toca: use list_projects do Maestro e, se precisar, leia o código dos projetos abertos. Diga quais repositórios ainda não estão no Maestro.".into(),
        "3. Proponha a divisão, sem criar nada ainda:".into(),
        "- Iniciativa → histórias (tipo Tarefa, filhas da Iniciativa), com a descrição no formato 'Como <papel>, quero <o quê>, para <por quê>' e uma seção de critérios de aceite;".into(),
        "- cada história → uma Tarefa por repositório, filha da história, com o título '[repo] [camada] descrição' (ex.: '[meweb] [Backend] FRS · ...', '[Configurações FAST] [Front] ...'), dizendo o que muda naquele repositório e o contrato combinado com os outros (API, flags, campos).".into(),
        "Não repita o que já existe nos filhos atuais. Mostre tudo numa tabela e espere eu aprovar ou ajustar.".into(),
        "4. Depois do meu OK: crie os cards pelo MCP do ME.PRO (createIssues, com o pai certo e eu como responsável) e me mostre as chaves criadas. Cada card nasce com o Time do pai (campo Time no getIssue do pai): sem Time o ME.PRO não deixa mudar o status. Se o createIssues não aceitar o Time, preencha logo depois com updateIssue (fields: time).".into(),
        "5. Pergunte se quero abrir as abas agora. Se sim, para cada Tarefa de repositório: add_project se o repositório não estiver no Maestro (confirmando comigo antes de clonar) e create_task com from = a chave da tarefa, where = worktree, parent = a história, e instructions com o escopo daquele repositório e o contrato combinado.".into(),
        String::new(),
        "Não mude status de card nem código nesta sessão.".into(),
    ]
    .join("\n")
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
                "capabilities": { "tools": {}, "prompts": {} },
                "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                "instructions": "Ferramentas do Maestro, o app onde esta sessão roda. Use para abrir tarefas/worktrees novas, ver as outras sessões e ajustar a receita de preparo das worktrees."
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools() })),
        "prompts/list" => ok(json!({ "prompts": [{
            "name": "quebrar-pi",
            "title": "Quebrar uma PI em tarefas",
            "description": "Analisa a PI do ME.PRO e propõe as histórias e as tarefas por repositório, no padrão do time; depois do seu OK, cria os cards e abre as abas no Maestro.",
            "arguments": [{ "name": "card", "description": "Chave da PI ou da história (ex.: PI-6024)", "required": true }]
        }] })),
        "prompts/get" => {
            let name = msg.pointer("/params/name").and_then(Value::as_str).unwrap_or("");
            let card = msg.pointer("/params/arguments/card").and_then(Value::as_str).unwrap_or("").trim().to_uppercase();
            if name != "quebrar-pi" {
                return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": format!("Prompt desconhecido: {name}") } }));
            }
            ok(json!({
                "description": "Quebrar uma PI em tarefas",
                "messages": [{ "role": "user", "content": { "type": "text", "text": quebrar_pi(&card) } }]
            }))
        }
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

/// Trata um hook já gravado: (sessão, evento) -> corpo da resposta, se houver decisão.
pub type HookCall = Arc<dyn Fn(&str, &Value) -> Option<String> + Send + Sync>;

/// Resposta sem corpo (o Claude Code trata corpo não-JSON como erro de hook).
fn respond_empty(req: tiny_http::Request, code: u16) {
    let _ = req.respond(tiny_http::Response::empty(code));
}

/// Atende o servidor HTTP: confere o token, lê o JSON-RPC e responde.
pub fn serve(server: Arc<tiny_http::Server>, token: String, call: ToolCall, hook: HookCall) {
    for mut req in server.incoming_requests() {
        let (token, call, hook) = (token.clone(), call.clone(), hook.clone());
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
            if req.method() == &tiny_http::Method::Get && req.url().starts_with("/headers/") {
                let body = helper_headers(req.url());
                return respond(req, 200, Some(body));
            }
            if req.method() != &tiny_http::Method::Post {
                return respond(req, 405, None);
            }
            let session = header(SESSION_HEADER).unwrap_or_default();
            let mut body = String::new();
            if req.as_reader().read_to_string(&mut body).is_err() {
                return respond(req, 400, None);
            }
            // Hooks do Claude Code das sessões (POST /hook/<sessão>): registram
            // o evento; o pedido de permissão pode esperar a decisão do chat.
            // Resposta vazia = sem decisão.
            if let Some(id) = req.url().strip_prefix("/hook/") {
                let (id, query) = id.split_once('?').unwrap_or((id, ""));
                let id = id.to_string();
                // Codex: o pedido de permissão é respondido no terminal; o app só registra.
                let codex = query.split('&').any(|kv| kv == "agent=codex");
                if crate::activity::append_event(&id, &body).is_err() {
                    return respond_empty(req, 400);
                }
                let decision = serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|ev| if codex && ev["hook_event_name"] == "PermissionRequest" { None } else { hook(&id, &ev) });
                return match decision.and_then(|d| serde_json::from_str::<Value>(&d).ok()) {
                    Some(d) => respond(req, 200, Some(d)),
                    None => respond_empty(req, 200),
                };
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

fn dispatch(pending: &Pending, request_id: u64, timeout: Duration, emit: impl FnOnce() -> bool) -> (bool, String) {
    let (tx, rx) = channel();
    pending.lock().unwrap().insert(request_id, tx);
    let answer = if emit() {
        // Expirar a espera não cancela o trabalho já encaminhado à interface.
        rx.recv_timeout(timeout).unwrap_or_else(|_| {
            (false, "O Maestro não recebeu a resposta a tempo. A operação pode continuar. Confira o resultado antes de repetir.".into())
        })
    } else {
        (false, "O Maestro não conseguiu encaminhar o pedido à interface.".into())
    };
    pending.lock().unwrap().remove(&request_id);
    answer
}

/// Sobe o servidor numa porta livre de 127.0.0.1. As ferramentas rodam no
/// frontend: a chamada vai em `mcp://call` e a resposta volta por `mcp_respond`.
pub fn start(app: AppHandle, state: &McpState) {
    let server = match tiny_http::Server::http("127.0.0.1:0") {
        Ok(server) => server,
        Err(e) => {
            // Sem o servidor, as sessões ficam sem status (os hooks chegam
            // por ele) e sem o MCP do app; o resto segue normal.
            crate::log::warn("mcp", &format!("servidor local não subiu: {e}"));
            return;
        }
    };
    *state.port.lock().unwrap() = server.server_addr().to_ip().map(|a| a.port());
    let pending = state.pending.clone();
    let next = AtomicU64::new(1);
    let hook_app = app.clone();
    let call: ToolCall = Arc::new(move |session, tool, args| {
        let request_id = next.fetch_add(1, Ordering::Relaxed);
        let event = CallEvent { request_id, session_id: session.into(), tool: tool.into(), args: args.clone() };
        dispatch(&pending, request_id, MCP_RESPONSE_TIMEOUT, || app.emit("mcp://call", event).is_ok())
    });
    let permissions = state.permissions.clone();
    let hook: HookCall = Arc::new(move |session, ev| {
        let notify = |n: crate::permission::Notice| match n {
            crate::permission::Notice::Open(ev) => {
                let _ = hook_app.emit("chat://permission", ev);
            }
            crate::permission::Notice::Closed { id, session } => {
                let _ = hook_app.emit("chat://permission-closed", json!({ "id": id, "session": session }));
            }
        };
        permissions.on_hook(session, ev, crate::permission::HOLD, &notify)
    });
    let token = state.token.clone();
    std::thread::spawn(move || serve(Arc::new(server), token, call, hook));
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
        assert_eq!(names, ["list_projects", "list_sessions", "read_session", "send_to_session", "commit_info", "mepro_comment", "mr_reply", "close_task", "create_task", "add_project", "get_recipe", "save_recipe", "rename_session"]);
        let tools = list["result"]["tools"].as_array().unwrap();
        let create = &tools.iter().find(|t| t["name"] == "create_task").unwrap()["inputSchema"]["properties"];
        assert!(create["base"]["description"].as_str().unwrap().contains("branch padrão do remoto"));
        assert!(create["bug"]["description"].as_str().unwrap().contains("tarefa do projeto sob o Bug"));

        let prompts = handle_rpc(&json!({"jsonrpc":"2.0","id":5,"method":"prompts/list"}), |_, _| unreachable!()).unwrap();
        assert_eq!(prompts["result"]["prompts"][0]["name"], "quebrar-pi");
        let got = handle_rpc(&json!({"jsonrpc":"2.0","id":6,"method":"prompts/get","params":{"name":"quebrar-pi","arguments":{"card":" pi-6024 "}}}), |_, _| unreachable!()).unwrap();
        let text = got["result"]["messages"][0]["content"]["text"].as_str().unwrap();
        assert!(text.starts_with("Vamos quebrar PI-6024 em tarefas"), "{text}");
        assert!(text.contains("[repo] [camada] descrição") && text.contains("create_task"));
        let bad = handle_rpc(&json!({"jsonrpc":"2.0","id":7,"method":"prompts/get","params":{"name":"x"}}), |_, _| unreachable!()).unwrap();
        assert!(bad["error"].is_object());

        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"x"}}});
        let r = handle_rpc(&call, |name, args| (name == "rename_session" && args["title"] == "x", "ok".into())).unwrap();
        assert_eq!(r["result"]["isError"], false);
        assert_eq!(r["result"]["content"][0]["text"], "ok");

        let r = handle_rpc(&json!({"jsonrpc":"2.0","id":4,"method":"outro"}), |_, _| unreachable!()).unwrap();
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn local_clients_outlast_the_server() {
        assert_eq!(MCP_RESPONSE_TIMEOUT, Duration::from_secs(1_200));
        assert_eq!(MCP_CLIENT_TIMEOUT - MCP_RESPONSE_TIMEOUT, Duration::from_secs(60));
    }

    #[test]
    fn timeout_leaves_the_outcome_uncertain_and_discards_late_replies() {
        let pending = Pending::default();
        let mut late = None;
        let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_project"}});
        let reply = handle_rpc(&call, |_, _| {
            dispatch(&pending, 1, Duration::ZERO, || {
                late = pending.lock().unwrap().get(&1).cloned();
                true
            })
        }).unwrap();
        assert!(pending.lock().unwrap().is_empty());
        assert!(late.unwrap().send((true, "ok".into())).is_err());
        assert_eq!(reply["result"]["isError"], true);
        assert_eq!(
            reply["result"]["content"][0]["text"],
            "O Maestro não recebeu a resposta a tempo. A operação pode continuar. Confira o resultado antes de repetir."
        );
    }

    #[test]
    fn failed_dispatch_does_not_leave_a_pending_call() {
        let pending = Pending::default();
        let result = dispatch(&pending, 1, Duration::ZERO, || false);
        assert!(pending.lock().unwrap().is_empty());
        assert_eq!(result, (false, "O Maestro não conseguiu encaminhar o pedido à interface.".into()));
    }

    #[test]
    fn waits_for_a_delayed_reply_while_another_call_completes() {
        let pending = Pending::default();
        let (started, ready) = channel();
        let (completed, first) = channel();
        let limit = Duration::from_secs(5);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let result = dispatch(&pending, 1, limit, || started.send(()).is_ok());
                let _ = completed.send(result);
            });
            ready.recv_timeout(limit).unwrap();
            // A primeira chamada deve continuar esperando, sem impedir a segunda.
            assert_eq!(
                first.recv_timeout(Duration::from_millis(50)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            );
            let second = dispatch(&pending, 2, Duration::ZERO, || {
                let tx = pending.lock().unwrap().remove(&2).unwrap();
                tx.send((true, "segunda".into())).is_ok()
            });
            assert_eq!(second, (true, "segunda".into()));
            let tx = pending.lock().unwrap().remove(&1).unwrap();
            tx.send((true, "primeira".into())).unwrap();
            assert_eq!(first.recv_timeout(limit).unwrap(), (true, "primeira".into()));
        });
        assert!(pending.lock().unwrap().is_empty());
    }

    #[test]
    fn timely_reply_preserves_the_tool_result() {
        let pending = Pending::default();
        for ok in [true, false] {
            let result = dispatch(&pending, 1, Duration::ZERO, || {
                let tx = pending.lock().unwrap().remove(&1).unwrap();
                tx.send((ok, "resposta".into())).unwrap();
                true
            });
            assert_eq!(result, (ok, "resposta".into()));
            assert!(pending.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn config_por_sessao() {
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1", &[])).unwrap();
        let s = &v["mcpServers"][SERVER_NAME];
        assert_eq!(s["type"], "http");
        assert_eq!(s["url"], "http://127.0.0.1:4321/mcp");
        assert_eq!(s["timeout"], 1_260_000);
        assert_eq!(s["headers"]["Authorization"], "Bearer tok");
        assert_eq!(s["headers"][SESSION_HEADER], "s1");
        assert_ne!(random_token(), random_token());
        assert_eq!(random_token().len(), 32);
    }

    #[test]
    fn mcps_de_servicos() {
        let ext: Vec<_> = [("github", "https://github.com"), ("gitlab", "https://gitlab.miisy.me/"), ("jira", "https://acme.atlassian.net")]
            .iter()
            .filter_map(|(k, u)| ExternalMcp::for_kind(k, u))
            .collect();
        assert_eq!(ExternalMcp::for_kind("github", "https://ghe.empresa.com"), None);
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1", &ext)).unwrap();
        let s = &v["mcpServers"];
        assert_eq!(s[SERVER_NAME]["timeout"], 1_260_000);
        for name in ["github", "gitlab", "atlassian"] {
            assert!(s[name].get("timeout").is_none(), "{name}");
        }
        assert_eq!(s["github"]["url"], "https://api.githubcopilot.com/mcp/");
        let helper = s["github"]["headersHelper"].as_str().unwrap();
        assert!(helper.contains("http://127.0.0.1:4321/headers/github?base=https%3A%2F%2Fgithub.com"), "{helper}");
        assert!(helper.contains("Bearer tok"));
        assert!(s["github"].get("headers").is_none(), "o token do GitHub não pode ir para o arquivo");
        assert_eq!(s["gitlab"], json!({ "type": "http", "url": "https://gitlab.miisy.me/api/v4/mcp" }));
        assert_eq!(s["atlassian"]["url"], "https://mcp.atlassian.com/v2/mcp");
        assert_eq!(decode("https%3A%2F%2Fgithub.com"), "https://github.com");
        assert_eq!(helper_headers("/headers/outro"), json!({}));
    }

    /// Requisição HTTP simples, sem dependências.
    fn post(port: u16, token: &str, body: &str) -> (u16, String) {
        post_to(port, "/mcp", token, body)
    }

    fn post_to(port: u16, path: &str, token: &str, body: &str) -> (u16, String) {
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            s,
            "POST {path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\n{SESSION_HEADER}: sess-1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
        let hook: HookCall = Arc::new(|_, ev| (ev["hook_event_name"] == "PermissionRequest").then(|| r#"{"ok":1}"#.to_string()));
        std::thread::spawn(move || serve(server, "segredo".into(), call, hook));

        assert_eq!(post(port, "errado", "{}").0, 401);
        let (code, body) = post(port, "segredo", r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"Novo"}}}"#);
        assert_eq!(code, 200);
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["result"]["content"][0]["text"], "sess-1:rename_session:\"Novo\"");
        assert_eq!(post(port, "segredo", r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, 202);

        // Hook HTTP de uma sessão: grava o evento e responde sem corpo.
        let id = format!("teste-srv-{}", std::process::id());
        let f = crate::activity::events_file(&id);
        let _ = std::fs::remove_file(&f);
        assert_eq!(post_to(port, &format!("/hook/{id}"), "errado", "{}").0, 401);
        assert_eq!(post_to(port, &format!("/hook/{id}"), "segredo", r#"{"hook_event_name":"Stop"}"#), (200, String::new()));
        assert_eq!(post_to(port, "/hook/..%2Fx", "segredo", "{}").0, 400);
        // Pedido de permissão: a resposta é a decisão que o app devolveu.
        assert_eq!(post_to(port, &format!("/hook/{id}"), "segredo", r#"{"hook_event_name":"PermissionRequest"}"#), (200, r#"{"ok":1}"#.to_string()));
        // Codex: o pedido é respondido no terminal, o app só registra (sem segurar).
        assert_eq!(post_to(port, &format!("/hook/{id}?agent=codex"), "segredo", r#"{"hook_event_name":"PermissionRequest"}"#), (200, String::new()));
        let mut offset = 0;
        assert_eq!(crate::activity::read_new_lines(&f, &mut offset), [r#"{"hook_event_name":"Stop"}"#, r#"{"hook_event_name":"PermissionRequest"}"#, r#"{"hook_event_name":"PermissionRequest"}"#]);
        let _ = std::fs::remove_file(&f);
    }

    /// Teste manual com o Claude Code de verdade: `cargo test servidor_manual -- --ignored --nocapture`
    /// sobe o servidor por 60 s na porta de CW_MCP_PORT com o token "manual".
    #[test]
    #[ignore]
    fn servidor_manual() {
        let port: u16 = std::env::var("CW_MCP_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47999);
        let server = Arc::new(tiny_http::Server::http(("127.0.0.1", port)).unwrap());
        let call: ToolCall = Arc::new(|session, tool, args| (true, format!("ok {session} {tool} {args}")));
        std::thread::spawn(move || serve(server, "manual".into(), call, Arc::new(|_, _| None)));
        println!("{}", mcp_config(port, "manual", "sess-manual", &[]));
        std::thread::sleep(Duration::from_secs(60));
    }
}
