//! Gerencia os terminais (PTYs) onde cada sessão do Claude Code roda.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::activity::{self, Activity, Usage};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

#[derive(Clone, Serialize)]
struct OutputEvent {
    id: String,
    data: String,
}

/// Linhas novas do histórico da conversa (`reset`: começou outra conversa).
#[derive(Clone, Serialize)]
struct TranscriptEvent {
    id: String,
    reset: bool,
    replay: bool,
    entries: Vec<serde_json::Value>,
}

#[derive(Clone, Serialize)]
struct ActivityEvent {
    id: String,
    #[serde(flatten)]
    activity: Activity,
}

#[derive(Clone, Serialize)]
struct UsageEvent {
    id: String,
    #[serde(flatten)]
    usage: Usage,
}

#[derive(Clone, Serialize)]
struct ExitEvent {
    id: String,
}

/// Monta o comando que abre o Claude Code na pasta do projeto.
///
/// `argv[0]` é o programa. Apps de desktop costumam herdar um PATH mínimo,
/// então no macOS/Linux rodamos pelo shell de login do usuário para enxergar
/// o `claude` instalado. No Windows usamos `cmd.exe /C` (para achar
/// `claude.cmd`/`claude.exe` no PATH), passando cada argumento separado para
/// que o próprio sistema cuide das aspas.
fn build_command(cwd: &str, argv: &[String]) -> CommandBuilder {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = CommandBuilder::new("cmd.exe");
        c.arg("/C");
        c.args(argv);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let line = argv.iter().map(|a| sh_quote(a)).collect::<Vec<_>>().join(" ");
        let mut c = CommandBuilder::new(shell);
        c.args(["-l", "-c", &format!("exec {line}")]);
        c
    };
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd
}

/// Comando de uma sessão: um terminal de verdade (PowerShell no Windows, o
/// shell do usuário no macOS/Linux) que já abre rodando o Claude. Quando o
/// Claude sai (Ctrl+C, /exit), o terminal continua aberto na mesma pasta.
///
/// Devolve `[programa, args...]` para iniciar direto, sem outro shell em volta.
pub fn session_argv(claude: &[String], windows: bool, unix_shell: &str, powershell: &str) -> Vec<String> {
    // `claude` digitado depois no terminal (ex.: `claude --resume <id>`)
    // também leva os hooks e o MCP do app, para a aba seguir a conversa.
    let sticky = claude
        .windows(2)
        .filter(|w| w[0] == "--settings" || w[0] == "--mcp-config")
        .flat_map(|w| [w[0].clone(), w[1].clone()])
        .collect::<Vec<_>>();
    agent_session_argv(
        claude,
        &sticky,
        "Claude Code não encontrado no PATH. Instale no PowerShell com: irm https://claude.ai/install.ps1 | iex (depois feche e abra o app).",
        windows,
        unix_shell,
        powershell,
    )
}

/// Igual a `session_argv` para qualquer CLI de agente (`argv[0]` é o
/// programa, ex.: `codex`). `sticky` vai junto quando a pessoa digita o
/// programa de novo no terminal da aba (PowerShell); `missing` aparece quando
/// ele não está no PATH.
pub fn agent_session_argv(argv: &[String], sticky: &[String], missing: &str, windows: bool, unix_shell: &str, powershell: &str) -> Vec<String> {
    if windows {
        // Get-Command -CommandType Application acha claude.exe/claude.cmd e
        // ignora claude.ps1, que a política de execução pode bloquear.
        let legacy = is_windows_powershell(powershell);
        let arg = |a: &String| if legacy { ps_quote(&ps51_native(a)) } else { ps_quote(a) };
        let program = &argv[0];
        let args = argv[1..].iter().map(arg).collect::<Vec<_>>().join(" ");
        let hooks = sticky.iter().map(arg).collect::<Vec<_>>().join(" ");
        let line = format!(
            "$c = Get-Command {program} -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; \
             if ($c) {{ $__cw = $c.Source; function global:{program} {{ & $__cw @args {hooks} }}; & $c.Source {args} }} \
             else {{ Write-Host {} }}",
            ps_quote(missing)
        );
        vec![powershell.into(), "-NoLogo".into(), "-NoExit".into(), "-Command".into(), line]
    } else {
        let line = argv.iter().map(|a| sh_quote(a)).collect::<Vec<_>>().join(" ");
        vec![
            unix_shell.into(),
            "-l".into(),
            "-c".into(),
            format!("{line}; exec {} -l", sh_quote(unix_shell)),
        ]
    }
}

/// Terminal simples (aba "+"): PowerShell no Windows, o shell de login no
/// macOS/Linux.
pub fn shell_argv(windows: bool, unix_shell: &str, powershell: &str) -> Vec<String> {
    if windows {
        vec![powershell.into(), "-NoLogo".into()]
    } else {
        vec![unix_shell.into(), "-l".into()]
    }
}

/// Aspas simples do PowerShell (literal; a aspa vira duas). O PowerShell também
/// fecha o literal com as aspas tipográficas ‘ ’ ‚ ‛, comuns em texto colado e
/// em títulos de issue: todas são dobradas, senão o resto do pedido viraria comando.
pub fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        out.push(c);
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// O executável é o Windows PowerShell (5.1), e não o PowerShell 7 (`pwsh`).
pub fn is_windows_powershell(program: &str) -> bool {
    // Separa na mão: o caminho é do Windows, e `Path` só entende `\` quando roda lá.
    let name = program.rsplit(['/', '\\']).next().unwrap_or(program);
    name.rsplit_once('.').map_or(name, |(stem, _)| stem).eq_ignore_ascii_case("powershell")
}

