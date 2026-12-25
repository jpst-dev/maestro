//! Compatibilidade com o Orca (stablyai/orca): `orca.yaml` (scripts de
//! setup/archive, `setupAgentStartupPolicy`, `worktree.sharedDirectories`)
//! e `.worktreeinclude`, para o time reaproveitar o que já tem no repositório.
//!
//! Mesmas regras do Orca, para um arquivo valer igual nos dois apps:
//! - caminhos relativos à raiz, `\` vira `/`, sem `./` no começo nem `/` no
//!   fim; absolutos, com drive, `.`/`..` ou `.git` são recusados;
//! - `.worktreeinclude`: um caminho literal por linha, `#` é comentário,
//!   glob (`*`, `?`) e negação (`!`) ficam de fora com aviso;
//! - YAML inválido ou com chave repetida invalida o arquivo inteiro.
//!
//! O script roda como no Orca: no Windows, cada linha com `call` num `.cmd`
//! parando no primeiro erro (ou no Git Bash, se começar com `#!` de shell);
//! no macOS/Linux, no bash com `set -e`. Recebe `ORCA_ROOT_PATH`,
//! `ORCA_WORKTREE_PATH` e `ORCA_WORKSPACE_NAME`.

use std::collections::HashMap;
use std::path::Path;
#[cfg(windows)]
use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;

pub const ORCA_YAML: &str = "orca.yaml";
pub const WORKTREE_INCLUDE: &str = ".worktreeinclude";
const MAX_FILE: usize = 256 * 1024;
const MAX_FIELD: usize = 64 * 1024;
const MAX_SHARED: usize = 100;
const MAX_INCLUDE: usize = 1000;

#[derive(Serialize, Default, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OrcaConfig {
    /// `true` se achou `orca.yaml` ou `.worktreeinclude`.
    pub found: bool,
    pub setup: Option<String>,
    pub archive: Option<String>,
    /// `setupAgentStartupPolicy: wait-for-setup`.
    pub wait_for_setup: bool,
    pub shared_directories: Vec<String>,
    pub include: Vec<String>,
    pub warnings: Vec<String>,
}

/// Normaliza um caminho relativo do jeito do Orca. `None` se for recusado.
pub fn normalize_rel(raw: &str) -> Option<String> {
    let mut p = raw.trim().replace('\\', "/");
    while let Some(rest) = p.strip_prefix("./") {
        p = rest.to_string();
    }
    let p = p.trim_end_matches('/');
    if p.is_empty() || p.starts_with('/') || p.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let ok = p.split('/').all(|s| !s.is_empty() && s != "." && s != ".." && !s.eq_ignore_ascii_case(".git"));
    ok.then(|| p.to_string())
}

fn push_unique(list: &mut Vec<String>, item: String) {
    if !list.contains(&item) {
        list.push(item);
    }
}

/// Lê o `.worktreeinclude`. Devolve os caminhos e os avisos.
pub fn parse_worktreeinclude(text: &str) -> (Vec<String>, Vec<String>) {
    let (mut paths, mut warnings) = (Vec::new(), Vec::new());
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('!') || line.contains('*') || line.contains('?') {
            warnings.push(format!("{WORKTREE_INCLUDE}: padrão ignorado (só caminhos literais): {line}"));
            continue;
        }
        match normalize_rel(line) {
            Some(p) if paths.len() < MAX_INCLUDE => push_unique(&mut paths, p),
            Some(_) => {}
            None => warnings.push(format!("{WORKTREE_INCLUDE}: caminho inválido: {line}")),
        }
    }
    (paths, warnings)
}

