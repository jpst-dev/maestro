//! Proteção dos arquivos do app (abas, projetos, configurações e histórico).
//!
//! O plugin de store grava com `fs::write` (sem troca atômica) e, se o arquivo
//! não abre, começa vazio sem avisar: a gravação seguinte apagaria tudo. Antes
//! de a janela abrir, cada arquivo íntegro vira a "última cópia boa" (`.bak`);
//! um arquivo ilegível é guardado à parte e a última cópia boa volta no lugar.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Arquivos do plugin de store que o app usa.
pub const FILES: [&str; 2] = ["workspace.json", "history.json"];

/// Aviso da recuperação feita ao abrir, entregue uma vez à tela.
#[derive(Default)]
pub struct Recovery(pub Mutex<Vec<String>>);

fn stamp() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

/// O arquivo existe e é um objeto JSON (o formato do plugin).
fn readable(path: &Path) -> bool {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|v| v.is_object())
}

/// Confere um arquivo antes de o plugin abrir. Devolve o aviso, se houve recuperação.
pub fn prepare(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    let backup = sibling(path, ".bak");
    if readable(path) {
        // Cópia boa de agora: é ela que volta se a próxima gravação for interrompida.
        let _ = fs::copy(path, &backup);
        return None;
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let kept = sibling(path, &format!(".ilegivel-{}", stamp()));
    if fs::rename(path, &kept).is_err() {
        // Sem conseguir tirar o arquivo do lugar, não há como proteger: o plugin decide.
        return Some(format!("{name} não pôde ser lido nem guardado à parte."));
    }
    let kept_name = kept.file_name().unwrap_or_default().to_string_lossy().to_string();
    if readable(&backup) && fs::copy(&backup, path).is_ok() {
        Some(format!("{name} estava ilegível e voltou da última cópia boa. O arquivo ilegível ficou em {kept_name}."))
    } else {
        Some(format!("{name} estava ilegível e não havia cópia boa: o Maestro começou sem ele. O arquivo ficou em {kept_name}."))
    }
}

/// Confere todos os arquivos do app na pasta de dados.
pub fn prepare_all(dir: &Path) -> Vec<String> {
    FILES.iter().filter_map(|f| prepare(&dir.join(f))).collect()
}

/// Guarda uma cópia da última versão boa de um arquivo antes de o app gravar por cima.
pub fn preserve(dir: &Path, file: &str) -> Result<PathBuf, String> {
    if !FILES.contains(&file) {
        return Err("Arquivo desconhecido.".into());
    }
    let path = dir.join(file);
    let backup = sibling(&path, ".bak");
    let source = if readable(&backup) { backup } else { path.clone() };
    if !source.exists() {
        return Err("Não há cópia para guardar.".into());
    }
    let kept = sibling(&path, &format!(".guardado-{}", stamp()));
    fs::copy(&source, &kept).map_err(|e| e.to_string())?;
    Ok(kept)
}

/// Avisos da recuperação feita ao abrir (só na primeira chamada).
#[tauri::command]
pub fn workspace_recovery(state: tauri::State<'_, Recovery>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

/// A tela não conseguiu ler um arquivo: guarda a última cópia boa antes de seguir.
#[tauri::command]
pub fn workspace_preserve(app: tauri::AppHandle, file: String) -> Result<String, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    preserve(&dir, &file).map(|p| p.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("maestro-ws-{name}-{}", stamp()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn leftovers(d: &Path, part: &str) -> Vec<String> {
        fs::read_dir(d)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(part))
            .collect()
    }

    #[test]
    fn arquivo_integro_vira_copia_boa() {
        let d = dir("ok");
        let p = d.join("workspace.json");
        fs::write(&p, r#"{"sessions":[1]}"#).unwrap();
        assert_eq!(prepare(&p), None);
        assert_eq!(fs::read_to_string(d.join("workspace.json.bak")).unwrap(), r#"{"sessions":[1]}"#);
    }

    #[test]
    fn arquivo_ilegivel_volta_da_copia_boa_e_fica_guardado() {
        let d = dir("corrompido");
        let p = d.join("workspace.json");
        fs::write(d.join("workspace.json.bak"), r#"{"sessions":[1]}"#).unwrap();
        fs::write(&p, r#"{"sessions":[1"#).unwrap();
        let note = prepare(&p).unwrap();
        assert!(note.contains("voltou da última cópia boa"), "{note}");
        assert_eq!(fs::read_to_string(&p).unwrap(), r#"{"sessions":[1]}"#);
        let kept = leftovers(&d, ".ilegivel-");
        assert_eq!(kept.len(), 1);
        assert_eq!(fs::read_to_string(d.join(&kept[0])).unwrap(), r#"{"sessions":[1"#);
    }

    #[test]
    fn arquivo_vazio_conta_como_ilegivel() {
        let d = dir("vazio");
        let p = d.join("workspace.json");
        fs::write(&p, "").unwrap();
        let note = prepare(&p).unwrap();
        assert!(note.contains("não havia cópia boa"), "{note}");
        assert!(!p.exists(), "o plugin começa do zero, mas o original fica guardado");
        assert_eq!(leftovers(&d, ".ilegivel-").len(), 1);
    }

    #[test]
    fn primeiro_uso_nao_faz_nada() {
        let d = dir("novo");
        assert!(prepare_all(&d).is_empty());
        assert!(leftovers(&d, ".bak").is_empty());
    }

    #[test]
    fn preservar_copia_a_ultima_versao_boa() {
        let d = dir("guardar");
        fs::write(d.join("workspace.json"), r#"{"sessions":[]}"#).unwrap();
        fs::write(d.join("workspace.json.bak"), r#"{"sessions":[1,2]}"#).unwrap();
        let kept = preserve(&d, "workspace.json").unwrap();
        assert_eq!(fs::read_to_string(kept).unwrap(), r#"{"sessions":[1,2]}"#);
        assert!(preserve(&d, "../segredo").is_err());
    }
}