/// Argumento de um programa nativo como o Windows PowerShell 5.1 precisa
/// receber: ele não escapa `"` nem a barra antes da aspa de fechamento, e só
/// embrulha o argumento em aspas se achar um espaço depois de um número par de
/// `"`. Aqui as aspas viram `\"` (com as barras antes delas dobradas), a barra
/// do fim é dobrada quando ele vai embrulhar e, se nenhum espaço o faria
/// embrulhar, um espaço entra no começo (inofensivo para o pedido).
/// O PowerShell 7.3+ faz tudo isso sozinho e não passa por aqui.
pub fn ps51_native(s: &str) -> String {
    // Char.IsWhiteSpace do .NET também conta os separadores U+001C a U+001F.
    let is_ws = |c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c);
    let wraps = s.chars().any(is_ws);
    let mut quotes = 0;
    let wraps_alone = s.chars().any(|c| {
        if c == '"' {
            quotes += 1;
        }
        is_ws(c) && quotes % 2 == 0
    });
    let mut out = String::with_capacity(s.len() + 8);
    if wraps && !wraps_alone {
        out.push(' ');
    }
    let mut slashes = 0;
    for c in s.chars() {
        if c == '\\' {
            slashes += 1;
            continue;
        }
        let n = if c == '"' { slashes * 2 + 1 } else { slashes };
        out.extend(std::iter::repeat_n('\\', n));
        out.push(c);
        slashes = 0;
    }
    out.extend(std::iter::repeat_n('\\', if wraps { slashes * 2 } else { slashes }));
    out
}

/// PowerShell 7 (`pwsh`) se estiver instalado; senão o Windows PowerShell.
#[cfg_attr(not(windows), allow(dead_code))]
fn find_powershell() -> String {
    let found = std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join("pwsh.exe").is_file()))
        .unwrap_or(false);
    if found { "pwsh.exe".into() } else { "powershell.exe".into() }
}

/// Argumentos do `claude`: os extras das configurações, o arquivo de hooks
/// e, se houver, o primeiro pedido da sessão (ex.: "leia o card PF-123").
pub fn claude_argv(extra: &str, settings_path: &str, mcp_config: Option<&str>, prompt: Option<&str>) -> Vec<String> {
    let mut argv = vec!["claude".to_string()];
    argv.extend(extra.split_whitespace().map(String::from));
    argv.push("--settings".into());
    argv.push(settings_path.into());
    if let Some(m) = mcp_config {
        argv.push("--mcp-config".into());
        argv.push(m.into());
    }
    push_prompt(&mut argv, prompt);
    argv
}

/// Põe o pedido no fim, depois de `--`: opções como `--mcp-config` aceitam
/// vários valores e engoliriam o pedido como mais um arquivo.
pub fn push_prompt(argv: &mut Vec<String>, prompt: Option<&str>) {
    if let Some(p) = prompt.map(str::trim).filter(|p| !p.is_empty()) {
        argv.push("--".into());
        argv.push(p.into());
    }
}

/// Primeiro pedido com a referência ao arquivo da origem (a issue lida). Sem
/// arquivo, o pedido como veio. O app manda os dois nulos quando a pessoa apaga
/// o pedido na Nova tarefa: com o arquivo sozinho, o Claude receberia só a referência.
pub fn prompt_with_context(prompt: Option<String>, context_path: Option<&str>) -> Option<String> {
    match context_path {
        Some(path) => Some(format!("{} O texto da origem está em {path}.", prompt.unwrap_or_default()).trim().to_string()),
        None => prompt,
    }
}

/// Concessão do PDD para o Claude da aba (ver `src/lib/grant.ts`): `autoMode`
/// vai no `--settings` (classificador) e o texto em `--append-system-prompt` (modelo).
#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GrantRequest {
    pub auto_mode: serde_json::Value,
    pub system_prompt: String,
}

/// Aba do Codex (ver `codex.rs`): modelo, esforço e se os hooks do app rodam
/// sem a confiança do `/hooks`.
#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CodexRequest {
    pub model: Option<String>,
    pub effort: Option<String>,
    #[serde(default)]
    pub bypass_hook_trust: bool,
}

/// Sem aspas duplas: o Windows PowerShell 5.1 as perde ao passar argumentos a um executável.
pub fn grant_argv(g: Option<&GrantRequest>) -> Vec<String> {
    match g.map(|g| g.system_prompt.trim()).filter(|p| !p.is_empty()) {
        Some(p) => vec!["--append-system-prompt".into(), p.replace('"', "'")],
        None => vec![],
    }
}

/// Conversa a retomar quando o app reabre uma aba (`claude --resume`).
#[derive(serde::Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResumeRequest {
    pub session_id: String,
    /// Arquivo .jsonl informado pelos hooks.
    pub transcript: Option<String>,
    /// Id do modelo em uso na aba (da statusLine).
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    /// Pedido que sai junto com a retomada (retorno do MR para uma aba
    /// pausada). Sem ele, retomar não repete o primeiro pedido da aba.
    #[serde(default)]
    pub followup: Option<String>,
}

/// Argumentos que retomam a conversa com o mesmo modelo, esforço e modo de
/// permissão. Vêm depois dos extras das configurações, então valem mais.
/// O modo "pular permissões" não volta sozinho: precisa estar nos extras.
pub fn resume_argv(r: &ResumeRequest) -> Vec<String> {
    let mut argv = vec!["--resume".to_string(), r.session_id.clone()];
    let model_ok = |m: &&String| !m.is_empty() && m.len() <= 80 && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._[]".contains(c));
    if let Some(m) = r.model.as_ref().filter(model_ok) {
        argv.extend(["--model".into(), m.clone()]);
    }
    if let Some(e) = r.effort.as_ref().filter(|e| matches!(e.as_str(), "low" | "medium" | "high" | "xhigh" | "max")) {
        argv.extend(["--effort".into(), e.clone()]);
    }
    if let Some(p) = r.permission_mode.as_ref().filter(|p| matches!(p.as_str(), "plan" | "acceptEdits" | "auto")) {
        argv.extend(["--permission-mode".into(), p.clone()]);
    }
    argv
}

/// A conversa ainda existe no disco? O Claude só grava o arquivo depois do
/// primeiro pedido; sem ele, `--resume` falharia. Procura no caminho dado
/// pelos hooks e, se ele mudou (pasta movida, outro usuário), em
/// `<config>/projects/*/<id>.jsonl`.
pub fn conversation_exists(r: &ResumeRequest, config_dir: Option<&std::path::Path>) -> bool {
    if r.transcript.as_deref().is_some_and(|t| std::path::Path::new(t).is_file()) {
        return true;
    }
    let Some(projects) = config_dir.map(|c| c.join("projects")) else { return false };
    let file = format!("{}.jsonl", r.session_id);
    std::fs::read_dir(projects)
        .map(|dirs| dirs.flatten().any(|d| d.path().join(&file).is_file()))
        .unwrap_or(false)
}

