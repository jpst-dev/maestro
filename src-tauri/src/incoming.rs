//! Pedidos de revisão por conta e projeto. Nunca interpreta uma página parcial como remoção.
#[path = "review_diff.rs"]
pub(crate) mod review_diff;
use crate::{gitlab, review};
use reqwest::{Url, blocking::Client};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::BuildHasher;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri_plugin_store::StoreExt;

#[derive(Clone, Debug, Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub edition: String,
    pub instance: String,
    pub user_id: u64,
    pub project_id: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Version {
    source: String,
    target: String,
    base_sha: String,
    start_sha: String,
    head_sha: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Incoming {
    pub id: String,
    pub scope: Scope,
    local_project_ids: Vec<String>,
    pub(crate) iid: u64,
    pub(crate) title: String,
    pub(crate) author: String,
    url: String,
    pub(crate) source_branch: String,
    target_branch: String,
    pub revision: Option<String>,
    version: Option<Version>,
    checked_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) automatic: Option<crate::review_runner::AutomaticStatus>,
    pub my_approval: &'static str,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completion_unconfirmed: Option<bool>,
    pub attention: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub scope: Option<Scope>,
    pub(crate) local_project_ids: Vec<String>,
    pub rows: Vec<Incoming>,
    #[serde(skip)]
    pub drafts: HashSet<String>,
    checked_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) loss: Option<&'static str>,
    pub state: &'static str,
    pub message: Option<String>,
    pub history_unavailable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history_warning: Option<&'static str>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum Failure {
    Account,
    Denied,
    Lookup,
    Invalid,
    UnexpectedStatus,
    Temporary,
    Limited(u64),
    Origin,
    Binding,
    LocalOrigin,
}
type Read<T> = Result<T, Failure>;

impl Batch {
    pub(crate) fn failed(ids: Vec<String>, scope: Option<Scope>, failure: Failure) -> Self {
        let (state, message) = match failure {
            Failure::Account => (
                "denied",
                "A conta mudou ou o GitLab recusou o acesso à conta. Confira a conexão e consulte os pedidos novamente.".into(),
            ),
            Failure::Denied | Failure::Lookup => (
                "denied",
                "Acesso ao projeto não confirmado. Confira a conta e as permissões do GitLab.".into(),
            ),
            Failure::LocalOrigin => (
                "error",
                "Não foi possível confirmar a origem local. Confira a pasta e o origin e consulte os pedidos de novo."
                    .into(),
            ),
            Failure::Binding | Failure::Origin => (
                "denied",
                "O origin não identifica um projeto desta instância do GitLab.".into(),
            ),
            Failure::Limited(s) => ("error", format!("Limite do GitLab. Tente novamente em {s} s.")),
            Failure::Temporary => ("error", "Não foi possível consultar todas as páginas do GitLab.".into()),
            Failure::UnexpectedStatus | Failure::Invalid => {
                ("error", "O GitLab retornou dados incompletos ou divergentes.".into())
            }
        };
        Self {
            scope,
            local_project_ids: ids,
            rows: vec![],
            drafts: HashSet::new(),
            checked_at: None,
            state,
            history_unavailable: false,
            history_warning: None,
            loss: match failure {
                Failure::Account => Some("account"),
                Failure::Binding => Some("binding"),
                Failure::Lookup => Some("lookup"),
                _ => None,
            },
            message: Some(message),
        }
    }
}

fn number(v: &Value) -> Read<u64> {
    v.as_u64()
        .filter(|&n| n > 0 && n <= 9_007_199_254_740_991)
        .ok_or(Failure::Invalid)
}
fn field(v: &Value) -> Read<&str> {
    v.as_str().filter(|s| !s.trim().is_empty()).ok_or(Failure::Invalid)
}

static PAUSED: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);
// Só para exibir o último retrato como desatualizado. A chave é local ao processo.
// Nunca inferir a conta ou o repositório a partir do id da pasta.
type ScopeKey = (u64, u64);
static SCOPES: LazyLock<Mutex<HashMap<ScopeKey, Scope>>> = LazyLock::new(Default::default);
fn credential_key(edition: &str, base: &str, token: &str) -> u64 {
    static HASH: LazyLock<std::collections::hash_map::RandomState> = LazyLock::new(Default::default);
    HASH.hash_one((edition, base, token))
}
fn scope_key(edition: &str, base: &str, token: &str, path: &str) -> ScopeKey {
    static HASH: LazyLock<std::collections::hash_map::RandomState> = LazyLock::new(Default::default);
    (
        credential_key(edition, base, token),
        HASH.hash_one((edition, base, token, path)),
    )
}

struct Api<'a> {
    base: &'a str,
    token: &'a str,
    client: Client,
}

