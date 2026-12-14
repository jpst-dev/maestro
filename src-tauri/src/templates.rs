//! Modelos do primeiro pedido: `<dados do app>/modelos/<origem>.md`.
//! Arquivo que não existe (ou em branco) deixa a origem no texto padrão do app.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

const ORIGINS: [&str; 4] = ["card", "jira", "issue", "link"];

fn path_in(base: &Path, origin: &str) -> Result<PathBuf, String> {
    if !ORIGINS.contains(&origin) {
        return Err(format!("Origem de modelo desconhecida: {origin}"));
    }
    Ok(base.join("modelos").join(format!("{origin}.md")))
}

/// Modelos personalizados, por origem (só os que têm texto).
pub fn read_all_in(base: &Path) -> HashMap<String, String> {
    ORIGINS
        .iter()
        .filter_map(|o| {
            let text = std::fs::read_to_string(path_in(base, o).ok()?).ok()?;
            (!text.trim().is_empty()).then(|| (o.to_string(), text))
        })
        .collect()
}

/// Cria o arquivo com `default` se ainda não existe e devolve o caminho.
pub fn ensure_in(base: &Path, origin: &str, default: &str) -> Result<PathBuf, String> {
    let path = path_in(base, origin)?;
    if !path.exists() {
        let dir = path.parent().expect("modelos/");
        std::fs::create_dir_all(dir).map_err(|e| format!("Não foi possível criar {}: {e}", dir.display()))?;
        std::fs::write(&path, default).map_err(|e| format!("Não foi possível gravar {}: {e}", path.display()))?;
    }
    Ok(path)
}

/// Apaga o arquivo: a origem volta ao padrão.
pub fn reset_in(base: &Path, origin: &str) -> Result<(), String> {
    let path = path_in(base, origin)?;
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Não foi possível apagar {}: {e}", path.display())),
        _ => Ok(()),
    }
}

fn base(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn templates_read(app: AppHandle) -> Result<HashMap<String, String>, String> {
    Ok(read_all_in(&base(&app)?))
}

/// Abre o modelo no editor padrão (criando com o texto padrão, se preciso).
#[tauri::command]
pub fn template_edit(app: AppHandle, origin: String, default: String) -> Result<(), String> {
    let path = ensure_in(&base(&app)?, &origin, &default)?;
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Não foi possível abrir {}: {e}", path.display()))
}

#[tauri::command]
pub fn template_reset(app: AppHandle, origin: String) -> Result<(), String> {
    reset_in(&base(&app)?, &origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cria_le_e_restaura_o_modelo() {
        let base = std::env::temp_dir().join(format!("cw-modelos-{}", std::process::id()));
        assert!(read_all_in(&base).is_empty());
        let path = ensure_in(&base, "card", "Card {chave}").unwrap();
        // Abrir de novo não sobrescreve o que a pessoa editou.
        std::fs::write(&path, "Meu card {chave}").unwrap();
        ensure_in(&base, "card", "Card {chave}").unwrap();
        assert_eq!(read_all_in(&base).get("card").map(String::as_str), Some("Meu card {chave}"));
        // Em branco vale como padrão.
        std::fs::write(ensure_in(&base, "link", "x").unwrap(), "  \n").unwrap();
        assert!(!read_all_in(&base).contains_key("link"));
        reset_in(&base, "card").unwrap();
        reset_in(&base, "card").unwrap();
        assert!(!read_all_in(&base).contains_key("card"));
        for bad in ["../x", "maestro", ""] {
            assert!(ensure_in(&base, bad, "").is_err(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(base);
    }
}
