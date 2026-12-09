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
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    /// Ex.: "windows x86_64 · Microsoft Windows [versão 10.0.26100.2605]".
    pub os: String,
    pub claude: Option<Tool>,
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
    run(cmd).map(|version| Tool { version: Some(version), path: None })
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
        let path = run(find)?;
        let mut cmd = hidden_command(&path);
        cmd.arg("--version");
        Some(Tool { version: run(cmd), path: Some(path) })
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut find = hidden_command(&shell);
        find.args(["-l", "-c", "command -v claude"]);
        let path = run(find)?;
        let mut cmd = hidden_command(&path);
        cmd.arg("--version");
        Some(Tool { version: run(cmd), path: Some(path) })
    }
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
    tauri::async_runtime::spawn_blocking(|| EnvReport {
        os: os(),
        claude: claude(),
        git: version_of("git"),
        git_bash: git_bash(),
        longpaths: longpaths(),
        gh: version_of("gh"),
        glab: version_of("glab"),
    })
    .await
    .map_err(|e| e.to_string())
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
    fn git_desta_maquina() {
        // O CI tem git: a versão tem que vir.
        let git = version_of("git").expect("git no PATH");
        assert!(git.version.unwrap().starts_with("git version"));
    }
}
