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

/// Copia os arquivos para `base/pdd/KEY/anexos/` e devolve os caminhos
/// relativos à pasta do PDD (`anexos/nome`). Nome repetido ganha `-2`, `-3`…
pub fn attach_in(base: &Path, key: &str, paths: &[String]) -> Result<Vec<String>, String> {
    if !valid_key(key) {
        return Err(format!("Chave de PDD inválida: {key}"));
    }
    // Confere todos antes de copiar: se um faltar, nada é copiado e a nova tentativa não duplica os outros.
    if let Some(missing) = paths.iter().find(|p| !Path::new(p).is_file()) {
        return Err(format!("Arquivo não encontrado: {missing}"));
    }
    let dir = base.join("pdd").join(key).join("anexos");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Não foi possível criar {}: {e}", dir.display()))?;
    let mut out = Vec::new();
    for p in paths {
        let src = Path::new(p);
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "anexo".into());
        let dest = free_name(&dir, &name);
        std::fs::copy(src, &dest).map_err(|e| format!("Não foi possível copiar {p}: {e}"))?;
        out.push(format!("anexos/{}", dest.file_name().unwrap().to_string_lossy()));
    }
    Ok(out)
}

/// `dir/nome`, ou `dir/nome-2.ext`, `dir/nome-3.ext`… se já existir.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..).map(|n| dir.join(format!("{stem}-{n}{ext}"))).find(|p| !p.exists()).unwrap()
}

#[tauri::command]
pub fn pdd_attach(app: AppHandle, key: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    attach_in(&base, &key, &paths)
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

    #[test]
    fn copia_os_anexos_sem_sobrescrever() {
        let base = std::env::temp_dir().join(format!("cw-pdd-anexos-{}", std::process::id()));
        let src = base.join("origem");
        std::fs::create_dir_all(&src).unwrap();
        let a = src.join("regras.pdf");
        std::fs::write(&a, "1").unwrap();
        let a = a.to_string_lossy().into_owned();
        assert_eq!(attach_in(&base, "PI-1", &[a.clone()]).unwrap(), vec!["anexos/regras.pdf"]);
        assert_eq!(attach_in(&base, "PI-1", &[a.clone()]).unwrap(), vec!["anexos/regras-2.pdf"]);
        assert!(attach_in(&base, "PI-1", &[src.join("nada").to_string_lossy().into_owned()]).is_err());
        assert!(attach_in(&base, "../x", &[a]).is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn anexos_com_espacos_e_acentos_e_falha_sem_copia_parcial() {
        let base = std::env::temp_dir().join(format!("cw-pdd-anexos-nomes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let src = base.join("origem com espaço");
        std::fs::create_dir_all(&src).unwrap();
        let ata = src.join("ata reunião.docx");
        let preco = src.join("política de preço.pdf");
        std::fs::write(&ata, "a").unwrap();
        std::fs::write(&preco, "p").unwrap();
        let paths = |v: &[&Path]| v.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
        // Um arquivo que não existe no meio da lista: nada é copiado, para a nova tentativa não duplicar os outros.
        let missing = src.join("sumiu.txt");
        assert!(attach_in(&base, "PI-1", &paths(&[&ata, &missing, &preco])).unwrap_err().contains("sumiu.txt"));
        let dir = base.join("pdd").join("PI-1").join("anexos");
        assert!(!dir.exists() || std::fs::read_dir(&dir).unwrap().next().is_none());
        // Nova tentativa só com os que existem: nomes preservados, sem "-2".
        assert_eq!(attach_in(&base, "PI-1", &paths(&[&ata, &preco])).unwrap(), vec!["anexos/ata reunião.docx", "anexos/política de preço.pdf"]);
        assert_eq!(std::fs::read_to_string(dir.join("política de preço.pdf")).unwrap(), "p");
        let _ = std::fs::remove_dir_all(base);
    }
}