impl Api<'_> {
    fn read(&self, path: &str, page: Option<u32>) -> Read<(Value, Option<String>, Option<u32>)> {
        if let Some(left) = PAUSED
            .lock()
            .unwrap()
            .get(self.base)
            .and_then(|t| t.checked_duration_since(Instant::now()))
        {
            return Err(Failure::Limited(left.as_secs() + 1));
        }
        let resp = self
            .client
            .get(format!("{}{path}", gitlab::api(self.base)))
            .header("PRIVATE-TOKEN", self.token)
            .send()
            .map_err(|_| Failure::Temporary)?;
        match resp.status().as_u16() {
            200 => {}
            // A path lookup can fail before the remote project ID is known.
            403 | 404 if path.strip_prefix("/projects/").is_some_and(|repo| !repo.contains('/')) => {
                return Err(Failure::Lookup);
            }
            401 => return Err(Failure::Account),
            403 if path == "/user" => return Err(Failure::Account),
            403 | 404 => return Err(Failure::Denied),
            429 => {
                let delay = resp
                    .headers()
                    .get("Retry-After")
                    .and_then(|h| h.to_str().ok())
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(60)
                    .max(1) as u64;
                PAUSED
                    .lock()
                    .unwrap()
                    .insert(self.base.into(), Instant::now() + Duration::from_secs(delay));
                return Err(Failure::Limited(delay));
            }
            status if path.contains("/versions/") && status < 500 => return Err(Failure::UnexpectedStatus),
            _ => return Err(Failure::Temporary),
        }
        let header = |name: &str| {
            resp.headers()
                .get(name)
                .map(|h| h.to_str().map_err(|_| Failure::Invalid))
                .transpose()
        };
        let mut count = None;
        let mut next = header("X-Next-Page")?.map(String::from);
        if let Some(page) = page {
            let number = |name: &str| {
                header(name)?
                    .map(|s| s.parse::<u32>().map_err(|_| Failure::Invalid))
                    .transpose()
            };
            let total = number("X-Total-Pages")?;
            count = number("X-Total")?;
            let link_next = header("Link")?.is_some_and(|s| s.contains("rel=\"next\""));
            if number("X-Page")?.is_some_and(|p| p != page)
                || total.is_some_and(|n| n.max(1) < page)
                || next.as_deref() == Some("") && (link_next || total.is_some_and(|n| n > page))
                || total.is_some_and(|n| n <= page) && (link_next || next.as_ref().is_some_and(|n| !n.is_empty()))
            {
                return Err(Failure::Invalid);
            }
            if next.is_none() {
                if link_next || total.is_some_and(|n| n > page) {
                    next = Some((page + 1).to_string());
                } else if total.is_some() {
                    next = Some(String::new());
                }
            }
        }
        let data = if path.contains("/versions") {
            use std::io::Read as _;
            let mut bytes = Vec::new();
            resp.take(8_388_609)
                .read_to_end(&mut bytes)
                .map_err(|_| Failure::Temporary)?;
            if bytes.len() > 8_388_608 {
                return Err(Failure::Invalid);
            }
            serde_json::from_slice(&bytes).map_err(|_| Failure::Invalid)?
        } else {
            resp.json().map_err(|_| Failure::Invalid)?
        };
        Ok((data, next, count))
    }
    fn get(&self, path: &str) -> Read<Value> {
        self.read(path, None).map(|r| r.0)
    }

    fn project(&self, path: &str) -> Read<(u64, String)> {
        let info = self.get(&format!("/projects/{}", gitlab::encode(path)))?;
        let name = field(&info["path_with_namespace"])?;
        field(&info["web_url"])?;
        if !name.eq_ignore_ascii_case(path) || !same_url(&info["web_url"], &format!("{}/{name}", self.base)) {
            return Err(Failure::Origin);
        }
        Ok((number(&info["id"])?, name.to_owned()))
    }

    fn approval(&self, path: &str, user: u64) -> Read<&'static str> {
        match self.get(&format!("{path}/approvals")) {
            Ok(v) => {
                let Some(people) = v["approved_by"].as_array() else {
                    return Ok("unknown");
                };
                if people.iter().any(|p| p["user"]["id"] == user) {
                    Ok("present")
                } else if people.iter().all(|p| number(&p["user"]["id"]).is_ok()) {
                    Ok("absent")
                } else {
                    Ok("unknown")
                }
            }
            Err(e @ (Failure::Limited(_) | Failure::Account)) => Err(e),
            // A edição do GitLab pode não expor aprovações. Reconferir o acesso ao MR.
            Err(Failure::Denied) => {
                self.get(path)?;
                Ok("unknown")
            }
            Err(_) => Ok("unknown"),
        }
    }

    fn requests(&self, scope: &Scope, project: &str, ids: &[String]) -> Read<Batch> {
        let root = format!("/projects/{}/merge_requests", scope.project_id);
        let mut rows = vec![];
        let mut seen = HashSet::new();
        let mut forks = 0;
        let mut drafts = HashSet::new();
        let mut expected = None;
        for page in 1..=1000 {
            let (data, next, count) = self.read(
                &format!(
                    "{root}?state=opened&scope=all&reviewer_id={}&order_by=created_at&sort=asc&per_page=100&page={page}",
                    scope.user_id
                ),
                Some(page),
            )?;
            if let Some(n) = count
                && expected.replace(n).is_some_and(|old| old != n)
            {
                return Err(Failure::Invalid);
            }
            let entries = data.as_array().ok_or(Failure::Invalid)?;
            for item in entries {
                let iid = number(&item["iid"])?;
                if !seen.insert(iid) {
                    return Err(Failure::Invalid);
                }
                if !is_request(item, scope, iid, &mut drafts)? {
                    continue;
                }
                if item["source_project_id"] != scope.project_id {
                    forks += 1;
                    continue;
                }
                let path = format!("{root}/{iid}");
                let mr = self.get(&path)?;
                let url = format!("{}/{project}/-/merge_requests/{iid}", self.base);
                if mr["iid"] != iid
                    || mr["source_project_id"] != scope.project_id
                    || !same_url(&mr["web_url"], &url)
                    || mr["author"]["id"] != item["author"]["id"]
                {
                    return Err(Failure::Invalid);
                }
                if !is_request(&mr, scope, iid, &mut drafts)? {
                    continue;
                }
                let source = field(&mr["source_branch"])?;
                let target = field(&mr["target_branch"])?;
                let version = version_of(&mr, source, target);
                let revision = version.as_ref().map(|v| serde_json::to_string(v).unwrap());
                rows.push(Incoming {
                    id: serde_json::to_string(&(scope, iid)).unwrap(),
                    scope: scope.clone(),
                    local_project_ids: ids.to_vec(),
                    iid,
                    title: field(&mr["title"])?.into(),
                    author: field(&mr["author"]["username"])?.into(),
                    url,
                    source_branch: source.into(),
                    target_branch: target.into(),
                    version,
                    revision,
                    checked_at: 0,
                    automatic: None,
                    my_approval: self.approval(&path, scope.user_id)?,
                    done: false,
                    completion_unconfirmed: None,
                    attention: None,
                });
            }
            match next.as_deref() {
                Some("") => break,
                None if entries.len() < 100 => break,
                Some(s) if s.parse::<u32>().ok() != Some(page + 1) => return Err(Failure::Invalid),
                _ if page == 1000 => return Err(Failure::Invalid),
                _ => {}
            }
        }
        // O total refere-se à lista bruta, antes de excluir rascunhos, forks e MRs próprios.
        if expected.is_some_and(|n| n as usize != seen.len()) {
            return Err(Failure::Invalid);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        for row in &mut rows {
            row.checked_at = now;
        }
        Ok(Batch {
            scope: Some(scope.clone()),
            local_project_ids: ids.to_vec(),
            rows,
            drafts,
            checked_at: Some(now),
            loss: None,
            state: "complete",
            history_unavailable: false,
            history_warning: None,
            message: (forks > 0).then(|| format!("Pedidos de forks fora da cobertura: {forks}.")),
        })
    }
}

