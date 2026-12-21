//! Local rule definitions. Neither approval nor execution state is copied into a draft.
use crate::{automation_policy::Rule, gitlab, incoming};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, fs, io::Write, path::Path, sync::Mutex};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

const STORAGE: &str = "Não foi possível ler ou gravar as regras. O arquivo anterior foi preservado.";
const SCOPE: &str = "Confira a conta, a conexão e os projetos do GitLab.";
const STALE: &str = "As regras mudaram. Recarregue antes de continuar.";
const INVALID: &str = "A regra ou o modo não é válido para este projeto.";
static VERIFIED: Mutex<Option<(digest::Digest, u64)>> = Mutex::new(None);

fn credential(base: &str, token: &str) -> digest::Digest {
    digest::digest(
        &digest::SHA256,
        format!("{}\0{}", base.trim_end_matches('/'), token).as_bytes(),
    )
}
pub fn remember_verified(base: &str, token: &str, user: u64) {
    if let Ok(mut value) = VERIFIED.lock() {
        *value = Some((credential(base, token), user));
    }
}
fn owner(base: &str) -> Result<(String, u64), String> {
    let token = gitlab::stored_token(base).map_err(|_| SCOPE)?;
    let id = VERIFIED
        .lock()
        .map_err(|_| SCOPE)?
        .as_ref()
        .filter(|(key, _)| key.as_ref() == credential(base, &token).as_ref())
        .map(|(_, id)| *id)
        .ok_or(SCOPE)?;
    Ok((token, id))
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn new_id() -> Result<String, String> {
    let mut bytes = [0; 16];
    SystemRandom::new().fill(&mut bytes).map_err(|_| STORAGE)?;
    Ok(hex(&bytes))
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Data {
    schema: u8,
    version: u64,
    rules: Vec<Rule>,
}
impl Data {
    fn check_version(&self, expected: u64) -> Result<(), String> {
        if expected != self.version {
            return Err(STALE.into());
        }
        Ok(())
    }
    fn valid(&self, me: bool) -> bool {
        self.schema == 1
            && self.rules.len() <= 100
            && self.rules.iter().enumerate().all(|(i, r)| {
                r.valid(me)
                    && !r.id.is_empty()
                    && r.version > 0
                    && r.version <= self.version
                    && !self.rules[..i]
                        .iter()
                        .any(|p| p.id == r.id || (p.mode == "ask" && r.mode == "ask" && r.overlaps(p)))
            })
    }
}
fn read(file: &Path, me: bool) -> Result<Data, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice::<Data>(&bytes)
            .ok()
            .filter(|data| data.valid(me))
            .ok_or_else(|| STORAGE.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Data {
            schema: 1,
            version: 0,
            rules: vec![],
        }),
        Err(_) => Err(STORAGE.into()),
    }
}
fn write(file: &Path, data: &Data) -> Result<(), String> {
    let temp = file.with_extension(new_id()?);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut out = options.open(&temp).map_err(|_| STORAGE)?;
    let saved = out
        .write_all(&serde_json::to_vec(data).map_err(|_| STORAGE)?)
        .and_then(|_| out.sync_all());
    drop(out);
    if saved.and_then(|_| fs::rename(&temp, file)).is_err() {
        let _ = fs::remove_file(temp);
        return Err(STORAGE.into());
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    base: String,
    op: String,
    user_id: Option<u64>,
    expected_version: Option<u64>,
    draft: Option<Rule>,
    id: Option<String>,
    target_project_id: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    user_id: u64,
    version: u64,
    rules: Vec<Rule>,
    card_remotes: HashMap<String, Option<u64>>,
}

// Only a local routing hint for cards without an MR. A positive ID is a candidate
// for confirmation, zero a distinct origin, and None means the scope is unknown.
fn card_remotes(
    base: &str,
    projects: &Value,
    rules: &[Rule],
    origin: impl Fn(&str) -> Option<String>,
) -> HashMap<String, Option<u64>> {
    let active: Vec<_> = rules
        .iter()
        .filter(|r| r.mode == "ask" && matches!(r.trigger.as_str(), "qa" | "taskFlow"))
        .collect();
    if active.is_empty() {
        return HashMap::new();
    }
    let origins: HashMap<_, _> = projects
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let id = p["id"].as_str()?;
            let remote = p["path"].as_str().and_then(&origin);
            Some((id, remote))
        })
        .collect();
    let repo = |url: &str| incoming::project_path(url, base).map(|name| name.to_ascii_lowercase());
    let mut bindings = HashMap::new();
    let mut incomplete = false;
    for rule in active {
        for (id, remote_id) in rule.project_ids.iter().zip(&rule.remote_ids) {
            let Some(name) = origins.get(id.as_str()).and_then(|v| v.as_deref()).and_then(repo) else {
                incomplete = true;
                continue;
            };
            let value = bindings.entry(name).or_insert(Some(*remote_id));
            if *value != Some(*remote_id) {
                *value = None;
            }
        }
    }
    origins
        .into_iter()
        .map(|(id, remote)| {
            let scope = remote.and_then(|url| {
                if !gitlab::matches_instance(&url, base) {
                    return gitlab::parse_remote(&url).map(|_| 0);
                }
                let name = repo(&url)?;
                bindings
                    .get(&name)
                    .copied()
                    .unwrap_or_else(|| (!incomplete).then_some(0))
            });
            (id.to_owned(), scope)
        })
        .collect()
}

