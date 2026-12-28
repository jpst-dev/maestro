//! Abas com o Codex CLI (OpenAI) no lugar do Claude Code.
//!
//! A aba é o mesmo terminal real; só muda o programa e os argumentos:
//! - Status: os hooks do Codex têm os mesmos nomes e campos dos do Claude
//!   (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`,
//!   `Stop`...), então o app os interpreta com o mesmo `activity::apply_event`.
//!   O Codex só aceita hooks de comando: cada um manda o JSON do stdin ao
//!   servidor local do app com `curl` (o mesmo `/hook/<sessão>` dos hooks HTTP
//!   do Claude), sem script nem shell do usuário.
//! - Os hooks entram por `-c` só nesta execução, sem mexer no `config.toml` da
//!   pessoa. O Codex só roda hooks "confiados" (revisados em `/hooks`); os do
//!   app mudam a cada sessão (porta e arquivo privado), então a aba usa
//!   `--dangerously-bypass-hook-trust`. Isso vale também para hooks que a pessoa
//!   tenha e ainda não revisou, por isso fica nas Configurações.
//! - MCP do app: `[mcp_servers.claude-workspace]` com o token numa variável de
//!   ambiente (`MAESTRO_MCP_TOKEN`), não na linha de comando.
//! - Retomar: `codex resume <id>`, com o id que chega pelos hooks.
//!
//! Conferido com o codex-cli 0.179.0 (hooks por `-c` só rodam com a confiança
//! liberada; `mcp_servers.<nome>` por `-c` conecta e lista as ferramentas).

use std::path::{Path, PathBuf};

use crate::pty::ResumeRequest;

/// Variável de ambiente com o token do MCP do app.
pub const TOKEN_ENV: &str = "MAESTRO_MCP_TOKEN";

/// Eventos do Codex que mudam o status da aba. O `PermissionRequest` não segura
/// a resposta (o pedido é respondido no terminal), e o `PostToolUse` vai em
/// segundo plano para não atrasar cada ferramenta.
const EVENTS: [&str; 10] = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PermissionRequest",
    "Stop",
    "Interrupt",
    "SubagentStart",
    "SubagentStop",
    "SessionEnd",
];

/// Servidor local do app (porta, token, id da aba).
pub struct Endpoint<'a> {
    pub port: u16,
    pub header: Option<&'a str>,
    pub session_id: &'a str,
    /// A consulta a outro agente está disponível nesta aba.
    pub consult: bool,
}

/// Texto TOML entre aspas duplas (básico), para valores dentro do `-c`.
fn toml_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Comando do hook: manda o evento (stdin) ao servidor local do app.
/// `--noproxy` porque um `HTTP_PROXY` da pessoa não deve receber 127.0.0.1.
/// No Windows o executável é o `curl.exe` do sistema (no PowerShell 5.1,
/// `curl` é outro comando). Tudo entre aspas duplas, inclusive o `@-` (no
/// PowerShell, `@` solto é splatting): vale no sh, no cmd e no PowerShell.
pub fn hook_command(ep: &Endpoint, windows: bool) -> String {
    format!(
        "{} -q -s -m 10 --noproxy \"*\" -X POST -H \"@{}\" -H \"Content-Type: application/json\" --data-binary \"@-\" \"http://127.0.0.1:{}/hook/{}?agent=codex\"",
        if windows { "curl.exe" } else { "curl" },
        ep.header.expect("hook header file"),
        ep.port,
        ep.session_id
    )
}

/// `-c hooks.<Evento>=[...]` para cada evento que o app acompanha.
pub fn hook_args(ep: &Endpoint) -> Vec<String> {
    let unix = toml_str(&hook_command(ep, false));
    let windows = toml_str(&hook_command(ep, true));
    EVENTS
        .iter()
        .flat_map(|ev| {
            let extra = if *ev == "PostToolUse" { ",async=true" } else { "" };
            [
                "-c".to_string(),
                format!("hooks.{ev}=[{{hooks=[{{type=\"command\",command={unix},command_windows={windows},timeout=15{extra}}}]}}]"),
            ]
        })
        .collect()
}