fn same_url(raw: &Value, expected: &str) -> bool {
    Url::parse(expected)
        .ok()
        .is_some_and(|url| raw.as_str().and_then(|s| Url::parse(s).ok()).as_ref() == Some(&url))
}

fn version_of(mr: &Value, source: &str, target: &str) -> Option<Version> {
    let sha = |k: &str| {
        mr["diff_refs"][k]
            .as_str()
            .filter(|s| gitlab::full_sha(s))
            .map(String::from)
    };
    let head_sha = sha("head_sha")?;
    if mr["sha"] != head_sha {
        return None;
    }
    Some(Version {
        source: source.into(),
        target: target.into(),
        base_sha: sha("base_sha")?,
        start_sha: sha("start_sha")?,
        head_sha,
    })
}

fn is_request(mr: &Value, scope: &Scope, iid: u64, drafts: &mut HashSet<String>) -> Read<bool> {
    number(&mr["source_project_id"])?;
    match field(&mr["state"])? {
        "opened" => {}
        "closed" | "merged" | "locked" => return Ok(false),
        _ => return Err(Failure::Invalid),
    }
    if mr["project_id"] != scope.project_id || mr["target_project_id"] != scope.project_id {
        return Err(Failure::Invalid);
    }
    let reviewers = mr["reviewers"].as_array().ok_or(Failure::Invalid)?;
    if reviewers.iter().any(|r| number(&r["id"]).is_err()) {
        return Err(Failure::Invalid);
    }
    let draft = mr["draft"]
        .as_bool()
        .or_else(|| mr["work_in_progress"].as_bool())
        .ok_or(Failure::Invalid)?;
    let assigned = number(&mr["author"]["id"])? != scope.user_id && reviewers.iter().any(|r| r["id"] == scope.user_id);
    if assigned && draft {
        drafts.insert(serde_json::to_string(&(scope, iid)).unwrap());
    }
    Ok(assigned && !draft)
}

fn discover(
    edition: &str,
    base: &str,
    token: &str,
    projects: Vec<(String, String)>,
    active: impl Fn() -> bool,
) -> Vec<Batch> {
    let mut grouped = BTreeMap::<String, Vec<String>>::new();
    for (id, path) in projects {
        grouped.entry(path.to_ascii_lowercase()).or_default().push(id);
    }
    let all = || grouped.values().flatten().cloned().collect::<Vec<_>>();
    // Keep a mid-query credential failure distinct even if the original
    // credential returns before the command's final owner check.
    let inactive = || {
        let mut batch = Batch::failed(all(), None, Failure::Denied);
        batch.loss = Some("credential");
        vec![batch]
    };
    let failure = |path: &str, ids: &[String], user: Option<u64>, error: Failure| {
        let key = scope_key(edition, base, token, path);
        let mut cache = SCOPES.lock().unwrap();
        if matches!(error, Failure::Lookup)
            && let Some(known) = cache.remove(&key)
            && user == Some(known.user_id)
        {
            return Batch::failed(ids.to_vec(), Some(known), Failure::Denied);
        }
        let prior = match error {
            Failure::Temporary | Failure::Limited(_) => cache
                .get(&key)
                .filter(|s| user.is_none_or(|id| s.user_id == id))
                .cloned(),
            _ => None,
        };
        if prior.is_none() {
            cache.remove(&key);
        }
        Batch::failed(ids.to_vec(), prior, error)
    };
    let unavailable = |error| {
        if !active() {
            return inactive();
        }
        grouped
            .iter()
            .map(|(path, ids)| failure(path, ids, None, error))
            .collect()
    };
    let Ok(client) = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return unavailable(Failure::Temporary);
    };
    let api = Api { base, token, client };
    let user_id = match api.get("/user").and_then(|v| number(&v["id"])) {
        Ok(id) => id,
        Err(e) => return unavailable(e),
    };
    if crate::automation_store::verified_user(base, token).is_some_and(|expected| user_id != expected) {
        return unavailable(Failure::Account);
    }
    let mut batches = vec![];
    for (path, ids) in &grouped {
        let (project_id, canonical) = match api.project(path) {
            Ok(p) => p,
            Err(Failure::Account) => return unavailable(Failure::Account),
            Err(e) => {
                batches.push(failure(path, ids, Some(user_id), e));
                continue;
            }
        };
        let scope = Scope {
            edition: edition.into(),
            instance: base.into(),
            user_id,
            project_id,
        };
        let batch = api
            .requests(&scope, &canonical, ids)
            .unwrap_or_else(|e| Batch::failed(ids.clone(), Some(scope), e));
        if batch.loss == Some("account") {
            return unavailable(Failure::Account);
        }
        batches.push(batch);
    }
    if !active() {
        return inactive();
    }
    let mut cache = SCOPES.lock().unwrap();
    for (path, batch) in grouped.keys().zip(&batches) {
        let key = scope_key(edition, base, token, path);
        if batch.state == "complete"
            && let Some(scope) = &batch.scope
        {
            if cache.len() >= 512 {
                cache.clear();
            }
            cache.insert(key, scope.clone());
        } else if batch.state == "denied" || cache.get(&key) != batch.scope.as_ref() {
            cache.remove(&key);
        }
    }
    batches
}

