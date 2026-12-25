//! Pedidos de permissão do Claude Code segurados para o chat responder.
//!
//! O hook `PermissionRequest` chega por HTTP ao servidor local (`mcp.rs`). Em
//! vez de responder na hora, o app guarda o pedido, avisa a tela e espera a
//! decisão (`permission_respond`). Enquanto isso a caixa do terminal continua
//! na tela: quem responder primeiro vale. Fim de rodada, fim de sessão,
//! `permission_release` ou o tempo máximo soltam o pedido sem decidir.

use crate::mcp_identity::Origin;
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};

/// Tempo do hook `PermissionRequest` na configuração do Claude Code.
pub const HOOK_TIMEOUT_SECS: u64 = 3600;
/// O app solta um pouco antes do Claude Code desistir.
pub const HOLD: Duration = Duration::from_secs(3590);

/// Evento `chat://permission`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionEvent {
    pub id: u64,
    pub session: String,
    pub launch: String,
    pub tool_name: String,
    pub tool_input: Value,
    pub suggestions: Value,
}

pub enum Notice {
    Open(PermissionEvent),
    Closed { id: u64, session: String },
}

/// Um pedido aberto: sessão e canal. `Some` = decisão; `None` = soltar.
type OpenRequest = (Origin, Sender<Option<Value>>);

/// Pedidos abertos, por id.
#[derive(Default)]
pub struct Permissions {
    next: AtomicU64,
    open: Mutex<HashMap<u64, OpenRequest>>,
}

/// Eventos que encerram a rodada ou a sessão: soltam todos os pedidos dela.
const RELEASES_ALL: [&str; 6] = ["SessionStart", "Interrupt", "Stop", "StopFailure", "UserPromptSubmit", "SessionEnd"];