/// Pasta de configuração do Claude Code: `CLAUDE_CONFIG_DIR` ou `~/.claude`.
fn claude_config_dir() -> Option<std::path::PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(dir.into());
    }
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| std::path::PathBuf::from(h).join(".claude"))
}

/// Coloca um argumento entre aspas simples para `sh`/`bash`.
#[cfg_attr(windows, allow(dead_code))]
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Caminho que os hooks vão usar para gravar os eventos. No Windows os hooks
/// rodam no Git Bash, que aceita `C:/...` sem problema com barras normais.
pub fn hook_path(p: &std::path::Path, windows: bool) -> String {
    let s = p.to_string_lossy().into_owned();
    if windows { s.replace('\\', "/") } else { s }
}

/// Decodifica UTF-8 em pedaços, guardando bytes de um caractere cortado
/// no fim da leitura para juntar com a próxima.
pub fn decode_chunk(pending: &mut Vec<u8>, bytes: &[u8]) -> String {
    pending.extend_from_slice(bytes);
    match std::str::from_utf8(pending) {
        Ok(s) => {
            let out = s.to_string();
            pending.clear();
            out
        }
        Err(e) if e.error_len().is_none() => {
            let valid = e.valid_up_to();
            let out = String::from_utf8_lossy(&pending[..valid]).into_owned();
            pending.drain(..valid);
            out
        }
        Err(_) => {
            let out = String::from_utf8_lossy(pending).into_owned();
            pending.clear();
            out
        }
    }
}

/// MCP de serviço que a sessão pode receber: `kind` (github, gitlab, jira) e
/// o endereço configurado.
#[derive(serde::Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMcpRequest {
    pub kind: String,
    pub base_url: String,
}

/// GitHub e GitLab só entram se o remoto do repositório for deles; o Jira entra
/// sempre. Nenhum entra se a pessoa já tem um MCP com o mesmo nome ou endereço
/// no Claude Code (o dela vale mais e não pode ser sobrescrito nem duplicado).
fn external_mcps(cwd: &str, wanted: Vec<ExternalMcpRequest>) -> Vec<crate::mcp::ExternalMcp> {
    let remote = crate::review::origin(cwd).and_then(|r| crate::gitlab::parse_remote(&r)).map(|(host, _)| host);
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
    let existing = existing_mcps(std::path::Path::new(cwd), home.as_deref());
    wanted
        .into_iter()
        .filter(|w| w.kind == "jira" || remote.as_deref() == Some(crate::gitlab::host_of(&w.base_url).as_str()))
        .filter_map(|w| crate::mcp::ExternalMcp::for_kind(&w.kind, &w.base_url))
        .filter(|e| !existing.iter().any(|(name, url)| name.eq_ignore_ascii_case(&e.name) || same_url(url, &e.url)))
        .collect()
}

fn same_url(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches('/').to_lowercase();
    !a.is_empty() && norm(a) == norm(b)
}

