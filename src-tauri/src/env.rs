//! O que o app precisa no computador da pessoa: Claude Code, Git, Git Bash
//! (Windows), caminhos longos no Git e, opcionais, `gh` e `glab`. Vai no
//! "Copiar diagnóstico" das Configurações e, depois, na tela de primeiro uso.

use std::process::Command;

use serde::Serialize;

use crate::hidden_command;

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    /// Primeira linha de `--version` (ex.: "2.1.326 (Claude Code)").
    pub version: Option<String>,
    /// Onde o executável foi achado, quando dá para saber.
    pub path: Option<String>,
    /// Achado só no lugar padrão do instalador, fora do PATH que o app
    /// recebeu ao abrir: acabou de ser instalado e o app precisa reabrir
    /// para as sessões o acharem.
    #[serde(default)]
    pub needs_restart: bool,
}

/// Login do Claude Code (`claude auth status --json`).
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub logged_in: bool,
    /// E-mail ou tipo de conta, quando o CLI informa.
    pub detail: Option<String>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    /// Ex.: "windows x86_64 · Microsoft Windows [versão 10.0.26100.2605]".
    pub os: String,
    pub claude: Option<Tool>,
    /// None = não deu para saber (CLI antigo ou ausente).
    pub login: Option<Login>,
    pub git: Option<Tool>,
    /// Só no Windows: caminho do bash.exe do Git para Windows.
    pub git_bash: Option<String>,
    /// `git config --global core.longpaths` (None = não definido).
    pub longpaths: Option<bool>,
    pub gh: Option<Tool>,
    pub glab: Option<Tool>,
}

fn first_line(out: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(out);
    text.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string)
}

fn run(mut cmd: Command) -> Option<String> {
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    first_line(&out.stdout)
}

fn version_of(program: &str) -> Option<Tool> {
    let mut cmd = hidden_command(program);
    cmd.arg("--version");
    run(cmd).map(|version| Tool { version: Some(version), path: None, needs_restart: false })
}

fn tool_at(path: String, needs_restart: bool) -> Tool {
    let mut cmd = hidden_command(&path);
    cmd.arg("--version");
    Tool { version: run(cmd), path: Some(path), needs_restart }
}

/// Onde o instalador nativo põe o `claude` (`~/.local/bin`).
fn installer_path() -> Option<String> {
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok()?;
    let file = if cfg!(windows) { r".local\bin\claude.exe" } else { ".local/bin/claude" };
    let path = std::path::Path::new(&home).join(file);
    path.is_file().then(|| path.to_string_lossy().into_owned())
}

/// O `claude` como as sessões acham: no Windows pelo `Get-Command` do
/// PowerShell (pula o claude.ps1), no macOS/Linux pelo shell de login.
fn claude() -> Option<Tool> {
    #[cfg(windows)]
    {
        let mut find = hidden_command("powershell.exe");
        find.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source",
        ]);
        match run(find) {
            Some(path) => Some(tool_at(path, false)),
            None => installer_path().map(|p| tool_at(p, true)),
        }
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut find = hidden_command(&shell);
        find.args(["-l", "-c", "command -v claude"]);
        match run(find) {
            Some(path) => Some(tool_at(path, false)),
            None => installer_path().map(|p| tool_at(p, true)),
        }
    }
}

fn login(claude: &Tool) -> Option<Login> {
    let mut cmd = hidden_command(claude.path.as_deref()?);
    cmd.args(["auth", "status", "--json"]);
    let out = cmd.output().ok()?;
    parse_login(&String::from_utf8_lossy(&out.stdout))
}

/// Lê o JSON do `claude auth status --json`, aceitando camelCase e snake_case.
fn parse_login(text: &str) -> Option<Login> {
    let start = text.find('{')?;
    let v: serde_json::Value = serde_json::from_str(text[start..].trim()).ok()?;
    let field = |names: &[&str]| names.iter().find_map(|n| v.get(*n));
    let logged_in = field(&["loggedIn", "logged_in"])?.as_bool()?;
    let detail = field(&["email", "account", "subscriptionType", "subscription_type", "authMethod", "auth_method"])
        .and_then(|x| x.as_str())
        .map(str::to_string);
    Some(Login { logged_in, detail })
}

fn git_bash() -> Option<String> {
    if !cfg!(windows) {
        return None;
    }
    let mut candidates = Vec::new();
    if let Ok(p) = std::env::var("CLAUDE_CODE_GIT_BASH_PATH") {
        candidates.push(p);
    }
    for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(var) {
            let sub = if var == "LOCALAPPDATA" { r"Programs\Git\bin\bash.exe" } else { r"Git\bin\bash.exe" };
            candidates.push(format!(r"{base}\{sub}"));
        }
    }
    candidates.into_iter().find(|p| std::path::Path::new(p).is_file())
}

