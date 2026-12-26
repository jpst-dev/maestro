//! "Pausar tudo": uma chave local que todo efeito automático confere antes de agir.
//! Um arquivo ilegível conta como pausa: na dúvida, nada roda sozinho.
use crate::automation_store::write;
use serde::Serialize;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const FILE: &str = "automations-paused.json";
pub(crate) const PAUSED: &str = "As automações estão pausadas.";
const STORAGE: &str = "Não foi possível gravar a pausa. Confira as permissões da pasta de dados do Maestro.";

#[derive(Serialize)]
struct Mark {
    since: u64,
}
#[derive(Serialize)]
pub struct State {
    paused: bool,
    /// Usos automáticos do Claude hoje, somando análises e redações. `None` = não deu para ler.
    used: Option<u8>,
}

pub(crate) fn paused(dir: &Path) -> bool {
    !fs::symlink_metadata(dir.join(FILE)).is_err_and(|e| e.kind() == ErrorKind::NotFound)
}
fn set(dir: &Path, value: bool) -> Result<(), String> {
    let file = dir.join(FILE);
    if value {
        fs::create_dir_all(dir).map_err(|_| STORAGE)?;
        let since = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |t| t.as_secs());
        return write(&file, &Mark { since }).map_err(|_| STORAGE.into());
    }
    match fs::remove_file(&file) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(STORAGE.into()),
        _ => Ok(()),
    }
}

fn dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|_| STORAGE.into())
}
/// Chamado por quem age sozinho. Um clique da pessoa não passa por aqui.
pub(crate) fn check(app: &tauri::AppHandle) -> Result<(), String> {
    if dir(app).is_ok_and(|dir| !paused(&dir)) {
        Ok(())
    } else {
        Err(PAUSED.into())
    }
}
fn state(app: &tauri::AppHandle) -> Result<State, String> {
    let dir = dir(app)?;
    Ok(State {
        paused: paused(&dir),
        used: crate::review_scheduler::used_today(&dir),
    })
}

#[tauri::command]
pub async fn automation_state(app: tauri::AppHandle) -> Result<State, String> {
    tauri::async_runtime::spawn_blocking(move || state(&app))
        .await
        .map_err(|_| STORAGE)?
}
#[tauri::command]
pub async fn automation_pause(app: tauri::AppHandle, value: bool) -> Result<State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let changed = set(&dir(&app)?, value);
        app.state::<crate::mcp::McpState>().consultations.pause_changed();
        changed?;
        if value {
            crate::review_runner::stop_all_automatic();
        }
        state(&app)
    })
    .await
    .map_err(|_| STORAGE)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("maestro-pause-{}", crate::automation_store::new_id().unwrap()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn pause_survives_a_restart_and_resuming_is_repeatable() {
        let dir = temp();
        assert!(!paused(&dir));
        for _ in 0..2 {
            set(&dir, true).unwrap();
            assert!(paused(&dir));
        }
        for _ in 0..2 {
            set(&dir, false).unwrap();
            assert!(!paused(&dir));
        }
        // A pasta pode ainda não existir na primeira abertura.
        let fresh = dir.join("new");
        assert!(!paused(&fresh));
        set(&fresh, true).unwrap();
        assert!(paused(&fresh));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unreadable_mark_never_releases_the_automations() {
        let dir = temp();
        for raw in ["", "{", "[]", "{\"since\":\"x\"}"] {
            fs::write(dir.join(FILE), raw).unwrap();
            assert!(paused(&dir), "{raw}");
        }
        fs::remove_file(dir.join(FILE)).unwrap();
        fs::create_dir(dir.join(FILE)).unwrap();
        assert!(paused(&dir));
        fs::remove_dir_all(dir).unwrap();
    }
}