fn script_field(v: Option<&serde_yaml::Value>) -> Option<String> {
    let s = v?.as_str()?;
    (s.len() <= MAX_FIELD).then(|| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Lê o `orca.yaml`. Erro de YAML (inclusive chave repetida) invalida tudo.
pub fn parse_orca_yaml(text: &str, cfg: &mut OrcaConfig) -> Result<(), String> {
    if text.len() > MAX_FILE {
        return Err(format!("{ORCA_YAML} passa de 256 KiB"));
    }
    let root: serde_yaml::Value = serde_yaml::from_str(text).map_err(|e| format!("{ORCA_YAML} inválido: {e}"))?;
    let Some(root) = root.as_mapping() else {
        return if root.is_null() { Ok(()) } else { Err(format!("{ORCA_YAML} precisa ser um mapa de chaves")) };
    };
    if let Some(scripts) = root.get("scripts").and_then(|s| s.as_mapping()) {
        cfg.setup = script_field(scripts.get("setup"));
        cfg.archive = script_field(scripts.get("archive"));
    }
    cfg.wait_for_setup = root.get("setupAgentStartupPolicy").and_then(|v| v.as_str()) == Some("wait-for-setup");
    if let Some(list) = root
        .get("worktree")
        .and_then(|w| w.as_mapping())
        .and_then(|w| w.get("sharedDirectories"))
        .and_then(|s| s.as_sequence())
    {
        for item in list.iter().take(MAX_SHARED) {
            match item.as_str().and_then(normalize_rel) {
                Some(p) => push_unique(&mut cfg.shared_directories, p),
                None => cfg.warnings.push(format!("{ORCA_YAML}: sharedDirectories com caminho inválido: {item:?}")),
            }
        }
    }
    Ok(())
}

/// Configuração do Orca numa pasta (checkout principal ou worktree).
#[tauri::command]
pub fn orca_config_read(repo: String) -> OrcaConfig {
    let dir = Path::new(&repo);
    let mut cfg = OrcaConfig::default();
    if let Ok(text) = std::fs::read_to_string(dir.join(ORCA_YAML)) {
        cfg.found = true;
        if let Err(e) = parse_orca_yaml(&text, &mut cfg) {
            cfg.warnings.push(e);
        }
    }
    if let Ok(text) = std::fs::read_to_string(dir.join(WORKTREE_INCLUDE)) {
        cfg.found = true;
        if text.len() > MAX_FILE {
            cfg.warnings.push(format!("{WORKTREE_INCLUDE} passa de 256 KiB"));
        } else {
            let (paths, warnings) = parse_worktreeinclude(&text);
            cfg.include = paths;
            cfg.warnings.extend(warnings);
        }
    }
    cfg
}

/// `true` se o git ignora o caminho (o Orca só copia/compartilha ignorados).
pub fn is_ignored(repo: &Path, rel: &str) -> bool {
    crate::hidden_command("git")
        .args(["check-ignore", "-q", "--", rel])
        .current_dir(repo)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Git Bash no Windows. O `bash` do PATH pode ser o do WSL, então procura
/// ao lado do `git.exe` e nos lugares de instalação padrão.
#[cfg(windows)]
fn git_bash() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(out) = crate::hidden_command("where").arg("git").output() {
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            // ...\Git\cmd\git.exe -> ...\Git\bin\bash.exe
            if let Some(git_root) = Path::new(line.trim()).parent().and_then(Path::parent) {
                candidates.push(git_root.join("bin").join("bash.exe"));
            }
        }
    }
    for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(var) {
            candidates.push(PathBuf::from(&base).join("Git").join("bin").join("bash.exe"));
            candidates.push(PathBuf::from(base).join("Programs").join("Git").join("bin").join("bash.exe"));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// `true` se a primeira linha é `#!` de um shell POSIX.
#[cfg_attr(not(windows), allow(dead_code))]
fn posix_shebang(script: &str) -> bool {
    let first = script.lines().next().unwrap_or("").trim();
    first.starts_with("#!") && ["sh", "bash", "zsh"].iter().any(|s| first.split(['/', ' ']).any(|w| w == *s))
}

/// Conteúdo do `.cmd` que roda cada linha e para no primeiro erro.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn cmd_runner(script: &str) -> String {
    // UTF-8 para caminhos com acento.
    let mut out = String::from("@echo off\r\nchcp 65001 >nul\r\n");
    for line in script.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let lower = line.to_ascii_lowercase();
        if line.starts_with('#') || line.starts_with("::") || lower == "rem" || lower.starts_with("rem ") {
            continue;
        }
        out.push_str(&format!("call {line}\r\nif errorlevel 1 exit /b %errorlevel%\r\n"));
    }
    out
}

/// Variáveis que o Orca entrega aos scripts.
pub fn script_env(main: &Path, worktree: &Path) -> HashMap<String, String> {
    let root = main.to_string_lossy().into_owned();
    let name = worktree.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    HashMap::from([
        ("ORCA_ROOT_PATH".into(), root.clone()),
        ("CONDUCTOR_ROOT_PATH".into(), root.clone()),
        ("GHOSTX_ROOT_PATH".into(), root),
        ("ORCA_WORKTREE_PATH".into(), worktree.to_string_lossy().into_owned()),
        ("ORCA_WORKSPACE_NAME".into(), name),
    ])
}

fn failure(label: &str, out: &std::process::Output) -> String {
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let tail: Vec<&str> = text.lines().rev().take(8).collect();
    format!("{label} falhou:\n{}", tail.into_iter().rev().collect::<Vec<_>>().join("\n"))
}

/// Roda um script do `orca.yaml` na worktree, do mesmo jeito que o Orca.
pub fn run_script(label: &str, script: &str, cwd: &Path, env: &HashMap<String, String>) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("cw-script-{}-{}", std::process::id(), unique()));
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = if posix_shebang(script) {
            let bash = git_bash().ok_or_else(|| format!("{label}: o script começa com #! de shell e o Git Bash não foi encontrado"))?;
            let file = tmp.with_extension("sh");
            std::fs::write(&file, format!("set -e\n{}", script.replace("\r\n", "\n"))).map_err(|e| e.to_string())?;
            let mut c = Command::new(bash);
            c.arg(&file);
            c
        } else {
            let file = tmp.with_extension("cmd");
            std::fs::write(&file, cmd_runner(script)).map_err(|e| e.to_string())?;
            let mut c = Command::new("cmd");
            c.args(["/d", "/c"]).arg(&file);
            c
        };
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let file = tmp.with_extension("sh");
        std::fs::write(&file, format!("set -e\n{script}\n")).map_err(|e| e.to_string())?;
        let shell = if Path::new("/bin/bash").exists() { "/bin/bash" } else { "sh" };
        let mut c = Command::new(shell);
        c.arg(&file);
        c
    };
    let result = crate::worktree_close::script_output(cmd.current_dir(cwd).envs(env), cwd);
    for ext in ["sh", "cmd"] {
        let _ = std::fs::remove_file(tmp.with_extension(ext));
    }
    let out = result.map_err(|e| format!("{label}: {e}"))?;
    if out.status.success() { Ok(()) } else { Err(failure(label, &out)) }
}

