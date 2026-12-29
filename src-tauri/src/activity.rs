//! O que cada sessão do Claude Code está fazendo, a partir dos hooks e da
//! statusLine que o app injeta com `--settings`.
//!
//! Os hooks só anexam o JSON que recebem num arquivo por sessão (uma linha
//! por evento) e a statusLine grava o último JSON num outro arquivo. Toda a
//! interpretação fica aqui, em Rust, para não depender de `jq` nem de
//! scripts no shell do usuário.

use std::collections::BTreeSet;
use std::path::Path;

use serde::Serialize;
use serde_json::{Value, json};

/// Comando de hook que anexa o evento (JSON do stdin) ao arquivo da sessão.
/// Roda no `sh` (macOS/Linux) ou no Git Bash (Windows). Só é usado no
/// `SessionStart` (que não aceita hook HTTP) e quando o servidor local do app
/// não subiu.
const APPEND_EVENT: &str = r#"{ cat; echo; } >> "$CLAUDE_WORKSPACE_EVENTS""#;

/// Pasta dos arquivos de cada sessão (eventos, statusLine, settings).
pub fn session_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("claude-workspace")
}

pub fn instance_dir(instance: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!("maestro-{instance}"))
}

/// Arquivo onde os eventos dos hooks de uma instância são anexados.
pub fn events_file(id: &str) -> std::path::PathBuf {
    instance_dir(id).join("events.jsonl")
}

/// Id de sessão aceito pelo servidor local (vira nome de arquivo).
pub fn valid_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Anexa um evento recebido por hook HTTP ao arquivo da sessão, numa linha só.
pub fn append_event(id: &str, body: &str) -> Result<(), String> {
    use std::io::Write;
    if !valid_session_id(id) {
        return Err("sessão inválida".into());
    }
    let ev: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    // A late HTTP request must never recreate a closed instance directory.
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(events_file(id)).map_err(|e| e.to_string())?;
    f.write_all(format!("{ev}\n").as_bytes()).map_err(|e| e.to_string())
}

/// Servidor local do app que recebe os hooks por HTTP.
pub struct HookEndpoint {
    pub port: u16,
    pub token: String,
    pub session_id: String,
}

/// Estado de uma sessão. Os nomes vão como texto para o frontend.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Aberta, sem pedido em andamento.
    Idle,
    Working,
    /// Pediu aprovação ou fez uma pergunta.
    Input,
    /// Terminou de responder.
    Finished,
    /// A rodada terminou com erro da API (limite de uso, autenticação...).
    Error,
    /// O Claude saiu; o terminal continua aberto.
    Exited,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Activity {
    pub status: Status,
    /// Resumo de uma linha do último pedido.
    pub summary: Option<String>,
    /// Ferramenta em uso ou pedindo aprovação.
    pub tool: Option<String>,
    pub subagents: usize,
    /// Texto do erro quando `status` é `Error`.
    pub error: Option<String>,
    /// Id da conversa no Claude Code (`claude --resume <id>`). Muda no /clear.
    #[serde(rename = "claudeSession")]
    pub claude_session: Option<String>,
    /// Arquivo .jsonl da conversa; só existe depois do primeiro pedido.
    pub transcript: Option<String>,
    /// Modo de permissão em uso (default, plan, acceptEdits...).
    #[serde(rename = "permissionMode")]
    pub permission_mode: Option<String>,
    /// Última resposta do agente (hook `Stop`), para outra aba ler sem o histórico.
    #[serde(rename = "lastMessage")]
    pub last_message: Option<String>,
    #[serde(skip)]
    agents: BTreeSet<String>,
    #[serde(rename = "turnId")]
    turn: Option<String>,
    #[serde(skip)]
    accepting_answer: bool,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            status: Status::Idle,
            summary: None,
            tool: None,
            subagents: 0,
            error: None,
            claude_session: None,
            transcript: None,
            permission_mode: None,
            last_message: None,
            agents: BTreeSet::new(),
            turn: None,
            accepting_answer: false,
        }
    }
}