fn local_project(path: &str, base: &str) -> Read<String> {
    if path.is_empty() {
        return Err(Failure::Binding);
    }
    let remote = review::origin(path).ok_or(Failure::LocalOrigin)?;
    // An explicit HTTP(S) origin outside this instance contradicts the saved binding.
    if let Ok(url) = Url::parse(remote.trim())
        && matches!(url.scheme(), "http" | "https")
        && Url::parse(base).is_ok_and(|expected| url.origin() != expected.origin())
    {
        return Err(Failure::Binding);
    }
    // A missing Git rewrite or an SSH alias cannot prove a change of project.
    project_path(&remote, base).ok_or(Failure::LocalOrigin)
}

pub(crate) fn project_path(remote: &str, base: &str) -> Option<String> {
    if !gitlab::matches_instance(remote, base) {
        return None;
    }
    let (_, path) = gitlab::parse_remote(remote)?;
    path.split('/')
        .all(|s| {
            !s.is_empty()
                && !matches!(s, "." | "..")
                && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
        .then_some(path)
}

pub(crate) fn base_tip(base: &str, token: &str, project: u64, target: &str) -> Read<String> {
    if target.is_empty() || matches!(target, "." | ".." | "HEAD") {
        return Err(Failure::Invalid);
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| Failure::Invalid)?;
    let api = Api { base, token, client };
    let path = format!("/projects/{project}/repository/branches/{}", gitlab::encode(target));
    let data = api.get(&path)?;
    let sha = field(&data["commit"]["id"])?;
    (data["name"] == target && gitlab::full_sha(sha))
        .then(|| sha.to_owned())
        .ok_or(Failure::Invalid)
}

pub(crate) fn rule_projects(base: &str, token: &str, user: u64, paths: &[String]) -> Result<Vec<u64>, String> {
    rule_bindings(base, token, user, paths)
        .and_then(|bindings| bindings.selected.into_iter().collect())
        .map_err(|_| "Não foi possível confirmar conta e projetos no GitLab.".into())
}

pub(crate) struct RuleBindings {
    pub selected: Vec<Read<u64>>,
    pub by_path: HashMap<String, u64>,
}

pub(crate) fn rule_bindings(base: &str, token: &str, user: u64, paths: &[String]) -> Read<RuleBindings> {
    review_bindings(base, token, user, paths, None)
}

fn review_lookup(
    edition: &str,
    base: &str,
    token: &str,
    user: u64,
    repo: &str,
    expected: u64,
    error: Failure,
) -> Failure {
    if matches!(error, Failure::Lookup)
        && SCOPES
            .lock()
            .unwrap()
            .get(&scope_key(edition, base, token, repo))
            .is_some_and(|s| s.user_id == user && s.project_id == expected)
    {
        return Failure::Denied;
    }
    error
}

pub(crate) fn review_bindings(
    base: &str,
    token: &str,
    user: u64,
    paths: &[String],
    review: Option<(&str, &[u64])>,
) -> Read<RuleBindings> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| Failure::Invalid)?;
    let api = Api { base, token, client };
    if number(&api.get("/user")?["id"])? != user {
        return Err(Failure::Account);
    }
    let mut ids = HashMap::new();
    let selected = paths
        .iter()
        .enumerate()
        .map(|(i, path)| {
            let repo = local_project(path, base)?.to_lowercase();
            let result = *ids
                .entry(repo.clone())
                .or_insert_with(|| api.project(&repo).map(|p| p.0));
            if let Some((edition, expected)) = review
                && let Some(&id) = expected.get(i)
            {
                return result.map_err(|e| review_lookup(edition, base, token, user, &repo, id, e));
            }
            result
        })
        .collect();
    let by_path = ids
        .into_iter()
        .filter_map(|(repo, id)| Some((repo, id.ok()?)))
        .collect();
    Ok(RuleBindings { selected, by_path })
}

fn checked_listing(
    token: &str,
    user: u64,
    list: impl FnOnce() -> Vec<Batch>,
    current: impl FnOnce() -> Result<(String, u64), String>,
    history: impl FnOnce(&mut [Batch]),
) -> Result<Vec<Batch>, String> {
    let mut out = list();
    let current = current();
    if out.iter().any(|batch| batch.loss == Some("account")) {
        return Err(crate::automation_store::ACCOUNT_CHANGED.into());
    }
    crate::automation_store::check_owner(current?, token, user)?;
    if out.iter().any(|batch| batch.loss == Some("credential")) {
        return Err(crate::automation_store::UNVERIFIED.into());
    }
    history(&mut out);
    Ok(out)
}

