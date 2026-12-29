//! Gerencia os terminais (PTYs) onde cada sessão do Claude Code roda.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::activity::{self, Activity, Usage};
use crate::agent_requests::Refused;
use crate::mcp_identity::Purpose;

/// The PTY owns the lease and its files, including during partial startup.
pub(crate) struct Lifetime {
    state: crate::mcp::McpState,
    instance: String,
    pub(crate) dir: std::path::PathBuf,
    _owner: Option<std::fs::File>,
    unpublished_context: Option<std::path::PathBuf>,
}

const OWNER: &str = ".maestro-owner-v1";

fn remove_instance_files(dir: &std::path::Path) {
    let mut complete = true;
    for name in ["ready", "events.jsonl", "statusline.json", "statusline.json.tmp", "settings.json", "mcp.json", "hooks.header", "github.header"] {
        if let Err(e) = std::fs::remove_file(dir.join(name))
            && e.kind() != std::io::ErrorKind::NotFound
        {
            complete = false;
        }
    }
    if complete {
        let _ = std::fs::remove_file(dir.join(OWNER));
        let _ = std::fs::remove_dir(dir);
    }
}

/// Both editions share the temp directory. Age alone never proves abandonment.
pub(crate) fn cleanup_stale(root: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_prefix("maestro-")) else { continue };
        if id.len() != 43 || !activity::valid_session_id(id) { continue; }
        let dir = entry.path();
        let Ok(meta) = dir.symlink_metadata() else { continue };
        if !meta.is_dir() { continue; }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 { continue; } // reparse point
        }
        let marker = dir.join(OWNER);
        let Ok(meta) = marker.symlink_metadata() else { continue };
        if !meta.is_file() || !meta.modified().ok().and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age >= Duration::from_secs(24 * 3600))
        {
            continue;
        }
        let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(marker) else { continue };
        if file.try_lock().is_ok() { remove_instance_files(&dir); }
    }
}

impl Lifetime {
    pub(crate) fn new(state: crate::mcp::McpState, instance: &str) -> Result<Self, String> {
        Self::with_lock(state, instance, std::fs::File::try_lock)
    }

    fn with_lock(state: crate::mcp::McpState, instance: &str,
                 lock: impl FnOnce(&std::fs::File) -> Result<(), std::fs::TryLockError>) -> Result<Self, String> {
        let dir = activity::instance_dir(instance);
        let builder = &mut std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        if builder.create(&dir).is_err() {
            state.revoke(instance);
            return Err("Não foi possível criar a pasta privada da sessão.".into());
        }
        // The marker is only for crash recovery. Without a usable lock,
        // leave the directory unmarked so another instance will skip it.
        let marker = dir.join(OWNER);
        let owner = match std::fs::File::create_new(&marker) {
            Ok(file) => match lock(&file) {
                Ok(()) => Ok(Some(file)),
                Err(std::fs::TryLockError::Error(_)) => {
                    drop(file);
                    std::fs::remove_file(&marker).map(|_| None)
                }
                Err(std::fs::TryLockError::WouldBlock) => Err(std::io::ErrorKind::WouldBlock.into()),
            },
            Err(_) if marker.try_exists().is_ok_and(|exists| !exists) => Ok(None),
            Err(e) => Err(e),
        };
        let owner = owner.map_err(|_| {
            state.revoke(instance);
            let _ = std::fs::remove_dir(&dir);
            "Não foi possível reservar a pasta privada da sessão.".to_string()
        })?;
        Ok(Self { state, instance: instance.into(), dir, _owner: owner, unpublished_context: None })
    }

    // A resumed conversation refers to the original path. Never overwrite
    // another conversation's description or keep its credentials with it.
    fn save_context(&mut self, text: &str) -> Result<std::path::PathBuf, String> {
        let path = self.dir.with_extension("task.md");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|e| e.to_string())?;
        self.unpublished_context = Some(path.clone());
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        Ok(path)
    }

    fn started(&mut self) {
        self.unpublished_context = None;
    }

    fn save_mcp(&self, config: String) -> Option<String> {
        let f = self.dir.join("mcp.json");
        if std::fs::write(&f, config).is_err() {
            self.state.registry.lock().unwrap().disable(Some(&self.instance), &[Purpose::Tools, Purpose::GithubHeaders]);
            let _ = std::fs::remove_file(f);
            let _ = std::fs::remove_file(self.dir.join("github.header"));
            return None;
        }
        Some(f.to_string_lossy().into_owned())
    }

    pub(crate) fn header(&self, purpose: Purpose, secret: &str) -> Option<String> {
        let path = self.dir.join(match purpose {
            Purpose::Hooks => "hooks.header",
            Purpose::GithubHeaders => "github.header",
            Purpose::Tools => return None,
        });
        let value = hook_path(&path, cfg!(windows));
        if value.contains(['"', '$', '`', '%', '!', '\r', '\n'])
            || std::fs::write(&path, format!("Authorization: Bearer {secret}\n")).is_err()
        {
            self.state.registry.lock().unwrap().disable(Some(&self.instance), &[purpose]);
            let _ = std::fs::remove_file(path);
            return None;
        }
        Some(value)
    }
}

impl Drop for Lifetime {
    fn drop(&mut self) {
        self.state.revoke(&self.instance);
        if let Some(path) = &self.unpublished_context {
            let _ = std::fs::remove_file(path);
        }
        remove_instance_files(&self.dir);
    }
}

impl PtyManager {
    /// Writes for the person in the terminal of a tab, only while its agent is there and waits for nothing.
    /// `last` decides with the terminal already held, and asks for its state again right before the text goes out.
    pub fn type_for(&self, to: &crate::mcp_identity::Origin, last: crate::agent_consult::Last) -> Result<(), Refused> {
        let mut sessions = self.sessions.lock().unwrap();
        let session = sessions.get_mut(&format!("{}:{}", to.scope.window, to.scope.tab))
            .filter(|s| s.launch == to.scope.launch && s.lifetime.instance == to.instance).ok_or(Refused::Revoked)?;
        if !session.automatic_ready() { return Err(Refused::NotReady); }
        let text = last(session.touched, &|| {
            if session.automatic_ready() { Ok(session.output.load(Ordering::SeqCst)) } else { Err(Refused::NotReady) }
        })?;
        session.touched = false;
        session.writer.write_all(text.as_bytes()).and_then(|()| session.writer.flush()).map_err(|_| Refused::NotSent)
    }
}

fn check_agent(edition: &str, codex: bool) -> Result<(), String> {
    if codex && edition != "com.claudeworkspace.app" {
        return Err("O Codex só está disponível na edição pessoal.".into());
    }
    Ok(())
}

fn take_current<T>(map: &mut HashMap<String, T>, key: &str, instance: &str, id: impl FnOnce(&T) -> &str) -> Option<T> {
    if id(map.get(key)?) != instance { return None; }
    map.remove(key)
}

#[derive(Clone)]
struct Target {
    window: tauri::WebviewWindow,
    launch: String,
}

impl Target {
    fn emit<T: Serialize + Clone>(&self, name: &str, payload: T) -> tauri::Result<()> {
        #[derive(Clone, Serialize)]
        struct Event<'a, T> {
            launch: &'a str,
            #[serde(flatten)]
            payload: T,
        }
        self.window.emit_to(self.window.label(), name, Event { launch: &self.launch, payload })
    }
}

struct Session {
    #[cfg_attr(not(windows), allow(dead_code))]
    usage: Option<crate::worktree_close::Usage>,
    ready: bool,
    /// Algo foi escrito aqui depois do último texto que o Maestro escreveu pela pessoa.
    touched: bool,
    /// Quantas vezes o terminal mostrou algo. A tela recebe o mesmo número com cada saída.
    output: Arc<AtomicU64>,
    coordinator: Option<String>,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
    #[cfg(windows)]
    agent: bool,
    lifetime: Lifetime,
    launch: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

impl Session {
    fn automatic_ready(&self) -> bool {
        if !self.ready || self.lifetime.state.permissions.pending(&self.lifetime.instance) { return false; }
        #[cfg(windows)]
        { self.job.as_ref().is_some_and(crate::review_runner::job::has_agent) }
        #[cfg(target_os = "linux")]
        {
            self.child.process_id().is_some_and(|pid| {
                std::fs::read_to_string(format!("/proc/{pid}/task/{pid}/children")).is_ok_and(|ids| {
                    ids.split_whitespace().any(|id| std::fs::read_link(format!("/proc/{id}/exe"))
                        .is_ok_and(|path| path.file_name().is_some_and(|name| name == "claude")))
                })
            })
        }
        #[cfg(not(any(windows, target_os = "linux")))]
        { false }
    }

