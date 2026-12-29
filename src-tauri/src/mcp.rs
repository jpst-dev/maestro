//! Servidor MCP do app, para o Claude das sessões conversar com o Claude
//! Workspace: listar projetos e sessões, abrir tarefas, ler e salvar a
//! receita de preparo.
//!
//! Cada abertura do terminal usa chaves distintas para MCP, hooks e GitHub.
//! O servidor local identifica a origem pela chave da finalidade. As
//! ferramentas são executadas pelo frontend (que tem o estado do app): o
//! servidor repassa a chamada em `mcp://call` e espera `mcp_respond`.

use std::collections::HashMap;
use crate::mcp_identity::{Agent, Origin, Purpose, Registry};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Listener, State};

pub const SERVER_NAME: &str = "claude-workspace";
pub const SESSION_HEADER: &str = "X-Claude-Workspace-Session";

// add_project pode clonar um repositório grande. Os clientes precisam esperar
// o suficiente para receber também o aviso de expiração do próprio Maestro.
const MCP_RESPONSE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
pub(crate) const MCP_CLIENT_TIMEOUT: Duration = Duration::from_secs(MCP_RESPONSE_TIMEOUT.as_secs() + 60);

type Answer = (bool, String);
struct Waiting {
    origin: Origin,
    claimed: bool,
    tx: Sender<Answer>,
}
type Pending = Arc<Mutex<HashMap<u64, Waiting>>>;

#[derive(Clone, Default)]
pub struct McpState {
    pub port: Arc<Mutex<Option<u16>>>,
    pub registry: Arc<Mutex<Registry>>,
    pub github: Arc<crate::github::HelperAccount>,
    pending: Pending,
    pub permissions: Arc<crate::permission::Permissions>,
    pub consultations: crate::agent_consult::Consultations,
}

const GITHUB_PATH: &str = "/headers/github";
const CLOSED: &str = "A sessão foi encerrada. Confira o resultado antes de repetir.";

impl McpState {
    fn authorize(&self, method: &str, path: &str, tab: Option<&str>, secret: &str) -> Option<(Purpose, Origin)> {
        let purpose = match (method, path) {
            ("POST", "/mcp") if tab.is_some() => Purpose::Tools,
            ("GET" | "DELETE", "/mcp") => Purpose::Tools,
            ("POST", p) if p.starts_with("/hook/") => Purpose::Hooks,
            ("GET", GITHUB_PATH) => Purpose::GithubHeaders,
            _ => return None,
        };
        let origin = self.registry.lock().ok()?.resolve(secret, purpose).ok()?;
        let scope = &origin.scope;
        if tab.is_some_and(|t| t != scope.tab) { return None; }
        if purpose == Purpose::Hooks {
            let suffix = if scope.agent == Agent::Codex { "?agent=codex" } else { "" };
            if path != format!("/hook/{}{suffix}", scope.tab) { return None; }
        }
        Some((purpose, origin))
    }

    fn settings_changed(&self, settings: &Value) {
        if !crate::github::helper_enabled(settings) {
            self.registry.lock().unwrap().disable(None, &[Purpose::GithubHeaders]);
        }
    }

    pub fn close_window(&self, window: &str) {
        let instances = self.registry.lock().unwrap().window_instances(window);
        for id in instances { self.revoke(&id); }
    }

    pub fn revoke(&self, instance: &str) {
        self.registry.lock().unwrap().revoke(instance);
        self.pending.lock().unwrap().retain(|_, p| {
            if p.origin.instance != instance { return true; }
            let _ = p.tx.send((false, CLOSED.into()));
            false
        });
        self.permissions.release_session(instance);
    }

    fn claim(&self, id: u64, instance: &str, window: &str) -> bool {
        let mut pending = self.pending.lock().unwrap();
        let Some(p) = pending.get_mut(&id) else { return false };
        if p.claimed || !p.origin.matches(instance, window) { return false; }
        p.claimed = true;
        true
    }

    pub(crate) fn current(&self, id: u64, instance: &str, window: &str) -> bool {
        self.pending.lock().unwrap().get(&id).is_some_and(|p| p.claimed && p.origin.matches(instance, window))
    }

    pub(crate) fn caller_tab(&self, id: u64, instance: &str, window: &str) -> Option<String> {
        self.pending.lock().ok()?.get(&id).filter(|p| p.claimed && p.origin.matches(instance, window))
            .map(|p| p.origin.scope.tab.clone())
    }

    fn respond(&self, id: u64, instance: &str, window: &str, answer: Answer) -> bool {
        let mut pending = self.pending.lock().unwrap();
        if !pending.get(&id).is_some_and(|p| p.claimed && p.origin.matches(instance, window)) { return false; }
        pending.remove(&id).is_some_and(|p| p.tx.send(answer).is_ok())
    }
}

pub fn github_enabled(app: &AppHandle) -> bool {
    use tauri_plugin_store::StoreExt;
    app.store("workspace.json").ok().and_then(|s| s.get("settings")).is_some_and(|s| crate::github::helper_enabled(&s))
}

