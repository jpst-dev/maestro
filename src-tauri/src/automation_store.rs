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
pub(crate) fn same_owner(base: &str, id: u64) -> bool {
    owner(base).is_ok_and(|(_, user)| user == id)
}
pub(crate) const UNVERIFIED: &str = "credential_unconfirmed";
pub(crate) const ACCOUNT_CHANGED: &str = "account_changed";

pub(crate) fn owner(base: &str) -> Result<(String, u64), String> {
    read_owner(gitlab::stored_token(base), |token| verified_user(base, token))
}
fn read_owner(
    stored: Result<String, String>,
    lookup: impl FnOnce(&str) -> Option<u64>,
) -> Result<(String, u64), String> {
    let token = stored.map_err(|_| UNVERIFIED)?;
    let id = lookup(&token).ok_or(UNVERIFIED)?;
    Ok((token, id))
}
pub(crate) fn check_owner((current, id): (String, u64), token: &str, user: u64) -> Result<(), String> {
    if id != user {
        return Err(ACCOUNT_CHANGED.into());
    }
    if current != token {
        return Err(UNVERIFIED.into());
    }
    Ok(())
}

pub(crate) fn verified_user(base: &str, token: &str) -> Option<u64> {
    VERIFIED
        .lock()
        .ok()?
        .as_ref()
        .filter(|(key, _)| key.as_ref() == credential(base, token).as_ref())
        .map(|(_, id)| *id)
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub(crate) fn new_id() -> Result<String, String> {
    let mut bytes = [0; 16];
    SystemRandom::new().fill(&mut bytes).map_err(|_| STORAGE)?;
    Ok(hex(&bytes))
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Data {
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    consents: HashMap<String, String>,
    schema: u8,
    version: u64,
    rules: Vec<Rule>,
}
pub(crate) enum PollCheck<'a> {
    Start(u64),
    Running(&'a Rule),
    Finish,
}
impl Data {
    fn check_version(&self, expected: u64) -> Result<(), String> {
        if expected != self.version {
            return Err(STALE.into());
        }
        Ok(())
    }
    fn check_poll(&self, check: &PollCheck<'_>) -> Result<(), String> {
        match check {
            PollCheck::Start(expected) => self.check_version(*expected),
            PollCheck::Running(active)
                if !self
                    .rules
                    .iter()
                    .any(|r| r.id == active.id && r.mode == "auto" && r.version == active.version) =>
            {
                Err(STALE.into())
            }
            _ => Ok(()),
        }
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
                        .any(|p| p.id == r.id || (p.mode != "off" && r.mode != "off" && r.overlaps(p)))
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
            consents: HashMap::new(),
            schema: 1,
            version: 0,
            rules: vec![],
        }),
        Err(_) => Err(STORAGE.into()),
    }
}
pub(crate) fn write(file: &Path, data: &impl Serialize) -> Result<(), String> {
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
    profile: Option<Value>,
    probes: Option<Vec<BaseProbe>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BaseProbe {
    id: String,
    project_id: String,
    remote_id: u64,
    root: String,
    branch: String,
    target: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    user_id: u64,
    version: u64,
    rules: Vec<Rule>,
    card_remotes: HashMap<String, Option<u64>>,
    base_remotes: HashMap<String, Option<u64>>,
    #[serde(flatten)]
    readings: BaseReadings,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    review_failures: Vec<incoming::Batch>,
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
    remote_hints(base, projects, active, origin)
}

fn remote_hints(
    base: &str,
    projects: &Value,
    active: Vec<&Rule>,
    origin: impl Fn(&str) -> Option<String>,
) -> HashMap<String, Option<u64>> {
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

fn approval(rule: &Rule, profile: &Value, projects: &Value) -> Result<String, String> {
    let folders = rule
        .project_ids
        .iter()
        .map(|id| projects.as_array()?.iter().find(|p| p["id"] == *id)?["path"].as_str())
        .collect::<Option<Vec<_>>>()
        .ok_or(SCOPE)?;
    Ok(crate::review_scheduler::fingerprint(
        &serde_json::json!([rule, profile, folders]).to_string(),
    ))
}

// No projects, rules, permissions or version candidates are accepted from the timer.
pub(crate) fn automatic_rules(
    app: &tauri::AppHandle,
    base: &str,
    user: u64,
    check: PollCheck<'_>,
) -> Result<Vec<Rule>, String> {
    let store = app.store("workspace.json").map_err(|_| STORAGE)?;
    let settings = store.get("settings").ok_or(SCOPE)?;
    let projects = store.get("projects").ok_or(SCOPE)?;
    let me = app.config().identifier == "com.maestro.me";
    let base = base.trim_end_matches('/');
    if settings["gitlabUrl"].as_str().map(|s| s.trim_end_matches('/')) != Some(base) {
        return Err(SCOPE.into());
    }
    let (token, verified) = owner(base)?;
    if verified != user {
        return Err(ACCOUNT_CHANGED.into());
    }
    let key = hex(digest::digest(&digest::SHA256, format!("{me}\0{base}\0{user}").as_bytes()).as_ref());
    let file = app
        .path()
        .app_data_dir()
        .map_err(|_| STORAGE)?
        .join(format!("automation-{key}.json"));
    let data = read(&file, me)?;
    checked_rules(
        &data,
        &check,
        &token,
        user,
        |rule| {
            let profile =
                crate::review_runner::automatic_profile(app, &rule.instructions).map_err(|_| "profile_changed")?;
            if data.consents.get(&rule.id) != Some(&approval(rule, &profile, &projects)?) {
                return Err("consent_changed".into());
            }
            if !rule.project_ids.iter().all(|id| {
                settings["reviewProjects"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().any(|v| v == id))
            }) {
                return Err(SCOPE.into());
            }
            Ok(())
        },
        || owner(base),
    )
}

fn checked_rules(
    data: &Data,
    check: &PollCheck<'_>,
    token: &str,
    user: u64,
    authorize: impl Fn(&Rule) -> Result<(), String>,
    current: impl FnOnce() -> Result<(String, u64), String>,
) -> Result<Vec<Rule>, String> {
    data.check_poll(check)?;
    let mut rules = vec![];
    for rule in data
        .rules
        .iter()
        .filter(|r| r.mode == "auto" && r.action == "privateReview")
    {
        if let PollCheck::Running(active) = check
            && active.id != rule.id
        {
            continue;
        }
        authorize(rule)?;
        rules.push(rule.clone());
    }
    check_owner(current()?, token, user)?;
    Ok(rules)
}

fn checked_scope(
    snapshot: Snapshot,
    data: &Data,
    token: &str,
    current: impl FnOnce() -> Result<(String, u64), String>,
) -> Result<Snapshot, String> {
    let latest = current();
    if snapshot
        .review_failures
        .iter()
        .any(|batch| batch.loss == Some("account"))
    {
        return Err(ACCOUNT_CHANGED.into());
    }
    check_owner(latest?, token, snapshot.user_id)?;
    data.check_version(snapshot.version)?;
    Ok(snapshot)
}

// The rule's projects are authenticated together. A missing task folder only
// invalidates that comparison, never the other tasks in the same PDD.
fn same_base_project(
    base: &str,
    bindings: &HashMap<String, u64>,
    expected: u64,
    project: &str,
    root: &str,
    origin: impl Fn(&str) -> Option<String>,
) -> bool {
    [project, root].into_iter().all(|folder| {
        origin(folder)
            .and_then(|url| incoming::project_path(&url, base))
            .and_then(|name| bindings.get(&name.to_lowercase()))
            == Some(&expected)
    })
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct BaseReadings {
    comparisons: HashMap<String, crate::files::BranchSummary>,
    temporary: Vec<String>,
}

fn check_base(
    base: &str,
    token: &str,
    user: u64,
    rule: &Rule,
    probes: &[BaseProbe],
    path: impl Fn(&String) -> Result<String, &'static str>,
    confirm: impl FnOnce() -> Result<(), String>,
) -> Result<BaseReadings, String> {
    use incoming::Failure::{Limited, Temporary};
    let mut readings = BaseReadings::default();
    let paths: Vec<_> = rule.project_ids.iter().map(|id| path(id).unwrap_or_default()).collect();
    let bindings = match incoming::rule_bindings(base, token, user, &paths) {
        Ok(value) => value,
        Err(Temporary | Limited(_)) => {
            readings.temporary.extend(probes.iter().map(|p| p.id.clone()));
            confirm()?;
            return Ok(readings);
        }
        Err(_) => return Err(SCOPE.into()),
    };
    let mut tips = HashMap::new();
    for probe in probes {
        let id = probe.remote_id;
        if !rule.remote_ids.contains(&id) {
            return Err(SCOPE.into());
        }
        if rule.filters.get("target").is_some_and(|t| *t != probe.target) {
            return Err(SCOPE.into());
        }
        let Ok(project) = path(&probe.project_id) else { continue };
        let mut matches = rule
            .remote_ids
            .iter()
            .zip(&bindings.selected)
            .filter_map(|(expected, actual)| (*expected == id).then_some(actual));
        if !matches.clone().any(|actual| matches!(actual,Ok(value) if *value == id)) {
            if matches.any(|actual| matches!(actual, Err(Temporary | Limited(_)))) {
                readings.temporary.push(probe.id.clone());
            }
            continue;
        }
        if !same_base_project(
            base,
            &bindings.by_path,
            id,
            &project,
            &probe.root,
            crate::review::origin,
        ) {
            continue;
        }
        let tip = tips
            .entry((id, &probe.target))
            .or_insert_with(|| incoming::base_tip(base, token, id, &probe.target));
        match tip {
            Ok(sha) => {
                if let Some(sum) = crate::files::verified_base(&probe.root, &probe.branch, &probe.target, sha) {
                    readings.comparisons.insert(probe.id.clone(), sum);
                }
            }
            Err(Temporary | Limited(_)) => readings.temporary.push(probe.id.clone()),
            Err(_) => {}
        }
    }
    confirm()?;
    Ok(readings)
}

fn review_failures(
    ids: &[String],
    expected: &[u64],
    selected: Result<Vec<Result<u64, incoming::Failure>>, incoming::Failure>,
) -> Vec<incoming::Batch> {
    let selected = selected.unwrap_or_else(|error| vec![Err(error); ids.len()]);
    if selected.len() == ids.len()
        && expected.len() == ids.len()
        && selected
            .iter()
            .zip(expected)
            .all(|(actual, id)| actual.as_ref().ok() == Some(id))
    {
        return vec![];
    }
    // Never run a partially verified rule. Only discard drafts for a proven loss.
    ids.iter()
        .enumerate()
        .map(|(i, id)| {
            let reason = match selected.get(i) {
                Some(Err(reason)) => *reason,
                Some(Ok(actual)) if expected.get(i).is_some_and(|id| id != actual) => incoming::Failure::Binding,
                _ => incoming::Failure::Temporary,
            };
            incoming::Batch::failed(vec![id.clone()], None, reason)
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
        readings: BaseReadings::default(),
        review_failures: vec![],
        base_remotes: if matches!(request.op.as_str(), "check" | "checkBase") {
            HashMap::new()
        } else {
            let active = data
                .rules
                .iter()
                .filter(|r| r.trigger == "base" && r.mode != "off")
                .collect();
            remote_hints(base, &projects, active, crate::review::origin)
        },
        card_remotes: if matches!(request.op.as_str(), "check" | "checkBase") {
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
        return Err(ACCOUNT_CHANGED.into());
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
            "pause" if rule.mode != "off" => {
                data.consents.remove(&rule.id);
                rule.mode = "off".into();
                rule.remote_ids.clear();
                rule.version = next;
            }
            "checkBase" => {
                let probes = request.probes.ok_or(INVALID)?;
                if rule.trigger != "base"
                    || rule.mode == "off"
                    || probes.is_empty()
                    || probes.len() > 100
                    || settings["gitlabUrl"].as_str().map(|s| s.trim_end_matches('/')) != Some(base)
                {
                    return Err(INVALID.into());
                }
                if rule.mode == "auto" {
                    crate::automation_pause::check(&app)?;
                }
                let readings = check_base(base, &token, user, rule, &probes, path, || {
                    if owner(base)? != (token.clone(), user)
                        || projects != store.get("projects").unwrap_or(Value::Null)
                        || settings["gitlabUrl"] != store.get("settings").unwrap_or(Value::Null)["gitlabUrl"]
                    {
                        return Err(SCOPE.into());
                    }
                    read(&file, me)?.check_version(expected)
                })?;
                return Ok(Snapshot {
                    readings,
                    ..snapshot(data)
                });
            }
            "activate" | "activateAuto" | "activateBaseAuto" | "check" => {
                let automatic = request.op == "activateAuto";
                let base_auto = request.op == "activateBaseAuto";
                if (base_auto && rule.trigger != "base") || (automatic && rule.action != "privateReview") {
                    return Err(INVALID.into());
                }
                let verify = request.op == "check";
                if (verify && rule.mode != "ask") || (!verify && rule.mode != "off") {
                    return Err(INVALID.into());
                }
                if matches!(rule.trigger.as_str(), "qa" | "taskFlow") && (!me || !crate::mepro::mepro_status()) {
                    return Err(SCOPE.into());
                }
                let review = matches!(rule.trigger.as_str(), "reviewRequested" | "newRevision");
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
                let check_target = verify && !review && rule.trigger != "weekday";
                if check_target {
                    folders.push(path(request.target_project_id.as_ref().ok_or(SCOPE)?)?);
                }
                let mut review_failures = vec![];
                let mut ids = if verify && review {
                    let actual = incoming::review_bindings(
                        base,
                        &token,
                        user,
                        &folders,
                        Some((if me { "me" } else { "personal" }, &rule.remote_ids)),
                    )
                    .map(|bindings| bindings.selected);
                    review_failures = self::review_failures(&rule.project_ids, &rule.remote_ids, actual);
                    rule.remote_ids.clone()
                } else {
                    incoming::rule_projects(base, &token, user, &folders)?
                };
                if check_target && !ids.pop().is_some_and(|id| rule.remote_ids.contains(&id)) {
                    return Err(SCOPE.into());
                }
                if verify && ids != rule.remote_ids {
                    return Err(SCOPE.into());
                }
                rule.remote_ids = ids;
                rule.mode = if automatic || base_auto { "auto" } else { "ask" }.into();
                if !rule.valid(me) {
                    return Err(INVALID.into());
                }
                if verify {
                    if projects != store.get("projects").unwrap_or(Value::Null)
                        || settings["reviewProjects"] != store.get("settings").unwrap_or(Value::Null)["reviewProjects"]
                    {
                        return Err(SCOPE.into());
                    }
                    return checked_scope(
                        Snapshot {
                            review_failures,
                            ..snapshot(data)
                        },
                        &read(&file, me)?,
                        &token,
                        || owner(base),
                    );
                }
                rule.version = next;
                if automatic {
                    let profile = crate::review_runner::automatic_profile(&app, &rule.instructions)?;
                    if request.profile.as_ref() != Some(&profile) {
                        return Err("O perfil Revisar mudou. Confira as configurações.".into());
                    }
                    data.consents
                        .insert(rule.id.clone(), approval(rule, &profile, &projects)?);
                }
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
    if request.op == "pause"
        && let Some(id) = request.id
    {
        crate::review_runner::stop_automatic(&id);
    }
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
    fn draft_scope_credential_switch_is_global_even_before_a_batch_exists() {
        for stored in [Ok("renewal".into()), Ok("other".into()), Err("locked".into())] {
            assert_eq!(
                read_owner(stored, |s| (s == "original").then_some(7)).unwrap_err(),
                "credential_unconfirmed"
            );
        }
        assert_eq!(read_owner(Ok("renewal".into()), |_| Some(7)).unwrap().1, 7);
        for (token, user, expected) in [
            ("original", 7, None),
            ("other", 8, Some(ACCOUNT_CHANGED)),
            ("renewal", 7, Some(UNVERIFIED)),
            ("original", 7, None),
        ] {
            assert_eq!(
                check_owner((token.into(), user), "original", 7).err().as_deref(),
                expected
            );
        }
    }
    #[test]
    fn draft_scope_preserves_other_projects_when_one_binding_fails() {
        use incoming::Failure::{Denied, Temporary};
        let ids = vec!["a".into(), "b".into()];
        let expected = [11, 12];
        assert!(!review_failures(&ids, &[11], Ok(vec![Ok(11), Ok(12)])).is_empty());
        let failures = |selected| review_failures(&ids, &expected, selected);
        assert!(failures(Ok(vec![Ok(11), Ok(12)])).is_empty());
        for failed in [Err(Denied), Ok(13)] {
            let result = failures(Ok(vec![failed, Ok(12)]));
            assert_eq!(result[0].state, "denied");
            assert_eq!(result[0].loss, failed.is_ok().then_some("binding"));
            assert_eq!(result[1].state, "error");
            assert_eq!(result[1].local_project_ids, ["b"]);
        }
        assert!(failures(Err(Temporary)).iter().all(|b| b.state == "error"));
        assert!(failures(Err(Denied)).iter().all(|b| b.state == "denied"));
    }

    #[test]
    fn base_binding_isolates_a_missing_worktree() {
        let binding = HashMap::from([("g/api".into(), 17)]);
        let probe = |root: &str| {
            same_base_project("https://gl", &binding, 17, "project", root, |path| match path {
                "missing" => None,
                "other" => Some("https://gl/g/web.git".into()),
                "foreign" => Some("https://elsewhere/g/api.git".into()),
                _ => Some("git@gl:g/API.git".into()),
            })
        };
        assert!(!probe("missing"));
        assert!(!probe("other"));
        assert!(!probe("foreign"));
        assert!(probe("ok"));
    }

    #[test]
    fn base_batch_isolates_an_unavailable_project() {
        use std::{io::Read, net::TcpListener};
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", socket.local_addr().unwrap());
        let dir = std::env::temp_dir().join(format!("base-check-{}", new_id().unwrap()));
        fs::create_dir_all(&dir).unwrap();
        let git = |args: &[&str]| {
            let out = crate::hidden_command("git")
                .current_dir(&dir)
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap().trim().to_string()
        };
        git(&["init", "-q", "-b", "topic"]);
        git(&["remote", "add", "origin", &format!("{base}/g/api.git")]);
        git(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "test",
        ]);
        let sha = git(&["rev-parse", "HEAD"]);
        git(&["update-ref", "refs/remotes/origin/develop", &sha]);
        let path = dir.to_string_lossy().into_owned();
        let missing = dir.join("missing").to_string_lossy().into_owned();
        let url = format!("{base}/g/api");
        let server = std::thread::spawn(move || {
            for status in [200, 200, 503, 403] {
                for (endpoint, body) in [
                    ("/user", serde_json::json!({"id":7})),
                    (
                        "/projects/g%2Fapi",
                        serde_json::json!({"id":17,"path_with_namespace":"g/api","web_url":url}),
                    ),
                    (
                        "/projects/17/repository/branches/develop",
                        serde_json::json!({"name":"develop","commit":{"id":sha}}),
                    ),
                ] {
                    let (mut stream, _) = socket.accept().unwrap();
                    let mut buf = [0; 2048];
                    let n = stream.read(&mut buf).unwrap();
                    assert!(String::from_utf8_lossy(&buf[..n]).starts_with(&format!("GET /api/v4{endpoint} ")));
                    let data = body.to_string();
                    let code = if endpoint.ends_with("develop") { status } else { 200 };
                    write!(
                        stream,
                        "HTTP/1.1 {code} OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        data.len(),
                        data
                    )
                    .unwrap();
                }
            }
        });
        let rule: Rule = serde_json::from_value(serde_json::json!({
            "id":"b", "name":"Base", "version":1, "mode":"auto", "trigger":"base", "action":"notify",
            "projectIds":["lost","p"],"remoteIds":[18,17],"where":{},"profileId":"","instructions":"","comparePrevious":false,"localTime":""
        })).unwrap();
        let probe = |id: &str, remote_id| BaseProbe {
            id: id.into(),
            project_id: id.into(),
            remote_id,
            root: path.clone(),
            branch: "topic".into(),
            target: "develop".into(),
        };
        let probes = [probe("lost", 18), probe("p", 17), probe("alias", 17)];
        let run = |revoked| {
            check_base(
                &base,
                "test",
                7,
                &rule,
                &probes,
                |id| Ok(if id == "lost" { missing.clone() } else { path.clone() }),
                || if revoked { Err(STALE.into()) } else { Ok(()) },
            )
        };
        let result = run(false).unwrap();
        assert_eq!(result.comparisons.len(), 2);
        assert!(result.comparisons["p"].counted && result.comparisons["alias"].counted);
        assert!(result.temporary.is_empty());
        assert!(matches!(run(true),Err(e) if e == STALE));
        assert_eq!(run(false).unwrap().temporary, ["p", "alias"]);
        let denied = run(false).unwrap();
        assert!(denied.temporary.is_empty() && denied.comparisons.is_empty());
        server.join().unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn base_tip_checks_exact_branch_and_sha() {
        use std::{io::Read, net::TcpListener};
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", socket.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (name, sha) in [
                ("release/v1", "a".repeat(40)),
                ("main", "b".repeat(40)),
                ("release/v1", "bad".into()),
            ] {
                let (mut stream, _) = socket.accept().unwrap();
                let mut buf = [0; 2048];
                let n = stream.read(&mut buf).unwrap();
                assert!(
                    String::from_utf8_lossy(&buf[..n])
                        .starts_with("GET /api/v4/projects/17/repository/branches/release%2Fv1 ")
                );
                let data = serde_json::json!({"name":name, "commit":{"id":sha}}).to_string();
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    data.len(),
                    data
                )
                .unwrap();
            }
        });
        let tip = || incoming::base_tip(&base, "test", 17, "release/v1").ok();
        assert_eq!(tip(), Some("a".repeat(40)));
        assert_eq!(tip(), None);
        assert_eq!(tip(), None);
        server.join().unwrap();
    }
    #[test]
    fn in_flight_checks_only_its_own_rule_version() {
        let rule:Rule=serde_json::from_value(serde_json::json!({
            "id":"a","name":"Review","version":1,"mode":"auto","trigger":"reviewRequested","action":"privateReview",
            "projectIds":["a"],"remoteIds":[17],"where":{},"instructions":"","profileId":"review","comparePrevious":false,"localTime":""
        })).unwrap();
        let mut data = Data {
            version: 2,
            schema: 1,
            rules: vec![rule.clone()],
            consents: HashMap::new(),
        };
        let snapshot = |review_failures| Snapshot {
            user_id: 7,
            version: 2,
            rules: vec![rule.clone()],
            readings: BaseReadings::default(),
            base_remotes: HashMap::new(),
            card_remotes: HashMap::new(),
            review_failures,
        };
        let refusal = incoming::Batch::failed(vec!["a".into()], None, incoming::Failure::Account);
        let check = checked_scope(snapshot(vec![refusal]), &data, "t", || Err(UNVERIFIED.into()));
        assert_eq!(check.err().as_deref(), Some(ACCOUNT_CHANGED));
        for (token, id, expected) in [
            ("changed", 8, Some(ACCOUNT_CHANGED)),
            ("renewed", 7, Some(UNVERIFIED)),
            ("t", 7, None),
        ] {
            let owner = || Ok((token.into(), id));
            let automatic = checked_rules(&data, &PollCheck::Running(&rule), "t", 7, |_| Ok(()), owner);
            assert_eq!(automatic.err().as_deref(), expected);
            let check = checked_scope(snapshot(vec![]), &data, "t", owner);
            assert_eq!(check.err().as_deref(), expected);
        }
        // Exercise the command path with an unchanged owner. An empty success
        // would also pass the running check, which maps the result to ().
        let owner = || Ok(("t".into(), 7));
        let running = PollCheck::Running(&rule);
        let refused = checked_rules(&data, &running, "t", 7, |_| Err("consent_changed".into()), owner);
        assert_eq!(refused.err().as_deref(), Some("consent_changed"));
        data.version += 1;
        let stale = checked_scope(snapshot(vec![]), &data, "t", owner);
        assert_eq!(stale.err().as_deref(), Some(STALE));
        assert_eq!(
            checked_rules(&data, &running, "t", 7, |_| Ok(()), owner).unwrap().len(),
            1
        );
        assert!(data.check_poll(&PollCheck::Start(1)).is_err());
        assert!(data.check_poll(&PollCheck::Running(&rule)).is_ok());
        data.rules[0].mode = "off".into();
        let paused = checked_rules(&data, &running, "t", 7, |_| Ok(()), owner);
        assert_eq!(paused.err().as_deref(), Some(STALE));
        assert!(data.check_poll(&PollCheck::Running(&rule)).is_err());
        data.rules[0].mode = "auto".into();
        data.rules[0].version = 2;
        assert!(data.check_poll(&PollCheck::Running(&rule)).is_err());
    }
    #[test]
    fn automatic_consent_requires_the_same_rule_profile_and_folders() {
        let projects = serde_json::json!([{"id":"a","path":"repo"}]);
        let mut rule:Rule=serde_json::from_value(serde_json::json!({
            "id":"r","name":"Review","version":1,"mode":"auto","trigger":"reviewRequested","action":"privateReview",
            "projectIds":["a"],"remoteIds":[17],"where":{},"instructions":"","profileId":"review","comparePrevious":false,"localTime":""
        })).unwrap();
        let profile = serde_json::json!({"id":"review","model":"sonnet"});
        let stamp = approval(&rule, &profile, &projects).unwrap();
        assert!(approval(&rule, &profile, &serde_json::json!([])).is_err());
        assert_ne!(
            stamp,
            approval(&rule, &profile, &serde_json::json!([{"id":"a","path":"other"}])).unwrap()
        );
        assert_ne!(
            stamp,
            approval(&rule, &serde_json::json!({"id":"review","model":"opus"}), &projects).unwrap()
        );
        rule.instructions = "extra".into();
        assert_ne!(stamp, approval(&rule, &profile, &projects).unwrap());
    }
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
            consents: HashMap::new(),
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
        data.rules[0].trigger = "base".into();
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
