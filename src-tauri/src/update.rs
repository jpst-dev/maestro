//! Atualização do app pelas releases do GitHub (tauri-plugin-updater).
//!
//! O endereço do `latest.json` e a chave pública ficam em `plugins.updater` do
//! tauri.conf.json (cada edição aponta para o seu arquivo). No canal Beta o app
//! lê o json da release fixa `canal-beta` (ver `beta_endpoint`), que o workflow
//! de Release mantém apontando para a versão mais nova, beta ou estável. Sem chave, a busca
//! responde que a atualização não está configurada, em vez de oferecer um
//! pacote que não daria para conferir.

use serde::Serialize;
use std::sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Pending(Mutex<Option<PendingUpdate>>);

struct PendingUpdate {
    update: Update,
    shutdown: Arc<AtomicBool>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// A chave pública configurada, se houver (vazia = atualização desligada).
fn pubkey<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let key = app.config().plugins.0.get("updater")?.get("pubkey")?.as_str()?.trim().to_string();
    (!key.is_empty()).then_some(key)
}

/// Release fixa onde ficam os json do canal Beta.
pub const BETA_TAG: &str = "canal-beta";

/// O endereço do canal Beta a partir do estável:
/// `.../releases/latest/download/latest.json` vira
/// `.../releases/download/canal-beta/latest-beta.json` (e `latest-me.json`,
/// `latest-me-beta.json`). `None` quando o endereço não segue esse formato.
pub fn beta_endpoint(stable: &str) -> Option<String> {
    let (base, file) = stable.split_once("/releases/latest/download/")?;
    let name = file.strip_suffix(".json")?;
    Some(format!("{base}/releases/download/{BETA_TAG}/{name}-beta.json"))
}

/// Endereços configurados em `plugins.updater.endpoints`.
fn endpoints<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    let list = app.config().plugins.0.get("updater").and_then(|u| u.get("endpoints")).and_then(|e| e.as_array());
    list.map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// Procura uma versão nova. `None` quando já está na mais recente.
/// `channel` = "beta" procura também as versões de teste.
#[tauri::command]
pub async fn update_check<R: Runtime>(app: AppHandle<R>, pending: State<'_, Pending>, channel: Option<String>) -> Result<Option<UpdateInfo>, String> {
    if pubkey(&app).is_none() {
        return Err("A atualização automática não está configurada nesta versão.".into());
    }
    let shutdown = Arc::new(AtomicBool::new(false));
    let builder = app.updater_builder();
    #[cfg(windows)]
    let builder = {
        let app = app.clone();
        let shutdown = shutdown.clone();
        builder.on_before_exit(move || {
            shutdown.store(true, Ordering::Release);
            // The Windows updater calls process::exit. Preserve Tauri's original
            // cleanup hook after revoking all windows and joining the PTYs.
            let terminals = app.state::<crate::pty::PtyManager>();
            for label in app.webview_windows().keys() {
                crate::worktree_close::release(label, None);
                app.state::<crate::mcp::McpState>().close_window(label);
            }
            terminals.shutdown();
            crate::worktree_close::finish_closing();
            app.cleanup_before_exit();
        })
    };
    let updater = if channel.as_deref() == Some("beta") {
        let urls = endpoints(&app)
            .iter()
            .filter_map(|e| beta_endpoint(e))
            .map(|u| tauri::Url::parse(&u).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        if urls.is_empty() {
            return Err("O canal Beta não está configurado nesta versão.".into());
        }
        builder.endpoints(urls).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?
    } else {
        builder.build().map_err(|e| e.to_string())?
    };
    let found = updater.check().await.map_err(|e| format!("Não deu para procurar atualização: {e}"))?;
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone().filter(|b| !b.trim().is_empty()),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.0.lock().unwrap() = found.map(|update| PendingUpdate { update, shutdown });
    Ok(info)
}

/// Baixa, confere a assinatura e instala a versão encontrada por `update_check`,
/// depois reinicia o app. No Windows o instalador fecha o app sozinho.
#[tauri::command]
pub async fn update_install<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let PendingUpdate { update, shutdown } = app.state::<Pending>().0.lock().unwrap().take().ok_or("Procure a atualização de novo.")?;
    let mut downloaded = 0u64;
    let emitter = app.clone();
    let result = update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = emitter.emit("update://progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("Não deu para instalar a atualização: {e}"));
    finish_install(result, shutdown.load(Ordering::Acquire), || app.restart())
}

fn finish_install(result: Result<(), String>, shutdown: bool, restart: impl FnOnce()) -> Result<(), String> {
    // Download and verification failures leave the app usable. After the Windows
    // hook ran, its windows are hidden and the terminal manager cannot reopen.
    if let Err(error) = result {
        if !shutdown { return Err(error); }
        crate::log::warn("update", "O instalador não abriu. Reiniciando o Maestro na versão atual.");
    }
    restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_failure_recovers_only_after_shutdown() {
        for (result, shutdown, expected) in [(Err("download"), false, false), (Err("installer"), true, true), (Ok(()), false, true)] {
            let mut restarted = false;
            let outcome = finish_install(result.map_err(String::from), shutdown, || restarted = true);
            assert_eq!(restarted, expected, "{result:?}");
            if !restarted { assert_eq!(outcome.err().as_deref(), result.err()); }
        }
    }

    #[test]
    fn beta_endpoint_de_cada_edicao() {
        assert_eq!(
            beta_endpoint("https://github.com/jpst-dev/maestro/releases/latest/download/latest.json").as_deref(),
            Some("https://github.com/jpst-dev/maestro/releases/download/canal-beta/latest-beta.json")
        );
        assert_eq!(
            beta_endpoint("https://github.com/jpst-dev/maestro/releases/latest/download/latest-me.json").as_deref(),
            Some("https://github.com/jpst-dev/maestro/releases/download/canal-beta/latest-me-beta.json")
        );
        assert_eq!(beta_endpoint("https://exemplo.com/update.json"), None);
    }
}