/// Configuração para `claude --mcp-config`.
pub fn mcp_config(port: u16, token: &str, session_id: &str, external: &[ExternalMcp], github_header: Option<&str>) -> String {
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
        if let Some(server) = e.server(port, github_header) {
            servers.insert(e.name.clone(), server);
        }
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
            "github" if base == crate::github::PUBLIC_BASE => {
                Some(ExternalMcp { name: "github".into(), url: "https://api.githubcopilot.com/mcp/".into(), github_base: Some(base.into()) })
            }
            "gitlab" if !base.is_empty() => Some(ExternalMcp { name: "gitlab".into(), url: format!("{base}/api/v4/mcp"), github_base: None }),
            "jira" => Some(ExternalMcp { name: "atlassian".into(), url: "https://mcp.atlassian.com/v2/mcp".into(), github_base: None }),
            _ => None,
        }
    }

    fn server(&self, port: u16, github_header: Option<&str>) -> Option<Value> {
        let mut server = json!({ "type": "http", "url": self.url });
        if self.github_base.is_some() {
            // Lifetime::header rejects expansion and quote characters before writing.
            let file = github_header?;
            server["headersHelper"] = json!(format!(
                r#"curl -q -sf --noproxy "*" -H "@{file}" "http://127.0.0.1:{port}{GITHUB_PATH}""#
            ));
        }
        Some(server)
    }
}

/// Ferramentas oferecidas ao Claude. Os nomes ficam em inglês (padrão do
/// MCP); as descrições, em português. `consult`: a consulta entre agentes está disponível.
pub fn tools(consult: Option<Agent>) -> Value {
    let project = json!({ "type": "string", "description": "Nome ou caminho do projeto. Padrão: o projeto desta sessão." });
    let mut tools = json!([
        {
            "name": "list_projects",
            "description": "Lista os projetos (repositórios) abertos no Maestro, com caminho e se têm receita de preparo de worktree.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "list_sessions",
            "description": "Lista ID, título, agente e estado das sessões no escopo permitido. Prefira session_id para selecionar uma aba.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "read_session",
            "description": "Pede confirmação para ler outra sessão do projeto: estado, PR/MR e as últimas mensagens da conversa (pedidos, respostas e ferramentas usadas; numa aba do Codex, o último pedido e a última resposta). Use para saber em que pé está uma subtarefa antes de responder sobre ela.",
            "inputSchema": { "type": "object", "properties": {
                "session_id": { "type": "string", "description": "ID exato de list_sessions. Informe apenas session_id ou session." },
                "session": { "type": "string", "description": "Chave do card (ex.: PF-123), título ou parte do título da sessão." },
                "last": { "type": "integer", "description": "Quantos itens da conversa trazer (padrão 12, máximo 60)." }
            } }
        },
        {
            "name": "send_to_session",
            "description": "Manda uma mensagem a outra sessão quando o Maestro consegue verificar o agente e a caixa de entrada. Ela chega colada e marcada como vinda desta aba, e o agente de lá a trata como pedido de outro agente, não do usuário. Só funciona com a sessão parada (não trabalhando nem esperando o usuário). Use para avisar uma subtarefa de algo que mudou (ex.: contrato de API combinado) ou pedir trabalho que o usuário já aprovou. Não escreva que o usuário autorizou algo: a outra sessão não tem como conferir. O que precisa do usuário (push, abrir MR, gravar em ambiente compartilhado, mudar status de card, usar credenciais) ele pede na própria aba.",
            "inputSchema": { "type": "object", "properties": {
                "session_id": { "type": "string", "description": "ID exato de list_sessions. Informe apenas session_id ou session." },
                "session": { "type": "string", "description": "Chave do card, título ou parte do título da sessão." },
                "message": { "type": "string", "description": "O texto a mandar." }
            }, "required": ["message"] }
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
                "session_id": { "type": "string", "description": "ID exato de list_sessions. Informe apenas session_id ou session." },
                "session": { "type": "string", "description": "Chave do card, título ou parte do título da sessão." }
            } }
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
    ]);
    if let Some(agent) = consult {
        tools.as_array_mut().unwrap().extend(crate::agent_consult::tools(agent));
    }
    tools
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
pub fn handle_rpc(msg: &Value, consult: Option<Agent>, call: impl FnOnce(&str, &Value) -> (bool, String)) -> Option<Value> {
    let id = msg.get("id").cloned()?;
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let ok = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    match method {
        "initialize" => {
            let version = msg.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18");
            let mut instructions = String::from("Ferramentas do Maestro, o app onde esta sessão roda. Use para abrir tarefas/worktrees novas, ver as outras sessões e ajustar a receita de preparo das worktrees.");
            if consult.is_some() {
                instructions.push_str(" Quando a mensagem for “Atenda a consulta do Maestro”, com ou sem código, chame get_agent_request e responda no mesmo turno com reply_agent. O código só identifica o pedido.");
            }
            ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": {}, "prompts": {} },
                "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                "instructions": instructions
            }))
        }
        "ping" => ok(json!({})),
        "tools/list" => ok(json!({ "tools": tools(consult) })),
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
    instance: String,
    launch: String,
    tool: String,
    args: Value,
}