impl Permissions {
    pub(crate) fn pending(&self, instance: &str) -> bool {
        self.open.lock().map_or(true, |open| open.values().any(|(o, _)| o.instance == instance))
    }
    /// Hook de uma sessão. `PermissionRequest`: segura até decidir, soltar ou
    /// passar `hold` e devolve o corpo da resposta (`None` = sem decisão).
    pub fn on_hook(&self, origin: &Origin, ev: &Value, hold: Duration, notify: &dyn Fn(Notice)) -> Option<String> {
        let session = &origin.scope.tab;
        let name = ev["hook_event_name"].as_str().unwrap_or("");
        if RELEASES_ALL.contains(&name) {
            self.release_session(&origin.instance);
            return None;
        }
        if name != "PermissionRequest" {
            return None;
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = channel();
        {
            let mut open = self.open.lock().unwrap();
            if !origin.active() { return None; }
            open.insert(id, (origin.clone(), tx));
        }
        notify(Notice::Open(PermissionEvent {
            id,
            session: session.to_string(),
            launch: origin.scope.launch.clone(),
            tool_name: ev["tool_name"].as_str().unwrap_or("").to_string(),
            tool_input: ev["tool_input"].clone(),
            suggestions: ev["permission_suggestions"].clone(),
        }));
        let decision = rx.recv_timeout(hold).ok().flatten();
        self.open.lock().unwrap().remove(&id);
        notify(Notice::Closed { id, session: session.to_string() });
        decision.filter(|_| origin.active()).map(|d| hook_reply(&d))
    }

    /// Decisão da tela. `false` se o pedido já não está aberto.
    fn take(&self, id: u64, window: &str) -> Option<Sender<Option<Value>>> {
        let mut open = self.open.lock().unwrap();
        let (origin, _) = open.get(&id)?;
        if !origin.active() || origin.scope.window != window { return None; }
        open.remove(&id).map(|(_, tx)| tx)
    }

    pub fn respond(&self, id: u64, window: &str, decision: Value) -> bool {
        self.take(id, window).is_some_and(|tx| tx.send(Some(decision)).is_ok())
    }

    pub fn release(&self, id: u64, window: &str) {
        if let Some(tx) = self.take(id, window) {
            let _ = tx.send(None);
        }
    }

    pub fn release_session(&self, session: &str) {
        self.open.lock().unwrap().retain(|_, (s, tx)| {
            if s.instance == session {
                let _ = tx.send(None);
            }
            s.instance != session
        });
    }
}

/// Decisão da tela para um pedido segurado (`decision` do hook: behavior,
/// message, updatedInput, updatedPermissions, interrupt). `false` se ele já
/// foi resolvido (terminal respondeu, rodada acabou).
#[tauri::command]
pub fn permission_respond(state: tauri::State<'_, crate::mcp::McpState>, window: tauri::WebviewWindow, id: u64, decision: Value) -> bool {
    state.permissions.respond(id, window.label(), decision)
}

/// A tela viu o pedido resolvido no terminal: solta sem decidir.
#[tauri::command]
pub fn permission_release(state: tauri::State<'_, crate::mcp::McpState>, window: tauri::WebviewWindow, id: u64) {
    state.permissions.release(id, window.label());
}

/// Corpo da resposta HTTP do hook com a decisão da tela.
pub fn hook_reply(decision: &Value) -> String {
    json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::sync::mpsc::{Receiver, channel};
    use std::thread::JoinHandle;

    fn origin(tab: &str) -> Origin {
        let mut reg = crate::mcp_identity::Registry::default();
        let mut origin = reg.issue(crate::mcp_identity::fake_scope(tab)).unwrap().origin;
        origin.instance = tab.into();
        origin
    }

    #[test]
    fn revoked_origin_cannot_open_a_late_permission() {
        let state = crate::mcp::McpState::default();
        let lease = state.registry.lock().unwrap().issue(crate::mcp_identity::fake_scope("s1")).unwrap();
        state.revoke(&lease.origin.instance);
        assert!(state.permissions.on_hook(&lease.origin, &ask("Bash"), Duration::ZERO, &|_| panic!("late permission")).is_none());
    }

    #[test]
    fn closed_instance_releases_only_its_permissions() {
        let state = crate::mcp::McpState::default();
        let lease = state.registry.lock().unwrap().issue(crate::mcp_identity::fake_scope("s1")).unwrap();
        let p = &state.permissions;
        let (new, id, _) = hold_in_thread(p, "s1", LONG);
        assert!(!p.respond(id, "other", json!({"behavior":"allow"})));
        let result = p.on_hook(&lease.origin, &ask("Bash"), LONG, &|notice| {
            if let Notice::Open(ev) = notice {
                state.revoke(&lease.origin.instance);
                assert!(!p.respond(ev.id, "main", json!({"behavior":"allow"})));
            }
        });
        assert!(result.is_none());
        assert!(p.respond(id, "main", json!({"behavior":"deny"})));
        assert!(new.join().unwrap().is_some());
    }

    fn ask(tool: &str) -> Value {
        json!({"hook_event_name":"PermissionRequest","tool_name":tool,"tool_input":{"command":"ls"},"permission_suggestions":[]})
    }

    /// Segura um pedido numa thread e devolve o id assim que a tela é avisada.
    fn hold_in_thread(p: &Arc<Permissions>, session: &str, hold: Duration) -> (JoinHandle<Option<String>>, u64, Receiver<(bool, u64, String)>) {
        let (tx, rx) = channel();
        let want = session.to_string();
        let (p, session) = (p.clone(), session.to_string());
        let h = std::thread::spawn(move || {
            p.on_hook(&origin(&session), &ask("Bash"), hold, &|n| {
                let _ = tx.send(match n {
                    Notice::Open(ev) => {
                        assert_eq!(ev.tool_name, "Bash");
                        assert_eq!(ev.tool_input, json!({"command":"ls"}));
                        assert_eq!(ev.suggestions, json!([]));
                        (true, ev.id, ev.session)
                    }
                    Notice::Closed { id, session } => (false, id, session),
                });
            })
        });
        let (open, id, s) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(open);
        assert_eq!(s, want);
        (h, id, rx)
    }

    const LONG: Duration = Duration::from_secs(30);

    #[test]
    fn segura_ate_a_tela_responder() {
        let p = Arc::new(Permissions::default());
        let (h, id, rx) = hold_in_thread(&p, "s1", LONG);
        assert!(p.respond(id, "main", json!({"behavior":"allow"})));
        assert_eq!(h.join().unwrap(), Some(hook_reply(&json!({"behavior":"allow"}))));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (false, id, "s1".to_string()));
        assert!(!p.respond(id, "main", json!({"behavior":"allow"})));
    }