/// MCPs que a pessoa já configurou no Claude Code: (nome, url). Lê o escopo de
/// usuário e o local (~/.claude.json) e o do projeto (.mcp.json). Conectores
/// da conta claude.ai não ficam em arquivo e não aparecem aqui.
pub fn existing_mcps(cwd: &std::path::Path, home: Option<&std::path::Path>) -> Vec<(String, String)> {
    let read = |p: std::path::PathBuf| std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
    let collect = |v: Option<&serde_json::Value>, out: &mut Vec<(String, String)>| {
        if let Some(map) = v.and_then(|v| v.as_object()) {
            for (name, cfg) in map {
                let url = cfg.get("url").and_then(|u| u.as_str()).unwrap_or("").to_string();
                out.push((name.clone(), url));
            }
        }
    };
    let mut out = Vec::new();
    if let Some(cfg) = home.and_then(|h| read(h.join(".claude.json"))) {
        collect(cfg.get("mcpServers"), &mut out);
        // Escopo local: por pasta de projeto (a sessão pode estar numa subpasta ou worktree).
        if let Some(projects) = cfg.get("projects").and_then(|p| p.as_object()) {
            let here = cwd.to_string_lossy().replace('\\', "/").to_lowercase();
            for (path, p) in projects {
                let path = path.replace('\\', "/").to_lowercase();
                if here == path || here.starts_with(&format!("{path}/")) {
                    collect(p.get("mcpServers"), &mut out);
                }
            }
        }
    }
    let mut dir = Some(cwd);
    while let Some(d) = dir {
        if let Some(cfg) = read(d.join(".mcp.json")) {
            collect(cfg.get("mcpServers"), &mut out);
            break;
        }
        dir = d.parent();
    }
    out
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    mcp: State<'_, crate::mcp::McpState>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    program: Option<String>,
    extra_args: Option<String>,
    prompt: Option<String>,
    context: Option<String>,
    env: Option<std::collections::HashMap<String, String>>,
    external_mcp: Option<Vec<ExternalMcpRequest>>,
    resume: Option<ResumeRequest>,
    shell: Option<bool>,
    grant: Option<GrantRequest>,
    codex: Option<CodexRequest>,
) -> Result<(), String> {
    // Aba reaberta cuja worktree foi apagada por fora do app.
    if !std::path::Path::new(&cwd).is_dir() {
        return Err(format!("A pasta desta sessão não existe mais: {cwd}"));
    }
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let dir = activity::session_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let events_file = activity::events_file(&id);
    let status_line_file = dir.join(format!("{id}.statusline.json"));
    let _ = std::fs::remove_file(&events_file);
    let _ = std::fs::remove_file(&status_line_file);
    let mut cmd = match program {
        Some(p) => build_command(&cwd, &p.split_whitespace().map(String::from).collect::<Vec<_>>()),
        // Aba "+": só o terminal na pasta da sessão, sem o Claude.
        None if shell.unwrap_or(false) => {
            #[cfg(windows)]
            let argv = shell_argv(true, "", &find_powershell());
            #[cfg(not(windows))]
            let argv = shell_argv(false, &std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into()), "");
            let mut c = CommandBuilder::new(&argv[0]);
            c.args(&argv[1..]);
            c.cwd(&cwd);
            c.env("TERM", "xterm-256color");
            c.env("COLORTERM", "truecolor");
            c
        }
        // Aba do Codex: mesmo terminal, outro programa (ver `codex.rs`).
        None if codex.is_some() => {
            let req = codex.as_ref().unwrap();
            let port = *mcp.port.lock().unwrap();
            let endpoint = port
                .filter(|_| activity::valid_session_id(&id))
                .map(|port| crate::codex::Endpoint { port, token: &mcp.token, session_id: &id });
            let prompt = match context.filter(|c| !c.trim().is_empty()) {
                Some(text) => {
                    let f = dir.join(format!("{id}.task.md"));
                    std::fs::write(&f, text).map_err(|e| e.to_string())?;
                    prompt_with_context(prompt, Some(&hook_path(&f, cfg!(windows))))
                }
                None => prompt_with_context(prompt, None),
            };
            let resume = resume.filter(|r| activity::is_session_id(&r.session_id));
            let resumed = resume.as_ref().filter(|r| crate::codex::conversation_exists(r, crate::codex::codex_home().as_deref()));
            if resume.is_some() && resumed.is_none() {
                let _ = app.emit(
                    "pty://output",
                    OutputEvent { id: id.clone(), data: "\x1b[2mA conversa anterior desta aba não foi encontrada. Abrindo uma nova.\x1b[0m\r\n".into() },
                );
            }
            let prompt = match &resume { Some(r) => r.followup.clone(), None => prompt };
            let launch = crate::codex::Launch {
                extra: extra_args.as_deref().unwrap_or(""),
                model: req.model.as_deref(),
                effort: req.effort.as_deref(),
                bypass_hook_trust: req.bypass_hook_trust,
            };
            let (argv, sticky) = crate::codex::codex_argv(&launch, endpoint.as_ref(), resumed, prompt.as_deref());
            let unix_shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            #[cfg(windows)]
            let powershell = find_powershell();
            #[cfg(not(windows))]
            let powershell = String::new();
            let argv = agent_session_argv(
                &argv,
                &sticky,
                "Codex não encontrado no PATH. Instale com: npm install -g @openai/codex (depois feche e abra o app).",
                cfg!(windows),
                &unix_shell,
                &powershell,
            );
            let mut c = CommandBuilder::new(&argv[0]);
            c.args(&argv[1..]);
            c.cwd(&cwd);
            c.env("TERM", "xterm-256color");
            c.env("COLORTERM", "truecolor");
            c.env(crate::codex::TOKEN_ENV, &mcp.token);
            c
        }
        None => {
            let settings = dir.join(format!("{id}.settings.json"));
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
            let user_sl = activity::user_status_line(std::path::Path::new(&cwd), home.as_deref());
            let port = *mcp.port.lock().unwrap();
            // Hooks por HTTP ao servidor local; sem servidor, voltam a ser comandos no shell.
            let endpoint = port
                .filter(|_| activity::valid_session_id(&id))
                .map(|port| activity::HookEndpoint { port, token: mcp.token.clone(), session_id: id.clone() });
            let auto_mode = grant.as_ref().map(|g| &g.auto_mode);
            std::fs::write(&settings, activity::hooks_settings(user_sl.as_ref(), endpoint.as_ref(), auto_mode)).map_err(|e| e.to_string())?;
            // MCP do app: o Claude da sessão pode abrir tarefas, ver sessões e ajustar receitas.
            let mcp_file = match port {
                Some(port) => {
                    let f = dir.join(format!("{id}.mcp.json"));
                    let external = external_mcps(&cwd, external_mcp.unwrap_or_default());
                    std::fs::write(&f, crate::mcp::mcp_config(port, &mcp.token, &id, &external)).map_err(|e| e.to_string())?;
                    Some(f.to_string_lossy().into_owned())
                }
                None => None,
            };
            // Descrição da origem (issue do Jira/GitHub) vai num arquivo, não
            // na linha de comando: pode ser longa e ter várias linhas.
            let prompt = match context.filter(|c| !c.trim().is_empty()) {
                Some(text) => {
                    let f = dir.join(format!("{id}.task.md"));
                    std::fs::write(&f, text).map_err(|e| e.to_string())?;
                    prompt_with_context(prompt, Some(&hook_path(&f, cfg!(windows))))
                }
                None => prompt_with_context(prompt, None),
            };
            // Aba reaberta: continua a conversa em vez de começar outra. Sem o
            // arquivo da conversa (nunca recebeu pedido), abre uma nova, sem
            // repetir o primeiro pedido.
            let resume = resume.filter(|r| activity::is_session_id(&r.session_id));
            let resumed = resume.as_ref().filter(|r| conversation_exists(r, claude_config_dir().as_deref()));
            if resume.is_some() && resumed.is_none() {
                let _ = app.emit(
                    "pty://output",
                    OutputEvent { id: id.clone(), data: "\x1b[2mA conversa anterior desta aba não foi encontrada. Abrindo uma nova.\x1b[0m\r\n".into() },
                );
            }
            let prompt = match &resume { Some(r) => r.followup.clone(), None => prompt };
            let mut claude = claude_argv(
                extra_args.as_deref().unwrap_or(""),
                &settings.to_string_lossy(),
                mcp_file.as_deref(),
                None,
            );
            if let Some(r) = resumed {
                claude.extend(resume_argv(r));
            }
            claude.extend(grant_argv(grant.as_ref()));
            push_prompt(&mut claude, prompt.as_deref());
            let unix_shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
            #[cfg(windows)]
            let powershell = find_powershell();
            #[cfg(not(windows))]
            let powershell = String::new();
            let argv = session_argv(&claude, cfg!(windows), &unix_shell, &powershell);
            let mut c = CommandBuilder::new(&argv[0]);
            c.args(&argv[1..]);
            c.cwd(&cwd);
            c.env("TERM", "xterm-256color");
            c.env("COLORTERM", "truecolor");
            c
        }
    };
    let program = "o terminal da sessão";
    // Variáveis da receita do projeto (ex.: ME_HOME por worktree).
    for (k, v) in env.unwrap_or_default() {
        cmd.env(k, v);
    }
    cmd.env("CLAUDE_WORKSPACE_EVENTS", hook_path(&events_file, cfg!(windows)));
    cmd.env("CLAUDE_WORKSPACE_STATUSLINE", hook_path(&status_line_file, cfg!(windows)));
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Não foi possível iniciar `{program}`: {e}"))?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    state
        .sessions
        .lock()
        .unwrap()
        .insert(id.clone(), Session { master: pair.master, writer, child });

    // Observa os arquivos escritos pelos hooks e pela statusLine.
    // O histórico do Codex tem outro formato: a aba dele fica só no terminal.
    let chat = codex.is_none();
    let codex_effort = codex.as_ref().and_then(|c| c.effort.clone()).filter(|e| crate::codex::valid_effort(e));
    {
        let permissions = mcp.permissions.clone();
        let app = app.clone();
        let id = id.clone();
        let sessions = state.sessions.clone();
        thread::spawn(move || {
            let mut offset = 0u64;
            let mut current = Activity::default();
            let mut last_sl: Option<std::time::SystemTime> = None;
            // Histórico da conversa (visão de chat): arquivo e posição lida.
            let mut transcript: Option<std::path::PathBuf> = None;
            let mut transcript_offset = 0u64;
            let mut replay = false;
            // Codex não tem statusLine: o modelo vem nos próprios hooks.
            let mut codex_model: Option<String> = None;
            loop {
                // Detecta o fim do processo aqui também: no Windows a leitura
                // do terminal não termina sozinha quando o processo sai.
                let exited = {
                    let mut map = sessions.lock().unwrap();
                    match map.get_mut(&id) {
                        None => break,
                        Some(s) => matches!(s.child.try_wait(), Ok(Some(_))),
                    }
                };
                if exited {
                    if sessions.lock().unwrap().remove(&id).is_some() {
                        let _ = app.emit("pty://exit", ExitEvent { id: id.clone() });
                    }
                    break;
                }
                let mut changed = false;
                for line in activity::read_new_lines(&events_file, &mut offset) {
                    if let Ok(ev) = serde_json::from_str(&line) {
                        // `/clear` e `--resume` trocam de arquivo: o chat recomeça.
                        if chat
                            && let Some(path) = crate::transcript::transcript_path(&ev)
                            && transcript.as_ref() != Some(&path)
                        {
                            transcript = Some(path);
                            transcript_offset = 0;
                            // Os lotes iniciais de uma conversa retomada podem conter
                            // interrupções e resultados anteriores ao pedido atual.
                            replay = matches!(ev["source"].as_str(), Some("resume" | "fork"));
                            let _ = app.emit("pty://transcript", TranscriptEvent { id: id.clone(), reset: true, replay, entries: vec![] });
                        }
                        changed |= activity::apply_event(&mut current, &ev);
                        if !chat
                            && let Some(m) = ev["model"].as_str().filter(|m| !m.is_empty())
                            && codex_model.as_deref() != Some(m)
                        {
                            codex_model = Some(m.to_string());
                            let usage = Usage { model: Some(m.to_string()), model_id: Some(m.to_string()), effort: codex_effort.clone(), ..Default::default() };
                            let _ = app.emit("pty://usage", UsageEvent { id: id.clone(), usage });
                        }
                    }
                }
                if let Some(path) = &transcript {
                    let entries: Vec<serde_json::Value> = activity::read_new_lines(path, &mut transcript_offset)
                        .iter()
                        .filter_map(|l| crate::transcript::compact_line(l))
                        .collect();
                    // Em lotes, para o histórico de um --resume longo não travar a tela.
                    for chunk in entries.chunks(200) {
                        let _ = app.emit("pty://transcript", TranscriptEvent { id: id.clone(), reset: false, replay, entries: chunk.to_vec() });
                    }
                    if transcript_offset > 0 {
                        replay = false;
                    }
                }
                if changed {
                    let _ = app.emit("pty://activity", ActivityEvent { id: id.clone(), activity: current.clone() });
                }
                let modified = std::fs::metadata(&status_line_file).and_then(|m| m.modified()).ok();
                if modified.is_some() && modified != last_sl {
                    last_sl = modified;
                    let parsed = std::fs::read_to_string(&status_line_file)
                        .ok()
                        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
                    if let Some(v) = parsed {
                        let _ = app.emit("pty://usage", UsageEvent { id: id.clone(), usage: activity::parse_status_line(&v) });
                    }
                }
                thread::sleep(Duration::from_millis(250));
            }
            // Sessão acabou: pedidos de permissão dela não esperam mais ninguém.
            permissions.release_session(&id);
            let _ = std::fs::remove_file(&events_file);
            let _ = std::fs::remove_file(&status_line_file);
        });
    }

    let sessions = state.sessions.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = decode_chunk(&mut pending, &buf[..n]);
                    if !data.is_empty() {
                        let _ = app.emit("pty://output", OutputEvent { id: id.clone(), data });
                    }
                }
            }
        }
        // Só quem tira a sessão do mapa avisa o fim, para não avisar duas vezes.
        let removed = sessions.lock().unwrap().remove(&id);
        if let Some(mut s) = removed {
            let _ = s.child.wait();
            let _ = app.emit("pty://exit", ExitEvent { id });
        }
    });
    Ok(())
}