#[tauri::command]
pub async fn list_incoming_reviews(
    app: tauri::AppHandle,
    project_ids: Vec<String>,
    gitlab_url: String,
) -> Result<Vec<Batch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = app.store("workspace.json").map_err(|_| "Projetos indisponíveis")?;
        let projects = workspace.get("projects").ok_or("Selecione um projeto cadastrado")?;
        let settings = workspace.get("settings").unwrap_or(Value::Null);
        let edition = if app.config().identifier == "com.maestro.me" {
            "me"
        } else {
            "personal"
        };
        let url = Url::parse(&gitlab_url).map_err(|_| "Endereço do GitLab inválido")?;
        // O cofre é indexado por host. Não enviar a credencial a outra porta ou subcaminho.
        if url.scheme() != "https"
            || url.port().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || settings["gitlabUrl"].as_str().is_some_and(|s| s != gitlab_url)
        {
            return Err(
                "Confira a instância do GitLab. A consulta exige HTTPS na porta padrão e sem subcaminho.".into(),
            );
        }
        let base = url.as_str().trim_end_matches('/');
        let mut valid = vec![];
        let mut out = vec![];
        for id in project_ids {
            let path = projects
                .as_array()
                .and_then(|p| p.iter().find(|v| v["id"] == id))
                .and_then(|p| p["path"].as_str())
                .ok_or(Failure::Binding)
                .and_then(|local| local_project(local, base));
            match path {
                Ok(repo) => valid.push((id, repo)),
                Err(reason) => out.push(Batch::failed(vec![id], None, reason)),
            }
        }
        let (token, user) = crate::automation_store::owner(base)?;
        checked_listing(
            &token,
            user,
            || {
                if !valid.is_empty() {
                    out.extend(discover(edition, base, &token, valid, || {
                        gitlab::stored_token(base).is_ok_and(|t| t == token)
                    }));
                }
                out
            },
            || crate::automation_store::owner(base),
            |rows| {
                use tauri::Manager;
                let dir = app.path().app_data_dir().ok();
                crate::review_store::apply(dir.as_deref(), rows);
                if let Some(dir) = dir {
                    crate::review_store::mark_ready(&app, &dir, rows);
                }
            },
        )
    })
    .await
    .map_err(|_| "A consulta ao GitLab foi interrompida")?
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    use tiny_http::{Header, Response, Server};

    pub(crate) fn query_raw(case: &'static str) -> Vec<Batch> {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let host = base.clone();
        std::thread::spawn(move || {
            while let Ok(Some(req)) = server.recv_timeout(Duration::from_secs(2)) {
                let url = req.url();
                assert_eq!(req.method().as_str(), "GET");
                let mut code = 200;
                let mut next = "";
                let mut detail = json!({
                    "iid":42, "project_id":9, "source_project_id":9, "target_project_id":9,
                    "title":"Review", "source_branch":"feat", "target_branch":"main",
                    "state":"opened", "draft":false, "author":{"id":8,"username":"ana"},
                    "reviewers":[{"id":7}],"assignees":[{"id":3}],
                    "web_url":format!("{host}/g/repo/-/merge_requests/42"),
                    "sha":"a".repeat(40),
                    "diff_refs":{"base_sha":"b".repeat(40),"start_sha":"c".repeat(40),"head_sha":"a".repeat(40)}
                });
                match case {
                    "invalid_state" => detail["state"] = json!("unrecognized"),
                    "unknown_source" => detail["source_project_id"] = Value::Null,
                    "self" => detail["author"]["id"] = json!(7),
                    "draft" => detail["draft"] = json!(true),
                    "closed" => detail["state"] = json!("closed"),
                    "fork" => detail["source_project_id"] = json!(16),
                    "bad_url" => detail["web_url"] = json!("https://wrong.invalid/g/repo/-/merge_requests/42"),
                    "pending" => detail["diff_refs"] = Value::Null,
                    "assignee" => {
                        detail["reviewers"] = json!([]);
                        detail["assignees"] = json!([{"id":7}]);
                    }
                    _ => {}
                }
                let body = if url == "/api/v4/user" {
                    if case == "user401" {
                        code = 401;
                    }
                    if case == "user403" {
                        code = 403;
                    }
                    json!({"id":7})
                } else if url.to_lowercase() == "/api/v4/projects/g%2fother" {
                    if case == "other401" {
                        code = 401;
                    } else if case == "other403" {
                        code = 403;
                    } else if case == "other404" {
                        code = 404;
                    }
                    json!({"id":10,"path_with_namespace":"g/other","web_url":format!("{host}/g/other")})
                } else if url.starts_with("/api/v4/projects/10/merge_requests?") {
                    json!([])
                } else if url.to_lowercase() == "/api/v4/projects/g%2frepo" {
                    json!({"id":9,"path_with_namespace":"g/repo","web_url":format!("{host}/g/repo")})
                } else if url.starts_with("/api/v4/projects/9/merge_requests?") {
                    for param in [
                        "scope=all",
                        "state=opened",
                        "reviewer_id=7",
                        "order_by=created_at",
                        "sort=asc",
                        "per_page=100",
                    ] {
                        assert!(url.contains(param));
                    }
                    if case == "total_changed" && url.ends_with("&page=2") {
                        json!([])
                    } else if url.ends_with("&page=2") {
                        code = 504;
                        Value::Null
                    } else {
                        if matches!(case, "partial" | "total_changed") {
                            next = "2";
                        }
                        if case == "denied" {
                            code = 403;
                        }
                        json!([detail])
                    }
                } else if url.ends_with("/42/approvals") {
                    match case {
                        "mine" => json!({"approved":false,"approved_by":[{"user":{"id":7}}]}),
                        "unavailable" => {
                            code = 403;
                            Value::Null
                        }
                        _ => json!({"approved":true,"approved_by":[{"user":{"id":8}}]}),
                    }
                } else {
                    assert_eq!(url, "/api/v4/projects/9/merge_requests/42");
                    detail
                };
                let res = Response::from_string(body.to_string())
                    .with_status_code(code)
                    .with_header(Header::from_bytes("X-Next-Page", next).unwrap());
                let res = if url.contains("reviewer_id") {
                    match case {
                        "total_changed" => {
                            res.with_header(Header::from_bytes("X-Total", if next == "2" { "2" } else { "1" }).unwrap())
                        }
                        "missing_request" => res.with_header(Header::from_bytes("X-Total", "2").unwrap()),
                        "bad_page" => res.with_header(Header::from_bytes("X-Page", "2").unwrap()),
                        "bad_total" => res.with_header(Header::from_bytes("X-Total-Pages", "2").unwrap()),
                        "bad_link" => {
                            res.with_header(Header::from_bytes("Link", r#"<https://example.org>; rel="next""#).unwrap())
                        }
                        _ => res,
                    }
                } else {
                    res
                };
                let _ = req.respond(res);
            }
        });
        let result = discover(
            "me",
            &base,
            "mock",
            vec![
                ("a".into(), "g/repo".into()),
                (
                    "b".into(),
                    if case.starts_with("other") {
                        "g/other".into()
                    } else {
                        "g/repo".into()
                    },
                ),
            ],
            || case != "changed",
        );
        if case == "draft" {
            assert!(!result[0].drafts.is_empty(), "draft remains assigned");
        }
        result
    }

    #[test]
    fn draft_scope_authentication_refusal_affects_every_project() {
        for case in ["user401", "user403", "other401"] {
            let result = query_raw(case);
            assert!(result.iter().any(|batch| batch.loss == Some("account")), "{case}");
        }
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        std::thread::spawn(move || {
            let req = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
            assert_eq!(req.url(), "/api/v4/user");
            req.respond(tiny_http::Response::empty(401)).unwrap();
        });
        assert!(matches!(rule_bindings(&base, "fixture", 7, &[]), Err(Failure::Account)));
    }

    #[test]
    fn draft_scope_sibling_lookup_denial_is_not_a_denial_on_the_assigned_mr() {
        for case in ["other200", "other403", "other404"] {
            let batches = query_raw(case);
            let sibling = batches.iter().find(|b| b.local_project_ids == ["b"]).unwrap();
            let main = batches.iter().find(|b| b.local_project_ids == ["a"]).unwrap();
            assert_eq!(main.state, "complete");
            assert_eq!(main.rows[0].iid, 42);
            if case == "other200" {
                assert_eq!(sibling.scope.as_ref().unwrap().project_id, 10);
            } else {
                assert_eq!(sibling.loss, Some("lookup"));
                assert!(sibling.scope.is_none());
            }
        }
        let denied = query_raw("denied");
        assert_eq!(denied[0].state, "denied");
        assert!(denied[0].loss.is_none());
    }

    fn query(case: &'static str) -> Value {
        serde_json::to_value(query_raw(case)).unwrap()
    }

    fn test_dir(label: &str) -> std::path::PathBuf {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("maestro-review-{label}-{nonce}"));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn unreadable_history_is_preserved_and_reviews_still_load() {
        let dir = test_dir("broken");
        let path = dir.join("review-history.json");
        std::fs::write(&path, b"{broken").unwrap();
        let mut batches = query_raw("ok");
        crate::review_store::apply(Some(&dir), &mut batches);
        assert_eq!(batches[0].rows[0].iid, 42);
        assert!(batches[0].history_warning.is_some_and(|m| m.contains("histórico")));
        let saved = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("review-history.json.ilegivel")
            })
            .unwrap();
        assert_eq!(std::fs::read(saved.path()).unwrap(), b"{broken");
        let data: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(data["version"], 1);
        std::fs::remove_file(saved.path()).unwrap();
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn future_history_is_not_replaced_or_quarantined() {
        let dir = test_dir("future");
        let path = dir.join("review-history.json");
        let original = br#"{"version":2,"other":[]}"#;
        std::fs::write(&path, original).unwrap();
        let mut batches = query_raw("ok");
        crate::review_store::apply(Some(&dir), &mut batches);
        assert!(batches[0].history_unavailable);
        assert_eq!(batches[0].rows.len(), 1);
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn failed_history_write_keeps_the_gitlab_snapshot() {
        let dir = test_dir("locked");
        let tmp = dir.join("review-history.tmp");
        std::fs::create_dir(&tmp).unwrap();
        let mut batches = query_raw("mine");
        crate::review_store::apply(Some(&dir), &mut batches);
        assert_eq!(batches[0].state, "complete");
        assert!(batches[0].history_warning.is_some_and(|m| m.contains("histórico")));
        assert!(!batches[0].rows[0].done);
        assert!(batches[0].history_unavailable);
        std::fs::remove_dir(tmp).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn retry_after_failed_write_does_not_duplicate_or_overwrite_backups() {
        let dir = test_dir("retry");
        let path = dir.join("review-history.json");
        let tmp = dir.join("review-history.tmp");
        std::fs::create_dir(&tmp).unwrap();
        let mut batches = query_raw("ok");
        for content in ["broken A", "broken A", "broken B", "broken B"] {
            std::fs::write(&path, content).unwrap();
            crate::review_store::apply(Some(&dir), &mut batches);
            assert!(batches[0].history_unavailable);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
        }
        std::fs::remove_dir(tmp).unwrap();
        crate::review_store::apply(Some(&dir), &mut batches);
        std::fs::remove_file(path).unwrap();
        let mut backups = vec![];
        for file in std::fs::read_dir(&dir).unwrap().flatten() {
            backups.push(std::fs::read_to_string(file.path()).unwrap());
            std::fs::remove_file(file.path()).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
        backups.sort();
        assert_eq!(backups, ["broken A", "broken B"]);
    }

    #[test]
    fn history_error_preserves_local_completion_evidence_and_project_warnings() {
        let dir = test_dir("completed");
        let mut batches = query_raw("ok");
        crate::review_store::apply(Some(&dir), &mut batches);
        let path = dir.join("review-history.json");
        let mut history: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let id = batches[0].rows[0].id.clone();
        history["records"][&id]["done"] = json!(true);
        std::fs::write(&path, history.to_string()).unwrap();
        let tmp = dir.join("review-history.tmp");
        std::fs::create_dir(&tmp).unwrap();
        batches[0].message = Some("Fork".into());
        crate::review_store::apply(Some(&dir), &mut batches);
        let old = serde_json::to_value(&batches[0]).unwrap();
        batches[0].rows[0].revision = Some("new".into());
        crate::review_store::apply(Some(&dir), &mut batches);
        let new = serde_json::to_value(&batches[0]).unwrap();
        std::fs::remove_dir(tmp).unwrap();
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
        assert_eq!(old["rows"][0]["done"], false);
        assert_eq!(old["rows"][0]["completionUnconfirmed"], true);
        assert_eq!(new["rows"][0]["completionUnconfirmed"], false);
        assert_eq!(old["message"], "Fork");
        assert!(old["historyWarning"].is_string());
    }

    #[test]
    fn draft_scope_reports_authenticated_account_change_to_the_whole_inbox() {
        use tiny_http::{Response, Server};
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let worker = std::thread::spawn(move || {
            for _ in 0..2 {
                let request = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
                assert_eq!(request.url(), "/api/v4/user");
                request.respond(Response::from_string(r#"{"id":8}"#)).unwrap();
            }
        });
        let error = rule_bindings(&base, "fixture", 7, &[]).err().unwrap();
        let denied = Batch::failed(vec!["a".into()], None, error);
        crate::automation_store::remember_verified(&base, "fixture", 7);
        let rows = discover("me", &base, "fixture", vec![("a".into(), "g/project".into())], || true);
        worker.join().unwrap();
        for batch in [&denied, &rows[0]] {
            assert_eq!(serde_json::to_value(batch).unwrap()["loss"], "account");
            assert!(batch.scope.is_none() && batch.rows.is_empty());
        }
    }

    #[test]
    fn draft_scope_distinguishes_local_failure_from_remote_denial() {
        let dir = std::env::temp_dir().join(crate::automation_store::new_id().unwrap());
        let check = || {
            let base = "https://example.invalid";
            let result = local_project(dir.to_str().unwrap(), base);
            let batch = Batch::failed(vec!["a".into()], None, result.unwrap_err());
            assert_eq!(batch.state, "error");
            assert!(batch.rows.is_empty() && batch.scope.is_none());
        };
        check();
        let git = |args: &[&str]| {
            assert!(
                std::process::Command::new("git")
                    .arg("-C")
                    .arg(&dir)
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        };
        std::fs::create_dir(&dir).unwrap();
        git(&["init", "--quiet", "--template="]);
        check();
        git(&["remote", "add", "origin", "team:group/repo"]);
        check();
        for other in [
            "https://other.invalid/group/repo.git",
            "https://example.invalid:8443/group/repo.git",
        ] {
            git(&["remote", "set-url", "origin", other]);
            let result = local_project(dir.to_str().unwrap(), "https://example.invalid");
            let batch = Batch::failed(vec!["b".into()], None, result.unwrap_err());
            assert_eq!(batch.loss, Some("binding"));
        }
        git(&["remote", "set-url", "origin", "https://example.invalid/group/repo.git"]);
        assert_eq!(
            local_project(dir.to_str().unwrap(), "https://example.invalid").unwrap(),
            "group/repo"
        );
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(query("denied")[0]["state"], "denied");
        assert_eq!(Batch::failed(vec![], None, Failure::Origin).state, "denied");
    }

    #[test]
    fn reviewer_not_assignee() {
        let batches = query("ok");
        assert_eq!(batches.as_array().unwrap().len(), 1);
        let b = &batches[0];
        assert_eq!(b["localProjectIds"], json!(["a", "b"]));
        assert_eq!(b["rows"][0]["iid"], 42);
        assert!(b["rows"][0]["revision"].is_string());
        for case in ["assignee", "self", "draft", "closed", "fork"] {
            let b = &query(case)[0];
            assert_eq!(b["state"], "complete");
            assert_eq!(b["rows"], json!([]));
            if case == "fork" {
                assert!(b["message"].is_string());
            }
        }
        assert!(query("pending")[0]["rows"][0]["revision"].is_null());
        assert_ne!(query("bad_url")[0]["state"], "complete");
    }

    #[test]
    fn incomplete_rows_or_conflicting_pages_do_not_remove_requests() {
        for case in ["bad_page", "bad_total", "bad_link", "invalid_state", "unknown_source"] {
            assert_eq!(query(case)[0]["state"], "error", "{case}");
        }
    }

    #[test]
    fn changed_or_incomplete_total_does_not_remove_requests() {
        for case in ["total_changed", "missing_request"] {
            assert_eq!(query(case)[0]["state"], "error", "{case}");
        }
    }

    #[test]
    fn temporary_failure_only_reuses_a_confirmed_scope_for_the_same_connection() {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let host = base.clone();
        let step = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let phase = step.clone();
        use std::sync::atomic::Ordering::SeqCst;
        std::thread::spawn(move || {
            while let Ok(Some(req)) = server.recv_timeout(Duration::from_secs(2)) {
                let n = phase.load(SeqCst);
                let (code, body) = if req.url().ends_with("/user") {
                    match n {
                        1 => (503, Value::Null),
                        3 => (200, json!({"id":8})),
                        4 => (403, Value::Null),
                        _ => (200, json!({"id":7})),
                    }
                } else if matches!(n, 403 | 404) {
                    (n as u16, Value::Null)
                } else if n != 0 {
                    (503, Value::Null)
                } else if req.url().contains("merge_requests") {
                    (200, json!([]))
                } else {
                    (
                        200,
                        json!({"id":9,"path_with_namespace":"g/repo","web_url":format!("{host}/g/repo")}),
                    )
                };
                let _ = req.respond(Response::from_string(body.to_string()).with_status_code(code));
            }
        });
        let read = |n, token: &str, repo: &str, active| {
            step.store(n, SeqCst);
            discover("me", &base, token, vec![("a".into(), repo.to_string())], || active).remove(0)
        };
        for status in [403, 404] {
            let prior = read(0, "t", "g/repo", true);
            let refused = read(status, "t", "g/repo", true);
            assert!(prior.scope.is_some());
            assert_eq!(refused.scope, prior.scope);
            assert_eq!(refused.state, "denied");
            assert_eq!(refused.loss, None);
            assert_eq!(read(status, "t", "g/repo", true).loss, Some("lookup"));
        }
        let dir = std::env::temp_dir().join(crate::automation_store::new_id().unwrap());
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            assert!(
                std::process::Command::new("git")
                    .arg("-C")
                    .arg(&dir)
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        };
        git(&["init", "--quiet", "--template="]);
        git(&["remote", "add", "origin", &format!("{base}/g/repo.git")]);
        let paths = [dir.to_str().unwrap().to_owned()];
        let confirmed = read(0, "t", "g/repo", true);
        for status in [403, 404] {
            step.store(status, SeqCst);
            let check = |expected| {
                review_bindings(&base, "t", 7, &paths, Some(("me", &[expected])))
                    .unwrap()
                    .selected[0]
            };
            assert!(matches!(check(9), Err(Failure::Denied)));
            assert!(matches!(check(10), Err(Failure::Lookup)));
        }
        std::fs::remove_dir_all(dir).unwrap();
        assert!(confirmed.scope.is_some());
        let check = |edition, repo, project| review_lookup(edition, &base, "t", 7, repo, project, Failure::Lookup);
        assert!(matches!(check("me", "g/repo", 9), Failure::Denied));
        assert!(matches!(check("me", "g/other", 9), Failure::Lookup));
        assert!(matches!(check("personal", "g/repo", 9), Failure::Lookup));
        assert!(matches!(check("me", "g/repo", 10), Failure::Lookup));
        for n in [1, 2] {
            let failed = read(n, "t", "g/repo", true);
            assert_eq!(failed.state, "error");
            assert_eq!(failed.scope, confirmed.scope);
        }
        assert!(read(1, "different", "g/repo", true).scope.is_none());
        assert!(read(1, "t", "different/repo", true).scope.is_none());
        assert!(read(3, "t", "g/repo", true).scope.is_none());
        assert_eq!(read(1, "t", "g/repo", false).state, "denied");
        assert_eq!(read(4, "t", "g/repo", true).state, "denied");
    }

    #[test]
    fn second_page_failed() {
        let b = &query("partial")[0];
        assert_eq!(b["state"], "error");
        assert!(b["checkedAt"].is_null());
        assert_eq!(query("denied")[0]["state"], "denied");
    }

    #[test]
    fn account_changed_in_flight() {
        for (case, token, user, reason) in [
            ("ok", "fixture", 8, "account_changed"),
            ("ok", "new", 7, "credential_unconfirmed"),
            ("changed", "fixture", 7, "credential_unconfirmed"),
        ] {
            assert_eq!(
                checked_listing(
                    "fixture",
                    7,
                    || query_raw(case),
                    || Ok((token.into(), user)),
                    |_| panic!("unverified history")
                )
                .err()
                .as_deref(),
                Some(reason)
            );
        }
        let mut enriched = false;
        assert!(
            checked_listing(
                "fixture",
                7,
                || query_raw("ok"),
                || Ok(("fixture".into(), 7)),
                |_| enriched = true
            )
            .is_ok()
        );
        assert!(enriched);
        let refusal = Batch::failed(vec!["a".into()], None, Failure::Account);
        assert_eq!(
            checked_listing(
                "fixture",
                7,
                || vec![refusal],
                || Err("credential_unconfirmed".into()),
                |_| panic!("refused history")
            )
            .err()
            .as_deref(),
            Some("account_changed")
        );
        let b = &query("changed")[0];
        assert_eq!(b["state"], "denied");
        assert_eq!(b["loss"], "credential");
        assert_eq!(b["rows"], json!([]));
    }

    #[test]
    fn approvals_are_personal() {
        for (case, expected) in [("mine", "present"), ("ok", "absent"), ("unavailable", "unknown")] {
            assert_eq!(query(case)[0]["rows"][0]["myApproval"], expected);
        }
    }
}
