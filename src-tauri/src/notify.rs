//! Notificação do sistema quando uma sessão termina, erra ou precisa de
//! você. Quem decide se avisa é o frontend (sabe qual sessão está na tela);
//! aqui só mostra e, no clique, traz a janela para a frente e abre a sessão.

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

/// Chave, nos dados da notificação, com o id da sessão.
const SESSION_KEY: &str = "session";

fn destination(opinion: Option<bool>) -> (&'static str, &'static str) {
    if opinion == Some(true) {
        ("opinion", "notification://opinion")
    } else {
        (SESSION_KEY, OPEN_EVENT)
    }
}

#[test]
fn opinion_routes_only_to_the_request_view() {
    assert_eq!(destination(None), (SESSION_KEY, OPEN_EVENT));
    assert_eq!(destination(Some(false)), (SESSION_KEY, OPEN_EVENT));
    assert_eq!(destination(Some(true)), ("opinion", "notification://opinion"));
}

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
        let session = action.notification().and_then(|n| {
            [destination(Some(true)), destination(None)].into_iter().find_map(|(key, event)| {
                n.extra().get(key)?.as_str().map(|id| (event, id.to_owned()))
            })
        });
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        if let Some((event, id)) = session {
            let _ = handle.emit(event, id);
        }
    });
}

#[tauri::command]
pub fn notify_session(app: AppHandle, session_id: String, title: String, body: String, opinion: Option<bool>) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra(destination(opinion).0, session_id)
        .show()
        .map_err(|e| e.to_string())
}