fn process(app: tauri::AppHandle, request: Request) -> Result<Snapshot, String> {
    let store = app.store("workspace.json").map_err(|_| STORAGE)?;
    let me = app.config().identifier == "com.maestro.me";
    let url = reqwest::Url::parse(&request.base).map_err(|_| SCOPE)?;
    let base = url.as_str().trim_end_matches('/');
    if url.scheme() != "https"
        || url.port().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || base != request.base.trim_end_matches('/')
    {
        return Err(SCOPE.into());
    }
    let (token, user) = owner(base)?;
    let dir = app.path().app_data_dir().map_err(|_| STORAGE)?;
    let key = hex(digest::digest(&digest::SHA256, format!("{me}\0{base}\0{user}").as_bytes()).as_ref());
    let file = dir.join(format!("automation-{key}.json"));
    let projects = store.get("projects").unwrap_or(Value::Null);
    let snapshot = |data: Data| Snapshot {
        card_remotes: if request.op == "check" {
            HashMap::new()
        } else {
            card_remotes(base, &projects, &data.rules, crate::review::origin)
        },
        user_id: user,
        version: data.version,
        rules: data.rules,
    };
    if request.op == "load" {
        return Ok(snapshot(read(&file, me)?));
    }
    if request.user_id != Some(user) {
        return Err(SCOPE.into());
    }
    let expected = request.expected_version.ok_or(STALE)?;
    let mut data = read(&file, me)?;
    data.check_version(expected)?;
    let settings = store.get("settings").unwrap_or(Value::Null);
    let path = |id: &String| {
        projects
            .as_array()
            .and_then(|p| p.iter().find(|v| v["id"] == *id))
            .and_then(|p| p["path"].as_str())
            .map(str::to_owned)
            .ok_or(SCOPE)
    };
    let paths = |rule: &Rule| rule.project_ids.iter().map(path).collect::<Result<Vec<_>, _>>();
    let next = expected.checked_add(1).ok_or(STORAGE)?;
    if request.op == "save" {
        let mut rule = request.draft.ok_or(INVALID)?;
        if rule.mode != "off" || !rule.valid(me) {
            return Err(INVALID.into());
        }
        paths(&rule)?;
        if rule.id.is_empty() && rule.version == 0 {
            rule.id = new_id()?;
            rule.version = next;
            data.rules.push(rule);
        } else {
            let current = data
                .rules
                .iter_mut()
                .find(|r| r.id == rule.id && r.version == rule.version && r.mode == "off")
                .ok_or(STALE)?;
            rule.version = next;
            *current = rule;
        }
    } else {
        let index = data
            .rules
            .iter()
            .position(|rule| Some(&rule.id) == request.id.as_ref())
            .ok_or(STALE)?;
        let rule = &mut data.rules[index];
        match request.op.as_str() {
            "delete" if rule.mode == "off" => {
                data.rules.remove(index);
            }
            "pause" if rule.mode == "ask" => {
                rule.mode = "off".into();
                rule.remote_ids.clear();
                rule.version = next;
            }
            "activate" | "check" => {
                let verify = request.op == "check";
                if verify != (rule.mode == "ask") {
                    return Err(INVALID.into());
                }
                if matches!(rule.trigger.as_str(), "qa" | "taskFlow") && (!me || !crate::mepro::mepro_status()) {
                    return Err(SCOPE.into());
                }
                let review = rule.trigger == "reviewRequested";
                if review
                    && !rule.project_ids.iter().all(|id| {
                        settings["reviewProjects"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().any(|v| v == id))
                    })
                {
                    return Err(SCOPE.into());
                }
                let mut folders = paths(rule)?;
                let check_target = verify && !review;
                if check_target {
                    folders.push(path(request.target_project_id.as_ref().ok_or(SCOPE)?)?);
                }
                let mut ids = incoming::rule_projects(base, &token, user, &folders)?;
                if check_target && !ids.pop().is_some_and(|id| rule.remote_ids.contains(&id)) {
                    return Err(SCOPE.into());
                }
                if verify && ids != rule.remote_ids {
                    return Err(SCOPE.into());
                }
                rule.remote_ids = ids;
                rule.mode = "ask".into();
                if !rule.valid(me) {
                    return Err(INVALID.into());
                }
                if verify {
                    if owner(base)? != (token, user)
                        || projects != store.get("projects").unwrap_or(Value::Null)
                        || settings["reviewProjects"] != store.get("settings").unwrap_or(Value::Null)["reviewProjects"]
                    {
                        return Err(SCOPE.into());
                    }
                    read(&file, me)?.check_version(expected)?;
                    return Ok(snapshot(data));
                }
                rule.version = next;
            }
            _ => return Err(INVALID.into()),
        }
    }
    data.version = next;
    if !data.valid(me) {
        return Err("Confira o limite de 100 regras e as sobreposições entre projetos e condições.".into());
    }
    fs::create_dir_all(&dir).map_err(|_| STORAGE)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .read(true)
        .create(true)
        .truncate(false)
        .open(file.with_extension("lock"))
        .map_err(|_| STORAGE)?;
    lock.try_lock().map_err(|_| STALE)?;
    if owner(base)? != (token, user)
        || projects != store.get("projects").unwrap_or(Value::Null)
        || settings["reviewProjects"] != store.get("settings").unwrap_or(Value::Null)["reviewProjects"]
    {
        return Err(SCOPE.into());
    }
    read(&file, me)?.check_version(expected)?;
    write(&file, &data)?;
    Ok(snapshot(data))
}