/// Configuração passada ao `claude --settings`: hooks que registram os
/// eventos e uma statusLine que guarda modelo, esforço, contexto e limites.
///
/// Com `http`, os hooks mandam o evento por HTTP ao servidor local do app
/// (127.0.0.1 + token). Assim o estado não depende de shell nenhum: no
/// Windows, sem isso, cada evento abria um Git Bash (lento, e quebra se o
/// Claude Code cair no PowerShell por não achar o Git Bash). Só o
/// `SessionStart`, que não aceita HTTP, continua como comando.
///
/// `user_status_line` é a statusLine que o usuário já usa (das configurações
/// dele); ela continua aparecendo no terminal, recebendo o mesmo JSON.
pub fn hooks_settings(user_status_line: Option<&Value>, http: Option<&HookEndpoint>, auto_mode: Option<&Value>, consult: bool) -> String {
    let command = |extra: Value| {
        let mut h = json!({ "type": "command", "command": APPEND_EVENT });
        if let (Some(h), Some(extra)) = (h.as_object_mut(), extra.as_object()) {
            h.extend(extra.clone());
        }
        json!([{ "hooks": [h] }])
    };
    let hook = |extra: Value| match http {
        Some(ep) => json!([{ "hooks": [{
            "type": "http",
            "url": format!("http://127.0.0.1:{}/hook/{}", ep.port, ep.session_id),
            "headers": { "Authorization": format!("Bearer {}", ep.token) },
            "timeout": extra.get("timeout").cloned().unwrap_or(json!(5)),
        }] }]),
        None => command(extra),
    };
    let sync = || hook(json!({}));
    let mut status_line = json!({ "type": "command", "command": status_line_command(user_status_line) });
    if let Some(user) = user_status_line {
        for key in ["padding", "refreshInterval"] {
            if let Some(v) = user.get(key) {
                status_line[key] = v.clone();
            }
        }
    }
    let mut settings = json!({
        "hooks": {
            "SessionStart": command(json!({})),
            "UserPromptSubmit": sync(),
            "PreToolUse": sync(),
            // Depois da aprovação: volta de "precisa de você" para "trabalhando".
            // Em segundo plano para não atrasar cada ferramenta.
            "PostToolUse": hook(json!({ "async": true })),
            // Fica esperando o chat responder (o terminal continua podendo responder).
            "PermissionRequest": hook(json!({ "timeout": crate::permission::HOOK_TIMEOUT_SECS })),
            "Notification": sync(),
            "Interrupt": sync(),
            "Stop": sync(),
            "StopFailure": sync(),
            "SubagentStart": sync(),
            "SubagentStop": sync(),
            "SessionEnd": sync(),
        },
        "statusLine": status_line,
    });
    if let Some(a) = auto_mode.and_then(auto_mode_setting) {
        settings["autoMode"] = a;
    }
    // Só estas ferramentas: a consulta já pede a confirmação da pessoa no Maestro.
    if consult {
        settings["permissions"] = json!({ "allow": crate::agent_consult::TOOLS.map(crate::agent_consult::full_name) });
    }
    settings.to_string()
}