fn longpaths() -> Option<bool> {
    let mut cmd = hidden_command("git");
    cmd.args(["config", "--global", "--get", "core.longpaths"]);
    run(cmd).map(|v| parse_bool(&v))
}

fn parse_bool(v: &str) -> bool {
    matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "yes" | "on" | "1")
}

fn os() -> String {
    let base = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    #[cfg(windows)]
    {
        let mut cmd = hidden_command("cmd.exe");
        cmd.args(["/C", "ver"]);
        if let Some(ver) = run(cmd) {
            return format!("{base} · {ver}");
        }
    }
    base
}

#[tauri::command]
pub async fn env_check() -> Result<EnvReport, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let claude = claude();
        EnvReport {
        os: os(),
        login: claude.as_ref().and_then(login),
        claude,
        git: version_of("git"),
        git_bash: git_bash(),
        longpaths: longpaths(),
        gh: version_of("gh"),
        glab: version_of("glab"),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Liga `core.longpaths` no Git do usuário (o meweb passa de 260 caracteres).
#[tauri::command]
pub async fn env_enable_longpaths() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let out = hidden_command("git")
            .args(["config", "--global", "core.longpaths", "true"])
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Comando de cada ação da tela de primeiro uso. Texto fixo: nada vindo da
/// interface entra no comando, só o caminho do `claude` que o próprio app achou.
fn setup_line(action: &str, claude: Option<&str>, windows: bool) -> Result<String, String> {
    match (action, windows) {
        ("install-claude", true) => Ok("irm https://claude.ai/install.ps1 | iex".into()),
        ("install-claude", false) => Ok("curl -fsSL https://claude.ai/install.sh | bash".into()),
        ("login", true) => Ok(match claude {
            Some(p) => format!("& '{}' auth login", p.replace('\'', "''")),
            None => "claude auth login".into(),
        }),
        ("login", false) => Ok(match claude {
            Some(p) => format!("'{}' auth login", p.replace('\'', "'\\''")),
            None => "claude auth login".into(),
        }),
        _ => Err(format!("Ação desconhecida: {action}")),
    }
}

/// Abre um terminal do sistema rodando a instalação ou o login do Claude
/// Code: os dois pedem o navegador e respostas da pessoa, então ficam numa
/// janela à parte, como se ela tivesse digitado o comando.
#[tauri::command]
pub async fn env_open_terminal(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = claude().and_then(|t| t.path);
        let line = setup_line(&action, path.as_deref(), cfg!(windows))?;
        crate::log::info("env", &format!("terminal aberto para {action}"));
        open_terminal(&line)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn open_terminal(line: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    Command::new("powershell.exe")
        .args(["-NoLogo", "-NoExit", "-Command", line])
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn open_terminal(line: &str) -> Result<(), String> {
    let script = line.replace('\\', "\\\\").replace('"', "\\\"");
    Command::new("osascript")
        .args(["-e", &format!("tell application \"Terminal\" to do script \"{script}\""), "-e", "tell application \"Terminal\" to activate"])
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn open_terminal(line: &str) -> Result<(), String> {
    Err(format!("Abra um terminal e rode: {line}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primeira_linha_nao_vazia() {
        assert_eq!(first_line(b"\n  gh version 2.60.1 (2024)\nhttps://x\n").as_deref(), Some("gh version 2.60.1 (2024)"));
        assert_eq!(first_line(b"   \n"), None);
    }

    #[test]
    fn booleano_do_git() {
        assert!(parse_bool("true\n"));
        assert!(parse_bool("Yes"));
        assert!(!parse_bool("false"));
    }

    #[test]
    fn login_do_cli() {
        assert_eq!(
            parse_login(r#"{"loggedIn":true,"authMethod":"claude.ai","email":"ana@ex.com"}"#),
            Some(Login { logged_in: true, detail: Some("ana@ex.com".into()) })
        );
        assert_eq!(parse_login("aviso\n{\"logged_in\": false}"), Some(Login { logged_in: false, detail: None }));
        assert_eq!(parse_login("error: unknown option '--json'"), None);
    }

    #[test]
    fn comandos_fixos() {
        assert_eq!(setup_line("install-claude", None, true).unwrap(), "irm https://claude.ai/install.ps1 | iex");
        assert_eq!(setup_line("login", Some(r"C:\Users\Jo'ão\claude.exe"), true).unwrap(), r"& 'C:\Users\Jo''ão\claude.exe' auth login");
        assert_eq!(setup_line("login", Some("/home/a b/claude"), false).unwrap(), "'/home/a b/claude' auth login");
        assert!(setup_line("rm -rf", None, true).is_err());
    }

    #[test]
    fn git_desta_maquina() {
        // O CI tem git: a versão tem que vir.
        let git = version_of("git").expect("git no PATH");
        assert!(git.version.unwrap().starts_with("git version"));
    }
}
