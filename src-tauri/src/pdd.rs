//! Pasta de cada PDD aberto numa aba maestro: `<dados do app>/pdd/<CHAVE>/`,
//! com o `PDD.md` que o app escreve (e o `contrato.md` que o maestro escreve).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// Chave de card do ME.PRO (PI-5877), nunca um caminho.
fn valid_key(key: &str) -> bool {
    let Some((prefix, num)) = key.split_once('-') else { return false };
    prefix.starts_with(|c: char| c.is_ascii_uppercase())
        && prefix.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        && !num.is_empty()
        && num.chars().all(|c| c.is_ascii_digit())
}

/// Cria `base/pdd/KEY/`, grava o `PDD.md` e devolve a pasta.
pub fn prepare_in(base: &Path, key: &str, content: &str) -> Result<PathBuf, String> {
    if !valid_key(key) {
        return Err(format!("Chave de PDD inválida: {key}"));
    }
    let dir = base.join("pdd").join(key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar {}: {e}", dir.display()))?;
    std::fs::write(dir.join("PDD.md"), content).map_err(|e| format!("Não foi possível gravar o PDD.md: {e}"))?;
    Ok(dir)
}

#[tauri::command]
pub fn pdd_prepare(app: AppHandle, key: String, content: String) -> Result<String, String> {
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    prepare_in(&base, &key, &content).map(|d| d.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepara_a_pasta_do_pdd() {
        let base = std::env::temp_dir().join(format!("cw-pdd-{}", std::process::id()));
        let dir = prepare_in(&base, "PI-5877", "# x").unwrap();
        assert!(dir.ends_with(Path::new("pdd").join("PI-5877")), "{}", dir.display());
        assert_eq!(std::fs::read_to_string(dir.join("PDD.md")).unwrap(), "# x");
        // Reabrir reescreve o PDD.md.
        prepare_in(&base, "PI-5877", "# y").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("PDD.md")).unwrap(), "# y");
        for bad in ["../x", "PI-5877/..", "pi-1", "PI-", ""] {
            assert!(prepare_in(&base, bad, "").is_err(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(base);
    }
}