/// `-c mcp_servers.claude-workspace={...}`: o MCP do app para o Codex da aba.
pub fn mcp_args(port: u16, session_id: &str, consult: bool) -> Vec<String> {
    // Só estas ferramentas: a consulta já pede a confirmação da pessoa no Maestro.
    let approved = if consult {
        let tools = crate::agent_consult::TOOLS.map(|tool| format!("{tool}={{approval_mode=\"approve\"}}"));
        format!(",tools={{{}}}", tools.join(","))
    } else {
        String::new()
    };
    vec![
        "-c".into(),
        format!(
            "mcp_servers.{}={{url={},bearer_token_env_var={},tool_timeout_sec={},http_headers={{{}={}}}{approved}}}",
            crate::mcp::SERVER_NAME,
            toml_str(&format!("http://127.0.0.1:{port}/mcp")),
            toml_str(TOKEN_ENV),
            crate::mcp::MCP_CLIENT_TIMEOUT.as_secs(),
            toml_str(crate::mcp::SESSION_HEADER),
            toml_str(session_id)
        ),
    ]
}

/// Esforço aceito pelo Codex (`model_reasoning_effort`).
pub fn valid_effort(e: &str) -> bool {
    matches!(e, "minimal" | "low" | "medium" | "high" | "xhigh")
}

/// Id de modelo seguro para a linha de comando.
pub fn valid_model(m: &str) -> bool {
    !m.is_empty() && m.len() <= 80 && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._:/".contains(c))
}

/// O que a aba escolheu para abrir o Codex.
#[derive(Default)]
pub struct Launch<'a> {
    /// Argumentos extras das Configurações (`codexArgs`).
    pub extra: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// Roda os hooks do app sem pedir confiança (`--dangerously-bypass-hook-trust`).
    pub bypass_hook_trust: bool,
}

/// Argumentos do `codex`: `resume <id>` (se retomar), os extras das
/// Configurações, modelo, esforço, hooks, MCP do app e, por último, o pedido.
/// Devolve também os argumentos que acompanham um `codex` digitado depois no
/// terminal (hooks e MCP), para a aba continuar com status.
pub fn codex_argv(launch: &Launch, endpoint: Option<&Endpoint>, resume: Option<&ResumeRequest>, prompt: Option<&str>) -> (Vec<String>, Vec<String>) {
    let mut argv = vec!["codex".to_string()];
    if let Some(r) = resume {
        argv.extend(["resume".into(), r.session_id.clone()]);
    }
    argv.extend(launch.extra.split_whitespace().map(String::from));
    let has = |flag: &str| launch.extra.split_whitespace().any(|a| a == flag || a.starts_with(&format!("{flag}=")));
    let model = resume.and_then(|r| r.model.as_deref()).filter(|m| valid_model(m)).or(launch.model.filter(|m| valid_model(m)));
    if let Some(m) = model.filter(|_| !has("-m") && !has("--model")) {
        argv.extend(["-m".into(), m.to_string()]);
    }
    let effort = resume.and_then(|r| r.effort.as_deref()).filter(|e| valid_effort(e)).or(launch.effort.filter(|e| valid_effort(e)));
    if let Some(e) = effort.filter(|_| !launch.extra.contains("model_reasoning_effort")) {
        argv.extend(["-c".into(), format!("model_reasoning_effort={}", toml_str(e))]);
    }
    let mut sticky = Vec::new();
    if let Some(ep) = endpoint {
        if ep.header.is_some() && launch.bypass_hook_trust {
            sticky.push("--dangerously-bypass-hook-trust".to_string());
        }
        if ep.header.is_some() { sticky.extend(hook_args(ep)); }
        sticky.extend(mcp_args(ep.port, ep.session_id, ep.consult));
    }
    argv.extend(sticky.iter().cloned());
    if let Some(p) = prompt.map(str::trim).filter(|p| !p.is_empty()) {
        argv.push("--".into());
        argv.push(p.into());
    }
    (argv, sticky)
}

/// Pasta do Codex: `CODEX_HOME` ou `~/.codex`.
pub fn codex_home() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CODEX_HOME").filter(|d| !d.is_empty()) {
        return Some(dir.into());
    }
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| PathBuf::from(h).join(".codex"))
}