    #[test]
    fn responder_depois_de_solto_devolve_false() {
        let p = Arc::new(Permissions::default());
        let (h, id, _rx) = hold_in_thread(&p, "s1", LONG);
        p.release(id, "main");
        assert_eq!(h.join().unwrap(), None);
        assert!(!p.respond(id, "main", json!({"behavior":"allow"})));
    }

    #[test]
    fn solta_por_sessao() {
        let p = Arc::new(Permissions::default());
        let (a, _, _ra) = hold_in_thread(&p, "s1", LONG);
        let (b, _, _rb) = hold_in_thread(&p, "s1", LONG);
        let (c, id_c, _rc) = hold_in_thread(&p, "s2", LONG);
        p.release_session("s1");
        assert_eq!(a.join().unwrap(), None);
        assert_eq!(b.join().unwrap(), None);
        assert!(p.respond(id_c, "main", json!({"behavior":"allow"})));
        assert!(c.join().unwrap().is_some());
    }

    #[test]
    fn compatibility_interrupt_closes_only_its_own_request() {
        let p = Arc::new(Permissions::default());
        let (first, id, _) = hold_in_thread(&p, "one", LONG);
        let (second, other, _) = hold_in_thread(&p, "two", LONG);
        let cases: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        p.on_hook(&origin("one"), &cases["interrupt"], LONG, &|_| {});
        assert!(!p.respond(id, "main", json!({"behavior":"allow"})));
        assert_eq!(first.join().unwrap(), None);
        assert!(p.respond(other, "main", json!({"behavior":"deny"})));
        assert!(second.join().unwrap().is_some());
    }

    #[test]
    fn eventos_que_soltam() {
        let p = Arc::new(Permissions::default());
        for e in ["Stop", "StopFailure", "UserPromptSubmit", "SessionEnd", "SessionStart"] {
            let (h, id, _r) = hold_in_thread(&p, "s1", LONG);
            assert_eq!(p.on_hook(&origin("s1"), &json!({"hook_event_name": e}), LONG, &|_| {}), None, "{e}");
            assert!(!p.respond(id, "main", json!({"behavior":"allow"})), "{e}");
            assert_eq!(h.join().unwrap(), None, "{e}");
        }
        let (first, id1, _r1) = hold_in_thread(&p, "s1", LONG);
        for e in ["PreToolUse", "PostToolUse", "SubagentStop", "Notification"] {
            assert_eq!(p.on_hook(&origin("s1"), &json!({"hook_event_name": e}), LONG, &|_| {}), None, "{e}");
        }
        // Um segundo pedido na mesma sessão não solta o primeiro.
        let (second, id2, _r2) = hold_in_thread(&p, "s1", LONG);
        assert_ne!(id1, id2);
        assert!(p.respond(id1, "main", json!({"behavior":"allow"})));
        assert!(p.respond(id2, "main", json!({"behavior":"deny"})));
        assert!(first.join().unwrap().is_some());
        assert!(second.join().unwrap().is_some());
    }

    #[test]
    fn tempo_maximo() {
        let p = Arc::new(Permissions::default());
        let (h, id, rx) = hold_in_thread(&p, "s1", Duration::from_millis(50));
        assert_eq!(h.join().unwrap(), None);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (false, id, "s1".to_string()));
    }

    #[test]
    fn resposta_do_hook() {
        assert_eq!(
            serde_json::from_str::<Value>(&hook_reply(&json!({"behavior":"deny","message":"x"}))).unwrap(),
            json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"x"}}})
        );
        assert_eq!(HOOK_TIMEOUT_SECS, 3600);
        assert_eq!(HOLD, Duration::from_secs(3590));
    }
}
