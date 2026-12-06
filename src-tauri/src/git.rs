//! Consultas simples ao git do projeto.

use std::process::Command;

/// Retorna a branch atual da pasta, ou `None` se não for um repositório git.
#[tauri::command]
pub fn git_branch(path: String) -> Option<String> {
    let out = Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(&path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!branch.is_empty()).then_some(branch)
}