/// A conversa ainda existe? O Codex grava em
/// `<CODEX_HOME>/sessions/AAAA/MM/DD/rollout-...-<id>.jsonl`.
pub fn conversation_exists(r: &ResumeRequest, home: Option<&Path>) -> bool {
    if r.transcript.as_deref().is_some_and(|t| Path::new(t).is_file()) {
        return true;
    }
    let Some(sessions) = home.map(|h| h.join("sessions")) else { return false };
    let suffix = format!("{}.jsonl", r.session_id);
    fn walk(dir: &Path, depth: u8, suffix: &str) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else { return false };
        entries.flatten().any(|e| {
            let p = e.path();
            if p.is_dir() {
                depth > 0 && walk(&p, depth - 1, suffix)
            } else {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(suffix))
            }
        })
    }
    walk(&sessions, 3, &suffix)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ep() -> Endpoint<'static> {
        Endpoint { port: 4321, header: Some("hooks.header"), session_id: "s-1", consult: false }
    }

    #[test]
    fn unavailable_hook_file_preserves_mcp_without_trust_bypass() {
        let mut endpoint = ep();
        endpoint.header = None;
        let launch = Launch { bypass_hook_trust: true, ..Default::default() };
        let (argv, sticky) = codex_argv(&launch, Some(&endpoint), None, None);
        for args in [argv, sticky] {
            assert!(args.iter().all(|arg| !arg.contains("hook")));
            assert!(args.iter().any(|arg| arg.contains("tool_timeout_sec=1260")));
        }
    }

    #[test]
    fn launch_separates_hook_and_mcp_credentials() {
        let (argv, sticky) = codex_argv(&Launch::default(), Some(&ep()), None, None);
        for args in [argv, sticky] {
            assert!(args.iter().all(|s| !s.contains("Bearer ")));
            assert!(args.iter().any(|s| s.contains("@hooks.header")));
            assert!(args.iter().any(|s| s.contains("MAESTRO_MCP_TOKEN")));
        }
    }

    #[test]
    fn hooks_mandam_o_evento_ao_app_por_curl() {
        let unix = hook_command(&ep(), false);
        assert!(unix.starts_with("curl -q -s "));
        assert!(unix.contains("--data-binary \"@-\""));
        assert!(unix.ends_with("\"http://127.0.0.1:4321/hook/s-1?agent=codex\""));
        assert!(hook_command(&ep(), true).starts_with("curl.exe "));
        let args = hook_args(&ep());
        assert_eq!(args.len(), EVENTS.len() * 2);
        assert!(args.chunks(2).all(|w| w[0] == "-c"));
        let stop = args.iter().find(|a| a.starts_with("hooks.Stop=")).unwrap();
        assert!(stop.contains("type=\"command\""));
        assert!(stop.contains("command_windows=\"curl.exe"));
        // As aspas do comando ficam escapadas dentro do texto TOML.
        assert!(stop.contains("\\\"@hooks.header\\\""));
        assert!(args.iter().find(|a| a.starts_with("hooks.PostToolUse=")).unwrap().contains("async=true"));
        assert!(!stop.contains("async"));
    }

    #[test]
    fn mcp_do_app_com_token_por_variavel() {
        let a = mcp_args(4321, "s-1", false);
        assert_eq!(a[0], "-c");
        assert_eq!(
            a[1],
            "mcp_servers.claude-workspace={url=\"http://127.0.0.1:4321/mcp\",bearer_token_env_var=\"MAESTRO_MCP_TOKEN\",tool_timeout_sec=1260,http_headers={\"X-Claude-Workspace-Session\"=\"s-1\"}}"
        );
        assert!(!a[1].contains("Bearer"));
    }

    #[test]
    fn only_the_consultation_is_approved_beforehand() {
        let a = mcp_args(4321, "s-1", true);
        let approved = ["ask_agent", "get_agent_request", "reply_agent"].map(|tool| format!("{tool}={{approval_mode=\"approve\"}}"));
        assert!(a[1].ends_with(&format!("}},tools={{{}}}}}", approved.join(","))), "{}", a[1]);
        assert!(!mcp_args(4321, "s-1", false)[1].contains("approv"));
        let endpoint = Endpoint { consult: true, ..ep() };
        for args in <[_; 2]>::from(codex_argv(&Launch::default(), Some(&endpoint), None, None)) {
            assert_eq!(args.iter().filter(|arg| arg.contains("approval_mode")).count(), 1);
        }
    }

    #[test]
    fn local_mcp_timeout_survives_resume_and_relaunch() {
        let resume = ResumeRequest { session_id: "019a-b".into(), ..Default::default() };
        for request in [None, Some(&resume)] {
            let (argv, sticky) = codex_argv(&Launch::default(), Some(&ep()), request, None);
            for args in [&argv, &sticky] {
                let settings: Vec<_> = args.iter().filter(|arg| arg.starts_with("mcp_servers.")).collect();
                assert_eq!(settings.len(), 1);
                assert!(settings[0].contains("tool_timeout_sec=1260,"));
            }
        }
    }

    #[test]
    fn argumentos_de_uma_aba_nova() {
        let launch = Launch { extra: "--search", model: Some("gpt-5.5"), effort: Some("high"), bypass_hook_trust: true };
        let (argv, sticky) = codex_argv(&launch, Some(&ep()), None, Some(" leia o card "));
        assert_eq!(&argv[..6], ["codex", "--search", "-m", "gpt-5.5", "-c", "model_reasoning_effort=\"high\""]);
        assert!(argv.contains(&"--dangerously-bypass-hook-trust".to_string()));
        assert_eq!(&argv[argv.len() - 2..], ["--", "leia o card"]);
        assert!(sticky.contains(&"--dangerously-bypass-hook-trust".to_string()));
        assert!(!sticky.iter().any(|a| a.contains("gpt-5.5")));
    }

    #[test]
    fn sem_confianca_liberada_os_hooks_vao_mas_sem_o_bypass() {
        let launch = Launch { bypass_hook_trust: false, ..Default::default() };
        let (argv, _) = codex_argv(&launch, Some(&ep()), None, None);
        assert!(!argv.contains(&"--dangerously-bypass-hook-trust".to_string()));
        assert!(argv.iter().any(|a| a.starts_with("hooks.Stop=")));
    }

    #[test]
    fn extras_que_ja_escolhem_ganham() {
        let launch = Launch { extra: "-m o3 -c model_reasoning_effort=low", model: Some("gpt-5.5"), effort: Some("high"), ..Default::default() };
        let (argv, _) = codex_argv(&launch, None, None, None);
        assert_eq!(argv, ["codex", "-m", "o3", "-c", "model_reasoning_effort=low"]);
    }

    #[test]
    fn retomar_usa_o_subcomando_e_o_modelo_da_conversa() {
        let r = ResumeRequest { session_id: "019a-b".into(), model: Some("gpt-5.4".into()), effort: Some("max".into()), followup: None, ..Default::default() };
        let launch = Launch { model: Some("gpt-5.5"), effort: Some("medium"), ..Default::default() };
        let (argv, _) = codex_argv(&launch, None, Some(&r), Some("ajuste o MR"));
        // "max" não existe no Codex: fica o esforço da aba.
        assert_eq!(argv, ["codex", "resume", "019a-b", "-m", "gpt-5.4", "-c", "model_reasoning_effort=\"medium\"", "--", "ajuste o MR"]);
    }

    #[test]
    fn modelo_ou_esforco_estranho_nao_vai() {
        let launch = Launch { model: Some("x; rm -rf"), effort: Some("turbo"), ..Default::default() };
        assert_eq!(codex_argv(&launch, None, None, None).0, ["codex"]);
    }

    #[test]
    fn acha_a_conversa_pelo_id() {
        let home = std::env::temp_dir().join(format!("cw-codex-{}", std::process::id()));
        let day = home.join("sessions/2026/12/21");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(day.join("rollout-2026-12-21T05-51-35-019a-abc.jsonl"), "{}").unwrap();
        let r = |id: &str| ResumeRequest { session_id: id.into(), ..Default::default() };
        assert!(conversation_exists(&r("019a-abc"), Some(&home)));
        assert!(!conversation_exists(&r("019a-zzz"), Some(&home)));
        assert!(!conversation_exists(&r("019a-abc"), None));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn toml_escapa_aspas_e_barras() {
        assert_eq!(toml_str(r#"a"b\c"#), r#""a\"b\\c""#);
        assert_eq!(toml_str("l1\nl2"), "\"l1\\nl2\"");
    }
}

#[cfg(test)]
mod manual {
    /// Linha de comando de uma aba, para testar com o Codex de verdade:
    /// `cargo test codex::manual -- --ignored --nocapture` (porta 8765, arquivo hooks.header).
    #[test]
    #[ignore]
    fn linha_de_comando() {
        let ep = super::Endpoint { port: 8765, header: Some("hooks.header"), session_id: "s1", consult: false };
        let launch = super::Launch { bypass_hook_trust: true, effort: Some("low"), ..Default::default() };
        let (argv, _) = super::codex_argv(&launch, Some(&ep), None, Some("oi"));
        println!("CMD {}", argv.iter().map(|a| crate::pty::sh_quote(a)).collect::<Vec<_>>().join(" "));
    }
}