    fn exited(&mut self, keep: bool) -> Result<(), String> {
        #[cfg(not(windows))]
        let _ = keep;
        #[cfg(windows)]
        if self.agent && let Some(job) = &self.job {
            let raw = self.child.as_raw_handle().ok_or("Não foi possível identificar o terminal.")?;
            // SAFETY: self.child owns the shell through the synchronous wait.
            let shell = unsafe { std::os::windows::io::BorrowedHandle::borrow_raw(raw) };
            crate::review_runner::job::stop_workers(job, shell, keep)?;
        }
        #[cfg(windows)]
        if let (Some(usage), Some(job)) = (&mut self.usage, self.job.take()) {
            usage.observe(job);
        }
        Ok(())
    }
}

#[derive(Clone, Default)]
pub struct PtyManager {
    exiting: Arc<std::sync::atomic::AtomicBool>,
    opening: Arc<Mutex<HashMap<String, String>>>,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    closing: Arc<Mutex<Vec<thread::JoinHandle<()>>>>,
    stopping: Arc<Mutex<std::collections::HashSet<String>>>,
}

struct Opening<'a> {
    state: &'a PtyManager,
    key: String,
    launch: String,
}

impl Opening<'_> {
    fn commit(self, spawn: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let mut opening = self.state.opening.lock().unwrap();
        if opening.get(&self.key) != Some(&self.launch) {
            return Err("A abertura da sessão foi cancelada.".into());
        }
        // Serialize only the process handoff with close/cancel, never CLI or UI waits.
        let result = spawn();
        opening.remove(&self.key);
        result
    }
}

impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.state.cancel(&self.key, &self.launch);
    }
}