fn unique() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

/// Roda o `scripts.archive` antes de remover a worktree. Se falhar, a
/// remoção espera a pessoa decidir.
#[tauri::command(async)]
pub fn worktree_archive(window: tauri::WebviewWindow, state: tauri::State<'_, crate::mcp::McpState>, token: String, main: String, worktree: String, script: String, env: Option<HashMap<String, String>>) -> Result<(), String> {
    let archive = crate::worktree_close::check(window.label(), &token, &state, &main, &worktree, false)?
        .ok_or("Reserva de arquivamento inválida.")?;
    archive.run(std::time::Duration::from_secs(120), move || {
        let (main, wt) = (Path::new(&main), Path::new(&worktree));
        let mut all = env.unwrap_or_default();
        all.extend(script_env(main, wt));
        run_script("O script de arquivamento (scripts.archive)", &script, wt, &all)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normaliza_caminhos_como_o_orca() {
        assert_eq!(normalize_rel("./.env/").as_deref(), Some(".env"));
        assert_eq!(normalize_rel(r"dotNET\packages").as_deref(), Some("dotNET/packages"));
        for bad in ["", "/abs", "C:/x", "a/../b", "a//b", ".git/hooks", "./"] {
            assert_eq!(normalize_rel(bad), None, "{bad}");
        }
    }

    #[test]
    fn le_worktreeinclude() {
        let (paths, warnings) = parse_worktreeinclude("# segredos\n.env\n./.env\n.vscode/settings.json\n*.local\n!x\n../fora\n\n");
        assert_eq!(paths, [".env", ".vscode/settings.json"]);
        assert_eq!(warnings.len(), 3, "{warnings:?}");
    }

    #[test]
    fn le_orca_yaml() {
        let mut cfg = OrcaConfig::default();
        let text = "scripts:\n  setup: |\n    pnpm install\n  archive: echo tchau\nsetupAgentStartupPolicy: wait-for-setup\ndefaultTabs:\n  - title: Agent\nworktree:\n  sharedDirectories:\n    - .cache/\n    - node_modules\n    - ../fora\n";
        parse_orca_yaml(text, &mut cfg).unwrap();
        assert_eq!(cfg.setup.as_deref(), Some("pnpm install"));
        assert_eq!(cfg.archive.as_deref(), Some("echo tchau"));
        assert!(cfg.wait_for_setup);
        assert_eq!(cfg.shared_directories, [".cache", "node_modules"]);
        assert_eq!(cfg.warnings.len(), 1);

        let mut cfg = OrcaConfig::default();
        assert!(parse_orca_yaml("scripts:\n  setup: a\nscripts:\n  setup: b\n", &mut cfg).is_err(), "chave repetida invalida o arquivo");
        assert!(parse_orca_yaml("- lista", &mut OrcaConfig::default()).is_err());
        assert!(parse_orca_yaml("", &mut OrcaConfig::default()).is_ok());
    }

    #[test]
    fn runner_cmd_para_no_primeiro_erro() {
        let txt = cmd_runner("REM comentário\npnpm install\n\n# outro\ndotnet restore\n");
        assert_eq!(txt, "@echo off\r\nchcp 65001 >nul\r\ncall pnpm install\r\nif errorlevel 1 exit /b %errorlevel%\r\ncall dotnet restore\r\nif errorlevel 1 exit /b %errorlevel%\r\n");
        assert!(posix_shebang("#!/usr/bin/env bash\necho"));
        assert!(!posix_shebang("echo"));
    }

    #[test]
    fn roda_script_com_variaveis_do_orca() {
        let base = std::env::temp_dir().join(format!("cw-orca-{}", std::process::id()));
        let (main, wt) = (base.join("main"), base.join("tarefa"));
        std::fs::create_dir_all(&main).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        let env = script_env(&main, &wt);
        let script = if cfg!(windows) { "echo %ORCA_WORKSPACE_NAME%> nome.txt" } else { "echo $ORCA_WORKSPACE_NAME > nome.txt" };
        run_script("setup", script, &wt, &env).unwrap();
        assert_eq!(std::fs::read_to_string(wt.join("nome.txt")).unwrap().trim(), "tarefa");
        // Para no primeiro erro e mostra a saída.
        let err = run_script("setup", "echo antes\nexit 3\necho depois > depois.txt", &wt, &env).unwrap_err();
        assert!(err.contains("antes"), "{err}");
        assert!(!wt.join("depois.txt").exists());
        let _ = std::fs::remove_dir_all(base);
    }
}