// With no verified account we cannot choose a book. Never interpret an unreadable
// file as permission to run the global policy. Only expose the aggregate answer.
fn all_inactive(dir: &Path, me: bool) -> Result<bool, String> {
    let files = match fs::read_dir(dir) {
        Ok(files) => files,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
        Err(_) => return Err(STORAGE.into()),
    };
    for entry in files {
        let entry = entry.map_err(|_| STORAGE)?;
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.starts_with("automation-") && name.ends_with(".json") {
            if !entry.file_type().map_err(|_| STORAGE)?.is_file() {
                return Err(STORAGE.into());
            }
            if read(&entry.path(), me)?.rules.iter().any(|rule| rule.mode != "off") {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

#[tauri::command]
pub async fn automation_rules_inactive(app: tauri::AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_data_dir().map_err(|_| STORAGE)?;
        all_inactive(&dir, app.config().identifier == "com.maestro.me")
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub async fn automation_rules(app: tauri::AppHandle, request: Request) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || process(app, request))
        .await
        .map_err(|_| STORAGE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_card_aliases_are_local_and_instance_bound() {
        let projects = serde_json::json!([
            {"id":"a","path":"main"}, {"id":"b","path":"clone"}, {"id":"c","path":"elsewhere"},
            {"id":"d","path":"unknown"}, {"id":"e","path":"other"}
        ]);
        let rule: Rule = serde_json::from_value(serde_json::json!({
            "id":"r", "name":"QA", "version":1, "mode":"ask", "trigger":"qa", "action":"notify",
            "projectIds":["a"], "remoteIds":[17], "where":{}, "instructions":"", "profileId":"", "comparePrevious":false, "localTime":""
        })).unwrap();
        let origin = |path: &str| match path {
            "main" => Some("https://gl.example/g/R.git".to_owned()),
            "clone" => Some("git@gl.example:g/r.git".to_owned()),
            "elsewhere" => Some("git@other.example:g/r.git".to_owned()),
            "other" => Some("https://gl.example/g/other.git".to_owned()),
            _ => None,
        };
        let remotes = card_remotes("https://gl.example", &projects, std::slice::from_ref(&rule), origin);
        assert_eq!(remotes["a"], Some(17));
        assert_eq!(remotes["b"], Some(17));
        assert_eq!(remotes["c"], Some(0));
        assert_eq!(remotes["d"], None);
        assert_eq!(remotes["e"], Some(0));
        assert!(card_remotes("https://gl.example", &projects, &[], |_| panic!("unneeded git call")).is_empty());
    }

    #[test]
    fn automation_offline_only_when_all_books_are_known_inactive() {
        let dir = std::env::temp_dir().join(format!("maestro-rule-{}", new_id().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("automation-a.json");
        let other = dir.join("automation-b.json");
        std::fs::write(dir.join("workspace.json"), b"unrelated").unwrap();
        assert!(all_inactive(&dir, true).unwrap());
        let mut rule: Rule = serde_json::from_value(serde_json::json!({
            "id":"a", "name":"Comments", "version":1, "mode":"off", "trigger":"comment", "action":"notify",
            "projectIds":["p"], "remoteIds":[], "where":{}, "instructions":"", "profileId":"", "comparePrevious":false, "localTime":""
        })).unwrap();
        let mut data = Data {
            schema: 1,
            version: 1,
            rules: vec![rule.clone()],
        };
        write(&file, &data).unwrap();
        write(&other, &data).unwrap();
        assert!(all_inactive(&dir, true).unwrap());
        rule.mode = "ask".into();
        rule.remote_ids = vec![17];
        data.rules[0] = rule;
        write(&other, &data).unwrap();
        assert!(!all_inactive(&dir, true).unwrap());
        std::fs::write(&other, b"broken").unwrap();
        assert!(all_inactive(&dir, true).is_err());
        assert_eq!(std::fs::read(&other).unwrap(), b"broken");
        for name in ["automation-a.json", "automation-b.json", "workspace.json"] {
            std::fs::remove_file(dir.join(name)).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn automation_store_detects_stale_writers_and_preserves_bad_data() {
        let dir = std::env::temp_dir().join(format!("maestro-rule-{}", new_id().unwrap()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("rules.json");
        let mut data = read(&file, true).unwrap();
        assert!(data.check_version(0).is_ok());
        data.version += 1;
        write(&file, &data).unwrap();
        assert!(read(&file, true).unwrap().check_version(0).is_err());
        std::fs::write(&file, b"broken").unwrap();
        assert!(read(&file, true).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"broken");
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