#[tauri::command]
pub fn pty_write(app: AppHandle, state: State<'_, PtyManager>, id: String, data: String, automatic: Option<bool>) -> Result<(), String> {
    // Ninguém clicou: a pausa vale até a última tecla, mesmo se veio de outra janela.
    if automatic == Some(true) {
        crate::automation_pause::check(&app)?;
    }
    let mut sessions = state.sessions.lock().unwrap();
    let s = sessions.get_mut(&id).ok_or("sessão não encontrada")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyManager>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().unwrap();
    let s = sessions.get(&id).ok_or("sessão não encontrada")?;
    s.master
        .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, id: String) -> Result<(), String> {
    if let Some(s) = state.sessions.lock().unwrap().get_mut(&id) {
        // No Windows, encerra a árvore toda: matar só o shell deixaria o claude e
        // os filhos dele vivos, com a pasta da worktree como diretório atual, e o
        // git não conseguiria apagá-la ("Permission denied").
        #[cfg(windows)]
        if let Some(pid) = s.child.process_id() {
            let pid = pid.to_string();
            let tree = crate::hidden_command("taskkill").args(["/T", "/F", "/PID", &pid]).output();
            if tree.is_ok_and(|o| o.status.success()) {
                return Ok(());
            }
        }
        s.child.kill().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concessao_no_system_prompt() {
        assert!(grant_argv(None).is_empty());
        let vazio = GrantRequest { auto_mode: serde_json::json!({}), system_prompt: "  ".into() };
        assert!(grant_argv(Some(&vazio)).is_empty());
        let g = GrantRequest { auto_mode: serde_json::json!({}), system_prompt: "Concessão da aba \"Painel\"\n".into() };
        assert_eq!(grant_argv(Some(&g)), ["--append-system-prompt", "Concessão da aba 'Painel'"]);
    }

    #[test]
    fn aspas_tipograficas_nao_fecham_o_literal_do_powershell() {
        // O PowerShell trata ‘ ’ ‚ ‛ como aspa simples: sem dobrar, um título de issue
        // com `’; comando; ‘` sairia do literal e o comando rodaria.
        assert_eq!(ps_quote("don’t"), "'don’’t'");
        assert_eq!(ps_quote("a’; calc; ‘b"), "'a’’; calc; ‘‘b'");
        assert_eq!(ps_quote("‚x‛ it's"), "'‚‚x‛‛ it''s'");
        let claude = claude_argv("", "s.json", None, Some("Issue (Não abre’; Remove-Item x; ‘)"));
        let line = session_argv(&claude, true, "", "pwsh.exe").pop().unwrap();
        assert!(line.contains("'Issue (Não abre’’; Remove-Item x; ‘‘)'"), "{line}");
    }

    #[test]
    fn windows_powershell_antigo_recebe_aspas_duplas_escapadas() {
        // O Windows PowerShell 5.1 não escapa `"` ao chamar um programa: sem isto, o
        // pedido padrão do card (com aspas) chegava ao Claude partido em vários argumentos.
        // Conferido no powershell.exe 5.1 real e no CommandLineToArgvW.
        for (raw, want) in [
            ("simples", "simples"),
            ("com espaço", "com espaço"),
            ("formato \"[TIME] PF-1\": ok", "formato \\\"[TIME] PF-1\\\": ok"),
            ("\"Corrigir login\" é o título", "\\\"Corrigir login\\\" é o título"),
            ("x\"", "x\\\""),
            // Barra no fim: dobrada só quando o PowerShell vai embrulhar o argumento em aspas.
            ("C:\\dir com espaço\\", "C:\\dir com espaço\\\\"),
            ("semespaco\\", "semespaco\\"),
            // Todo espaço depois de um número ímpar de aspas: o 5.1 não embrulharia; um espaço no começo resolve.
            ("a\\\"b c", " a\\\\\\\"b c"),
            ("linha 1\n\"dois\"", "linha 1\n\\\"dois\\\""),
        ] {
            assert_eq!(ps51_native(raw), want, "{raw:?}");
        }
        let claude = claude_argv("", "s.json", None, Some("diga \"oi\" e don’t"));
        let old = session_argv(&claude, true, "", "powershell.exe").pop().unwrap();
        assert!(old.contains("'diga \\\"oi\\\" e don’’t'"), "{old}");
        // O PowerShell 7 já passa as aspas certo: o pedido vai sem o escape.
        let new = session_argv(&claude, true, "", "C:\\Program Files\\PowerShell\\7\\pwsh.exe").pop().unwrap();
        assert!(new.contains("'diga \"oi\" e don’’t'"), "{new}");
        assert!(is_windows_powershell("powershell.exe") && is_windows_powershell("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE"));
        assert!(is_windows_powershell("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe") && is_windows_powershell("powershell"));
        assert!(!is_windows_powershell("pwsh.exe") && !is_windows_powershell("") && !is_windows_powershell("C:\\powershell\\pwsh.exe"));
    }

    #[test]
    fn primeiro_pedido_com_e_sem_arquivo_da_origem() {
        // Texto do editor com a issue lida: uma ocorrência do texto e a referência ao arquivo no fim.
        let com = prompt_with_context(Some("Leia a issue\ne rode os testes".into()), Some("C:/dados/s1.task.md"));
        assert_eq!(com.as_deref(), Some("Leia a issue\ne rode os testes O texto da origem está em C:/dados/s1.task.md."));
        // Sem arquivo, o pedido vai como veio.
        assert_eq!(prompt_with_context(Some("corrige o login".into()), None).as_deref(), Some("corrige o login"));
        // Pedido apagado na Nova tarefa: o app manda pedido e contexto nulos e nada é enviado.
        assert_eq!(prompt_with_context(None, None), None);
        let mut argv = claude_argv("--model opus", "s.json", None, None);
        push_prompt(&mut argv, prompt_with_context(None, None).as_deref());
        assert_eq!(argv, ["claude", "--model", "opus", "--settings", "s.json"]);
        // Por isso o contexto precisa vir nulo: com ele, só a referência seria enviada.
        assert_eq!(prompt_with_context(None, Some("s1.task.md")).as_deref(), Some("O texto da origem está em s1.task.md."));
        // O pedido continua depois de `--`, mesmo começando com hífen.
        let mut argv = claude_argv("", "s.json", Some("m.json"), None);
        push_prompt(&mut argv, prompt_with_context(Some("--não é opção".into()), None).as_deref());
        assert_eq!(argv, ["claude", "--settings", "s.json", "--mcp-config", "m.json", "--", "--não é opção"]);
    }

    #[test]
    fn terminal_simples_sem_claude() {
        assert_eq!(shell_argv(true, "", "pwsh.exe"), vec!["pwsh.exe", "-NoLogo"]);
        assert_eq!(shell_argv(false, "/bin/zsh", ""), vec!["/bin/zsh", "-l"]);
    }

    #[test]
    fn le_mcps_ja_configurados() {
        let base = std::env::temp_dir().join(format!("cw-mcp-{}", std::process::id()));
        let home = base.join("home");
        let repo = base.join("repo");
        std::fs::create_dir_all(repo.join("sub")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let repo_s = repo.to_string_lossy().replace('\\', "/");
        std::fs::write(
            home.join(".claude.json"),
            format!(r#"{{"mcpServers":{{"meu-github":{{"type":"http","url":"https://api.githubcopilot.com/mcp"}}}},"projects":{{"{repo_s}":{{"mcpServers":{{"gitlab":{{"type":"http","url":"https://g/api/v4/mcp"}}}}}},"/outro":{{"mcpServers":{{"x":{{}}}}}}}}}}"#),
        )
        .unwrap();
        std::fs::write(repo.join(".mcp.json"), r#"{"mcpServers":{"atlassian":{"type":"http","url":"https://mcp.atlassian.com/v2/mcp"}}}"#).unwrap();
        let found = existing_mcps(&repo.join("sub"), Some(&home));
        let names: Vec<_> = found.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["meu-github", "gitlab", "atlassian"]);
        assert!(same_url("https://api.githubcopilot.com/mcp", "https://api.githubcopilot.com/mcp/"));
        assert!(!same_url("", "https://x"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn retoma_com_modelo_esforco_e_modo() {
        let r = ResumeRequest {
            session_id: "abc-1".into(),
            model: Some("claude-opus-5-5[1m]".into()),
            effort: Some("high".into()),
            permission_mode: Some("plan".into()),
            ..Default::default()
        };
        assert_eq!(resume_argv(&r), ["--resume", "abc-1", "--model", "claude-opus-5-5[1m]", "--effort", "high", "--permission-mode", "plan"]);
        // Valores estranhos ou perigosos ficam de fora.
        let r = ResumeRequest {
            session_id: "abc-1".into(),
            model: Some("opus; calc".into()),
            effort: Some("turbo".into()),
            permission_mode: Some("bypassPermissions".into()),
            ..Default::default()
        };
        assert_eq!(resume_argv(&r), ["--resume", "abc-1"]);
        // No Windows cada argumento vai entre aspas do PowerShell.
        let mut claude = claude_argv("", r"C:\Temp\s.json", None, None);
        claude.extend(resume_argv(&r));
        let win = session_argv(&claude, true, "", "pwsh.exe");
        assert!(win[4].contains("& $c.Source '--settings' 'C:\\Temp\\s.json' '--resume' 'abc-1' }"), "{}", win[4]);
    }

    #[test]
    fn acha_a_conversa_no_disco() {
        let base = std::env::temp_dir().join(format!("cw-resume-{}", std::process::id()));
        let dir = base.join("projects").join("C--wt-PF-1-meweb");
        std::fs::create_dir_all(&dir).unwrap();
        let mut r = ResumeRequest { session_id: "s1".into(), ..Default::default() };
        assert!(!conversation_exists(&r, Some(&base)));
        assert!(!conversation_exists(&r, None));
        std::fs::write(dir.join("s1.jsonl"), "{}").unwrap();
        // Caminho dos hooks desatualizado: acha pela pasta de projetos.
        r.transcript = Some(base.join("sumiu.jsonl").to_string_lossy().into_owned());
        assert!(conversation_exists(&r, Some(&base)));
        r.transcript = Some(dir.join("s1.jsonl").to_string_lossy().into_owned());
        assert!(conversation_exists(&r, None));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn decode_junta_caractere_cortado() {
        let bytes = "ação".as_bytes();
        let mut pending = Vec::new();
        let a = decode_chunk(&mut pending, &bytes[..2]); // "a" + 1º byte de "ç"
        let b = decode_chunk(&mut pending, &bytes[2..]);
        assert_eq!(a, "a");
        assert_eq!(b, "ção");
        assert!(pending.is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn abre_programa_na_pasta_pedida() {
        let dir = std::env::temp_dir();
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut child = pair.slave.spawn_command(build_command(dir.to_str().unwrap(), &["pwd".to_string()])).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        child.wait().unwrap();
        drop(pair.master);
        let mut out = String::new();
        let _ = reader.read_to_string(&mut out);
        let expected = dir.canonicalize().unwrap();
        assert!(out.contains(expected.to_str().unwrap().trim_end_matches('/')), "saída: {out}");
    }

    #[test]
    fn caminho_do_settings_vai_como_argumento_separado() {
        let win = r"C:\Users\JOOTEI~1\AppData\Local\Temp\claude-workspace\x.settings.json";
        assert_eq!(claude_argv(" --model opus ", win, None, None), ["claude", "--model", "opus", "--settings", win]);
        assert_eq!(sh_quote("/tmp/it's"), r"'/tmp/it'\''s'");
        assert_eq!(hook_path(std::path::Path::new(r"C:\Temp\x.status"), true), "C:/Temp/x.status");
    }

    #[test]
    #[cfg(unix)]
    fn caminho_com_espaco_e_acento_chega_inteiro() {
        let dir = std::env::temp_dir().join("cw teste João");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("x y.json");
        std::fs::write(&file, "ok").unwrap();
        let argv = vec!["cat".to_string(), file.to_string_lossy().into_owned()];
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut child = pair.slave.spawn_command(build_command(dir.to_str().unwrap(), &argv)).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        child.wait().unwrap();
        drop(pair.master);
        let mut out = String::new();
        let _ = reader.read_to_string(&mut out);
        assert!(out.contains("ok"), "saída: {out}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    #[cfg(windows)]
    fn windows_caminho_com_espaco_e_acento_chega_inteiro() {
        use std::sync::mpsc;
        let dir = std::env::temp_dir().join("cw teste João");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("x y.json");
        std::fs::write(&file, "ok").unwrap();
        let argv = vec!["type".to_string(), file.to_string_lossy().into_owned()];
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut child = pair.slave.spawn_command(build_command(dir.to_str().unwrap(), &argv)).unwrap();
        drop(pair.slave);
        // No Windows (ConPTY) a leitura não recebe fim de arquivo quando o
        // processo termina, e o ConPTY pergunta a posição do cursor (ESC[6n)
        // e espera a resposta antes de rodar o programa. No app o xterm.js
        // responde; aqui a thread de leitura responde no lugar dele.
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = [0u8; 1024];
            let mut out = String::new();
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                if chunk.contains("\x1b[6n") {
                    let _ = writer.write_all(b"\x1b[1;1R");
                    let _ = writer.flush();
                }
                out.push_str(&chunk);
                if out.contains("ok") {
                    let _ = tx.send(out.clone());
                }
            }
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let status = loop {
            if let Some(st) = child.try_wait().unwrap() {
                break Some(st);
            }
            if std::time::Instant::now() > deadline {
                let _ = child.kill();
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        let out = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or_default();
        let status = status.unwrap_or_else(|| panic!("processo não terminou em 30s; saída: {out:?}"));
        assert!(status.success(), "processo falhou; saída: {out:?}");
        assert!(out.contains("ok"), "saída: {out:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sessao_abre_terminal_que_continua_depois_do_claude() {
        let claude = claude_argv("--model opus", r"C:\Temp\x.settings.json", Some(r"C:\Temp\x.mcp.json"), None);
        let win = session_argv(&claude, true, "", "pwsh.exe");
        assert_eq!(win[..4], ["pwsh.exe", "-NoLogo", "-NoExit", "-Command"]);
        assert!(win[4].contains(r"& $c.Source '--model' 'opus' '--settings' 'C:\Temp\x.settings.json' '--mcp-config' 'C:\Temp\x.mcp.json'"), "{}", win[4]);
        assert!(win[4].contains("-CommandType Application"));

        let unix = session_argv(&claude, false, "/bin/zsh", "");
        assert_eq!(unix[..3], ["/bin/zsh", "-l", "-c"]);
        assert!(unix[3].starts_with("'claude' '--model' 'opus' '--settings'"), "{}", unix[3]);
        assert!(unix[3].ends_with("; exec '/bin/zsh' -l"), "{}", unix[3]);
        assert_eq!(ps_quote("it's"), "'it''s'");

        // Primeiro pedido vai como último argumento, inteiro, com aspas e acentos.
        let claude = claude_argv("", "/tmp/s.json", None, Some("  Leia o card PF-123 e diga o que é 'urgente'  "));
        assert_eq!(claude.last().unwrap(), "Leia o card PF-123 e diga o que é 'urgente'");
        let win = session_argv(&claude, true, "", "pwsh.exe");
        assert!(win[4].contains("'Leia o card PF-123 e diga o que é ''urgente'''"), "{}", win[4]);
        assert_eq!(claude_argv("", "/s", None, Some("  ")).len(), 3);
        // O pedido vem depois de `--`, senão o --mcp-config (variádico) o engole.
        let c = claude_argv("", "/s", Some("/m.json"), Some("oi"));
        assert_eq!(c[c.len() - 4..], ["--mcp-config", "/m.json", "--", "oi"]);
    }

    #[test]
    #[cfg(unix)]
    fn terminal_continua_aberto_depois_que_o_programa_sai() {
        // Simula: "claude" imprime e sai; o shell seguinte responde a um comando.
        let argv = vec!["/bin/sh".to_string(), "-c".to_string(), "echo claude-saiu; exec /bin/sh".to_string()];
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut c = CommandBuilder::new(&argv[0]);
        c.args(&argv[1..]);
        let mut child = pair.slave.spawn_command(c).unwrap();
        drop(pair.slave);
        let mut writer = pair.master.take_writer().unwrap();
        writer.write_all(b"echo shell-vivo; exit\n").unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        child.wait().unwrap();
        drop(pair.master);
        drop(writer);
        let mut out = String::new();
        let _ = reader.read_to_string(&mut out);
        assert!(out.contains("claude-saiu") && out.contains("shell-vivo"), "saída: {out}");
    }

    #[test]
    #[cfg(windows)]
    fn windows_powershell_roda_claude_e_continua_aberto() {
        use std::sync::mpsc;
        // Um "claude" falso (claude.cmd) numa pasta com espaço e acento.
        let dir = std::env::temp_dir().join("cw teste PS João");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("claude.cmd"), "@echo claude-falso %*\r\n").unwrap();
        let claude = claude_argv("", r"C:\x y\s.json", None, None);
        let argv = session_argv(&claude, true, "", &find_powershell());
        let mut cmd = CommandBuilder::new(&argv[0]);
        cmd.args(&argv[1..]);
        cmd.cwd(&dir);
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut paths = vec![dir.clone()];
        paths.extend(std::env::split_paths(&path));
        cmd.env("PATH", std::env::join_paths(paths).unwrap());

        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 120, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut out = String::new();
            let mut sent_exit = false;
            let mut sent_resume = false;
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                if chunk.contains("\x1b[6n") {
                    let _ = writer.write_all(b"\x1b[1;1R");
                }
                out.push_str(&chunk);
                // O claude falso rodou e o PowerShell continuou: digita outro
                // `claude` (deve levar os hooks) e depois sai.
                if !sent_resume && out.contains("claude-falso") && out.contains("PS ") {
                    sent_resume = true;
                    let _ = writer.write_all(b"claude --resume abc\r");
                }
                if !sent_exit && out.contains("claude-falso --resume") {
                    sent_exit = true;
                    let _ = writer.write_all(b"exit\r");
                }
                let _ = writer.flush();
                let _ = tx.send(out.clone());
            }
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        let status = loop {
            if let Some(st) = child.try_wait().unwrap() {
                break Some(st);
            }
            if std::time::Instant::now() > deadline {
                let _ = child.kill();
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        let mut out = String::new();
        while let Ok(o) = rx.recv_timeout(std::time::Duration::from_millis(500)) {
            out = o;
        }
        assert!(status.is_some(), "PowerShell não saiu em 60s; saída: {out:?}");
        assert!(out.contains("claude-falso"), "claude não rodou; saída: {out:?}");
        assert!(out.contains("--settings"), "argumentos não chegaram; saída: {out:?}");
        assert!(out.contains("PS "), "não caiu no prompt do PowerShell; saída: {out:?}");
        assert!(out.contains("claude-falso --resume abc --settings"), "claude digitado sem os hooks; saída: {out:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn decode_texto_completo() {
        let mut pending = Vec::new();
        assert_eq!(decode_chunk(&mut pending, b"ok"), "ok");
    }
}