#[derive(Clone, Serialize)]
struct OutputEvent {
    id: String,
    data: String,
    /// A contagem de `Session::output`. Os avisos do próprio Maestro não têm.
    n: Option<u64>,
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
        // PowerShell 7 also uses legacy quoting for .cmd. Only bypass the
        // exact npm cmd-shim in the Windows test, never a customized wrapper.
        let (launcher, initial) = if program == "codex" {
            (r"& {
                if ($c.Name -ne 'codex.cmd') { return $c.Source }
                $dir = Split-Path -LiteralPath $c.Source
                $entry = Join-Path $dir 'node_modules\@openai\codex\bin\codex.js'
                if (![IO.File]::Exists($entry)) { return $c.Source }
                $shim = Get-FileHash -LiteralPath $c.Source -Algorithm SHA256 -ErrorAction SilentlyContinue
                if (!$shim -or $shim.Hash -ne 'C54DB6755E710C39703F7C37512F9E35ED41042D8080558D2B84B8D2694323C3') {
                    return $c.Source
                }
                $node = Join-Path $dir 'node.exe'
                if (![IO.File]::Exists($node)) {
                    $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
                }
                return {
                    if ($PSVersionTable.PSVersion -ge [version]'7.3') { $PSNativeCommandArgumentPassing = 'Standard' }
                    & $node $entry @args
                }.GetNewClosure()
            }", "$__cw")
        } else {
            ("$c.Source", "$c.Source")
        };
        let line = format!(
            "$c = Get-Command {program} -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; \
             if ($c) {{ $__cw = {launcher}; function global:{program} {{ & $__cw @args {hooks} }}; & {initial} {args} }} \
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

#[cfg(windows)]
fn find_powershell() -> String {
    powershell_from_path(&std::env::var_os("PATH").unwrap_or_default())
}

#[cfg(windows)]
fn powershell_from_path(paths: &std::ffi::OsStr) -> String {
    use std::path::Path;
    // Store activation can put the agent outside the tab's Job. Check both the
    // execution alias and the resolved file, then pin the path for ConPTY.
    let store = |p: &Path| p.components().any(|c| c.as_os_str().eq_ignore_ascii_case("WindowsApps"));
    for dir in std::env::split_paths(paths) {
        let exe = dir.join("pwsh.exe");
        if exe.is_absolute() && !store(&exe) && exe.is_file()
            && let Ok(target) = exe.canonicalize()
            && !store(&target)
            && let Some(path) = exe.to_str()
        {
            return path.to_owned();
        }
    }
    std::env::var("SystemRoot")
        .map(|root| format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"))
        .unwrap_or_else(|_| "powershell.exe".into())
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
    pub coordinator: Option<String>,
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

#[cfg(windows)]
fn open_gate(path: &std::path::Path, agent: bool, tracked: bool) -> Result<(), String> {
    if agent && !tracked {
        return Err("O Windows não permitiu acompanhar os processos do agente. Use o terminal manual.".into());
    }
    std::fs::File::create_new(path).map(|_| ()).map_err(|_| "Falha ao iniciar o terminal.".to_owned())
}

#[cfg(windows)]
// Use the same scope but a separate pipeline. A surrounding try around dot-sourcing
// would turn statement errors (e.g. a missing command) into the end of the profile.
const PROFILE_LOADER: &str = r#"foreach ($__profilePath in @($PROFILE.AllUsersAllHosts,$PROFILE.AllUsersCurrentHost,$PROFILE.CurrentUserAllHosts,$PROFILE.CurrentUserCurrentHost)) {
    if (![IO.File]::Exists($__profilePath)) { continue }
    $__profileRunner = [powershell]::Create([System.Management.Automation.RunspaceMode]::CurrentRunspace)
    try {
        $__profileRunner.AddScript('. $__profilePath', $false).Invoke()
        if ($__profileRunner.HadErrors) { [Console]::Error.WriteLine('Falha ao carregar perfil do PowerShell: ' + $__profilePath + ' - ' + $__profileRunner.Streams.Error[0]) }
    } catch { [Console]::Error.WriteLine('Falha ao carregar perfil do PowerShell: ' + $__profilePath + ' - ' + $_.Exception.Message) }
    finally { $__profileRunner.Dispose() }
}; "#;

fn tab_env(cmd: &mut CommandBuilder, env: Option<HashMap<String, String>>, consult: bool, claude_mcp: Option<&str>) {
    // Variáveis da receita do projeto (ex.: ME_HOME por worktree).
    for (k, v) in env.unwrap_or_default() {
        cmd.env(k, v);
    }
    // Backgrounding ends the turn needed for authorization and assessment.
    if consult && claude_mcp.is_some() {
        cmd.env("CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS", "0");
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn pty_spawn(
    app: AppHandle,
    window: tauri::WebviewWindow,
    launch: String,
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
) -> Result<bool, String> {
    use crate::mcp_identity::{Agent, Scope, random_id};
    check_agent(&app.config().identifier, codex.is_some())?;
    if program.is_some() && app.config().identifier != "com.claudeworkspace.app" {
        return Err("Programa de terminal não reconhecido.".into());
    }
    if !activity::valid_session_id(&id) || !activity::valid_session_id(&launch) {
        return Err("Identificação da aba inválida.".into());
    }
    let key = format!("{}:{id}", window.label());
    // Only this preflight can return false. No PTY or credentials exist yet.
    let opening = match state.begin(&key, &launch) {
        Ok(opening) => opening,
        Err(e) if e == CLOSING => return Ok(false),
        Err(e) => return Err(e),
    };
    // Aba reaberta cuja worktree foi apagada por fora do app.
    if !std::path::Path::new(&cwd).is_dir() {
        return Err(format!("A pasta desta sessão não existe mais: {cwd}"));
    }
    let mut usage = crate::worktree_close::enter(&cwd, &key, &launch)?;
    #[cfg(windows)]
    let gated = program.is_none();
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let agent = program.is_none() && !shell.unwrap_or(false);
    let port = (*mcp.port.lock().unwrap()).filter(|_| agent);
    let mut external = if port.is_some() && codex.is_none() {
        external_mcps(&cwd, external_mcp.unwrap_or_default())
    } else { Vec::new() };
    let github = external.iter().any(|e| e.github_base.is_some())
        .then(|| {
            if !crate::mcp::github_enabled(&app) { return None; }
            mcp.github.bind(&cwd, &crate::github::helper_repo(&cwd)?)
        }).flatten();
    let scope = Scope {
        edition: app.config().identifier.clone(), window: window.label().into(),
        tab: id.clone(), launch: launch.clone(),
        agent: if codex.is_some() { Agent::Codex } else { Agent::Claude },
        github,
    };
    let app = Target { window, launch: launch.clone() };
    let warn = |message: &str| {
        let _ = app.emit("pty://output", OutputEvent { id: id.clone(), data: format!("\x1b[2m{message}\x1b[0m\r\n"), n: None });
    };
    let lease = port.and_then(|_| mcp.registry.lock().ok()?.issue(scope).ok());
    let instance = match &lease {
        Some(lease) => lease.origin.instance.clone(),
        None => random_id().map_err(|_| "Não foi possível identificar a sessão.".to_string())?,
    };
    let mut lifetime = Lifetime::new(mcp.inner().clone(), &instance)?;
    let dir = lifetime.dir.clone();
    let events_file = activity::events_file(&instance);
    let status_line_file = dir.join("statusline.json");
    let endpoint = port.zip(lease.as_ref());
    let consult = lease.as_ref().is_some_and(|l| mcp.consultations.offers(&l.origin));
    if agent && endpoint.is_none() {
        warn("Servidor local indisponível. Use o terminal para acompanhar e responder.");
    }
    let github_header = lease.as_ref().and_then(|l| l.github.as_ref()).and_then(|key| lifetime.header(Purpose::GithubHeaders, key));
    if github_header.is_none() && external.iter().any(|e| e.github_base.is_some()) {
        external.retain(|e| e.github_base.is_none());
        warn("GitHub indisponível nesta aba. Confira a conexão e reabra a aba.");
    }
    let mut claude_mcp = None;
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
            let header = lease.as_ref().and_then(|l| lifetime.header(Purpose::Hooks, &l.hooks));
            if endpoint.is_some() && header.is_none() {
                warn("Hooks do Codex indisponíveis. Acompanhe pelo terminal.");
            }
            let endpoint = endpoint.map(|(port, _)| crate::codex::Endpoint { port, header: header.as_deref(), session_id: &id, consult });
            let prompt = match context.filter(|c| !c.trim().is_empty()) {
                Some(text) => {
                    let f = lifetime.save_context(&text)?;
                    prompt_with_context(prompt, Some(&hook_path(&f, cfg!(windows))))
                }
                None => prompt_with_context(prompt, None),
            };
            let resume = resume.filter(|r| activity::is_session_id(&r.session_id));
            let resumed = resume.as_ref().filter(|r| crate::codex::conversation_exists(r, crate::codex::codex_home().as_deref()));
            if resume.is_some() && resumed.is_none() {
                let _ = app.emit(
                    "pty://output",
                    OutputEvent { id: id.clone(), data: "\x1b[2mA conversa anterior desta aba não foi encontrada. Abrindo uma nova.\x1b[0m\r\n".into(), n: None },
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
            c
        }
        None => {
            let settings = dir.join("settings.json");
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
            let user_sl = activity::user_status_line(std::path::Path::new(&cwd), home.as_deref());
            let hook = endpoint.map(|(port, l)| activity::HookEndpoint { port, token: l.hooks.clone(), session_id: id.clone() });
            let auto_mode = grant.as_ref().map(|g| &g.auto_mode);
            std::fs::write(&settings, activity::hooks_settings(user_sl.as_ref(), hook.as_ref(), auto_mode, consult)).map_err(|e| e.to_string())?;
            // MCP do app: o Claude da sessão pode abrir tarefas, ver sessões e ajustar receitas.
            claude_mcp = endpoint.and_then(|(port, lease)| {
                let config = crate::mcp::mcp_config(port, &lease.tools, &id, &external, github_header.as_deref());
                let path = lifetime.save_mcp(config);
                if path.is_none() { warn("MCP local indisponível. O terminal continua disponível."); }
                path
            });
            // Descrição da origem (issue do Jira/GitHub) vai num arquivo, não
            // na linha de comando: pode ser longa e ter várias linhas.
            let prompt = match context.filter(|c| !c.trim().is_empty()) {
                Some(text) => {
                    let f = lifetime.save_context(&text)?;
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
                    OutputEvent { id: id.clone(), data: "\x1b[2mA conversa anterior desta aba não foi encontrada. Abrindo uma nova.\x1b[0m\r\n".into(), n: None },
                );
            }
            let prompt = match &resume { Some(r) => r.followup.clone(), None => prompt };
            let mut claude = claude_argv(
                extra_args.as_deref().unwrap_or(""),
                &settings.to_string_lossy(),
                claude_mcp.as_deref(),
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
    tab_env(&mut cmd, env, consult, claude_mcp.as_deref());
    cmd.env_remove(crate::codex::TOKEN_ENV);
    if codex.is_some() && let Some(l) = lease.as_ref() {
        cmd.env(crate::codex::TOKEN_ENV, &l.tools);
    }
    cmd.env("CLAUDE_WORKSPACE_EVENTS", hook_path(&events_file, cfg!(windows)));
    cmd.env("CLAUDE_WORKSPACE_STATUSLINE", hook_path(&status_line_file, cfg!(windows)));
    let output = Arc::new(AtomicU64::new(0));
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    // Do not run a profile or CLI before attaching its PowerShell to the job.
    #[cfg(windows)]
    let ready_file = dir.join("ready");
    #[cfg(windows)]
    if gated {
        let args = cmd.get_argv_mut();
        let body = if args.len() == 2 {
            args.push("-NoExit".into());
            args.push("-Command".into());
            String::new()
        } else {
            args.pop().unwrap().to_string_lossy().into_owned()
        };
        args.insert(1, "-NoProfile".into());
        let prefix = format!(
            "$limit = [DateTime]::UtcNow.AddSeconds(30); while (![IO.File]::Exists({})) {{ if ([DateTime]::UtcNow -gt $limit) {{ exit 1 }}; [Threading.Thread]::Sleep(20) }}; \
             {PROFILE_LOADER}",
            ps_quote(&ready_file.to_string_lossy()));
        args.push(format!("{prefix}{body}").into());
    }
    opening.commit(|| {
        let child = pair.slave.spawn_command(cmd)
            .map_err(|_| format!("Não foi possível iniciar {program}."))?;
        usage.proven = false;
        #[cfg(windows)]
        let job = child.as_raw_handle().filter(|_| gated).and_then(|handle| {
            // SAFETY: child owns the handle through this call.
            unsafe { crate::review_runner::job::attach_handle(handle) }.ok()
        });
        #[cfg(windows)]
        if gated && let Err(error) = open_gate(&ready_file, agent, job.is_some()) {
            let mut child = child;
            if child.kill().is_ok() && child.wait().is_ok() && job.is_none() {
                // The bootstrap exited without allowing a profile or CLI to run.
                usage.proven = true;
            }
            drop(usage);
            return Err(error);
        }
        lifetime.started();
        state.sessions.lock().unwrap().insert(key.clone(), Session {
            usage: Some(usage), ready: false, touched: false, output: output.clone(),
            coordinator: grant.as_ref().and_then(|g| g.coordinator.clone()).filter(|owner| owner != &id),
            #[cfg(windows)]
            job,
            #[cfg(windows)]
            agent,
            lifetime, launch, master: pair.master, writer, child,
        });
        Ok(())
    })?;
    drop(pair.slave);
    let mut reader = reader;

    // Observa os arquivos escritos pelos hooks e pela statusLine.
    // O histórico do Codex tem outro formato: a aba dele fica só no terminal.
    let chat = codex.is_none();
    let codex_effort = codex.as_ref().and_then(|c| c.effort.clone()).filter(|e| crate::codex::valid_effort(e));
    {
        let key = key.clone();
        let instance = instance.clone();
        let app = app.clone();
        let id = id.clone();
        let sessions = state.sessions.clone();
        let manager = state.inner().clone();
        let stopping = state.stopping.clone();
        thread::spawn(move || {
            let mut offset = 0u64;
            let mut current = Activity::default();
            let mut last_sl: Option<std::time::SystemTime> = None;
            // Histórico da conversa (visão de chat): arquivo e posição lida.
            let mut transcript: Option<std::path::PathBuf> = None;
            let mut reader = crate::transcript::Transcript::default();
            let mut replay = false;
            // Codex não tem statusLine: o modelo vem nos próprios hooks.
            let mut codex_model: Option<String> = None;
            loop {
                // Detecta o fim do processo aqui também: no Windows a leitura
                // do terminal não termina sozinha quando o processo sai.
                let exited = {
                    let mut map = sessions.lock().unwrap();
                    match map.get_mut(&key).filter(|s| s.lifetime.instance == instance) {
                        None => break,
                        Some(s) => matches!(s.child.try_wait(), Ok(Some(_))),
                    }
                };
                if exited {
                    let removed = {
                        let mut map = sessions.lock().unwrap();
                        let removed = take_current(&mut map, &key, &instance, |s| &s.lifetime.instance);
                        if removed.is_some() { stopping.lock().unwrap().insert(key.clone()); }
                        removed
                    };
                    if let Some(s) = removed {
                        s.lifetime.state.revoke(&instance);
                        match manager.complete_stop(&key, s, Ok(()), false) {
                            Ok(()) => { let _ = app.emit("pty://exit", ExitEvent { id: id.clone() }); }
                            Err(e) => { let _ = app.emit("pty://output", OutputEvent { id: id.clone(), data: format!("\r\n{e}\r\n"), n: None }); }
                        }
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
                            reader = crate::transcript::Transcript::default();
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
                    let entries = reader.read(path);
                    // Em lotes, para o histórico de um --resume longo não travar a tela.
                    for chunk in entries.chunks(200) {
                        let _ = app.emit("pty://transcript", TranscriptEvent { id: id.clone(), reset: false, replay, entries: chunk.to_vec() });
                    }
                    if reader.offset > 0 {
                        replay = false;
                    }
                }
                if changed {
                    if let Some(s) = sessions.lock().unwrap().get_mut(&key).filter(|s| s.lifetime.instance == instance) {
                        s.ready = agent && chat && current.claude_session.is_some() &&
                            matches!(current.status, activity::Status::Idle | activity::Status::Finished);
                    }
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
        });
    }

    let sessions = state.sessions.clone();
    let manager = state.inner().clone();
    let stopping = state.stopping.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = decode_chunk(&mut pending, &buf[..n]);
                    if !data.is_empty() {
                        // Antes do aviso: um Enter do Maestro não pode sair com a tela atrasada.
                        let n = Some(output.fetch_add(1, Ordering::SeqCst) + 1);
                        let _ = app.emit("pty://output", OutputEvent { id: id.clone(), data, n });
                    }
                }
            }
        }
        // Só quem tira a sessão do mapa avisa o fim, para não avisar duas vezes.
        let removed = {
            let mut map = sessions.lock().unwrap();
            let removed = take_current(&mut map, &key, &instance, |s| &s.lifetime.instance);
            if removed.is_some() { stopping.lock().unwrap().insert(key.clone()); }
            removed
        };
        if let Some(mut s) = removed {
            s.lifetime.state.revoke(&instance);
            let result = s.child.wait().map(|_| ()).map_err(|e| e.to_string());
            match manager.complete_stop(&key, s, result, false) {
                Ok(()) => { let _ = app.emit("pty://exit", ExitEvent { id }); }
                Err(e) => { let _ = app.emit("pty://output", OutputEvent { id, data: format!("\r\n{e}\r\n"), n: None }); }
            }
        }
    });
    Ok(true)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn pty_write(window: tauri::WebviewWindow, launch: String, app: AppHandle, state: State<'_, PtyManager>, id: String, data: String, automatic: Option<bool>, origin: Option<crate::worktree_close::Caller>) -> Result<(), String> {
    let mut sessions = state.sessions.lock().unwrap();
    let s = sessions.get_mut(&format!("{}:{id}", window.label())).filter(|s| s.launch == launch).ok_or("sessão não encontrada")?;
    if automatic == Some(true) || origin.is_some() {
        if let Some(call) = origin {
            let tab = s.lifetime.state.caller_tab(call.request_id, &call.instance, window.label())
                .ok_or("O pedido foi encerrado.")?;
            if s.coordinator.as_ref().is_some_and(|owner| owner != &tab) {
                return Err("A origem não é a coordenadora deste PDD.".into());
            }
        }
        if !s.automatic_ready() { return Err("Agente indisponível. Confira o terminal.".into()); }
        crate::automation_pause::check(&app)?;
    }
    // O foco da aba não muda a caixa.
    if data != "\x1b[I" && data != "\x1b[O" { s.touched = true; }
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(window: tauri::WebviewWindow, launch: String, state: State<'_, PtyManager>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = state.sessions.lock().unwrap();
    let s = sessions.get(&format!("{}:{id}", window.label())).filter(|s| s.launch == launch).ok_or("sessão não encontrada")?;
    s.master
        .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

const CLOSING: &str = "PTY_CLOSING";

#[tauri::command(async)]
pub fn pty_kill(window: tauri::WebviewWindow, launch: String, state: State<'_, PtyManager>, id: String,
    mcp: State<'_, crate::mcp::McpState>, origin: Option<crate::worktree_close::Caller>, keep_worktree: Option<bool>) -> Result<(), String> {
    if let Some(call) = origin { call.check(&mcp, window.label())?; }
    let key = format!("{}:{id}", window.label());
    if state.kill(&key, &launch, keep_worktree.unwrap_or(false))? {
        let _ = Target { window, launch }.emit("pty://exit", ExitEvent { id });
    }
    Ok(())
}

impl PtyManager {
    fn kill(&self, key: &str, launch: &str, keep: bool) -> Result<bool, String> {
        if self.cancel(key, launch) { return Ok(false); }
        let session = {
            let mut sessions = self.sessions.lock().unwrap();
            // The reader may already have taken this launch. Never kill its successor.
            let Some(s) = take_current(&mut sessions, key, launch, |s| &s.launch) else {
                return if self.stopping.lock().unwrap().contains(key) { Err(CLOSING.into()) } else { Ok(false) };
            };
            self.stopping.lock().unwrap().insert(key.into());
            s
        };
        session.lifetime.state.revoke(&session.lifetime.instance);
        self.finish_stop(key, session, keep)?;
        Ok(true)
    }

    fn finish_stop(&self, key: &str, mut session: Session, keep: bool) -> Result<(), String> {
        let result = stop(&mut session).and_then(|_| session.child.wait().map(|_| ()).map_err(|e| e.to_string()));
        self.complete_stop(key, session, result, keep)
    }

    fn complete_stop(&self, key: &str, mut session: Session, result: Result<(), String>, keep: bool) -> Result<(), String> {
        let result = result.and_then(|_| session.exited(keep));
        if result.is_err() {
            // Preserve the revoked handle for another explicit stop, never a second process.
            let mut sessions = self.sessions.lock().unwrap();
            sessions.insert(key.into(), session);
            self.stopping.lock().unwrap().remove(key);
        } else {
            drop(session);
            self.stopping.lock().unwrap().remove(key);
        }
        result
    }

    fn begin(&self, key: &str, launch: &str) -> Result<Opening<'_>, String> {
        let mut opening = self.opening.lock().unwrap();
        if self.exiting.load(std::sync::atomic::Ordering::Acquire) { return Err(CLOSING.into()); }
        let sessions = self.sessions.lock().unwrap();
        if opening.contains_key(key) || sessions.contains_key(key) {
            return Err("O terminal desta aba já está aberto.".into());
        }
        if self.stopping.lock().unwrap().contains(key) { return Err(CLOSING.into()); }
        opening.insert(key.into(), launch.into());
        Ok(Opening { state: self, key: key.into(), launch: launch.into() })
    }

    fn cancel(&self, key: &str, launch: &str) -> bool {
        take_current(&mut self.opening.lock().unwrap(), key, launch, |value| value).is_some()
    }

    pub fn close_window(&self, window: &str) {
        self.close_matching(&format!("{window}:"));
    }

    pub fn shutdown(&self) {
        self.exiting.store(true, std::sync::atomic::Ordering::Release);
        self.close_matching("");
        self.finish_closing();
    }

    fn close_matching(&self, prefix: &str) {
        let closing: Vec<_> = {
            let mut opening = self.opening.lock().unwrap();
            opening.retain(|key, _| !key.starts_with(prefix));
            let mut sessions = self.sessions.lock().unwrap();
            let mut stopping = self.stopping.lock().unwrap();
            let removed: Vec<_> = sessions.extract_if(|key, _| key.starts_with(prefix)).collect();
            stopping.extend(removed.iter().map(|(key, _)| key.clone()));
            removed
        };
        if closing.is_empty() { return; }
        for (_, s) in &closing { s.lifetime.state.revoke(&s.lifetime.instance); }
        // Wait for the terminal and its descendants off the window thread. Join at app exit.
        let mut workers = self.closing.lock().unwrap();
        workers.retain(|w| !w.is_finished());
        for (key, session) in closing {
            let manager = self.clone();
            workers.push(thread::spawn(move || { let _ = manager.finish_stop(&key, session, false); }));
        }
    }

    pub fn finish_closing(&self) {
        for worker in self.closing.lock().unwrap().drain(..) { let _ = worker.join(); }
    }
}

fn stop(s: &mut Session) -> Result<(), String> {
    if matches!(s.child.try_wait(), Ok(Some(_))) { return Ok(()); }
    // Stop the owned shell first. complete_stop then checks its agent workers.
    if let Err(e) = s.child.kill() && !matches!(s.child.try_wait(), Ok(Some(_))) {
        return Err(e.to_string());
    }
    #[cfg(windows)]
    if s.child.process_id().is_some() {
        for _ in 0..100 {
            if matches!(s.child.try_wait(), Ok(Some(_))) { return Ok(()); }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        return Err("Não foi possível confirmar a saída do terminal. A pasta foi mantida.".into());
    }
    Ok(())
}

#[cfg(all(test, windows))]
#[path = "pty_windows_tests.rs"]
mod windows_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_claude_tabs_offering_consultations_keep_mcp_in_the_foreground() {
        let key = "CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS";
        let parent = std::env::var_os(key);
        let claude = Some("mcp.json");
        // Codex can also consult, but only a Claude tab gets a local MCP config file.
        for (consult, config, expected) in [(false, claude, "30000"), (true, None, "30000"), (true, claude, "0")] {
            let mut cmd = CommandBuilder::new("fixture");
            tab_env(&mut cmd, Some(HashMap::from([(key.into(), "30000".into())])), consult, config);
            assert_eq!(cmd.get_env(key), Some(std::ffi::OsStr::new(expected)));
        }
        let mut cmd = CommandBuilder::new("fixture");
        cmd.env_remove(key);
        tab_env(&mut cmd, None, false, None);
        assert!(cmd.get_env(key).is_none());
        tab_env(&mut cmd, None, true, claude);
        assert_eq!(cmd.get_env(key), Some(std::ffi::OsStr::new("0")));
        assert_eq!(std::env::var_os(key), parent);
    }

    #[test]
    fn spawn_rejects_codex_outside_personal() {
        assert!(check_agent("com.claudeworkspace.app", true).is_ok());
        for edition in ["com.maestro.me", "unknown", ""] {
            assert!(check_agent(edition, true).is_err());
        }
        assert!(check_agent("com.maestro.me", false).is_ok());
    }

    #[test]
    fn cancelled_opening_cannot_install_a_pty_or_cancel_its_replacement() {
        let state = PtyManager::default();
        let key = "main:tab";
        let first = state.begin(key, "first").unwrap();
        assert!(state.begin(key, "second").is_err());
        assert!(state.cancel(key, "first"));
        let next = state.begin(key, "second").unwrap();
        assert!(first.commit(|| panic!("cancelled")).is_err());
        assert!(!state.cancel(key, "first"));
        assert!(next.commit(|| Ok(())).is_ok());
        let last = state.begin(key, "third").unwrap();
        state.close_window("main");
        assert!(last.commit(|| panic!("window closed")).is_err());
    }

    #[test]
    fn failed_mcp_config_revokes_tools_and_helper_but_keeps_hooks() {
        use crate::mcp_identity::{Purpose, fake_scope};
        let state = crate::mcp::McpState::default();
        let lease = state.registry.lock().unwrap().issue(fake_scope("tab")).unwrap();
        let guard = Lifetime::new(state.clone(), &lease.origin.instance).unwrap();
        let helper = lease.github.as_ref().unwrap();
        guard.header(Purpose::GithubHeaders, helper).unwrap();
        let collision = guard.dir.join("mcp.json");
        std::fs::create_dir(&collision).unwrap();
        let path = guard.save_mcp("fake".into());
        assert!(path.is_none());
        let key = "CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS";
        let mut cmd = CommandBuilder::new("fixture");
        cmd.env_remove(key);
        tab_env(&mut cmd, None, true, path.as_deref());
        assert!(cmd.get_env(key).is_none(), "no consultation tools without the local MCP config");
        std::fs::remove_dir(collision).unwrap();
        assert!(!guard.dir.join("github.header").exists());
        let reg = state.registry.lock().unwrap();
        assert!(reg.resolve(&lease.tools, Purpose::Tools).is_err());
        assert!(reg.resolve(helper, Purpose::GithubHeaders).is_err());
        assert!(reg.resolve(&lease.hooks, Purpose::Hooks).is_ok());
    }

    #[test]
    fn task_reference_survives_terminal_exit() {
        let state = crate::mcp::McpState::default();
        let open = || Lifetime::new(state.clone(), &crate::mcp_identity::random_id().unwrap()).unwrap();
        let mut first = open();
        let path = first.save_context("first").unwrap();
        first.started();
        drop(first);
        let mut next = open();
        let other = next.save_context("second").unwrap();
        drop(next);
        assert!(!other.exists(), "failed spawn must discard the description");
        let text = std::fs::read_to_string(&path).ok();
        let _ = std::fs::remove_file(path);
        assert_eq!(text.as_deref(), Some("first"));
    }

    #[test]
    fn kill_after_reader_exit_is_idempotent() {
        let state = PtyManager::default();
        assert!(state.kill("main:id", "done", false).is_ok());
        let next = state.begin("main:id", "next").unwrap();
        assert!(state.kill("main:id", "done", false).is_ok());
        next.commit(|| Ok(())).unwrap();
    }

    struct ObservedChild(Box<dyn Fn() + Send + Sync>);
    impl std::fmt::Debug for ObservedChild {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("ObservedChild") }
    }
    impl portable_pty::ChildKiller for ObservedChild {
        fn kill(&mut self) -> std::io::Result<()> { (self.0)(); Ok(()) }
        fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> { unreachable!() }
    }
    impl Child for ObservedChild {
        fn try_wait(&mut self) -> std::io::Result<Option<portable_pty::ExitStatus>> { Ok(None) }
        fn wait(&mut self) -> std::io::Result<portable_pty::ExitStatus> { Ok(portable_pty::ExitStatus::with_exit_code(0)) }
        fn process_id(&self) -> Option<u32> { None }
        #[cfg(windows)]
        fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> { None }
    }

    pub(super) fn observe_kill(manager: &PtyManager) -> std::sync::mpsc::Receiver<(bool, bool)> {
        let state = crate::mcp::McpState::default();
        let lease = state.registry.lock().unwrap().issue(crate::mcp_identity::fake_scope("tab")).unwrap();
        let lifetime = Lifetime::new(state, &lease.origin.instance).unwrap();
        let sessions = manager.sessions.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let child = Box::new(ObservedChild(Box::new(move || {
            tx.send((lease.origin.active(), sessions.try_lock().is_ok())).unwrap();
        })));
        let pair = native_pty_system().openpty(PtySize::default()).unwrap();
        let writer = pair.master.take_writer().unwrap();
        manager.sessions.lock().unwrap().insert("main:tab".into(), Session {
            usage: None, ready: false, touched: false, output: Default::default(), coordinator: None,
            #[cfg(windows)]
            job: None,
            #[cfg(windows)]
            agent: true,
            lifetime, launch: "one".into(), writer, master: pair.master, child,
        });
        rx
    }

    #[test]
    fn individual_close_revokes_before_kill_and_frees_the_tab() {
        let manager = PtyManager::default();
        let rx = observe_kill(&manager);
        assert!(!manager.kill("main:tab", "old", false).unwrap());
        assert!(rx.try_recv().is_err());
        assert!(manager.kill("main:tab", "one", false).unwrap());
        assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), (false, true));
        let next = manager.begin("main:tab", "two").unwrap();
        next.commit(|| Ok(())).unwrap();
    }

    #[test]
    fn automatic_input_requires_live_agent_for_both_steps() {
        let manager = PtyManager::default();
        let _observed = observe_kill(&manager);
        let mut sessions = manager.sessions.lock().unwrap();
        let session = sessions.get_mut("main:tab").unwrap();
        session.ready = true;
        // Stale hook, but the job has no living CLI.
        assert!(!session.automatic_ready());
        session.ready = false;
        assert!(!session.automatic_ready());
    }

    #[test]
    fn writing_for_the_person_needs_the_same_opening_and_its_live_agent() {
        let manager = PtyManager::default();
        let _observed = observe_kill(&manager);
        let instance = manager.sessions.lock().unwrap()["main:tab"].lifetime.instance.clone();
        let mut to = crate::mcp_identity::Registry::default().issue(crate::mcp_identity::fake_scope("tab")).unwrap().origin;
        let mut never = |_: bool, _: crate::agent_consult::Now| -> Result<String, Refused> { panic!("decided without a terminal") };
        // The same tab, opened again.
        to.scope.launch = "one".into();
        assert_eq!(manager.type_for(&to, &mut never), Err(Refused::Revoked));
        to.instance = instance;
        to.scope.launch = "old".into();
        assert_eq!(manager.type_for(&to, &mut never), Err(Refused::Revoked));
        // The shell is there, but no CLI lives in it.
        to.scope.launch = "one".into();
        manager.sessions.lock().unwrap().get_mut("main:tab").unwrap().ready = true;
        assert_eq!(manager.type_for(&to, &mut never), Err(Refused::NotReady));
    }

    #[cfg(windows)]
    #[test]
    fn agent_needs_tracking_before_launch_but_manual_shell_remains_available() {
        let gate = std::env::temp_dir().join(format!("ready-{}", crate::mcp_identity::random_id().unwrap()));
        let blocked = open_gate(&gate, true, false).is_err() && !gate.exists();
        if !blocked { let _ = std::fs::remove_file(&gate); }
        open_gate(&gate, false, false).unwrap();
        std::fs::remove_file(&gate).unwrap();
        open_gate(&gate, true, true).unwrap();
        std::fs::remove_file(&gate).unwrap();
        assert!(blocked);
    }

    #[cfg(windows)]
    #[test]
    fn profile_failure_does_not_skip_later_commands() {
        let file = std::env::temp_dir().join(format!("profile-{}.ps1", crate::mcp_identity::random_id().unwrap()));
        for shell in ["powershell.exe".to_string(), find_powershell()] {
            for failure in ["Missing-MaestroFixtureCommand", "[int]::Parse('bad')"] {
                std::fs::write(&file, format!("$before='A'; {failure}; $after='B'; function Test-MaestroFixture {{ 'C' }}")).unwrap();
                let command = format!("$PROFILE = @{{CurrentUserCurrentHost={}}}; {PROFILE_LOADER} [Console]::WriteLine('cli:' + $before + $after + (Test-MaestroFixture))",
                    ps_quote(&file.to_string_lossy()));
                let out = crate::hidden_command(&shell).args(["-NoProfile","-NonInteractive","-Command",&command]).output().unwrap();
                std::fs::remove_file(&file).unwrap();
                assert!(String::from_utf8_lossy(&out.stdout).contains("cli:ABC"), "{shell} {failure}");
                if failure.starts_with("Missing-") {
                    assert!(String::from_utf8_lossy(&out.stderr).contains(failure), "{shell} lost the original error");
                }
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn profile_failure_keeps_the_launcher_available() {
        let file = std::env::temp_dir().join(format!("profile-{}.ps1", crate::mcp_identity::random_id().unwrap()));
        for failure in ["throw 'teste'", "$ErrorActionPreference='Stop'; Write-Error 'teste'"] {
            std::fs::write(&file, failure).unwrap();
            let command = format!("$PROFILE = @{{CurrentUserCurrentHost={}}}; {PROFILE_LOADER} [Console]::WriteLine('fixture-cli')",
                ps_quote(&file.to_string_lossy()));
            let out = crate::hidden_command("powershell.exe").args(["-NoProfile","-NonInteractive","-Command",&command]).output().unwrap();
            std::fs::remove_file(&file).unwrap();
            assert!(String::from_utf8_lossy(&out.stderr).contains("Falha ao carregar perfil"));
            assert!(String::from_utf8_lossy(&out.stdout).contains("fixture-cli"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn conpty_close_must_account_for_hidden_agent_children() {
        use crate::review_runner::job;
        let manager = PtyManager::default();
        let _observed = observe_kill(&manager);
        let mut session = manager.sessions.lock().unwrap().remove("main:tab").unwrap();
        let dir = session.lifetime.dir.clone();
        let ready = dir.join("ready");
        let marker = dir.join("child.pid");
        // Use three levels, with a synthetic CLI launching a separate hidden worker.
        use base64::Engine;
        let fake_cli = format!(
            "$p = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 30'; \
             [IO.File]::WriteAllText({}, [string]$p.Id); Start-Sleep -Seconds 30", ps_quote(&marker.to_string_lossy()));
        let encoded = base64::engine::general_purpose::STANDARD.encode(fake_cli.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
        let script = format!(
            "while (![IO.File]::Exists({})) {{ Start-Sleep -Milliseconds 20 }}; \
             powershell.exe -NoProfile -NonInteractive -EncodedCommand {encoded}",
             ps_quote(&ready.to_string_lossy()));
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &script]);
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let output = Arc::new(Mutex::new(String::new()));
        let transcript = output.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 { break; }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                if chunk.contains("\x1b[6n") { let _ = writer.write_all(b"\x1b[1;1R"); }
                transcript.lock().unwrap().push_str(&chunk);
            }
        });
        session.master = pair.master;
        session.child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        // SAFETY: session owns this shell throughout assignment.
        let group = unsafe { job::attach_handle(session.child.as_raw_handle().unwrap()) }.unwrap();
        session.job = Some(group.try_clone().unwrap());
        std::fs::write(&ready, "").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        while !marker.exists() && std::time::Instant::now() < deadline { thread::sleep(Duration::from_millis(25)); }
        if !marker.exists() {
            job::finish(&group);
            panic!("no child process: {}", output.lock().unwrap());
        }
        let initial = job::names(&group);
        manager.sessions.lock().unwrap().insert("main:tab".into(), session);
        let result = manager.kill("main:tab", "one", false);
        let survivors = job::names(&group);
        job::finish(&group);
        result.unwrap();
        assert_eq!(initial.iter().filter(|n| n.to_ascii_lowercase().contains("powershell.exe")).count(), 3, "{initial:?}");
        assert!(!survivors.iter().any(|n| n.to_ascii_lowercase().contains("powershell.exe")), "unexpected survivors: {survivors:?}");
    }

    #[cfg(windows)]
    #[test]
    fn editor_terminal_survives_but_hidden_worker_outside_name_list_stops() {
        use std::process::Stdio;
        use std::io::BufRead;
        use std::os::windows::io::AsRawHandle;
        use crate::review_runner::job;
        // Simulate a launcher with an independent editor, its terminal and a detached worker.
        use base64::Engine;
        let temp = std::env::temp_dir().join(format!("editor-{}",crate::mcp_identity::random_id().unwrap()));
        let editor = format!("Add-Type -AssemblyName System.Windows.Forms; $form=New-Object Windows.Forms.Form; $null=$form.Handle; \
            $terminal=Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile -Command Start-Sleep 30'; \
            [IO.File]::WriteAllText({}, [string]$terminal.Id); Start-Sleep 30", ps_quote(&temp.to_string_lossy()));
        let encoded = base64::engine::general_purpose::STANDARD.encode(editor.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
        let script = format!("[Console]::ReadLine() | Out-Null; \
            $editor=Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile -STA -EncodedCommand {encoded}'; \
            $worker=Start-Process ping.exe -PassThru -WindowStyle Hidden -ArgumentList '-n 30 127.0.0.1'; \
            [Console]::WriteLine([string]$worker.Id); Start-Sleep 30");
        let mut shell = crate::hidden_command("powershell.exe").args(["-NoProfile", "-Command", &script])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        // SAFETY: the shell is owned throughout the test.
        let group = unsafe { job::attach_handle(AsRawHandle::as_raw_handle(&shell)) }.unwrap();
        shell.stdin.take().unwrap().write_all(b"go\r\n").unwrap();
        let mut line = String::new();
        std::io::BufReader::new(shell.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let terminal = loop {
            if let Ok(pid) = std::fs::read_to_string(&temp) && !pid.is_empty() { break pid; }
            if std::time::Instant::now() >= deadline { job::finish(&group); panic!("editor fixture failed"); }
            thread::sleep(Duration::from_millis(50));
        };
        std::fs::remove_file(&temp).unwrap();
        let initial = job::names(&group);
        shell.kill().unwrap();
        shell.wait().unwrap();
        let result = job::stop_workers(&group, std::os::windows::io::AsHandle::as_handle(&shell), false);
        let after = job::names(&group);
        job::finish(&group);
        result.unwrap();
        let running = |names: &[String], id: &str| names.iter().any(|n| n.ends_with(&format!("(PID {id})")));
        assert!(running(&initial, &terminal) && running(&initial, line.trim()), "{initial:?}");
        assert!(running(&after, &terminal) && !running(&after, line.trim()), "editor terminal {terminal}, worker {line}, before {initial:?}, after {after:?}");
    }

    #[cfg(windows)]
    #[test]
    fn tracking_does_not_terminate_a_window_on_drop() {
        use std::process::Stdio;
        use std::io::BufRead;
        use std::os::windows::io::AsRawHandle;
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-STA", "-Command",
                "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $form=New-Object Windows.Forms.Form; [Console]::WriteLine($form.Handle.ToInt64()); [Console]::ReadLine() | Out-Null; $form.Dispose(); [Console]::WriteLine('disposed')"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        // SAFETY: the test owns this process until wait.
        let job = unsafe { crate::review_runner::job::attach_handle(AsRawHandle::as_raw_handle(&child)) }.unwrap();
        let mut line = String::new();
        let mut reader = std::io::BufReader::new(child.stdout.take().unwrap());
        reader.read_line(&mut line).unwrap();
        assert_ne!(line.trim().parse::<i64>().unwrap(), 0);
        crate::review_runner::job::stop_workers(&job, std::os::windows::io::AsHandle::as_handle(&child), false).unwrap();
        drop(job);
        drop(child.stdin.take());
        let status = child.wait().unwrap();
        line.clear();
        reader.read_line(&mut line).unwrap();
        assert_eq!(line.trim(), "disposed", "window terminated before cleanup: {status}");
    }

    #[cfg(windows)]
    #[test]
    fn isolated_review_job_ends_its_descendants() {
        use std::process::Stdio;
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "if ([Console]::ReadLine() -eq 'go') { Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -Command Start-Sleep 15' }"])
            .stdin(Stdio::piped()).spawn().unwrap();
        let job = crate::review_runner::job::attach(&child).unwrap();
        child.stdin.take().unwrap().write_all(b"go\r\n").unwrap();
        assert!(child.wait().unwrap().success());
        assert!(crate::review_runner::job::active(&job).is_some_and(|n| n > 0));
        assert!(!crate::review_runner::job::has_agent(&job));
        assert!(crate::review_runner::job::finish(&job));
        assert_eq!(crate::review_runner::job::active(&job), Some(0));
    }

    #[test]
    fn duplicate_close_reports_in_progress_until_exit() {
        let manager = PtyManager::default();
        let _rx = observe_kill(&manager);
        let (started, starting) = std::sync::mpsc::channel();
        let (resume, wait) = std::sync::mpsc::channel();
        let wait = Mutex::new(wait);
        manager.sessions.lock().unwrap().get_mut("main:tab").unwrap().child = Box::new(ObservedChild(Box::new(move || {
            started.send(()).unwrap();
            wait.lock().unwrap().recv_timeout(Duration::from_secs(5)).unwrap();
        })));
        let first = manager.clone();
        let worker = thread::spawn(move || first.kill("main:tab", "one", false));
        starting.recv_timeout(Duration::from_secs(3)).unwrap();
        let duplicate = manager.kill("main:tab", "one", false);
        let overlap = manager.begin("main:tab", "replacement").err();
        let independent = manager.begin("main:other", "other").is_ok();
        resume.send(()).unwrap();
        assert_eq!(worker.join().unwrap(), Ok(true));
        assert_eq!(duplicate, Err(CLOSING.to_owned()));
        assert_eq!(overlap.as_deref(), Some(CLOSING));
        assert!(independent && starting.try_recv().is_err());
        let next = manager.begin("main:tab", "replacement").unwrap();
        assert_eq!(manager.kill("main:tab", "one", false), Ok(false));
        next.commit(|| Ok(())).unwrap();
    }

    #[test]
    fn reloading_cannot_spawn_over_a_still_closing_terminal() {
        let manager = PtyManager::default();
        let _rx = observe_kill(&manager);
        let (started, starting) = std::sync::mpsc::channel();
        let (resume, wait) = std::sync::mpsc::channel();
        let wait = Mutex::new(wait);
        manager.sessions.lock().unwrap().get_mut("main:tab").unwrap().child = Box::new(ObservedChild(Box::new(move || {
            started.send(()).unwrap();
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(5));
        })));
        manager.close_window("main");
        starting.recv_timeout(Duration::from_secs(3)).unwrap();
        let overlap = manager.begin("main:tab", "replacement").err();
        assert!(manager.begin("main:other", "other").is_ok());
        resume.send(()).unwrap();
        manager.finish_closing();
        assert_eq!(overlap.as_deref(), Some(CLOSING));
        assert!(manager.begin("main:tab", "replacement").is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn update_shutdown_reaps_open_sessions_and_settles_the_marker() {
        let manager = PtyManager::default();
        let rx = observe_kill(&manager);
        let repo = crate::git::tests::temp_repo("update-stop");
        let wt = crate::git::worktree_create(repo.to_string_lossy().into_owned(), "test".into(), None,None,None,None,None).unwrap();
        let folder = std::path::Path::new(&wt.path).canonicalize().unwrap();
        let marker = crate::worktree_close::marker_file(&folder).unwrap();
        let usage = crate::worktree_close::enter(&wt.path, "main:tab", "one").unwrap();
        manager.sessions.lock().unwrap().get_mut("main:tab").unwrap().usage = Some(usage);
        manager.shutdown();
        crate::worktree_close::finish_closing();
        assert!(manager.begin("main:new","two").is_err());
        let closed = rx.try_recv().is_ok();
        let clean = std::fs::read(&marker).is_ok_and(|b| b == b"0");
        manager.close_window("main");
        manager.finish_closing();
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(closed && clean);
    }

    #[test]
    fn window_revokes_before_kill_outside_session_lock() {
        let manager = PtyManager::default();
        let rx = observe_kill(&manager);
        manager.close_window("main");
        manager.finish_closing();
        assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), (false, true));
    }

    #[test]
    fn unsupported_cleanup_lock_still_allows_a_manual_terminal() {
        let id = crate::mcp_identity::random_id().unwrap();
        let session = Lifetime::with_lock(Default::default(), &id, |_| {
            Err(std::fs::TryLockError::Error(std::io::ErrorKind::Unsupported.into()))
        }).unwrap();
        let dir = session.dir.clone();
        assert!(!dir.join(OWNER).exists());
        drop(session);
        assert!(!dir.exists());
        assert!(Lifetime::with_lock(Default::default(), &id, |_| Err(std::fs::TryLockError::WouldBlock)).is_err());
        let _ = std::fs::remove_file(dir.join(OWNER));
        let _ = std::fs::remove_dir(dir);
    }

    #[test]
    fn cleanup_skips_live_recent_and_unmarked_directories() {
        let root = std::env::temp_dir().join(format!("cleanup-{}", crate::mcp_identity::random_id().unwrap()));
        std::fs::create_dir(&root).unwrap();
        let make = || {
            let dir = root.join(format!("maestro-{}", crate::mcp_identity::random_id().unwrap()));
            std::fs::create_dir(&dir).unwrap();
            std::fs::write(dir.join("mcp.json"), "fake").unwrap();
            dir
        };
        let old = make();
        let live = make();
        let unmarked = make();
        let recent = make();
        let marker = |dir: &std::path::Path, hours: u64| {
            let file = std::fs::File::create_new(dir.join(".maestro-owner-v1")).unwrap();
            file.set_modified(std::time::SystemTime::now() - Duration::from_secs(hours * 3600)).unwrap();
            file
        };
        drop(marker(&old, 48));
        let owner = marker(&live, 48);
        owner.try_lock().unwrap();
        drop(marker(&recent, 1));
        cleanup_stale(&root);
        let result = [old.exists(), live.join("mcp.json").exists(), unmarked.join("mcp.json").exists(), recent.exists()];
        drop(owner);
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(result, [false, true, true, true]);
    }

    #[test]
    fn cleanup_removes_interrupted_status_write() {
        let guard = Lifetime::new(Default::default(), &crate::mcp_identity::random_id().unwrap()).unwrap();
        let dir = guard.dir.clone();
        std::fs::write(dir.join("statusline.json.tmp"), "fake").unwrap();
        drop(guard);
        let left = dir.exists();
        if left { std::fs::remove_dir_all(dir).unwrap(); }
        assert!(!left);
    }

    #[test]
    fn failed_spawn_revokes_lease() {
        let state = crate::mcp::McpState::default();
        let scope = crate::mcp_identity::fake_scope("tab");
        let lease = state.registry.lock().unwrap().issue(scope).unwrap();
        let guard = Lifetime::new(state.clone(), &lease.origin.instance).unwrap();
        let path = guard.dir.clone();
        std::fs::write(path.join("settings.json"), "fake").unwrap();
        drop(guard);
        assert!(!path.exists());
        assert!(!lease.origin.active());
    }

    #[test]
    fn late_reader_cannot_remove_reopened_pty() {
        let mut map = HashMap::from([("tab".to_owned(), "new".to_owned())]);
        assert!(take_current(&mut map, "tab", "old", |value| value).is_none());
        assert!(take_current(&mut map, "tab", "new", |value| value).is_some());
    }

    #[test]
    fn concessao_no_system_prompt() {
        assert!(grant_argv(None).is_empty());
        let vazio = GrantRequest { coordinator: None, auto_mode: serde_json::json!({}), system_prompt: "  ".into() };
        assert!(grant_argv(Some(&vazio)).is_empty());
        let g = GrantRequest { coordinator: None, auto_mode: serde_json::json!({}), system_prompt: "Concessão da aba \"Painel\"\n".into() };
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

    #[cfg(windows)]
    #[test]
    fn windows_codex_keeps_arguments_on_start_and_resume() {
        use crate::codex::{Endpoint, Launch, codex_argv};
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let sample = &cases["codexWindows"];
        let mut endpoint = Endpoint {
            port: sample["port"].as_u64().unwrap() as u16,
            header: Some("C:/Lab com espaço/hooks.header"),
            session_id: sample["session"].as_str().unwrap(),
            consult: true,
        };
        let launch = Launch { effort: Some("high"), ..Default::default() };
        let resume = sample["resume"].as_str().unwrap();

        // The npm launcher forwards to Node. The fake CLI only records its received arguments.
        let dir = std::env::temp_dir().join(format!("cw codex ação {}", crate::mcp_identity::random_id().unwrap()));
        let bin = dir.join("node_modules/@openai/codex/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let shim = dir.join("codex.cmd");
        std::fs::write(bin.join("codex.js"), r#"require("fs").appendFileSync("calls.jsonl", JSON.stringify(process.argv.slice(2)) + "\n")"#).unwrap();
        let path = std::env::var_os("PATH").unwrap();
        let path = std::env::join_paths(std::iter::once(dir.clone()).chain(std::env::split_paths(&path))).unwrap();
        let mut shells = vec![find_powershell()];
        if !is_windows_powershell(&shells[0]) {
            shells.push("powershell.exe".into());
        }
        let run = |shell: &str, argv: &[String], sticky: &[String], legacy_profile: bool| {
            let line = agent_session_argv(argv, sticky, "missing", true, "", shell).pop().unwrap();
            let guard = "if ((Get-Command codex -CommandType Application | Select-Object -First 1).Source -ne $env:TEST_CODEX_SHIM) { exit 2 }";
            let profile = if legacy_profile { "$PSNativeCommandArgumentPassing = 'Legacy';" } else { "" };
            let check = "if ($PSNativeCommandArgumentPassing -ne $before) { exit 3 }";
            let script = format!("{guard}; {profile} $before = $PSNativeCommandArgumentPassing; {line}; {check}; codex resume {resume}; {check}");
            let output = crate::hidden_command(shell)
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .current_dir(&dir)
                .env("PATH", &path)
                .env("TEST_CODEX_SHIM", &shim)
                .env_remove(crate::codex::TOKEN_ENV)
                .output().unwrap();
            assert!(output.status.success(), "{shell} {}: {}", output.status, String::from_utf8_lossy(&output.stderr));
            let calls = std::fs::read_to_string(dir.join("calls.jsonl")).unwrap();
            std::fs::remove_file(dir.join("calls.jsonl")).unwrap();
            calls.lines().map(|line| serde_json::from_str(line).unwrap()).collect::<Vec<Vec<String>>>()
        };
        // Standard npm cmd-shim for @openai/codex on Windows, including CRLF.
        let npm = r#"@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
"#.replace('\n', "\r\n");
        for shell in shells {
            std::fs::write(&shim, &npm).unwrap();
            for (consult, legacy_profile) in [(true, false), (false, false), (true, true)] {
                if legacy_profile && is_windows_powershell(&shell) { continue; }
                endpoint.consult = consult;
                let (argv, sticky) = codex_argv(&launch, Some(&endpoint), None, sample["prompt"].as_str());
                let calls = run(&shell, &argv, &sticky, legacy_profile);
                assert_eq!(calls.len(), 2, "{shell}");
                let mcp = calls[0].iter().find(|arg| arg.starts_with("mcp_servers.")).unwrap();
                assert!(mcp.contains(r#"url="http://127.0.0.1:4321/mcp""#), "{shell}: {mcp}");
                assert_eq!(mcp.contains(r#"ask_agent={approval_mode="approve"}"#), consult);
                assert_eq!(calls[0], argv[1..], "{shell}");
                assert_eq!(&calls[1][..2], ["resume", resume], "{shell}");
                assert_eq!(calls[1][2..], sticky, "{shell}");
            }
            // A wrapper can select a profile even when it targets the same package.
            std::fs::write(&shim, npm.replace(" %*", " --profile team %*")).unwrap();
            let calls = run(&shell, &["codex".into()], &[], false);
            assert_eq!(calls[0], ["--profile", "team"], "{shell}");
            assert_eq!(calls[1], ["--profile", "team", "resume", resume], "{shell}");
        }
        let _ = std::fs::remove_dir_all(dir);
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
    fn compatibility_manual_mode_reaches_claude_before_the_first_prompt() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let extra = cases["manualLaunch"]["args"].as_str().unwrap();
        let argv = claude_argv(extra, "s.json", None, Some("Confira a fatura"));
        assert_eq!(argv, ["claude", "--permission-mode", "default", "--settings", "s.json", "--", "Confira a fatura"]);
        let win = session_argv(&argv, true, "", "pwsh.exe");
        assert!(win[4].contains("& $c.Source '--permission-mode' 'default' '--settings'"));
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