/// `autoMode` da concessão do PDD (ver `src/lib/grant.ts`), para o
/// classificador do auto mode, que lê o `--settings`. Só listas de texto das
/// chaves conhecidas; cada uma soma às regras padrão (`$defaults`), nunca as troca.
pub fn auto_mode_setting(v: &Value) -> Option<Value> {
    let mut out = serde_json::Map::new();
    for key in ["environment", "allow", "soft_deny", "hard_deny"] {
        let items: Vec<&str> = v.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).filter(|s| !s.trim().is_empty() && *s != "$defaults").collect();
        if !items.is_empty() {
            let mut list = vec![json!("$defaults")];
            list.extend(items.into_iter().map(|s| json!(s)));
            out.insert(key.into(), Value::Array(list));
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

/// Grava o JSON da statusLine (troca atômica, para o app nunca ler pela
/// metade) e, se o usuário tem uma statusLine própria, roda ela com o mesmo
/// JSON para o terminal continuar mostrando o que ele já via.
pub fn status_line_command(user: Option<&Value>) -> String {
    let save = r#"f="$CLAUDE_WORKSPACE_STATUSLINE"; cat > "$f.tmp" && mv -f "$f.tmp" "$f""#;
    match user.and_then(|u| u.get("command")).and_then(Value::as_str) {
        Some(cmd) if !cmd.trim().is_empty() => format!("{save}; ( {cmd}\n) < \"$f\""),
        _ => save.to_string(),
    }
}

/// statusLine que vale para o usuário fora do app, na ordem de precedência
/// do Claude Code: `.claude/settings.local.json` e `.claude/settings.json`
/// do projeto, depois `~/.claude/settings.json`.
pub fn user_status_line(cwd: &Path, home: Option<&Path>) -> Option<Value> {
    let mut files = vec![cwd.join(".claude/settings.local.json"), cwd.join(".claude/settings.json")];
    if let Some(home) = home {
        files.push(home.join(".claude/settings.json"));
    }
    files.into_iter().find_map(|f| {
        let text = std::fs::read_to_string(f).ok()?;
        let v: Value = serde_json::from_str(&text).ok()?;
        let sl = v.get("statusLine")?;
        (sl.get("type").and_then(Value::as_str) == Some("command")).then(|| sl.clone())
    })
}

/// Atualiza o estado com um evento de hook. Devolve `true` se algo mudou.
pub fn apply_event(a: &mut Activity, ev: &Value) -> bool {
    let before = a.clone();
    let s = |k: &str| ev.get(k).and_then(Value::as_str);
    let event = s("hook_event_name").unwrap_or("");
    let turn = s("prompt_id").or_else(|| s("turn_id")).filter(|id| !id.is_empty());
    if matches!(event, "Stop" | "StopFailure" | "Interrupt") &&
        (a.turn.as_deref().is_some_and(|current| match turn {
            Some(id) => id != current,
            None => event == "Stop",
        })
        || s("session_id").is_some_and(|id| a.claude_session.as_deref().is_some_and(|current| current != id))) {
        return false;
    }
    // Todo hook traz a conversa atual: guardamos para retomar ao reabrir o app.
    // Subagentes mandam o id da conversa principal, então não atrapalham.
    if let Some(id) = s("session_id").filter(|id| is_session_id(id) && a.claude_session.as_deref() != Some(*id)) {
        a.claude_session = Some(id.to_string());
        a.turn = None;
        a.accepting_answer = false;
        a.transcript = None;
        a.last_message = None;
    }
    if let Some(t) = s("transcript_path").filter(|t| !t.is_empty()) {
        a.transcript = Some(t.to_string());
    }
    if let Some(m) = s("permission_mode").filter(|m| !m.is_empty()) {
        a.permission_mode = Some(m.to_string());
    }
    match s("hook_event_name").unwrap_or("") {
        "SessionStart" => {
            if matches!(s("source"), Some("clear" | "resume" | "fork")) {
                a.agents.clear();
            }
            if s("source") == Some("clear") {
                a.summary = None;
            }
            a.status = Status::Idle;
            a.tool = None;
            a.error = None;
        }
        "UserPromptSubmit" => {
            a.turn = turn.map(String::from);
            a.accepting_answer = true;
            a.last_message = None;
            a.status = Status::Working;
            a.tool = None;
            a.error = None;
            a.summary = s("prompt").and_then(|prompt| summarize(&crate::agent_requests::uncoded(prompt)));
        }
        "PreToolUse" => {
            a.status = Status::Working;
            a.tool = s("tool_name").map(String::from);
        }
        "PostToolUse" | "PostToolUseFailure" => {
            // Chega em segundo plano: só desfaz o "precisa de você".
            if a.status == Status::Input {
                a.status = Status::Working;
            }
        }
        "PermissionRequest" => {
            a.status = Status::Input;
            a.tool = s("tool_name").map(String::from);
        }
        "Notification" => {
            let asks = matches!(
                s("notification_type"),
                Some("permission_prompt" | "elicitation_dialog" | "elicitation_url_dialog" | "agent_needs_input")
            );
            if asks && a.status != Status::Exited {
                a.status = Status::Input;
            }
        }
        // Uma interrupção encerra a rodada sem liberar o feedback de "finished".
        "Interrupt" => {
            a.status = Status::Idle;
            a.tool = None;
            a.error = None;
            a.agents.clear();
        }
        "Stop" => {
            a.status = Status::Finished;
            a.tool = None;
            if a.accepting_answer && a.turn.is_some() && a.turn.as_deref() == turn
                && let Some(m) = s("last_assistant_message").map(str::trim).filter(|m| !m.is_empty()) {
                a.last_message = Some(m.chars().take(LAST_MESSAGE_CHARS).collect());
            }
        }
        "StopFailure" => {
            a.status = Status::Error;
            a.tool = None;
            a.error = Some(error_label(s("error").unwrap_or("unknown"), s("last_assistant_message")));
        }
        "SubagentStart" => {
            if let Some(id) = s("agent_id") {
                a.agents.insert(id.to_string());
            }
        }
        "SubagentStop" => {
            // Também dispara para agentes internos (sugestões, /btw) que não
            // tiveram SubagentStart: só conta os que foram abertos.
            if let Some(id) = s("agent_id") {
                a.agents.remove(id);
            }
        }
        "SessionEnd" => {
            a.status = Status::Exited;
            a.tool = None;
            a.agents.clear();
        }
        _ => {}
    }
    if matches!(event, "SessionStart" | "SessionEnd" | "Interrupt" | "Stop" | "StopFailure") {
        a.accepting_answer = false;
    }
    a.subagents = a.agents.len();
    *a != before
}

/// Tamanho máximo da última resposta guardada.
const LAST_MESSAGE_CHARS: usize = 6000;

/// Id de conversa seguro para ir na linha de comando (o Claude usa UUID).
pub fn is_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Primeira linha útil do pedido, até 100 caracteres. Texto colado vira
/// "[texto colado]".
pub fn summarize(prompt: &str) -> Option<String> {
    let mut out = String::new();
    let mut pasted = false;
    for line in prompt.lines() {
        let t = line.trim();
        if t.starts_with("<pasted_content") {
            pasted = true;
            if out.is_empty() {
                out.push_str("[texto colado]");
            }
            continue;
        }
        if t.starts_with("</pasted_content") {
            pasted = false;
            continue;
        }
        if pasted || t.is_empty() {
            continue;
        }
        if out == "[texto colado]" {
            out.push(' ');
        } else if !out.is_empty() {
            break;
        }
        out.push_str(&t.split_whitespace().collect::<Vec<_>>().join(" "));
        break;
    }
    if out.is_empty() {
        return None;
    }
    const MAX: usize = 100;
    if out.chars().count() > MAX {
        out = out.chars().take(MAX - 1).collect::<String>().trim_end().to_string() + "…";
    }
    Some(out)
}

fn error_label(kind: &str, message: Option<&str>) -> String {
    let label = match kind {
        "rate_limit" => "Limite de uso atingido",
        "authentication_failed" | "oauth_org_not_allowed" => "Falha de login",
        "billing_error" | "account_on_hold" => "Problema na conta",
        "server_error" => "API sobrecarregada ou fora do ar",
        "max_output_tokens" => "Resposta passou do tamanho máximo",
        "model_not_found" => "Modelo não encontrado",
        _ => return message.unwrap_or("Erro na API").to_string(),
    };
    label.to_string()
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub used_percentage: f64,
    /// Segundos Unix.
    pub resets_at: Option<i64>,
}

/// O que a statusLine informa sobre a sessão e os limites do plano.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub model: Option<String>,
    /// Id do modelo (ex.: claude-opus-5-5), para retomar com o mesmo `--model`.
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub context_percent: Option<f64>,
    /// Tokens na janela de contexto agora (entrada, com cache) e o tamanho dela.
    pub context_tokens: Option<u64>,
    pub context_size: Option<u64>,
    /// Custo estimado da sessão (preço de API), tempo aberta e tempo de API.
    pub cost_usd: Option<f64>,
    pub duration_ms: Option<u64>,
    pub api_duration_ms: Option<u64>,
    pub lines_added: Option<u64>,
    pub lines_removed: Option<u64>,
    pub five_hour: Option<Limit>,
    pub seven_day: Option<Limit>,
}

fn num(v: &Value, path: &str) -> Option<u64> {
    let n = v.pointer(path)?;
    n.as_u64().or_else(|| n.as_f64().filter(|f| *f >= 0.0).map(|f| f.round() as u64))
}

pub fn parse_status_line(v: &Value) -> Usage {
    let limit = |k: &str| {
        let l = v.get("rate_limits")?.get(k)?;
        Some(Limit {
            used_percentage: l.get("used_percentage")?.as_f64()?,
            resets_at: l.get("resets_at").and_then(Value::as_i64),
        })
    };
    Usage {
        model: v.pointer("/model/display_name").and_then(Value::as_str).map(String::from),
        model_id: v.pointer("/model/id").and_then(Value::as_str).map(String::from),
        effort: v.pointer("/effort/level").and_then(Value::as_str).map(String::from),
        context_percent: v.pointer("/context_window/used_percentage").and_then(Value::as_f64),
        // 0 antes da primeira resposta da API: fica vazio.
        context_tokens: num(v, "/context_window/total_input_tokens").filter(|&n| n > 0),
        context_size: num(v, "/context_window/context_window_size").filter(|&n| n > 0),
        cost_usd: v.pointer("/cost/total_cost_usd").and_then(Value::as_f64),
        duration_ms: num(v, "/cost/total_duration_ms"),
        api_duration_ms: num(v, "/cost/total_api_duration_ms"),
        lines_added: num(v, "/cost/total_lines_added"),
        lines_removed: num(v, "/cost/total_lines_removed"),
        five_hour: limit("five_hour"),
        seven_day: limit("seven_day"),
    }
}

/// Lê as linhas completas novas de um arquivo que só cresce. `offset` avança
/// até o fim da última linha completa; uma linha pela metade fica para depois.
pub fn read_new_lines(path: &Path, offset: &mut u64) -> Vec<String> {
    read_lines(path, offset, || {})
}

pub fn read_lines(path: &Path, offset: &mut u64, reset: impl FnOnce()) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len < *offset {
        *offset = 0; // arquivo recriado
        reset();
    }
    if len == *offset || f.seek(SeekFrom::Start(*offset)).is_err() {
        return vec![];
    }
    let mut buf = Vec::new();
    if f.read_to_end(&mut buf).is_err() {
        return vec![];
    }
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return vec![] };
    *offset += end as u64 + 1;
    String::from_utf8_lossy(&buf[..end]).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compatibility_interrupt_and_resume() {
        let cases: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let mut a = Activity::default();
        apply_event(&mut a, &cases["approval"]);
        assert_eq!(a.status, Status::Input);
        apply_event(&mut a, &cases["interrupt"]);
        assert_eq!(a.status, Status::Idle);
        assert!(a.tool.is_none());
        apply_event(&mut a, &json!({"hook_event_name": "PostToolUse", "tool_name": "Bash"}));
        assert_eq!(a.status, Status::Idle);

        apply_event(&mut a, &json!({"hook_event_name":"SubagentStart","agent_id":"previous"}));
        apply_event(&mut a, &cases["resume"]);
        assert_eq!(a.status, Status::Idle);
        assert_eq!(a.subagents, 0);
        assert_eq!(a.claude_session.as_deref(), Some("sample-02"));
        assert_eq!(a.transcript.as_deref(), Some("work/sample-02.jsonl"));
        assert_eq!(a.permission_mode.as_deref(), Some("plan"));
    }

    #[test]
    fn fluxo_com_aprovacao() {
        let mut a = Activity::default();
        assert!(apply_event(&mut a, &json!({"hook_event_name":"UserPromptSubmit","prompt":"Corrige o login\nmais detalhes"})));
        assert_eq!(a.status, Status::Working);
        assert_eq!(a.summary.as_deref(), Some("Corrige o login"));
        apply_event(&mut a, &json!({"hook_event_name":"PreToolUse","tool_name":"Bash"}));
        apply_event(&mut a, &json!({"hook_event_name":"PermissionRequest","tool_name":"Bash"}));
        assert_eq!(a.status, Status::Input);
        assert_eq!(a.tool.as_deref(), Some("Bash"));
        apply_event(&mut a, &json!({"hook_event_name":"PostToolUse","tool_name":"Bash"}));
        assert_eq!(a.status, Status::Working);
        apply_event(&mut a, &json!({"hook_event_name":"Stop"}));
        assert_eq!(a.status, Status::Finished);
        assert_eq!(a.tool, None);
        // PostToolUse atrasado (assíncrono) não reabre a sessão.
        assert!(!apply_event(&mut a, &json!({"hook_event_name":"PostToolUse"})));
        assert_eq!(a.status, Status::Finished);
        assert_eq!(a.summary.as_deref(), Some("Corrige o login"));
    }

    #[test]
    fn unverified_answer_is_not_attached_to_current_prompt() {
        let mut a = Activity::default();
        for _ in 0..2 {
            apply_event(&mut a, &json!({"hook_event_name":"UserPromptSubmit","prompt":"same"}));
        }
        apply_event(&mut a, &json!({"hook_event_name":"Stop","last_assistant_message":"old"}));
        assert!(a.last_message.is_none());
        apply_event(&mut a, &json!({"hook_event_name":"UserPromptSubmit","turn_id":"new"}));
        apply_event(&mut a, &json!({"hook_event_name":"Stop","last_assistant_message":"late"}));
        assert_eq!(a.status, Status::Working);
    }

    #[test]
    fn previous_answer_cannot_follow_a_new_turn() {
        let mut a = Activity::default();
        let data: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let turns = data["twoTurns"].as_array().unwrap();
        for ev in turns { apply_event(&mut a, ev); }
        assert_eq!(a.last_message, None);
        apply_event(&mut a, &turns[1]);
        assert_eq!(a.status, Status::Working);
        apply_event(&mut a, &json!({"hook_event_name":"Stop","prompt_id":"b","last_assistant_message":"B"}));
        assert_eq!(a.last_message.as_deref(), Some("B"));
    }

    #[test]
    fn eventos_do_codex() {
        // Formato do codex-cli 0.179.0 (ids e caminhos fictícios).
        let mut a = Activity::default();
        let base = |name: &str| json!({"session_id":"01a29725-b9c3-7870-aa43-b7bc44e46438","transcript_path":"/x/.codex/sessions/2026/12/21/rollout-01a29725.jsonl","cwd":"/w","hook_event_name":name,"model":"gpt-5.5","permission_mode":"default"});
        let mut start = base("SessionStart");
        start["source"] = json!("startup");
        apply_event(&mut a, &start);
        assert_eq!(a.status, Status::Idle);
        assert_eq!(a.claude_session.as_deref(), Some("01a29725-b9c3-7870-aa43-b7bc44e46438"));
        let mut prompt = base("UserPromptSubmit");
        prompt["prompt"] = json!("Revise o plano");
        prompt["turn_id"] = json!("t1");
        apply_event(&mut a, &prompt);
        assert_eq!(a.status, Status::Working);
        assert_eq!(a.summary.as_deref(), Some("Revise o plano"));
        let mut ask = base("PermissionRequest");
        ask["tool_name"] = json!("Bash");
        apply_event(&mut a, &ask);
        assert_eq!(a.status, Status::Input);
        let mut stop = base("Stop");
        stop["last_assistant_message"] = json!("  Plano revisado: 2 ajustes.  ");
        stop["turn_id"] = json!("t1");
        stop["stop_hook_active"] = json!(false);
        apply_event(&mut a, &stop);
        assert_eq!(a.status, Status::Finished);
        assert_eq!(a.last_message.as_deref(), Some("Plano revisado: 2 ajustes."));
    }

    #[test]
    fn eventos_reais_do_claude_code_sem_login() {
        // Capturados do Claude Code 2.1.337 com estes hooks (caminhos e ids removidos).
        let lines = [
            r#"{"hook_event_name": "SessionStart", "source": "startup"}"#,
            r#"{"permission_mode": "default", "hook_event_name": "UserPromptSubmit", "prompt": "diga oi"}"#,
            r#"{"effort": {"level": "medium"}, "hook_event_name": "StopFailure", "error": "authentication_failed", "last_assistant_message": "Not logged in · Please run /login"}"#,
        ];
        let mut a = Activity::default();
        for l in lines {
            apply_event(&mut a, &serde_json::from_str(l).unwrap());
        }
        assert_eq!(a.status, Status::Error);
        assert_eq!(a.summary.as_deref(), Some("diga oi"));
        assert_eq!(a.error.as_deref(), Some("Falha de login"));
        apply_event(&mut a, &serde_json::from_str(r#"{"hook_event_name": "SessionEnd", "reason": "other"}"#).unwrap());
        assert_eq!(a.status, Status::Exited);
    }

    #[test]
    fn notificacao_so_conta_quando_pede_algo() {
        let mut a = Activity { status: Status::Finished, ..Default::default() };
        assert!(!apply_event(&mut a, &json!({"hook_event_name":"Notification","notification_type":"idle_prompt"})));
        assert!(apply_event(&mut a, &json!({"hook_event_name":"Notification","notification_type":"permission_prompt"})));
        assert_eq!(a.status, Status::Input);
    }

    #[test]
    fn erro_de_limite_e_subagentes() {
        let mut a = Activity::default();
        apply_event(&mut a, &json!({"hook_event_name":"SubagentStart","agent_id":"a1","agent_type":"Explore"}));
        apply_event(&mut a, &json!({"hook_event_name":"SubagentStart","agent_id":"a2","agent_type":"Plan"}));
        assert_eq!(a.subagents, 2);
        // Agente interno sem SubagentStart não desconta.
        apply_event(&mut a, &json!({"hook_event_name":"SubagentStop","agent_id":"interno","agent_type":""}));
        apply_event(&mut a, &json!({"hook_event_name":"SubagentStop","agent_id":"a1"}));
        assert_eq!(a.subagents, 1);
        apply_event(&mut a, &json!({"hook_event_name":"StopFailure","error":"rate_limit"}));
        assert_eq!(a.status, Status::Error);
        assert_eq!(a.error.as_deref(), Some("Limite de uso atingido"));
        apply_event(&mut a, &json!({"hook_event_name":"StopFailure","error":"unknown","last_assistant_message":"API Error: x"}));
        assert_eq!(a.error.as_deref(), Some("API Error: x"));
        apply_event(&mut a, &json!({"hook_event_name":"UserPromptSubmit","prompt":"de novo"}));
        assert_eq!(a.error, None);
        apply_event(&mut a, &json!({"hook_event_name":"SessionEnd"}));
        assert_eq!((a.status, a.subagents), (Status::Exited, 0));
    }

    #[test]
    fn clear_limpa_o_resumo() {
        let mut a = Activity { summary: Some("x".into()), status: Status::Finished, ..Default::default() };
        apply_event(&mut a, &json!({"hook_event_name":"SessionStart","source":"resume"}));
        assert_eq!((a.status, a.summary.as_deref()), (Status::Idle, Some("x")));
        apply_event(&mut a, &json!({"hook_event_name":"SessionStart","source":"clear"}));
        assert_eq!(a.summary, None);
    }

    #[test]
    fn guarda_a_conversa_para_retomar() {
        let mut a = Activity::default();
        assert!(apply_event(&mut a, &json!({"hook_event_name":"SessionStart","source":"startup","session_id":"0b6c-11","transcript_path":"C:\\Users\\j\\.claude\\projects\\x\\0b6c-11.jsonl","permission_mode":"plan"})));
        assert_eq!(a.claude_session.as_deref(), Some("0b6c-11"));
        assert!(a.transcript.as_deref().unwrap().ends_with("0b6c-11.jsonl"));
        assert_eq!(a.permission_mode.as_deref(), Some("plan"));
        // /clear abre outra conversa: o arquivo antigo não vale mais.
        apply_event(&mut a, &json!({"hook_event_name":"SessionStart","source":"clear","session_id":"99"}));
        assert_eq!((a.claude_session.as_deref(), a.transcript.as_deref()), (Some("99"), None));
        // Id estranho não entra na linha de comando.
        apply_event(&mut a, &json!({"hook_event_name":"Stop","session_id":"x; rm -rf /"}));
        assert_eq!(a.claude_session.as_deref(), Some("99"));
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["claudeSession"], "99");
        assert_eq!(v["permissionMode"], "plan");
    }

    #[test]
    fn resumo_de_uma_linha() {
        assert_eq!(summarize("\n\n  Ajusta   o   CSS  \nresto").as_deref(), Some("Ajusta o CSS"));
        assert_eq!(summarize("   \n"), None);
        let colado = "<pasted_content id=\"1\">\nlog enorme\n</pasted_content id=\"1\">\npor que falhou?";
        assert_eq!(summarize(colado).as_deref(), Some("[texto colado] por que falhou?"));
        let longo = "ação ".repeat(40);
        let s = summarize(&longo).unwrap();
        assert_eq!(s.chars().count(), 100);
        assert!(s.ends_with('…'));
    }

    #[test]
    fn le_statusline() {
        let v = json!({
            "model": {"id": "claude-opus-5-5", "display_name": "Opus"},
            "effort": {"level": "high"},
            "context_window": {"used_percentage": 42.5},
            "rate_limits": {"five_hour": {"used_percentage": 23.5, "resets_at": 1738425600}, "seven_day": {"used_percentage": 41}}
        });
        let u = parse_status_line(&v);
        assert_eq!(u.model.as_deref(), Some("Opus"));
        assert_eq!(u.model_id.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(u.effort.as_deref(), Some("high"));
        assert_eq!(u.context_percent, Some(42.5));
        assert_eq!(u.five_hour, Some(Limit { used_percentage: 23.5, resets_at: Some(1738425600) }));
        assert_eq!(u.seven_day, Some(Limit { used_percentage: 41.0, resets_at: None }));
        let v = json!({
            "context_window": {"used_percentage": 43, "total_input_tokens": 86000, "context_window_size": 200000},
            "cost": {"total_cost_usd": 1.84, "total_duration_ms": 4320000, "total_api_duration_ms": 2280000.0, "total_lines_added": 128, "total_lines_removed": 37}
        });
        let u = parse_status_line(&v);
        assert_eq!((u.context_tokens, u.context_size), (Some(86000), Some(200000)));
        assert_eq!(u.cost_usd, Some(1.84));
        assert_eq!((u.duration_ms, u.api_duration_ms), (Some(4320000), Some(2280000)));
        assert_eq!((u.lines_added, u.lines_removed), (Some(128), Some(37)));
        // Antes da primeira resposta os tokens vêm 0.
        assert_eq!(parse_status_line(&json!({"context_window": {"total_input_tokens": 0}})).context_tokens, None);
        // Campos ausentes (API key, início da sessão) ficam vazios.
        assert_eq!(parse_status_line(&json!({"context_window": {"used_percentage": null}})), Usage::default());
    }

    #[test]
    fn settings_tem_hooks_e_statusline() {
        let v: Value = serde_json::from_str(&hooks_settings(None, None, None, false)).unwrap();
        for e in ["UserPromptSubmit", "PermissionRequest", "Interrupt", "Stop", "StopFailure", "SubagentStart", "SubagentStop", "SessionEnd"] {
            assert_eq!(v["hooks"][e][0]["hooks"][0]["command"], APPEND_EVENT, "{e}");
        }
        assert_eq!(v["hooks"]["PostToolUse"][0]["hooks"][0]["async"], true);
        assert_eq!(v["statusLine"]["type"], "command");
        assert!(!v["statusLine"]["command"].as_str().unwrap().contains("( "));

        let user = json!({"type": "command", "command": "bash ~/.claude/sl.sh", "padding": 1});
        let v: Value = serde_json::from_str(&hooks_settings(Some(&user), None, None, false)).unwrap();
        assert_eq!(v["statusLine"]["padding"], 1);
        assert!(v["statusLine"]["command"].as_str().unwrap().ends_with("( bash ~/.claude/sl.sh\n) < \"$f\""));
    }

    #[test]
    fn hooks_por_http_sem_shell() {
        let ep = HookEndpoint { port: 4321, token: "tok".into(), session_id: "abc-1".into() };
        let v: Value = serde_json::from_str(&hooks_settings(None, Some(&ep), None, false)).unwrap();
        for e in ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Notification", "Interrupt", "Stop", "StopFailure", "SubagentStart", "SubagentStop", "SessionEnd"] {
            let h = &v["hooks"][e][0]["hooks"][0];
            assert_eq!(h["type"], "http", "{e}");
            assert_eq!(h["url"], "http://127.0.0.1:4321/hook/abc-1", "{e}");
            assert_eq!(h["headers"]["Authorization"], "Bearer tok", "{e}");
        }
        // Só o pedido de permissão espera a resposta do chat (até 1 hora).
        assert_eq!(v["hooks"]["PermissionRequest"][0]["hooks"][0]["timeout"], 3600);
        assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["timeout"], 5);
        // SessionStart só aceita comando.
        assert_eq!(v["hooks"]["SessionStart"][0]["hooks"][0]["command"], APPEND_EVENT);
        assert!(v.get("autoMode").is_none());
    }

    #[test]
    fn concessao_vai_no_auto_mode() {
        let grant = json!({ "allow": ["pedido da coordenadora", "", 3, "$defaults"], "hard_deny": ["credencial de config"], "environment": [], "outra": ["x"] });
        let v: Value = serde_json::from_str(&hooks_settings(None, None, Some(&grant), false)).unwrap();
        // Sempre soma às regras padrão; listas vazias e chaves desconhecidas ficam de fora.
        assert_eq!(v["autoMode"], json!({ "allow": ["$defaults", "pedido da coordenadora"], "hard_deny": ["$defaults", "credencial de config"] }));
        assert_eq!(auto_mode_setting(&json!({ "allow": [] })), None);
        assert_eq!(auto_mode_setting(&json!("texto")), None);
    }

    #[test]
    fn only_the_consultation_is_allowed_beforehand() {
        let settings = |consult| serde_json::from_str::<Value>(&hooks_settings(None, None, None, consult)).unwrap();
        assert_eq!(settings(true)["permissions"], json!({ "allow": ["mcp__claude-workspace__ask_agent", "mcp__claude-workspace__get_agent_request", "mcp__claude-workspace__reply_agent"] }));
        assert!(settings(false).get("permissions").is_none());
    }

    #[test]
    fn evento_http_vira_uma_linha_no_arquivo() {
        let id = format!("teste-http-{}", std::process::id());
        let _temp = crate::pty::Lifetime::new(crate::mcp::McpState::default(), &id).unwrap();
        let f = events_file(&id);
        let _ = std::fs::remove_file(&f);
        append_event(&id, "{\n \"hook_event_name\": \"Stop\"\n}").unwrap();
        append_event(&id, r#"{"hook_event_name":"UserPromptSubmit","prompt":"oi"}"#).unwrap();
        let mut offset = 0;
        let lines = read_new_lines(&f, &mut offset);
        assert_eq!(lines, [r#"{"hook_event_name":"Stop"}"#, r#"{"hook_event_name":"UserPromptSubmit","prompt":"oi"}"#]);
        assert!(append_event(&id, "não é json").is_err());
        assert!(append_event("../fora", "{}").is_err());
        assert!(append_event("", "{}").is_err());
        let _ = std::fs::remove_file(&f);
    }

    #[test]
    fn acha_statusline_do_usuario_pela_precedencia() {
        let base = std::env::temp_dir().join(format!("cw-sl-{}", std::process::id()));
        let (proj, home) = (base.join("proj"), base.join("home"));
        std::fs::create_dir_all(proj.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        assert_eq!(user_status_line(&proj, Some(&home)), None);
        std::fs::write(home.join(".claude/settings.json"), r#"{"statusLine":{"type":"command","command":"home"}}"#).unwrap();
        assert_eq!(user_status_line(&proj, Some(&home)).unwrap()["command"], "home");
        std::fs::write(proj.join(".claude/settings.json"), r#"{"statusLine":{"type":"command","command":"proj"}}"#).unwrap();
        assert_eq!(user_status_line(&proj, Some(&home)).unwrap()["command"], "proj");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    #[cfg(unix)]
    fn hooks_e_statusline_de_verdade_no_shell() {
        let dir = std::env::temp_dir().join(format!("cw-hooks-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let events = dir.join("e.jsonl");
        let sl = dir.join("sl.json");
        let run = |cmd: &str, input: &str| {
            use std::io::Write;
            let mut child = std::process::Command::new("sh")
                .args(["-c", cmd])
                .env("CLAUDE_WORKSPACE_EVENTS", &events)
                .env("CLAUDE_WORKSPACE_STATUSLINE", &sl)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap()
        };
        // Dois eventos, o primeiro sem quebra de linha no fim.
        run(APPEND_EVENT, r#"{"hook_event_name":"UserPromptSubmit","prompt":"oi"}"#);
        let mut offset = 0;
        assert_eq!(read_new_lines(&events, &mut offset).len(), 1);
        run(APPEND_EVENT, "{\"hook_event_name\":\"Stop\"}\n");
        let lines = read_new_lines(&events, &mut offset);
        assert_eq!(lines, [r#"{"hook_event_name":"Stop"}"#]);
        assert!(read_new_lines(&events, &mut offset).is_empty());

        // statusLine guarda o JSON e encadeia a do usuário.
        let user = json!({"type": "command", "command": "printf 'minha:'; cat"});
        let out = run(&status_line_command(Some(&user)), r#"{"model":{"display_name":"Opus"}}"#);
        assert_eq!(out, r#"minha:{"model":{"display_name":"Opus"}}"#);
        assert_eq!(std::fs::read_to_string(&sl).unwrap(), r#"{"model":{"display_name":"Opus"}}"#);
        assert_eq!(run(&status_line_command(None), "{}"), "");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn linha_pela_metade_fica_para_depois() {
        let f = std::env::temp_dir().join(format!("cw-lines-{}.jsonl", std::process::id()));
        std::fs::write(&f, "{\"a\":1}\n{\"b\"").unwrap();
        let mut off = 0;
        assert_eq!(read_new_lines(&f, &mut off), ["{\"a\":1}"]);
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n").unwrap();
        assert_eq!(read_new_lines(&f, &mut off), ["{\"b\":2}"]);
        let _ = std::fs::remove_file(f);
    }
}
