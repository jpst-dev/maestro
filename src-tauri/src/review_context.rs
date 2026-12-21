//! Consentimento para usar somente a descrição de um card confirmado.
use crate::{incoming::Scope, review_store::RunStore};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::hash::BuildHasher;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct CardUse {
    pub key: String,
    pub grant: String,
    pub content: String,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    pub scope: Scope,
    pub source: String,
    pub provider: String,
    pub fields: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Grant {
    pub id: String,
    pub target: Target,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub only: Option<[String; 3]>,
}
impl Grant {
    pub fn new(target: Target, only: Option<[String; 3]>) -> Self {
        let id = std::collections::hash_map::RandomState::new()
            .hash_one("review")
            .to_string();
        Self { id, target, only }
    }
}
use crate::{incoming::review_diff, mepro};
use serde_json::{Value, json};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

const CARD: &str = "requirement";
const RESET: &str = "context_changed";

fn projection(key: &str, card: mepro::Card) -> Result<String, String> {
    if card.key != key {
        return Err(CARD.into());
    }
    card.descricao
        .filter(|s| !s.trim().is_empty() && s.len() <= 16000 && !s.contains('\0'))
        .ok_or_else(|| CARD.into())
}

// Identificadores locais de correlação. A autorização depende sempre de uma
// leitura autenticada nova. Não gravar a credencial ou o texto do requisito.
fn tag(secret: &hmac::Key, fields: &[&str]) -> String {
    use std::fmt::Write;
    let mut mac = hmac::Context::with_key(secret);
    for field in fields {
        mac.update(&(field.len() as u64).to_be_bytes());
        mac.update(field.as_bytes());
    }
    let mut result = String::with_capacity(64);
    for byte in mac.sign().as_ref() {
        write!(&mut result, "{byte:02x}").unwrap();
    }
    result
}
fn source(app: &tauri::AppHandle, store: &RunStore, id: &str) -> Result<(Target, String, hmac::Key), String> {
    let (scope, _): (Scope, u64) = serde_json::from_str(id).map_err(|_| RESET)?;
    if app.config().identifier != "com.maestro.me" || scope.edition != "me" {
        return Err(RESET.into());
    }
    let settings = app
        .store("workspace.json")
        .map_err(|_| RESET)?
        .get("settings")
        .ok_or(RESET)?;
    let base = settings["meproUrl"].as_str().ok_or(RESET)?.trim_end_matches('/');
    if base != "https://me.pro.mercadoe.rocks" {
        return Err(RESET.into());
    }
    let token = mepro::stored().map_err(|_| CARD)?;
    let secret = store.context_key()?;
    Ok((
        Target {
            scope,
            source: tag(&secret, &["credential", mepro::API, base, &token]),
            provider: "Claude Code / firstParty".into(),
            fields: "descricao".into(),
        },
        token,
        secret,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reference {
    key: String,
    stamp: String,
    grant: String,
}
pub struct Requirement {
    pub text: String,
    pub usage: CardUse,
}
fn read(
    target: &Target,
    token: &str,
    key: &str,
    id: &str,
    revision: &str,
    title: &str,
) -> Result<(String, String), String> {
    if key.len() > 64 || !key.contains('-') || mepro::valid_key(key).is_err() {
        return Err(CARD.into());
    }
    let text = projection(key, mepro::issue(mepro::API, token, key).map_err(|_| CARD)?)?;
    static SEED: std::sync::LazyLock<std::collections::hash_map::RandomState> =
        std::sync::LazyLock::new(Default::default);
    let stamp = SEED
        .hash_one(json!([target, id, revision, title, key, text]).to_string())
        .to_string();
    Ok((text, stamp))
}

// An association is confirmed in an open review, never restored on startup.
// The live UI may veto the association, but cannot authorize one by itself.
static LINKS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(Default::default);

#[tauri::command]
pub fn clear_review_link(id: String) {
    if let Ok(mut links) = LINKS.lock() {
        links.remove(&id);
    }
}
fn confirmed(secret: &hmac::Key, id: &str, revision: &str, title: &str, key: &str, grant: &str) -> bool {
    let Some(stamp) = binding(secret, id, revision, title, key) else {
        return false;
    };
    LINKS
        .lock()
        .is_ok_and(|links| links.get(id) == Some(&format!("{grant}:{stamp}")))
}

pub(crate) fn still_linked(
    app: &tauri::AppHandle,
    store: &RunStore,
    id: &str,
    revision: &str,
    title: &str,
    usage: &CardUse,
) -> bool {
    source(app, store, id).is_ok_and(|(target, _, secret)| {
        store.grant(&target, id, revision, "").is_some_and(|g| {
            g.only.is_none() && g.id == usage.grant && confirmed(&secret, id, revision, title, &usage.key, &g.id)
        })
    })
}

// An existing project grant alone never authorizes guessing a card from a title.
fn binding(secret: &hmac::Key, id: &str, revision: &str, title: &str, key: &str) -> Option<String> {
    let v: Value = serde_json::from_str(revision).ok()?;
    Some(tag(
        secret,
        &[
            "mr-binding",
            id,
            v["source"].as_str()?,
            v["target"].as_str()?,
            title,
            key,
        ],
    ))
}
pub(crate) fn automatic(
    app: &tauri::AppHandle,
    store: &RunStore,
    id: &str,
    revision: &str,
    title: &str,
    key: &str,
) -> Option<Requirement> {
    let (target, token, secret) = source(app, store, id).ok()?;
    let grant = store.grant(&target, id, revision, "")?;
    if grant.only.is_some() || !confirmed(&secret, id, revision, title, key, &grant.id) {
        return None;
    }
    let (text, _) = read(&target, &token, key, id, revision, title).ok()?;
    if source(app, store, id).ok()?.0 != target {
        return None;
    }
    Some(Requirement {
        usage: CardUse {
            grant: grant.id.clone(),
            key: key.to_owned(),
            content: tag(&secret, &["description", key, &text]),
        },
        text,
    })
}

pub fn verify(
    app: &tauri::AppHandle,
    store: &RunStore,
    id: &str,
    revision: &str,
    title: &str,
    reference: &Reference,
) -> Result<Requirement, String> {
    let (target, token, secret) = source(app, store, id)?;
    let key = &reference.key;
    let grant = store
        .grant(&target, id, revision, key)
        .filter(|g| g.id == reference.grant)
        .ok_or(RESET)?;
    let (text, stamp) = read(&target, &token, key, id, revision, title)?;
    if stamp != reference.stamp || source(app, store, id)?.0 != target {
        return Err(RESET.into());
    }
    Ok(Requirement {
        usage: CardUse {
            grant: grant.id.clone(),
            key: key.clone(),
            content: tag(&secret, &["description", key, &text]),
        },
        text,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Check,
    Preview,
    Review,
    Project,
}

#[tauri::command]
pub async fn review_requirement(
    app: tauri::AppHandle,
    id: String,
    revision: String,
    title: String,
    key: String,
    action: Action,
    stamp: Option<String>,
) -> Result<Value, String> {
    mepro::run(false, move || {
        let dir = app.path().app_data_dir().map_err(|_| "storage")?;
        let mut store = if matches!(action, Action::Check | Action::Preview) {
            RunStore::snapshot(&dir)?
        } else {
            RunStore::open(&dir)?
        };
        let (target, token, secret) = source(&app, &store, &id)?;
        if matches!(action, Action::Check | Action::Preview) {
            store.release_writer();
        }
        if matches!(action, Action::Check) && store.grant(&target, &id, &revision, &key).is_none() {
            return Ok(Value::Null);
        }
        let diff = review_diff::load(&app, &id, &revision)?;
        if diff.title != title {
            return Err(RESET.into());
        }
        let (description, receipt) = read(&target, &token, &key, &id, &revision, &title)?;
        if source(&app, &store, &id)?.0 != target {
            return Err(RESET.into());
        }
        if matches!(action, Action::Review | Action::Project) {
            if stamp.as_deref() != Some(&receipt) {
                return Err(RESET.into());
            }
            let only = matches!(action, Action::Review).then(|| [id.clone(), revision.clone(), key.clone()]);
            store.authorize(Grant::new(target.clone(), only))?;
        }
        // Consent can be revoked while reading the remote description.
        if matches!(action, Action::Check | Action::Preview) {
            drop(store);
            store = RunStore::snapshot(&dir)?;
        }
        let grant = store.grant(&target, &id, &revision, &key);
        if matches!(action, Action::Check) && grant.is_none() {
            return Ok(Value::Null);
        }
        if let Some(g) = grant.filter(|g| g.only.is_none())
            && matches!(action, Action::Project | Action::Check)
            && let Some(hash) = binding(&secret, &id, &revision, &title, &key)
            && let Ok(mut links) = LINKS.lock()
        {
            links.insert(id.clone(), format!("{}:{hash}", g.id));
        }
        let usage = grant.map(|g| CardUse {
            grant: g.id.clone(),
            key: key.clone(),
            content: tag(&secret, &["description", &key, &description]),
        });
        let history = store
            .history(&id, &revision)
            .into_iter()
            .filter(|r| r.card.is_some() && r.card == usage)
            .collect::<Vec<_>>();
        Ok(
            json!({"id":id,"revision":revision,"key":key,"stamp":receipt,"description":description,
            "grant":grant.map(|g|&g.id),"project":grant.is_some_and(|g|g.only.is_none()),"history":history}),
        )
    })
    .await
}

#[tauri::command]
pub async fn revoke_review_context(app: tauri::AppHandle, grant_id: String) -> Result<(), String> {
    if grant_id.is_empty() {
        return Err(RESET.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _reservation = crate::review_runner::Reservation::for_revocation()?;
        RunStore::open(&app.path().app_data_dir().map_err(|_| "storage")?)?
            .revoke((grant_id != "all").then_some(grant_id.as_str()))
    })
    .await
    .map_err(|_| "storage")?
}
#[tauri::command]
pub async fn clear_review_history(
    app: tauri::AppHandle,
    id: String,
    revision: String,
    previous: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = RunStore::open(&app.path().app_data_dir().map_err(|_| "storage")?)?;
        review_diff::load(&app, &id, &revision)?;
        store.forget(&id, &revision, previous)
    })
    .await
    .map_err(|_| "storage")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn review_tags_are_local_to_the_data_directory() {
        use std::{
            fs,
            time::{SystemTime, UNIX_EPOCH},
        };
        let root = std::env::temp_dir().join(format!(
            "maestro-review-tags-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let a = root.join("a");
        let b = root.join("b");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir(&b).unwrap();
        let tags = |dir: &std::path::Path| {
            let store = RunStore::open(dir).unwrap();
            let secret = store.context_key().unwrap();
            let token = "test-token";
            let description = "Only above the limit";
            (
                tag(&secret, &["credential", mepro::API, "example", token]),
                tag(&secret, &["description", "PI-1", description]),
            )
        };
        let first = tags(&a);
        let again = tags(&a);
        let other = tags(&b);
        let key_file = a.join("review-context.key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&key_file).unwrap().permissions().mode() & 0o077, 0);
        }
        fs::write(&key_file, b"truncated").unwrap();
        let store = RunStore::open(&a).unwrap();
        assert_eq!(store.context_key().err().as_deref(), Some("context_key"));
        assert_eq!(fs::read(&key_file).unwrap(), b"truncated");
        drop(store);
        for dir in [a, b] {
            fs::remove_file(dir.join("review-context.key")).unwrap();
            fs::remove_file(dir.join("review-runs.lock")).unwrap();
            fs::remove_dir(dir).unwrap();
        }
        fs::remove_dir(root).unwrap();
        assert_eq!(first, again);
        assert_ne!(first.0, other.0);
        assert_ne!(first.1, other.1);
    }
    #[test]
    fn automatic_binding_survives_only_the_same_confirmed_mr() {
        let secret = hmac::Key::new(hmac::HMAC_SHA256, b"fixture");
        let bound = |id, branch, title, key| {
            binding(
                &secret,
                id,
                &json!({"source":branch,"target":"main"}).to_string(),
                title,
                key,
            )
        };
        let a = bound("id", "feat", "Title", "PI-1").unwrap();
        for b in [
            bound("other", "feat", "Title", "PI-1"),
            bound("id", "fix", "Title", "PI-1"),
            bound("id", "feat", "Changed", "PI-1"),
            bound("id", "feat", "Title", "PI-2"),
        ] {
            assert_ne!(b.unwrap(), a);
        }
        assert_eq!(binding(&secret, "id", "{}", "Title", "PI-1"), None);
        let v = r#"{"source":"feat","target":"main"}"#;
        LINKS.lock().unwrap().insert("id".into(), format!("grant:{a}"));
        assert!(confirmed(&secret, "id", v, "Title", "PI-1", "grant"));
        assert!(!confirmed(&secret, "id", v, "Title", "PI-2", "grant"));
        clear_review_link("id".into());
        assert!(!confirmed(&secret, "id", v, "Title", "PI-1", "grant"));
    }
    #[test]
    fn requirement_is_description_only_and_exact() {
        let card = |key: &str, description: &str| {
            serde_json::from_value(serde_json::json!({
                "key":key,"descricao":description,"pai_key":"PI-10","titulo":"private","comentarios":["hidden"]
            }))
            .unwrap()
        };
        assert_eq!(projection("PI-1", card("PI-1", "test")).unwrap(), "test");
        assert!(projection("PI-1", card("PI-2", "test")).is_err());
        assert!(projection("PI-1", card("PI-1", "   ")).is_err());
        assert!(projection("PI-1", card("PI-1", &"x".repeat(16001))).is_err());
    }
}
