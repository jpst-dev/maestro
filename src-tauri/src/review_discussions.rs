//! Explicit publication of individual, verified review findings. No reply or resolution.
use crate::{
    automation_store::{new_id, write},
    gitlab,
    incoming::{Scope, review_diff},
    review_context::{self, Reference},
    review_runner::Position,
    review_scheduler::fingerprint,
    review_store::{RunStore, private_file},
};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    id: String,
    revision: String,
    run_id: String,
    version_id: u64,
    card: Option<Reference>,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    index: usize,
    body: String,
    position: Position,
}
fn normalize(body: &str) -> String {
    // Match the note saved by GitLab, preserving indentation and Markdown line breaks.
    let mut text = body.replace('\r', "");
    text.truncate(
        text.trim_end_matches(|c: char| c.is_ascii_whitespace() || c == '\u{b}')
            .len(),
    );
    text
}
fn valid_body(text: &str) -> bool {
    !text.trim().is_empty()
        && text.len() <= 8000
        && !text.contains('\0')
        && !text.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(|s| {
            let line = s.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
            line.starts_with('/') && !line.starts_with("//") && !line.starts_with("/*")
        })
}
fn valid_line(diff: &review_diff::Diff, p: &Position) -> bool {
    matches_line(diff, p, true)
}
fn matches_line(diff: &review_diff::Diff, p: &Position, changed_only: bool) -> bool {
    diff.files.iter().any(|f| {
        f.old_path == p.old_path
            && f.new_path == p.new_path
            && f.reason.is_none()
            && f.lines.iter().any(|l| match p.side.as_str() {
                "old" => l.old == Some(p.line) && (!changed_only || l.new.is_none()),
                "new" => l.new == Some(p.line) && (!changed_only || l.old.is_none()),
                _ => false,
            })
    })
}
fn verify_restore(
    diff: &review_diff::Diff,
    positions: &[Position],
    saved: &[Position],
    require_write: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if saved.is_empty() || positions != saved {
        return Err("analysis_changed".into());
    }
    // Context lines can be read and copied. Actual discussions still require a changed line.
    if !saved.iter().all(|p| matches_line(diff, p, false)) {
        return Err("position".into());
    }
    require_write()
}
fn position(t: &Target, p: &Position) -> Result<Value, String> {
    let v: Value = serde_json::from_str(&t.revision).map_err(|_| "changed")?;
    let mut value = json!({"position_type":"text","old_path":p.old_path,"new_path":p.new_path,
        "base_sha":v["baseSha"],"head_sha":v["headSha"],"start_sha":v["startSha"]});
    value[match p.side.as_str() {
        "old" => "old_line",
        "new" => "new_line",
        _ => return Err("invalid".into()),
    }] = json!(p.line);
    Ok(value)
}
fn after_context(
    diff: review_diff::Diff,
    verify: impl FnOnce(&str) -> Result<(), String>,
    reload: impl FnOnce() -> Result<review_diff::Diff, String>,
) -> Result<review_diff::Diff, String> {
    verify(&diff.title)?;
    let fresh = reload()?;
    if fresh.version_id == diff.version_id
        && fresh.title == diff.title
        && (!fresh.has_lines() || !diff.has_lines() || fresh.omitted != diff.omitted)
    {
        return Err("incomplete".into());
    }
    if fresh != diff {
        return Err("changed".into());
    }
    Ok(fresh)
}
// Keep the Tauri boundary outside the authorization and receipt workflow.
trait ReviewSource {
    fn connection(&self, scope: &Scope) -> Result<(String, String), String>;
    fn open(&self, target: &Target) -> Result<review_diff::Diff, String>;
    fn verify(
        &self,
        store: &RunStore,
        target: &Target,
        title: &str,
        reference: &Reference,
    ) -> Result<review_context::Requirement, String>;
}
impl ReviewSource for tauri::AppHandle {
    fn connection(&self, scope: &Scope) -> Result<(String, String), String> {
        review_diff::connection(self, scope)
    }
    fn open(&self, target: &Target) -> Result<review_diff::Diff, String> {
        review_diff::open(self, &target.id, &target.revision)
    }
    fn verify(
        &self,
        store: &RunStore,
        target: &Target,
        title: &str,
        reference: &Reference,
    ) -> Result<review_context::Requirement, String> {
        review_context::verify(self, store, &target.id, &target.revision, title, reference)
    }
}
impl Target {
    fn key(&self) -> String {
        fingerprint(&json!([self.id, self.revision, self.run_id]).to_string())
    }
    fn version(&self) -> String {
        fingerprint(&json!([self.id, self.revision]).to_string())
    }
    fn history_store(&self, dir: &Path, drafts: &[Draft], restore: Option<&[Position]>) -> Result<RunStore, String> {
        if restore.is_some() || (self.card.is_some() && !drafts.is_empty()) {
            RunStore::open(dir).map_err(|e| if e == "busy" { "history_busy".into() } else { e })
        } else {
            RunStore::snapshot(dir)
        }
    }
    fn check(
        &self,
        source: &impl ReviewSource,
        dir: &Path,
        drafts: &[Draft],
        restore: Option<&[Position]>,
    ) -> Result<(Endpoint, Vec<Position>), String> {
        let (scope, iid): (Scope, u64) = serde_json::from_str(&self.id).map_err(|_| "denied")?;
        let (token, repo) = source.connection(&scope)?;
        let api = Endpoint::new(&scope.instance, token.clone(), scope.project_id, iid, scope.user_id)?;
        if !drafts.is_empty() {
            api.require_write(&scope.instance)?;
        }
        let diff = source.open(self)?;
        if diff.version_id != self.version_id {
            return Err("changed".into());
        }
        let store = self.history_store(dir, drafts, restore)?;
        let run = store
            .history(&self.id, &self.revision)
            .into_iter()
            .find(|r| {
                r.id == self.run_id
                    && r.revision == self.revision
                    && r.is_analysis()
                    && matches!(r.state.as_str(), "complete" | "partial")
            })
            .ok_or("analysis_changed")?;
        let diff = match (&self.card, &run.card) {
            (None, None) => diff,
            (Some(reference), Some(card)) => after_context(
                diff,
                |title| {
                    let verified = source.verify(&store, self, title, reference)?;
                    if &verified.usage != card {
                        return Err("context_changed".into());
                    }
                    Ok(())
                },
                || source.open(self),
            )?,
            _ => return Err("context_changed".into()),
        };
        for d in drafts {
            if !run.findings.get(d.index).is_some_and(|f| f.position == d.position) || !valid_line(&diff, &d.position) {
                return Err("position".into());
            }
        }
        let positions: Vec<_> = run.findings.into_iter().map(|f| f.position).collect();
        if let Some(saved) = restore {
            verify_restore(&diff, &positions, saved, || api.require_write(&scope.instance))?;
        }
        let current = source.connection(&scope)?;
        if current.0 != token {
            return Err(crate::automation_store::UNVERIFIED.into());
        }
        if current.1 != repo {
            return Err("denied".into());
        }
        Ok((api, positions))
    }
}

