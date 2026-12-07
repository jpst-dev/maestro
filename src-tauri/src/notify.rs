//! Notificação do sistema quando uma sessão termina, erra ou precisa de
//! você. Quem decide se avisa é o frontend (sabe qual sessão está na tela);
//! aqui só mostra e, no clique, traz a janela para a frente e abre a sessão.

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

/// Chave, nos dados da notificação, com o id da sessão.
const SESSION_KEY: &str = "session";

/// Evento para o frontend abrir a sessão da notificação clicada.
pub const OPEN_EVENT: &str = "notification://open";

/// Liga o clique das notificações à janela. Chamado uma vez no início.
pub fn setup(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |action| {
        // "tap" é o clique no corpo da notificação.
        if action.action_id() != "tap" {
            return;
        }
        let session = action
            .notification()
            .and_then(|n| n.extra().get(SESSION_KEY))
            .and_then(|v| v.as_str())
            .map(String::from);
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        if let Some(id) = session {
            let _ = handle.emit(OPEN_EVENT, id);
        }
    });
}

#[tauri::command]
pub fn notify_session(app: AppHandle, session_id: String, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra(SESSION_KEY, session_id)
        .show()
        .map_err(|e| e.to_string())
}