pub type ToolCall = Arc<dyn Fn(&Origin, &str, &Value) -> Answer + Send + Sync>;
pub type HookCall = Arc<dyn Fn(&Origin, &Value) -> Option<String> + Send + Sync>;
pub(crate) type Headers = Arc<dyn Fn(&Origin) -> Option<Value> + Send + Sync>;

pub(crate) fn serve(server: Arc<tiny_http::Server>, state: McpState, call: ToolCall, hook: HookCall, headers: Headers) {
    for mut req in server.incoming_requests() {
        let (state, call, hook, headers) = (state.clone(), call.clone(), hook.clone(), headers.clone());
        std::thread::spawn(move || {
            let response = |code: u16, body: Option<Value>| {
                let mut r = tiny_http::Response::from_string(body.map(|b| b.to_string()).unwrap_or_default()).with_status_code(code);
                for (name, value) in [("Content-Type", "application/json"), ("Cache-Control", "no-store")] {
                    if let Ok(h) = tiny_http::Header::from_bytes(name, value) { r = r.with_header(h); }
                }
                r
            };
            let respond = |req: tiny_http::Request, code, body| {
                let _ = req.respond(response(code, body));
            };
            let header = |name: &str| {
                let mut values = req.headers().iter().filter(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name));
                let value = values.next().map(|h| h.value.as_str());
                values.next().is_none().then_some(value)
            };
            let origin = header("Authorization").flatten().and_then(|h| h.strip_prefix("Bearer ")).and_then(|key| {
                state.authorize(req.method().as_str(), req.url(), header(SESSION_HEADER)?, key)
            });
            let Some((purpose, origin)) = origin else { return respond(req, 401, None) };
            if purpose == Purpose::Tools && req.method().as_str() != "POST" {
                let mut response = tiny_http::Response::empty(405);
                response.add_header(tiny_http::Header::from_bytes("Allow", "POST").unwrap());
                let _ = req.respond(response);
                return;
            }
            if purpose == Purpose::GithubHeaders {
                return match headers(&origin).filter(|_| origin.github_active()) {
                    Some(value) => respond(req, 200, Some(value)),
                    None => respond(req, 403, None),
                };
            }
            let mut body = String::new();
            if req.as_reader().read_to_string(&mut body).is_err() { return respond(req, 400, None); }
            let Ok(mut msg) = serde_json::from_str::<Value>(&body) else { return respond(req, 400, None) };
            if !origin.active() { return respond(req, 401, None); }
            if purpose == Purpose::Hooks {
                let answer = state.consultations.hear(&origin, &msg);
                // A consulta a outro agente fica fora do arquivo de eventos e da tela. Um pedido de
                // permissão dela é respondido no terminal.
                let consultation = crate::agent_consult::scrub(&mut msg, origin.scope.agent)
                    && state.consultations.offers(&origin);
                // O código de uso único que o Maestro escreve na outra aba também não é guardado.
                let mut stored = msg.clone();
                state.consultations.conceal(&mut stored);
                if crate::activity::append_event(&origin.instance, &stored.to_string()).is_err() { return respond(req, 400, None); }
                if (consultation || origin.scope.agent == Agent::Codex) && msg["hook_event_name"] == "PermissionRequest" {
                    return respond(req, 200, None);
                }
                let decision = hook(&origin, &msg).filter(|_| origin.active());
                return respond(req, 200, decision.and_then(|s| serde_json::from_str(&s).ok()).or(answer));
            }
            let consultations = &state.consultations;
            if msg["method"] == "notifications/cancelled" {
                consultations.cancelled(&origin, &msg["params"]["requestId"]);
            }
            let mut returning = None;
            let run = |tool: &str, args: &Value| match tool {
                // Nunca passa pela tela, que só recebe o aviso de que algo mudou.
                crate::agent_consult::TOOL => {
                    let (answer, id) = consultations.ask(&origin, &msg["id"], args, &msg["params"]["_meta"]);
                    returning = id;
                    answer
                }
                crate::agent_consult::GET => consultations.read(&origin, &msg["id"], args, &msg["params"]["_meta"]),
                crate::agent_consult::REPLY => {
                    let (answer, receipt) = consultations.reply(&origin, &msg["id"], args, &msg["params"]["_meta"]);
                    returning = receipt;
                    answer
                }
                _ => call(&origin, tool, args),
            };
            match handle_rpc(&msg, consultations.offers(&origin).then_some(origin.scope.agent), run) {
                Some(r) if let Some(id) = returning => {
                    // Request::respond treats a disconnected client as success. Keep write and
                    // flush errors for this answer, without recording its contents.
                    let version = req.http_version().clone();
                    let headers = req.headers().to_vec();
                    let mut writer = req.into_writer();
                    let sent = response(200, Some(r))
                        .raw_print(&mut writer, version, &headers, false, None)
                        .and_then(|()| writer.flush());
                    consultations.replied(&id, sent.is_ok());
                }
                Some(r) => respond(req, 200, Some(r)),
                None => respond(req, 202, None),
            }
        });
    }
}