#[derive(Clone)]
struct Endpoint {
    url: String,
    user: u64,
    token: String,
    client: Client,
}
impl Endpoint {
    fn new(base: &str, token: String, project: u64, iid: u64, user: u64) -> Result<Self, String> {
        let url = format!(
            "{}/projects/{project}/merge_requests/{iid}/discussions",
            gitlab::api(base)
        );
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "incomplete")?;
        Ok(Self {
            url,
            user,
            token,
            client,
        })
    }
    fn require_write(&self, base: &str) -> Result<(), String> {
        let response = self
            .client
            .get(format!("{}/personal_access_tokens/self", gitlab::api(base)))
            .header("PRIVATE-TOKEN", &self.token)
            .send()
            .map_err(|_| "incomplete")?;
        match response.status().as_u16() {
            200 => {
                let token: Value = response.json().map_err(|_| "incomplete")?;
                if token["user_id"].as_u64().is_some_and(|id| id > 0 && id != self.user) {
                    return Err(review_diff::ACCOUNT_CHANGED.into());
                }
                gitlab::allows_discussions(&token, self.user)
                    .then_some(())
                    .ok_or_else(|| "permission".into())
            }
            401 => Err(review_diff::ACCOUNT_CHANGED.into()),
            403 => Err("permission".into()),
            429 => Err("limited".into()),
            300..=399 => Err("redirect".into()),
            _ => Err("incomplete".into()),
        }
    }
    fn watermark(&self) -> Option<u64> {
        let rows = self.recent()?;
        let mut max = 0;
        for r in rows {
            for note in r["notes"].as_array()? {
                max = max.max(note["id"].as_u64()?);
            }
        }
        Some(max)
    }
    // Follow only numeric pages on the verified endpoint. An incomplete scan
    // cannot turn an outstanding intent into a receipt or a rejection.
    fn recent(&self) -> Option<Vec<Value>> {
        use std::io::Read;
        let mut all = Vec::new();
        let mut ids = HashSet::new();
        let mut expected = None;
        let mut remaining = 8 * 1024 * 1024;
        for page in 1..=20u32 {
            let response = self
                .client
                .get(&self.url)
                .query(&[("per_page", 100), ("page", page)])
                .header("PRIVATE-TOKEN", &self.token)
                .send()
                .ok()?;
            if response.status() != 200 {
                return None;
            }
            let headers = response.headers();
            let number = |key: &str| {
                headers
                    .get(key)
                    .map(|h| h.to_str().ok()?.parse::<u32>().ok())
                    .unwrap_or(Some(0))
            };
            if headers.contains_key("x-page") && number("x-page")? != page {
                return None;
            }
            if headers.contains_key("x-total") {
                let count = number("x-total")? as usize;
                if expected.replace(count).is_some_and(|prior| prior != count) {
                    return None;
                }
            }
            let pages = number("x-total-pages")?;
            let next = headers.get("x-next-page").map(|h| h.to_str()).transpose().ok()?;
            let link = headers
                .get("link")
                .is_some_and(|h| h.to_str().is_ok_and(|s| s.contains("rel=\"next\"")));
            let more = link || pages > page;
            let follow = match next {
                Some("") if more => return None,
                Some("") => Some(false),
                Some(n) if n.parse::<u32>().ok()? == page + 1 => Some(true),
                Some(_) => return None,
                None if more || pages > 0 => Some(more),
                None => None,
            };
            if pages > 0 && (pages < page || (pages == page && follow == Some(true))) {
                return None;
            }
            let mut bytes = Vec::new();
            response.take(remaining + 1).read_to_end(&mut bytes).ok()?;
            remaining = remaining.checked_sub(bytes.len() as u64)?;
            let rows: Vec<Value> = serde_json::from_slice(&bytes).ok()?;
            if rows.len() > 100
                || rows.iter().any(|r| {
                    r["notes"].as_array().is_none_or(|notes| {
                        notes.is_empty() || notes.iter().any(|n| n["id"].as_u64().is_none_or(|id| id == 0))
                    })
                })
                || rows
                    .iter()
                    .any(|r| !ids.insert(r["id"].as_str().unwrap_or_default().to_owned()))
                || ids.contains("")
            {
                return None;
            }
            let full = rows.len() == 100;
            all.extend(rows);
            if !follow.unwrap_or(full) {
                return expected.is_none_or(|n| n == all.len()).then_some(all);
            }
        }
        None
    }
    fn post(&self, body: &str, pos: &Value) -> Result<Option<u64>, String> {
        use std::io::Read;
        let Ok(response) = self
            .client
            .post(&self.url)
            .header("PRIVATE-TOKEN", &self.token)
            .json(&json!({"body":body,"position":pos}))
            .send()
        else {
            return Ok(None);
        };
        match response.status().as_u16() {
            201 => {
                let Ok(row) = serde_json::from_reader::<_, Value>(response.take(1024 * 1024)) else {
                    return Ok(None);
                };
                Ok(self.matching_note(&row, &signature(body, pos)))
            }
            401 | 403 => Err("permission".into()),
            300..=399 => Err("redirect".into()),
            413 => Err("too_large".into()),
            429 => Err("limited".into()),
            400 | 404 | 422 => Err("rejected".into()),
            _ => Ok(None),
        }
    }
    fn matching_note(&self, row: &Value, expected: &str) -> Option<u64> {
        let note = row["notes"].as_array()?.first()?;
        if note["author"]["id"] != self.user || note["type"] != "DiffNote" || note["system"] == true {
            return None;
        }
        let n = note["id"].as_u64()?;
        (n > 0 && signature(note["body"].as_str()?, &note["position"]) == expected).then_some(n)
    }
}
fn signature(body: &str, p: &Value) -> String {
    fingerprint(
        &json!([
            body,
            p["position_type"],
            p["base_sha"],
            p["start_sha"],
            p["head_sha"],
            p["old_path"],
            p["new_path"],
            p["old_line"],
            p["new_line"]
        ])
        .to_string(),
    )
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Intent {
    run: String,
    index: usize,
    version: String,
    signature: String,
    position: String,
    // Only positive evidence may convert an outstanding intent into a receipt.
    before: u64,
    note: Option<u64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    index: usize,
    state: &'static str,
    note_id: Option<u64>,
    reason: Option<String>,
}
impl Intent {
    fn outcome(&self) -> Outcome {
        Outcome {
            index: self.index,
            state: if self.note.is_some() { "sent" } else { "uncertain" },
            note_id: self.note,
            reason: None,
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipts {
    version: u32,
    items: Vec<Intent>,
}
struct Journal {
    _lock: fs::File,
    path: PathBuf,
    items: Vec<Intent>,
}
impl Journal {
    fn open(dir: &Path) -> Result<Self, String> {
        let lock = private_file(&dir.join("review-publications.lock"), false).map_err(|_| "storage")?;
        // A short-lived contention must not invalidate a confirmed selection.
        // Wait only for the file lock, never retry a POST.
        let started = Instant::now();
        loop {
            match lock.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if started.elapsed() < Duration::from_secs(2) => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(fs::TryLockError::WouldBlock) => return Err("busy".into()),
                Err(fs::TryLockError::Error(_)) => return Err("storage".into()),
            }
        }
        let path = dir.join("review-publications.json");
        let items = match fs::read(&path) {
            Ok(bytes) => {
                let saved: Receipts = serde_json::from_slice(&bytes).map_err(|_| "receipts")?;
                if saved.version != 1
                    || saved.items.iter().any(|i| {
                        [&i.run, &i.version, &i.signature, &i.position]
                            .iter()
                            .any(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()))
                            || i.note == Some(0)
                    })
                {
                    return Err("receipts".into());
                }
                saved.items
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::NotFound && lock.metadata().map_err(|_| "storage")?.len() == 0 =>
            {
                vec![]
            }
            _ => return Err("receipts".into()),
        };
        Ok(Self {
            _lock: lock,
            path,
            items,
        })
    }
    fn save(&self) -> Result<(), String> {
        write(&self.path, &json!({"version":1, "items":self.items})).map_err(|_| "storage")?;
        self._lock
            .set_len(1)
            .and_then(|_| self._lock.sync_all())
            .map_err(|_| "storage".into())
    }
    fn recover(&mut self, t: &Target, api: &Endpoint) -> Result<bool, String> {
        let version = t.version();
        let mut pending = self
            .items
            .iter_mut()
            .filter(|i| i.version == version && i.note.is_none())
            .peekable();
        if pending.peek().is_none() {
            return Ok(false);
        }
        let page = api.recent().ok_or("scan")?;
        let mut changed = false;
        for item in pending {
            let mut matches = page
                .iter()
                .filter_map(|row| api.matching_note(row, &item.signature))
                .filter(|id| *id > item.before);
            if let (Some(note), None) = (matches.next(), matches.next()) {
                item.note = Some(note);
                changed = true;
            }
        }
        if changed {
            self.save()?;
        }
        Ok(true)
    }
    fn inspect(
        mut self,
        t: &Target,
        api: &Endpoint,
        positions: &[Position],
        verify: impl FnOnce() -> Result<(), String>,
    ) -> Result<(Vec<Outcome>, bool), String> {
        let (scanned, failed) = match self.recover(t, api) {
            Ok(scanned) => (scanned, false),
            Err(reason) if reason == "scan" => (false, true),
            Err(reason) => return Err(reason),
        };
        let outcomes = self.outcomes(t, positions)?;
        drop(self);
        // A remote scan can outlive the original authorization. Release the journal
        // before checking the run store again, including for read-only suggestions.
        if scanned {
            verify()?;
        }
        Ok((outcomes, failed))
    }
    fn outcomes(&self, t: &Target, positions: &[Position]) -> Result<Vec<Outcome>, String> {
        let key = t.key();
        let version = t.version();
        let mut rows = vec![];
        let mut pending = HashSet::new();
        for item in self.items.iter().filter(|i| i.version == version) {
            if item.run == key {
                rows.push(item.outcome());
            }
            if item.note.is_none() {
                pending.insert(item.position.as_str());
            }
        }
        // Another finding on the same line is blocked, not itself an attempted delivery.
        if !pending.is_empty() {
            for (index, p) in positions.iter().enumerate() {
                if !rows.iter().any(|r| r.index == index) && pending.contains(signature("", &position(t, p)?).as_str())
                {
                    rows.push(Outcome {
                        index,
                        state: "blocked",
                        reason: None,
                        note_id: None,
                    });
                }
            }
        }
        Ok(rows)
    }
    fn check(&self, t: &Target, drafts: &[Draft]) -> Result<HashMap<usize, u64>, String> {
        let key = t.key();
        let version = t.version();
        let mut prior = HashMap::new();
        let mut indices = HashSet::new();
        let mut signatures = HashSet::new();
        if drafts.len() > 5 {
            return Err("invalid".into());
        }
        for d in drafts {
            let pos = position(t, &d.position)?;
            let sig = signature(&normalize(&d.body), &pos);
            let line = signature("", &pos);
            if !valid_body(&d.body) || !indices.insert(d.index) || !signatures.insert(sig.clone()) {
                return Err("invalid".into());
            }
            for item in self.items.iter().filter(|i| i.version == version) {
                if (item.run == key && item.index == d.index) || item.signature == sig {
                    return Err("already".into());
                }
                if item.position == line {
                    let note = item.note.ok_or("pending_position")?;
                    prior.insert(d.index, note);
                }
            }
        }
        Ok(prior)
    }
}

struct Batch {
    target: Target,
    drafts: Vec<Draft>,
    created: Instant,
    before: u64,
    prior: HashMap<usize, u64>,
}
impl Batch {
    fn publish(&self, dir: &Path, mut check: impl FnMut() -> Result<Endpoint, String>) -> Result<Vec<Outcome>, String> {
        let mut journal = Journal::open(dir)?;
        let t = &self.target;
        if journal.check(t, &self.drafts)? != self.prior {
            return Err("prior_changed".into());
        }
        let mut rows: Vec<_> = self
            .drafts
            .iter()
            .map(|d| Outcome {
                index: d.index,
                state: "notAttempted",
                note_id: None,
                reason: None,
            })
            .collect();
        for (d, row) in self.drafts.iter().zip(&mut rows) {
            let api = match check() {
                Ok(api) => api,
                Err(e) => {
                    row.state = "failed";
                    row.reason = Some(e);
                    break;
                }
            };
            let pos = position(t, &d.position)?;
            journal.items.push(Intent {
                run: t.key(),
                index: d.index,
                version: t.version(),
                position: signature("", &pos),
                signature: signature(&d.body, &pos),
                before: self.before,
                note: None,
            });
            if journal.save().is_err() {
                row.state = "failed";
                row.reason = Some("storage".into());
                break;
            }
            row.state = "uncertain";
            match api.post(&d.body, &pos) {
                Ok(Some(note)) => {
                    journal.items.last_mut().unwrap().note = Some(note);
                    row.state = "sent";
                    row.note_id = Some(note);
                }
                Ok(None) => break,
                Err(e) => {
                    journal.items.pop();
                    row.state = "failed";
                    row.reason = Some(e);
                }
            }
            if journal.save().is_err() {
                row.reason = Some("storage".into());
                break;
            }
            if row.state != "sent" {
                break;
            }
        }
        Ok(rows)
    }
}
#[derive(Default)]
struct Previews(HashMap<String, Batch>);
static PREVIEWS: LazyLock<Mutex<Previews>> = LazyLock::new(Default::default);
const TTL: Duration = Duration::from_secs(300);
impl Previews {
    fn issue(
        &mut self,
        target: Target,
        mut drafts: Vec<Draft>,
        before: Option<u64>,
        prior: HashMap<usize, u64>,
    ) -> Result<(String, Vec<Draft>), String> {
        let before = before.ok_or("scan")?;
        for d in &mut drafts {
            d.body = normalize(&d.body);
        }
        self.0
            .retain(|_, b| b.created.elapsed() < TTL && b.target.id != target.id);
        if self.0.len() >= 16 {
            return Err("busy".into());
        }
        let id = new_id()?;
        self.0.insert(
            id.clone(),
            Batch {
                target,
                drafts: drafts.clone(),
                created: Instant::now(),
                before,
                prior,
            },
        );
        Ok((id, drafts))
    }
    fn take(&mut self, id: &str) -> Result<Batch, String> {
        self.0
            .remove(id)
            .filter(|b| b.created.elapsed() < TTL)
            .ok_or_else(|| "expired".into())
    }
}

#[tauri::command]
pub async fn prepare_discussions(
    app: tauri::AppHandle,
    target: Target,
    drafts: Vec<Draft>,
    restore: Option<Vec<Position>>,
) -> Result<Value, String> {
    crate::mepro::run(false, move || {
        let dir = app.path().app_data_dir().map_err(|_| "storage")?;
        prepare_checked(&app, &dir, target, drafts, restore)
    })
    .await
}
fn prepare_checked(
    source: &impl ReviewSource,
    dir: &Path,
    target: Target,
    drafts: Vec<Draft>,
    restore: Option<Vec<Position>>,
) -> Result<Value, String> {
    if restore.is_some() && !drafts.is_empty() {
        return Err("invalid".into());
    }
    let (api, positions) = target.check(source, dir, &drafts, restore.as_deref())?;
    let mut journal = Journal::open(dir)?;
    if drafts.is_empty() {
        let (outcomes, scan_failed) = journal.inspect(&target, &api, &positions, || {
            target.check(source, dir, &[], restore.as_deref()).map(|_| ())
        })?;
        return Ok(json!({"outcomes":outcomes,"scanFailed":scan_failed,"restored":restore.is_some() && !scan_failed}));
    }
    let scan_failed = match journal.recover(&target, &api) {
        Ok(_) => false,
        Err(reason) if reason == "scan" => true,
        Err(reason) => return Err(reason),
    };
    let outcomes = journal.outcomes(&target, &positions)?;
    if scan_failed || drafts.iter().any(|d| outcomes.iter().any(|o| o.index == d.index)) {
        return Ok(json!({"outcomes":outcomes,"scanFailed":scan_failed}));
    }
    let prior = journal.check(&target, &drafts)?;
    drop(journal);
    let before = api.watermark();
    let (id, items) = PREVIEWS
        .lock()
        .map_err(|_| "busy")?
        .issue(target, drafts, before, prior.clone())?;
    Ok(json!({"previewId":id,"drafts":items,"outcomes":outcomes,"prior":prior}))
}
#[tauri::command]
pub fn discard_discussions(preview_id: String) {
    if let Ok(mut previews) = PREVIEWS.lock() {
        previews.0.remove(&preview_id);
    }
}
#[tauri::command]
pub async fn publish_discussions(app: tauri::AppHandle, preview_id: String) -> Result<Vec<Outcome>, String> {
    let batch = PREVIEWS.lock().map_err(|_| "busy")?.take(&preview_id)?;
    crate::mepro::run(false, move || {
        let dir = app.path().app_data_dir().map_err(|_| "storage")?;
        batch.publish(&dir, || {
            batch.target.check(&app, &dir, &batch.drafts, None).map(|(api, _)| api)
        })
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn draft(index: usize, body: &str) -> Draft {
        serde_json::from_value(json!({"index":index,"body":body,
            "position":{"oldPath":"before.rs","newPath":"after.rs","side":if index==0 {"old"}else{"new"},"line":7}}))
        .unwrap()
    }
    fn target() -> Target {
        Target {
            id: "mr".into(),
            revision: json!({"baseSha":"b".repeat(40),"headSha":"a".repeat(40),"startSha":"c".repeat(40)}).to_string(),
            run_id: "r".into(),
            version_id: 17,
            card: None,
        }
    }
    #[test]
    fn restore_requires_the_original_findings_in_order_and_verified_write_access() {
        let diff = review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
            {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7 +7 @@\n-old\n+new"}]}))
        .unwrap();
        let old = draft(0, "a").position;
        let new = draft(1, "b").position;
        let saved = [old.clone(), new.clone()];
        assert!(verify_restore(&diff, &saved, &saved, || Ok(())).is_ok());
        assert_eq!(
            verify_restore(&diff, &saved, &saved, || Err("permission".into())).unwrap_err(),
            "permission"
        );
        for actual in [vec![new, old], vec![], vec![saved[0].clone()]] {
            assert_eq!(
                verify_restore(&diff, &actual, &saved, || Ok(())).unwrap_err(),
                "analysis_changed"
            );
        }
        let context = review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
            {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7,2 +7,2 @@\n-old\n+new\n same"}]}))
        .unwrap();
        let mut mixed = saved.clone();
        mixed[0].line = 8;
        assert!(!valid_line(&context, &mixed[0]));
        assert!(verify_restore(&context, &mixed, &mixed, || Ok(())).is_ok());
        let mut invalid = saved;
        invalid[0].line += 1;
        assert_eq!(
            verify_restore(&diff, &invalid, &invalid, || Ok(())).unwrap_err(),
            "position"
        );
    }

    #[test]
    fn draft_scope_requires_exclusive_history_only_for_restoration_or_card_writes() {
        let dir = folder();
        let writer = RunStore::open(&dir).unwrap();
        let t = target();
        let item = draft(0, "test");
        assert_eq!(
            t.history_store(&dir, &[], Some(&[item.position])).err().as_deref(),
            Some("history_busy")
        );
        assert!(t.history_store(&dir, &[], None).is_ok());
        let mut with_card = target();
        with_card.card = Some(serde_json::from_value(json!({"key":"PI-1","stamp":"s","grant":"g"})).unwrap());
        assert!(with_card.history_store(&dir, &[], None).is_ok());
        assert_eq!(
            with_card
                .history_store(&dir, &[draft(0, "test")], None)
                .err()
                .as_deref(),
            Some("history_busy")
        );
        drop(writer);
        assert!(t.history_store(&dir, &[], Some(&[])).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn draft_scope_missing_patch_after_card_check_cannot_prove_a_version_change() {
        let patch = || {
            review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
            {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7 +7 @@\n-old\n+new"}]}))
            .unwrap()
        };
        for reason in ["incomplete", "limited", "denied"] {
            assert_eq!(
                after_context(patch(), |_| Ok(()), || Err(reason.into())).unwrap_err(),
                reason
            );
        }
        let mut changed = patch();
        changed.files[0].lines[0].text.push('!');
        assert_eq!(
            after_context(patch(), |_| Ok(()), || Ok(changed)).unwrap_err(),
            "changed"
        );
        let mut partial = patch();
        partial.omitted.push("extra.rs".into());
        assert_eq!(
            after_context(patch(), |_| Ok(()), || Ok(partial)).unwrap_err(),
            "incomplete"
        );
        for flag in ["collapsed", "too_large", "binary"] {
            let omitted = review_diff::project(&json!({"id":17,"state":"collected","real_size":"1",
                "diffs":[{"old_path":"before.rs","new_path":"after.rs",(flag):true}]}))
            .unwrap();
            assert_eq!(
                after_context(patch(), |_| Ok(()), || Ok(omitted)).unwrap_err(),
                "incomplete"
            );
        }
        for (version, expected) in [(17, "incomplete"), (18, "changed")] {
            let mut unavailable = patch();
            unavailable.version_id = version;
            unavailable.files.clear();
            assert_eq!(
                after_context(patch(), |_| Ok(()), || Ok(unavailable)).unwrap_err(),
                expected
            );
        }
    }
    #[test]
    fn status_change_during_card_read_blocks_publication() {
        let diff = review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
            {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7 +7 @@\n-old\n+new"}]}))
        .unwrap();
        let assigned = std::cell::Cell::new(true);
        let result = after_context(
            diff,
            |_| {
                assigned.set(false);
                Ok(())
            },
            || {
                assert!(!assigned.get());
                Err("not_requested".into())
            },
        );
        assert_eq!(result.unwrap_err(), "not_requested");
    }
    #[test]
    fn second_page_is_required_for_recovery() {
        for status in [200, 500] {
            let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
            let base = format!("http://{}", server.server_addr());
            std::thread::spawn(move || {
                for page in 1..=2 {
                    let Ok(Some(req)) = server.recv_timeout(Duration::from_secs(3)) else {
                        break;
                    };
                    let rows = if page == 1 {
                        (1..=100)
                            .map(|i| json!({"id":i.to_string(),"notes":[{"id":i}]}))
                            .collect::<Vec<_>>()
                    } else {
                        assert!(req.url().contains("page=2"));
                        vec![json!({"id":"101","notes":[{"id":180}]})]
                    };
                    req.respond(
                        tiny_http::Response::from_string(json!(rows).to_string()).with_status_code(if page == 1 {
                            200
                        } else {
                            status
                        }),
                    )
                    .unwrap();
                }
            });
            let api = Endpoint::new(&base, "fixture".into(), 9, 42, 7).unwrap();
            assert_eq!(api.watermark(), (status == 200).then_some(180));
        }
    }
    #[test]
    fn renamed_path_and_deleted_line() {
        let diff = review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
            {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7,2 +7,2 @@\n-old\n+new\n same"}]}))
        .unwrap();
        let t = target();
        for i in 0..2 {
            let mut d = draft(i, "Please check");
            assert!(valid_line(&diff, &d.position));
            let p = position(&t, &d.position).unwrap();
            assert_eq!(p["old_path"], "before.rs");
            assert_eq!(p["new_path"], "after.rs");
            assert_eq!(p["head_sha"], "a".repeat(40));
            assert_eq!(p["position_type"], "text");
            assert_eq!(p[if i == 0 { "old_line" } else { "new_line" }], 7);
            assert!(p.get(if i == 0 { "new_line" } else { "old_line" }).is_none());
            d.position.line = 8;
            assert!(!valid_line(&diff, &d.position));
            d.position.line = 7;
            d.position.old_path = "other.rs".into();
            assert!(!valid_line(&diff, &d.position));
        }
    }
    #[test]
    fn write_scope_requires_active_matching_account() {
        for token in [
            json!({"user_id":8,"active":true,"scopes":["api"]}),
            json!({"user_id":7,"active":false,"scopes":["api"]}),
            json!({"user_id":7,"active":true,"scopes":["read_api"]}),
            Value::Null,
        ] {
            assert!(!gitlab::allows_discussions(&token, 7));
        }
        assert!(gitlab::allows_discussions(
            &json!({"user_id":7,"active":true,"scopes":["api"]}),
            7
        ));
    }
    #[test]
    fn quick_action_after_newline() {
        for body in [
            "",
            "   ",
            "/merge",
            "ok\n  /approve",
            "ok\r/close",
            "x\n\t/assign @person",
            "a\0b",
        ] {
            assert!(!valid_body(body));
        }
        assert!(valid_body("Use a/b here."));
    }
    #[test]
    fn changed_draft_and_double_click() {
        let mut previews = Previews::default();
        let (id, _) = previews
            .issue(target(), vec![draft(0, "first")], Some(0), HashMap::new())
            .unwrap();
        let (next, _) = previews
            .issue(target(), vec![draft(0, "edited")], Some(0), HashMap::new())
            .unwrap();
        assert!(previews.take(&id).is_err());
        assert_eq!(previews.take(&next).unwrap().drafts[0].body, "edited");
        assert!(previews.take(&next).is_err());
    }
    struct LocalSource(&'static str, std::cell::Cell<bool>);
    impl ReviewSource for LocalSource {
        fn connection(&self, _: &Scope) -> Result<(String, String), String> {
            if self.1.replace(true) {
                if self.0 == "token" {
                    return Ok(("renewed".into(), "sample".into()));
                }
                if self.0 == "origin" {
                    return Ok(("fixture".into(), "other".into()));
                }
            }
            Ok(("fixture".into(), "sample".into()))
        }
        fn open(&self, _: &Target) -> Result<review_diff::Diff, String> {
            review_diff::project(&json!({"id":17,"real_size":"1","state":"collected","diffs":[
                {"old_path":"before.rs","new_path":"after.rs","diff":"@@ -7 +7 @@\n-old\n+new"}]}))
        }
        fn verify(
            &self,
            _: &RunStore,
            _: &Target,
            _: &str,
            _: &Reference,
        ) -> Result<review_context::Requirement, String> {
            panic!("no card")
        }
    }

    #[test]
    fn draft_scope_preparation_checks_write_and_receipts_in_the_command() {
        for case in [
            "read", "prepare", "restore", "busy", "changed", "ok", "revoked", "scan", "token", "origin",
        ] {
            let dir = folder();
            let (api, posts) = permission_server(504, case);
            let base = api.url.split("/api/v4/").next().unwrap();
            let mut b = batch();
            b.target.id = json!([{"edition":"me","instance":base,"userId":7,"projectId":9},42]).to_string();
            let mut saved: Vec<_> = b.drafts.iter().map(|d| d.position.clone()).collect();
            let findings: Vec<_> = saved
                .iter()
                .map(|p| json!({"impact":"i","evidence":"e","suggestion":"s","test":"t","position":p}))
                .collect();
            let run = serde_json::from_value(json!({"id":"r","reviewId":b.target.id,"revision":b.target.revision,
                "origin":"manual","state":"complete","createdAt":1,"omitted":[],"findings":findings}))
            .unwrap();
            RunStore::open(&dir).unwrap().save(&run).unwrap();
            if matches!(case, "revoked" | "scan") {
                b.publish(&dir, || Ok(api.clone())).unwrap();
                assert_eq!(posts.load(Ordering::SeqCst), 2);
            }
            let writer = (case == "busy").then(|| RunStore::open(&dir).unwrap());
            if case == "changed" {
                saved.swap(0, 1);
            }
            let restore = (!matches!(case, "read" | "prepare" | "origin" | "token")).then_some(saved);
            let drafts = if matches!(case, "prepare" | "origin" | "token") {
                vec![draft(0, "edit")]
            } else {
                vec![]
            };
            let result = prepare_checked(&LocalSource(case, false.into()), &dir, b.target, drafts, restore);
            match case {
                "read" | "ok" | "scan" => {
                    let value = result.unwrap();
                    assert_eq!(value["restored"], case == "ok", "{case}");
                    assert_eq!(value["scanFailed"], case == "scan", "{case}");
                    assert!(value.get("previewId").is_none());
                }
                "token" | "origin" => {
                    assert_eq!(posts.load(Ordering::SeqCst), 0);
                    assert_eq!(
                        result.unwrap_err(),
                        if case == "token" {
                            "credential_unconfirmed"
                        } else {
                            "denied"
                        }
                    );
                }
                "busy" => assert_eq!(result.unwrap_err(), "history_busy"),
                "changed" => assert_eq!(result.unwrap_err(), "analysis_changed"),
                _ => assert_eq!(result.unwrap_err(), "permission", "{case}"),
            }
            drop(writer);
            fs::remove_dir_all(dir).unwrap();
        }
    }

    fn server(status: u16) -> (Endpoint, std::sync::Arc<AtomicUsize>) {
        permission_server(status, "ok")
    }
    fn permission_server(status: u16, case: &'static str) -> (Endpoint, std::sync::Arc<AtomicUsize>) {
        use tiny_http::{Response, Server};
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let posts = std::sync::Arc::new(AtomicUsize::new(0));
        let seen = posts.clone();
        std::thread::spawn(move || {
            let mut rows = vec![];
            let mut checks = 0;
            while let Ok(Some(mut req)) = server.recv_timeout(Duration::from_secs(3)) {
                if req.url() == "/api/v4/personal_access_tokens/self" {
                    checks += 1;
                    let allowed = !matches!(case, "read" | "restore" | "prepare") && !(case == "revoked" && checks > 1);
                    let scope = if allowed { "api" } else { "read_api" };
                    let _ = req.respond(Response::from_string(
                        json!({"user_id":7,"active":true,"scopes":[scope]}).to_string(),
                    ));
                    continue;
                }
                if case == "scan" && req.method() == &tiny_http::Method::Get && seen.load(Ordering::SeqCst) > 0 {
                    let _ = req.respond(Response::empty(503));
                    continue;
                }
                assert!(
                    req.url()
                        .starts_with("/api/v4/projects/9/merge_requests/42/discussions")
                );
                if req.method() == &tiny_http::Method::Get {
                    let _ = req.respond(Response::from_string(json!(rows).to_string()));
                    continue;
                }
                let data: Value = serde_json::from_reader(req.as_reader()).unwrap();
                let n = seen.fetch_add(1, Ordering::SeqCst) + 1;
                let note = json!({"id":n+10,"author":{"id":7},"type":"DiffNote","body":data["body"].as_str().unwrap().replace('\r',"").trim_end(),"position":data["position"]});
                let row = json!({"id":format!("thread{n}"),"notes":[note]});
                if n != 2 || status == 201 || status == 504 {
                    rows.push(row.clone());
                }
                let code = if n == 2 { status } else { 201 };
                let _ = req.respond(Response::from_string(row.to_string()).with_status_code(code));
            }
        });
        (Endpoint::new(&base, "fixture".into(), 9, 42, 7).unwrap(), posts)
    }
    fn batch() -> Batch {
        Batch {
            target: target(),
            before: 0,
            prior: HashMap::new(),
            drafts: vec![draft(0, "one"), draft(1, "two"), draft(2, "three")],
            created: Instant::now(),
        }
    }
    #[test]
    fn confirmation_matches_gitlab_text_and_code_comments() {
        let dir = folder();
        let (api, posts) = server(201);
        let mut b = batch();
        for (d, body) in b.drafts.iter_mut().zip(["one\n\n", "two ", "three\r\n// note\t"]) {
            d.body = body.into();
        }
        let mut previews = Previews::default();
        let (id, shown) = previews.issue(b.target, b.drafts, Some(0), HashMap::new()).unwrap();
        assert_eq!(
            shown.iter().map(|d| d.body.as_str()).collect::<Vec<_>>(),
            ["one", "two", "three\n// note"]
        );
        let rows = previews.take(&id).unwrap().publish(&dir, || Ok(api.clone())).unwrap();
        assert!(rows.iter().all(|row| row.state == "sent"));
        assert_eq!(posts.load(Ordering::SeqCst), 3);
        assert!(valid_body("// note\n/* detail */"));
        assert!(!valid_body("// note\n /close"));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn refusal_and_unknown_delivery_have_distinct_retry_policies() {
        for (status, reason) in [
            (429, "limited"),
            (413, "too_large"),
            (302, "redirect"),
            (408, ""),
            (409, ""),
            (504, ""),
        ] {
            let dir = folder();
            let (api, posts) = server(status);
            let mut b = batch();
            let rows = b.publish(&dir, || Ok(api.clone())).unwrap();
            assert_eq!(rows[2].state, "notAttempted");
            b.drafts = vec![draft(1, "edited")];
            if reason.is_empty() {
                assert_eq!(rows[1].state, "uncertain");
                assert!(b.publish(&dir, || Ok(api.clone())).is_err());
                assert_eq!(posts.load(Ordering::SeqCst), 2);
            } else {
                assert_eq!(rows[1].state, "failed", "status {status}");
                assert_eq!(rows[1].reason.as_deref(), Some(reason));
                assert_eq!(b.publish(&dir, || Ok(api.clone())).unwrap()[0].state, "sent");
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }
    #[test]
    fn new_analysis_cannot_bypass_pending_position_or_silently_duplicate_a_line() {
        let dir = folder();
        let (api, posts) = server(500);
        let mut b = batch();
        b.publish(&dir, || Ok(api.clone())).unwrap();
        b.target.run_id = "other".into();
        b.drafts = vec![draft(2, "reworded")];
        assert_eq!(
            b.publish(&dir, || Ok(api.clone())).err().as_deref(),
            Some("pending_position")
        );
        b.drafts = vec![draft(0, "distinct")];
        assert_eq!(
            b.publish(&dir, || Ok(api.clone())).err().as_deref(),
            Some("prior_changed")
        );
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        b.prior = Journal::open(&dir).unwrap().check(&b.target, &b.drafts).unwrap();
        assert_eq!(b.prior.get(&0), Some(&11));
        assert_eq!(b.publish(&dir, || Ok(api.clone())).unwrap()[0].state, "sent");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn confirmation_requires_complete_scan_and_at_most_five_comments() {
        let mut previews = Previews::default();
        assert!(
            previews
                .issue(target(), vec![draft(0, "one")], None, HashMap::new())
                .is_err()
        );
        let dir = folder();
        let journal = Journal::open(&dir).unwrap();
        let drafts = (0..6).map(|i| draft(i, &i.to_string())).collect::<Vec<_>>();
        assert!(journal.check(&target(), &drafts[..5]).is_ok());
        assert!(journal.check(&target(), &drafts).is_err());
        drop(journal);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn recovery_from_another_run_does_not_mislabel_a_new_finding() {
        let dir = folder();
        let (api, posts) = server(504);
        let mut b = batch();
        b.publish(&dir, || Ok(api.clone())).unwrap();
        b.target.run_id = "next".into();
        b.drafts = vec![draft(2, "new comment")];
        let mut journal = Journal::open(&dir).unwrap();
        journal.recover(&b.target, &api).unwrap();
        assert!(
            journal
                .outcomes(&b.target, &[b.drafts[0].position.clone()])
                .unwrap()
                .is_empty()
        );
        assert_eq!(journal.check(&b.target, &b.drafts).unwrap().get(&2), Some(&12));
        assert!(journal.check(&b.target, &[draft(2, "two \r\n")]).is_err());
        b.target.id = "different-mr".into();
        assert!(journal.check(&b.target, &b.drafts).unwrap().is_empty());
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        drop(journal);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn empty_notes_cannot_prove_a_watermark() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        std::thread::spawn(move || {
            let req = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
            req.respond(tiny_http::Response::from_string(r#"[{"id":"missing","notes":[]}]"#))
                .unwrap();
        });
        let api = Endpoint::new(&base, "fixture".into(), 9, 42, 7).unwrap();
        assert_eq!(api.watermark(), None);
    }
    #[test]
    fn receipt_format_is_versioned_and_unknown_versions_are_preserved() {
        let dir = folder();
        let path = dir.join("review-publications.json");
        Journal::open(&dir).unwrap().save().unwrap();
        let mut saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["version"], 1);
        saved["version"] = json!(2);
        fs::write(&path, saved.to_string()).unwrap();
        assert!(Journal::open(&dir).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), saved.to_string());
        fs::remove_dir_all(dir).unwrap();
    }
    fn folder() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(new_id().unwrap());
        std::fs::create_dir(&dir).unwrap();
        dir
    }
    #[test]
    fn prolonged_receipt_contention_stays_busy() {
        let dir = folder();
        let held = Journal::open(&dir).unwrap();
        let started = Instant::now();
        assert_eq!(Journal::open(&dir).err().as_deref(), Some("busy"));
        assert!(started.elapsed() >= Duration::from_secs(2));
        drop(held);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn short_receipt_contention_allows_the_next_reader() {
        let dir = folder();
        let held = Journal::open(&dir).unwrap();
        let owner = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(held);
        });
        let next = Journal::open(&dir);
        owner.join().unwrap();
        drop(next.unwrap());
        fs::remove_dir_all(dir).unwrap();
    }
    fn reply_once(status: u16, body: &'static str) -> (Endpoint, String) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        std::thread::spawn(move || {
            let req = server.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
            assert_eq!(req.method(), &tiny_http::Method::Get);
            req.respond(tiny_http::Response::from_string(body).with_status_code(status))
                .unwrap();
        });
        (Endpoint::new(&base, "fixture".into(), 9, 42, 7).unwrap(), base)
    }
    #[test]
    fn write_check_distinguishes_refusal_from_unavailable_gitlab() {
        for (status, expected) in [
            (429, "limited"),
            (500, "incomplete"),
            (503, "incomplete"),
            (302, "redirect"),
            (401, "account_changed"),
            (403, "permission"),
            (200, "permission"),
        ] {
            let (api, base) = reply_once(status, r#"{"user_id":7,"active":true,"scopes":["read_api"]}"#);
            assert_eq!(api.require_write(&base).unwrap_err(), expected, "status {status}");
        }
        let (api, base) = reply_once(200, r#"{"user_id":8,"active":true,"scopes":["api"]}"#);
        assert_eq!(api.require_write(&base).unwrap_err(), "account_changed");
        let (api, base) = reply_once(200, "invalid");
        assert_eq!(api.require_write(&base).unwrap_err(), "incomplete");
        let (api, base) = reply_once(200, r#"{"user_id":7,"active":true,"scopes":["api"]}"#);
        api.require_write(&base).unwrap();
    }
    #[test]
    fn pending_positions_are_reported_per_finding_across_runs() {
        let dir = folder();
        let (api, _) = server(500);
        let mut b = batch();
        b.publish(&dir, || Ok(api.clone())).unwrap();
        let journal = Journal::open(&dir).unwrap();
        let positions = b.drafts.iter().map(|d| d.position.clone()).collect::<Vec<_>>();
        let rows = journal.outcomes(&b.target, &positions).unwrap();
        assert_eq!(rows[0].state, "sent");
        assert_eq!(rows[1].state, "uncertain");
        assert_eq!(rows[2].state, "blocked");
        b.target.run_id = "new-analysis".into();
        let rows = journal.outcomes(&b.target, &positions).unwrap();
        assert_eq!(
            rows.iter().map(|r| (r.index, r.state)).collect::<Vec<_>>(),
            [(1, "blocked"), (2, "blocked")]
        );
        assert!(journal.check(&b.target, &[draft(0, "different")]).is_ok());
        assert!(journal.check(&b.target, &[draft(1, "different")]).is_err());
        b.target.id = "another-mr".into();
        assert!(journal.outcomes(&b.target, &positions).unwrap().is_empty());
        drop(journal);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restore_checks_again_after_receipt_scan_without_holding_the_journal() {
        let dir = folder();
        let (api, posts) = server(504);
        let b = batch();
        b.publish(&dir, || Ok(api.clone())).unwrap();
        let positions: Vec<_> = b.drafts.iter().map(|d| d.position.clone()).collect();
        let response = Journal::open(&dir).unwrap().inspect(&b.target, &api, &positions, || {
            // A second window can change the authorization while the request is outstanding.
            assert_eq!(Journal::open(&dir).unwrap().items[1].note, Some(12));
            Err("context_changed".into())
        });
        assert_eq!(response.err().as_deref(), Some("context_changed"));
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn failed_reconciliation_preserves_the_pending_receipt() {
        let dir = folder();
        let (api, posts) = server(504);
        let b = batch();
        b.publish(&dir, || Ok(api.clone())).unwrap();
        let mut journal = Journal::open(&dir).unwrap();
        let (offline, _) = reply_once(503, "[]");
        assert_eq!(journal.recover(&b.target, &offline).err().as_deref(), Some("scan"));
        assert_eq!(journal.items[1].outcome().state, "uncertain");
        assert!(journal.check(&b.target, &b.drafts[1..2]).is_err());
        journal.recover(&b.target, &api).unwrap();
        assert_eq!(journal.items[1].note, Some(12));
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        drop(journal);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn timeout_after_accept_and_restart_after_post() {
        let dir = folder();
        let (api, posts) = server(504);
        let b = batch();
        let rows = b.publish(&dir, || Ok(api.clone())).unwrap();
        assert_eq!(rows[0].state, "sent");
        assert_eq!(rows[1].state, "uncertain");
        assert_eq!(rows[2].state, "notAttempted");
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        let mut fresh = Journal::open(&dir).unwrap();
        fresh.recover(&b.target, &api).unwrap();
        let receipts = fresh.outcomes(&b.target, &[]).unwrap();
        assert_eq!(receipts[1].note_id, Some(12));
        drop(fresh);
        assert!(b.publish(&dir, || Ok(api.clone())).is_err());
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn unproven_timeout_blocks_reselection_even_with_different_text() {
        let dir = folder();
        let (api, posts) = server(500);
        let mut b = batch();
        let rows = b.publish(&dir, || Ok(api.clone())).unwrap();
        assert_eq!(rows[1].state, "uncertain");
        let mut journal = Journal::open(&dir).unwrap();
        journal.recover(&b.target, &api).unwrap();
        assert_eq!(journal.outcomes(&b.target, &[]).unwrap()[1].state, "uncertain");
        drop(journal);
        b.drafts = vec![draft(1, "different")];
        assert!(b.publish(&dir, || Ok(api.clone())).is_err());
        assert_eq!(posts.load(Ordering::SeqCst), 2);
        fs::write(dir.join("review-publications.json"), b"broken").unwrap();
        assert!(Journal::open(&dir).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn changed_sha_after_first_post() {
        let dir = folder();
        let (api, posts) = server(201);
        let rows = batch()
            .publish(&dir, || {
                if posts.load(Ordering::SeqCst) > 0 {
                    Err("changed".into())
                } else {
                    Ok(api.clone())
                }
            })
            .unwrap();
        assert_eq!(rows[0].state, "sent");
        assert_eq!(rows[1].state, "failed");
        assert_eq!(rows[2].state, "notAttempted");
        assert_eq!(posts.load(Ordering::SeqCst), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn rejected_second_leaves_only_proven_unsent_items_available() {
        let dir = folder();
        let (api, posts) = server(403);
        let mut b = batch();
        let rows = b.publish(&dir, || Ok(api.clone())).unwrap();
        assert_eq!(rows[1].state, "failed");
        assert_eq!(rows[2].state, "notAttempted");
        b.drafts.remove(0);
        assert_eq!(b.publish(&dir, || Ok(api.clone())).unwrap()[0].state, "sent");
        assert_eq!(posts.load(Ordering::SeqCst), 4);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