fn dispatch(pending: &Pending, origin: &Origin, request_id: u64, timeout: Duration, emit: impl FnOnce() -> bool) -> Answer {
    let (tx, rx) = channel();
    {
        let mut map = pending.lock().unwrap();
        if !origin.active() { return (false, CLOSED.into()); }
        map.insert(request_id, Waiting { origin: origin.clone(), claimed: false, tx });
    }
    let answer = if emit() {
        // Expirar a espera não cancela o trabalho já encaminhado à interface.
        rx.recv_timeout(timeout).unwrap_or_else(|_| {
            (false, "O Maestro não recebeu a resposta a tempo. A operação pode continuar. Confira o resultado antes de repetir.".into())
        })
    } else {
        (false, "O Maestro não conseguiu encaminhar o pedido à interface.".into())
    };
    pending.lock().unwrap().remove(&request_id);
    if origin.active() { answer } else { (false, CLOSED.into()) }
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
    // Turning the integration back on must not reactivate old helper keys.
    // An event may only revoke. Authorization always reads the current store.
    let changes = state.clone();
    app.listen("store://change", move |event| {
        if let Ok(payload) = serde_json::from_str::<Value>(event.payload())
            && payload["key"] == "settings"
        {
            changes.settings_changed(&payload["value"]);
        }
    });
    let pending = state.pending.clone();
    let next = AtomicU64::new(1);
    let hook_app = app.clone();
    let helper_app = app.clone();
    let call: ToolCall = Arc::new(move |origin, tool, args| {
        let request_id = next.fetch_add(1, Ordering::Relaxed);
        let event = CallEvent {
            request_id, session_id: origin.scope.tab.clone(), instance: origin.instance.clone(),
            launch: origin.scope.launch.clone(), tool: tool.into(), args: args.clone(),
        };
        dispatch(&pending, origin, request_id, MCP_RESPONSE_TIMEOUT, || {
            app.emit_to(origin.scope.window.as_str(), "mcp://call", event).is_ok()
        })
    });
    let permissions = state.permissions.clone();
    let hook: HookCall = Arc::new(move |origin, ev| {
        let notify = |n: crate::permission::Notice| match n {
            crate::permission::Notice::Open(ev) => {
                let id = ev.id;
                if hook_app.emit_to(origin.scope.window.as_str(), "chat://permission", ev).is_err() {
                    permissions.release(id, &origin.scope.window);
                }
            }
            crate::permission::Notice::Closed { id, session } => {
                let _ = hook_app.emit_to(origin.scope.window.as_str(), "chat://permission-closed", json!({ "id": id, "session": session }));
            }
        };
        permissions.on_hook(origin, ev, crate::permission::HOLD, &notify)
    });
    let account = state.github.clone();
    let headers: Headers = Arc::new(move |origin| {
        account.helper_headers(origin, &helper_app.config().identifier,
            || github_enabled(&helper_app), crate::github::helper_repo,
            || crate::github::stored_token(crate::github::PUBLIC_BASE).ok())
    });
    let state = state.clone();
    std::thread::spawn(move || serve(Arc::new(server), state, call, hook, headers));
}

#[tauri::command]
pub fn mcp_claim(state: State<'_, McpState>, window: tauri::WebviewWindow, request_id: u64, instance: String) -> bool {
    state.claim(request_id, &instance, window.label())
}

#[tauri::command]
pub fn mcp_current(state: State<'_, McpState>, window: tauri::WebviewWindow, request_id: u64, instance: String) -> bool {
    state.current(request_id, &instance, window.label())
}

#[tauri::command]
pub fn mcp_respond(state: State<'_, McpState>, window: tauri::WebviewWindow, request_id: u64, instance: String, ok: bool, text: String) {
    state.respond(request_id, &instance, window.label(), (ok, text));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_identity::Lease;

    #[test]
    fn consultation_instructions_only_in_enabled_sessions() {
        let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize"});
        let instructions = |agent| handle_rpc(&init, agent, |_, _| unreachable!()).unwrap()["result"]["instructions"].clone();
        let base = "Ferramentas do Maestro, o app onde esta sessão roda. Use para abrir tarefas/worktrees novas, ver as outras sessões e ajustar a receita de preparo das worktrees.";
        assert_eq!(instructions(None), base);
        let enabled = format!("{base} Quando a mensagem for “Atenda a consulta do Maestro”, com ou sem código, chame get_agent_request e responda no mesmo turno com reply_agent. O código só identifica o pedido.");
        for agent in [Agent::Claude, Agent::Codex] {
            assert_eq!(instructions(Some(agent)), enabled);
        }
    }

    #[test]
    fn consultation_metadata_only_loads_the_two_response_tools_up_front() {
        let list = json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});
        for agent in [Agent::Claude, Agent::Codex] {
            let response = handle_rpc(&list, Some(agent), |_, _| unreachable!()).unwrap();
            let tools = response["result"]["tools"].as_array().unwrap();
            let tool = |name: &str| tools.iter().find(|t| t["name"] == name).unwrap();
            assert!(tool("ask_agent").get("_meta").is_none());
            for name in ["get_agent_request", "reply_agent"] {
                assert_eq!(tool(name)["_meta"], json!({
                    "anthropic/maxResultSizeChars": 500_000, "anthropic/alwaysLoad": true
                }), "{name}");
            }
        }
    }

    #[test]
    fn protocolo_basico() {
        let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}});
        let r = handle_rpc(&init, None, |_, _| unreachable!()).unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(r["result"]["serverInfo"]["name"], SERVER_NAME);

        assert!(handle_rpc(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}), None, |_, _| unreachable!()).is_none());

        let list = handle_rpc(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}), None, |_, _| unreachable!()).unwrap();
        let names: Vec<_> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["list_projects", "list_sessions", "read_session", "send_to_session", "commit_info", "mepro_comment", "mr_reply", "close_task", "create_task", "add_project", "get_recipe", "save_recipe", "rename_session"]);
        let tools = list["result"]["tools"].as_array().unwrap();
        for tool in tools {
            let schema = &tool["inputSchema"];
            assert_eq!(schema["type"], "object");
            assert!(schema.get("oneOf").is_none());
        }
        let on = handle_rpc(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}), Some(Agent::Claude), |_, _| unreachable!()).unwrap();
        let on = on["result"]["tools"].as_array().unwrap();
        assert_eq!((on.len(), &on[..tools.len()]), (tools.len() + 3, &tools[..]));
        let names: Vec<_> = on[tools.len()..].iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, crate::agent_consult::TOOLS);
        assert_eq!((&on[tools.len()]["name"], &on[tools.len()]["inputSchema"]["type"]), (&json!("ask_agent"), &json!("object")));
        let create = &tools.iter().find(|t| t["name"] == "create_task").unwrap()["inputSchema"]["properties"];
        assert!(create["base"]["description"].as_str().unwrap().contains("branch padrão do remoto"));
        assert!(create["bug"]["description"].as_str().unwrap().contains("tarefa do projeto sob o Bug"));

        let prompts = handle_rpc(&json!({"jsonrpc":"2.0","id":5,"method":"prompts/list"}), None, |_, _| unreachable!()).unwrap();
        assert_eq!(prompts["result"]["prompts"][0]["name"], "quebrar-pi");
        let got = handle_rpc(&json!({"jsonrpc":"2.0","id":6,"method":"prompts/get","params":{"name":"quebrar-pi","arguments":{"card":" pi-6024 "}}}), None, |_, _| unreachable!()).unwrap();
        let text = got["result"]["messages"][0]["content"]["text"].as_str().unwrap();
        assert!(text.starts_with("Vamos quebrar PI-6024 em tarefas"), "{text}");
        assert!(text.contains("[repo] [camada] descrição") && text.contains("create_task"));
        let bad = handle_rpc(&json!({"jsonrpc":"2.0","id":7,"method":"prompts/get","params":{"name":"x"}}), None, |_, _| unreachable!()).unwrap();
        assert!(bad["error"].is_object());

        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"x"}}});
        let r = handle_rpc(&call, None, |name, args| (name == "rename_session" && args["title"] == "x", "ok".into())).unwrap();
        assert_eq!(r["result"]["isError"], false);
        assert_eq!(r["result"]["content"][0]["text"], "ok");

        let r = handle_rpc(&json!({"jsonrpc":"2.0","id":4,"method":"outro"}), None, |_, _| unreachable!()).unwrap();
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
        let origin = test_lease(&McpState::default()).origin;
        let mut late = None;
        let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_project"}});
        let reply = handle_rpc(&call, None, |_, _| {
            dispatch(&pending, &origin, 1, Duration::ZERO, || {
                late = pending.lock().unwrap().get(&1).map(|p| p.tx.clone());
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
        let origin = test_lease(&McpState::default()).origin;
        let result = dispatch(&pending, &origin, 1, Duration::ZERO, || false);
        assert!(pending.lock().unwrap().is_empty());
        assert_eq!(result, (false, "O Maestro não conseguiu encaminhar o pedido à interface.".into()));
    }

    #[test]
    fn waits_for_a_delayed_reply_while_another_call_completes() {
        let pending = Pending::default();
        let origin = test_lease(&McpState::default()).origin;
        let (started, ready) = channel();
        let (completed, first) = channel();
        let limit = Duration::from_secs(5);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let result = dispatch(&pending, &origin, 1, limit, || started.send(()).is_ok());
                let _ = completed.send(result);
            });
            ready.recv_timeout(limit).unwrap();
            // A primeira chamada deve continuar esperando, sem impedir a segunda.
            assert_eq!(
                first.recv_timeout(Duration::from_millis(50)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            );
            let second = dispatch(&pending, &origin, 2, Duration::ZERO, || {
                let tx = pending.lock().unwrap().remove(&2).unwrap().tx;
                tx.send((true, "segunda".into())).is_ok()
            });
            assert_eq!(second, (true, "segunda".into()));
            let tx = pending.lock().unwrap().remove(&1).unwrap().tx;
            tx.send((true, "primeira".into())).unwrap();
            assert_eq!(first.recv_timeout(limit).unwrap(), (true, "primeira".into()));
        });
        assert!(pending.lock().unwrap().is_empty());
    }

    #[test]
    fn timely_reply_preserves_the_tool_result() {
        let pending = Pending::default();
        let origin = test_lease(&McpState::default()).origin;
        for ok in [true, false] {
            let result = dispatch(&pending, &origin, 1, Duration::ZERO, || {
                let tx = pending.lock().unwrap().remove(&1).unwrap().tx;
                tx.send((ok, "resposta".into())).unwrap();
                true
            });
            assert_eq!(result, (ok, "resposta".into()));
            assert!(pending.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn config_por_sessao() {
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1", &[], None)).unwrap();
        let s = &v["mcpServers"][SERVER_NAME];
        assert_eq!(s["type"], "http");
        assert_eq!(s["url"], "http://127.0.0.1:4321/mcp");
        assert_eq!(s["timeout"], 1_260_000);
        assert_eq!(s["headers"]["Authorization"], "Bearer tok");
        assert_eq!(s["headers"][SESSION_HEADER], "s1");
    }

    #[test]
    fn mcps_de_servicos() {
        let ext: Vec<_> = [("github", "https://github.com"), ("gitlab", "https://gitlab.miisy.me/"), ("jira", "https://acme.atlassian.net")]
            .iter()
            .filter_map(|(k, u)| ExternalMcp::for_kind(k, u))
            .collect();
        assert_eq!(ExternalMcp::for_kind("github", "https://ghe.empresa.com"), None);
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1", &ext, Some("helper.header"))).unwrap();
        let s = &v["mcpServers"];
        assert_eq!(s[SERVER_NAME]["timeout"], 1_260_000);
        for name in ["github", "gitlab", "atlassian"] {
            assert!(s[name].get("timeout").is_none(), "{name}");
        }
        assert_eq!(s["github"]["url"], "https://api.githubcopilot.com/mcp/");
        let helper = s["github"]["headersHelper"].as_str().unwrap();
        assert!(helper.contains("http://127.0.0.1:4321/headers/github"), "{helper}");
        assert!(helper.contains("@helper.header") && !helper.contains("tok"));
        assert!(s["github"].get("headers").is_none(), "o token do GitHub não pode ir para o arquivo");
        assert_eq!(s["gitlab"], json!({ "type": "http", "url": "https://gitlab.miisy.me/api/v4/mcp" }));
        assert_eq!(s["atlassian"]["url"], "https://mcp.atlassian.com/v2/mcp");
        let v: Value = serde_json::from_str(&mcp_config(4321, "tok", "s1", &ext, None)).unwrap();
        assert!(v["mcpServers"].get("github").is_none());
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

    fn test_lease(state: &McpState) -> Lease {
        state.registry.lock().unwrap().issue(crate::mcp_identity::fake_scope("sess-1")).unwrap()
    }

    #[test]
    fn disabling_the_helper_does_not_end_the_terminal() {
        let state = McpState::default();
        let lease = test_lease(&state);
        let helper = lease.github.unwrap();
        let (_, pending) = state.authorize("GET", GITHUB_PATH, None, &helper).unwrap();
        state.settings_changed(&json!({"mcp":{"github":false},"githubUrl":"https://github.com"}));
        state.settings_changed(&json!({"mcp":{"github":true},"githubUrl":"https://github.com"}));
        assert!(state.authorize("GET", GITHUB_PATH, None, &helper).is_none());
        assert!(!pending.github_active());
        assert!(state.authorize("POST", "/mcp", Some("sess-1"), &lease.tools).is_some());
    }

    #[test]
    fn reloading_a_window_revokes_only_its_openings() {
        let state = McpState::default();
        let main = test_lease(&state);
        let mut other = crate::mcp_identity::fake_scope("sess-1");
        other.window = "other".into();
        let second = state.registry.lock().unwrap().issue(other).unwrap();
        state.close_window("main");
        assert!(!main.origin.active());
        assert!(second.origin.active());
    }

    #[cfg(windows)]
    #[test]
    fn windows_github_helper_works_in_cmd_and_git_bash() {
        use std::os::windows::process::CommandExt;
        let state = McpState::default();
        let lease = test_lease(&state);
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let lifetime = crate::pty::Lifetime::new(state.clone(), &lease.origin.instance).unwrap();
        let file = lifetime.dir.join("teste João.header");
        let secret = lease.github.unwrap();
        std::fs::write(&file, format!("Authorization: Bearer {secret}\n")).unwrap();
        let github = ExternalMcp::for_kind("github", crate::github::PUBLIC_BASE).unwrap();
        let config = github.server(port, Some(&crate::pty::hook_path(&file, true))).unwrap();
        let script = config["headersHelper"].as_str().unwrap();
        assert!(!script.contains(&secret));
        std::thread::spawn(move || serve(server, state, Arc::new(|_, _, _| unreachable!()), Arc::new(|_, _| None),
            Arc::new(|_| Some(json!({"fake":true})))));
        let mut cmd = crate::hidden_command("cmd.exe");
        cmd.args(["/D", "/S", "/C"]).raw_arg(format!("\"{script}\""));
        let bash = std::path::PathBuf::from(std::env::var_os("ProgramFiles").unwrap()).join("Git/bin/bash.exe");
        let mut commands = vec![("cmd", cmd)];
        if bash.is_file() {
            let mut sh = crate::hidden_command(bash);
            sh.args(["--noprofile", "--norc", "-c", script]);
            commands.push(("git-bash", sh));
        }
        let results: Vec<_> = commands.into_iter().map(|(shell, mut cmd)| {
            let out = cmd.env("http_proxy", "http://127.0.0.1:1").env("NO_PROXY", "").output().unwrap();
            (shell, out.status.code(), serde_json::from_slice::<Value>(&out.stdout).ok() == Some(json!({"fake":true})))
        }).collect();
        let _ = std::fs::remove_file(file);
        assert!(results.iter().all(|(_, code, ok)| *code == Some(0) && *ok), "{results:?}");
    }

    #[cfg(windows)]
    #[test]
    fn windows_hook_files_route_two_codex_instances() {
        let state = McpState::default();
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let backend = state.clone();
        std::thread::spawn(move || serve(server, backend, Arc::new(|_, _, _| unreachable!()), Arc::new(|_, _| None), Arc::new(|_| None)));
        let open = |tab| {
            let mut scope = crate::mcp_identity::fake_scope(tab);
            scope.agent = Agent::Codex;
            scope.github = None;
            let lease = state.registry.lock().unwrap().issue(scope).unwrap();
            let dir = crate::pty::Lifetime::new(state.clone(), &lease.origin.instance).unwrap();
            let path = dir.header(Purpose::Hooks, &lease.hooks).unwrap();
            let ep = crate::codex::Endpoint { port, header: Some(&path), session_id: tab, consult: false };
            let command = crate::codex::hook_command(&ep, true);
            assert!(!command.contains(&lease.hooks) && !command.contains(&lease.tools));
            (lease, dir, command)
        };
        let (a, _dir_a, command_a) = open("alpha");
        let (b, _dir_b, command_b) = open("beta");
        let cases: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let post = |event: &Value, command: &str| {
            let script = format!("'{}' | {command}", event);
            let out = crate::hidden_command("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &script]).output().unwrap();
            assert!(out.status.success());
        };
        let file = |lease: &Lease| crate::activity::events_file(&lease.origin.instance);
        post(&cases["instanceHooks"][0], &command_a);
        assert!(!file(&b).exists());
        state.revoke(&a.origin.instance);
        post(&cases["instanceHooks"][1], &command_a);
        post(&cases["instanceHooks"][1], &command_b);
        for (lease, i) in [(&a, 0), (&b, 1)] {
            let text = std::fs::read_to_string(file(lease)).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), cases["instanceHooks"][i]);
        }
    }

    #[test]
    fn mcp_routes_require_matching_scope() {
        let state = McpState::default();
        let a = test_lease(&state);
        for (path, tab, secret) in [
            ("/mcp", "different", &a.tools),
            ("/mcp", "sess-1", &a.hooks),
            ("/other", "sess-1", &a.tools),
            ("/hook/other", "sess-1", &a.hooks),
            ("/hook/sess-1?agent=codex", "sess-1", &a.hooks),
            ("/hook/sess-1", "different", &a.hooks),
        ] {
            assert!(state.authorize("POST", path, Some(tab), secret).is_none());
        }
        let helper = a.github.as_ref().unwrap();
        assert!(state.authorize("GET", GITHUB_PATH, None, &a.tools).is_none());
        assert!(state.authorize("GET", "/headers/github?base=https://other", None, helper).is_none());
        assert!(state.authorize("GET", GITHUB_PATH, None, helper).is_some());
        assert!(state.authorize("POST", "/hook/sess-1", None, &a.hooks).is_some());
        state.revoke(&a.origin.instance);
        assert!(state.authorize("GET", GITHUB_PATH, None, helper).is_none());
        assert!(state.authorize("POST", "/mcp", Some("sess-1"), &a.tools).is_none());
    }

    #[test]
    fn closed_instance_discards_pending_reply() {
        let state = McpState::default();
        let a = test_lease(&state);
        let result = dispatch(&state.pending, &a.origin, 1, Duration::from_secs(5), || {
            assert!(!state.claim(1, &a.origin.instance, "other"));
            assert!(state.claim(1, &a.origin.instance, "main"));
            assert!(!state.claim(1, &a.origin.instance, "main"));
            assert!(!state.respond(1, &a.origin.instance, "other", (true, "wrong".into())));
            state.revoke(&a.origin.instance);
            assert!(state.pending.lock().unwrap().is_empty(), "the wait must be released before dispatch can time out");
            assert!(!state.respond(1, &a.origin.instance, "main", (true, "late".into())));
            true
        });
        assert!(!result.0 && result.1.contains("encerrada"));
        assert!(state.pending.lock().unwrap().is_empty());
        assert!(!dispatch(&state.pending, &a.origin, 2, Duration::ZERO, || panic!("revoked")).0);
    }

    #[test]
    fn tools_cannot_record_another_tabs_hook() {
        let state = McpState::default();
        let lease = test_lease(&state);
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let tab = format!("p1-{port}");
        let config: Value = serde_json::from_str(&mcp_config(port, &lease.tools, "sess-1", &[], None)).unwrap();
        let tools = config["mcpServers"][SERVER_NAME]["headers"]["Authorization"].as_str().unwrap().strip_prefix("Bearer ").unwrap();
        std::thread::spawn(move || serve(server, state, Arc::new(|_, _, _| (true, String::new())), Arc::new(|_, _| None), Arc::new(|_| None)));
        assert_eq!(post(port, tools, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, 202);
        let file = crate::activity::events_file(&lease.origin.instance);
        let status = post_to(port, &format!("/hook/{tab}"), tools, r#"{"hook_event_name":"Stop"}"#).0;
        assert_eq!((status, file.exists()), (401, false));
    }

    #[test]
    fn mcp_stream_probes_require_valid_tools_and_method() {
        let state = McpState::default();
        let a = test_lease(&state);
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || serve(server, state, Arc::new(|_, _, _| unreachable!()), Arc::new(|_, _| None), Arc::new(|_| None)));
        let client = reqwest::blocking::Client::builder().no_proxy().build().unwrap();
        for method in [reqwest::Method::GET, reqwest::Method::DELETE] {
            let probe = |token: &str, tab: &str| client.request(method.clone(), format!("http://127.0.0.1:{port}/mcp"))
                .header(SESSION_HEADER, tab).bearer_auth(token).send().unwrap();
            assert_eq!(probe(&a.hooks, "sess-1").status(), 401);
            assert_eq!(probe(&a.tools, "other").status(), 401);
            let response = probe(&a.tools, "sess-1");
            assert_eq!(response.status(), 405);
            assert_eq!(response.headers()["allow"], "POST");
        }
    }

    #[test]
    fn servidor_http_de_verdade() {
        let state = McpState::default();
        let a = test_lease(&state);
        let mut codex = crate::mcp_identity::fake_scope("sess-1");
        codex.agent = Agent::Codex;
        codex.github = None;
        codex.window = "other".into();
        let b = state.registry.lock().unwrap().issue(codex).unwrap();
        let _first = crate::pty::Lifetime::new(state.clone(), &a.origin.instance).unwrap();
        let _second = crate::pty::Lifetime::new(state.clone(), &b.origin.instance).unwrap();
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let call: ToolCall = Arc::new(|origin, tool, args| (true, format!("{}:{tool}:{}", origin.scope.tab, args["title"])));
        let hook: HookCall = Arc::new(|_, ev| (ev["hook_event_name"] == "PermissionRequest").then(|| r#"{"ok":1}"#.to_string()));
        let backend = state.clone();
        std::thread::spawn(move || serve(server, backend, call, hook, Arc::new(|_| Some(json!({"fake":true})))));

        assert_eq!(post(port, "errado", "{}").0, 401);
        let (code, body) = post(port, &a.tools, r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"rename_session","arguments":{"title":"Novo"}}}"#);
        assert_eq!(code, 200);
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["result"]["content"][0]["text"], "sess-1:rename_session:\"Novo\"");
        assert_eq!(post(port, &a.tools, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).0, 202);
        let path = "/hook/sess-1";
        assert_eq!(post_to(port, path, &a.tools, "{}").0, 401);
        assert_eq!(post_to(port, path, &a.hooks, r#"{"hook_event_name":"Stop"}"#), (200, String::new()));
        assert_eq!(post_to(port, "/hook/..%2Fx", &a.hooks, "{}").0, 401);
        let ask = r#"{"hook_event_name":"PermissionRequest"}"#;
        assert_eq!(post_to(port, path, &a.hooks, ask), (200, r#"{"ok":1}"#.to_string()));
        assert_eq!(post_to(port, "/hook/sess-1?agent=codex", &b.hooks, ask), (200, String::new()));
        let lines = |lease: &Lease| crate::activity::read_new_lines(&crate::activity::events_file(&lease.origin.instance), &mut 0);
        assert_eq!(lines(&a), [r#"{"hook_event_name":"Stop"}"#, ask]);
        assert_eq!(lines(&b), [ask]);
        let client = reqwest::blocking::Client::builder().no_proxy().build().unwrap();
        let get = |token: &str| client.get(format!("http://127.0.0.1:{port}{GITHUB_PATH}")).bearer_auth(token).send().unwrap();
        assert_eq!(get(&a.tools).status(), 401);
        assert_eq!(get(a.github.as_ref().unwrap()).json::<Value>().unwrap(), json!({"fake":true}));
        state.revoke(&a.origin.instance);
        assert_eq!(get(a.github.as_ref().unwrap()).status(), 401);
        assert_eq!(post_to(port, path, &a.hooks, ask).0, 401);
        assert_eq!(lines(&a).len(), 2);
    }

    /// Teste manual com configuração efêmera, sem imprimir chaves.
    #[test]
    #[ignore]
    fn servidor_manual() {
        let port: u16 = std::env::var("CW_MCP_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47999);
        let server = Arc::new(tiny_http::Server::http(("127.0.0.1", port)).unwrap());
        let state = McpState::default();
        let lease = test_lease(&state);
        let temp = crate::pty::Lifetime::new(state.clone(), &lease.origin.instance).unwrap();
        let call: ToolCall = Arc::new(|_, _, _| (true, "ok".into()));
        std::thread::spawn(move || serve(server, state, call, Arc::new(|_, _| None), Arc::new(|_| None)));
        let file = temp.dir.join("mcp.json");
        std::fs::write(&file, mcp_config(port, &lease.tools, "sess-1", &[], None)).unwrap();
        println!("--mcp-config {}", file.display());
        std::thread::sleep(Duration::from_secs(60));
    }
}
