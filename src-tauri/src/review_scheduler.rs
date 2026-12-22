//! Automatic review is opt-in. A process never resumes a pending model call.
use crate::automation_store;
use ring::digest;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

const FILE: &str = "review-schedule.json";
const LOCK: &str = "review-schedule.lock";
const BLOCKED: &str = "storage";
const LIMIT: u8 = 3;

pub(crate) fn fingerprint(value: &str) -> String {
    digest::digest(&digest::SHA256, value.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    day: u32,
    used: u8,
    known: HashSet<String>,
    observed: HashSet<String>,
    reserved: HashSet<String>,
}
impl Ledger {
    fn reserve(&mut self, key: &str, day: u32) -> bool {
        if day < self.day || !self.reserved.insert(key.into()) {
            return false;
        }
        if day > self.day {
            self.day = day;
            self.used = 0;
        }
        if self.used >= LIMIT {
            return false;
        }
        self.used += 1;
        true
    }
}

struct Storage {
    _lock: fs::File,
    path: PathBuf,
    state: Ledger,
}
impl Storage {
    fn open(dir: &Path) -> Result<Self, String> {
        let path = dir.join(FILE);
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join(LOCK))
            .map_err(|_| BLOCKED)?;
        lock.try_lock().map_err(|_| "busy")?;
        let state = match fs::read(&path) {
            Ok(data) => serde_json::from_slice::<Ledger>(&data).map_err(|_| BLOCKED)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && lock.metadata().is_ok_and(|m| m.len() == 0) => {
                Ledger::default()
            }
            _ => return Err(BLOCKED.into()),
        };
        if state.used > LIMIT || state.used as usize > state.reserved.len() {
            return Err(BLOCKED.into());
        }
        Ok(Self {
            _lock: lock,
            path,
            state,
        })
    }
    fn save(&self) -> Result<(), String> {
        automation_store::write(&self.path, &self.state).map_err(|_| BLOCKED)?;
        self._lock
            .set_len(1)
            .and_then(|_| self._lock.sync_all())
            .map_err(|_| BLOCKED.into())
    }
}

#[derive(Clone)]
struct Observation {
    id: String,
    revision: Option<String>,
    eligible: bool,
}
fn version_key(id: &str, revision: &str) -> String {
    fingerprint(&format!("{id}\0{revision}"))
}

// Deliberately process-local. After a restart, failed read or reactivation the
// first complete snapshot is always a baseline. Disk holds only opaque keys.
#[derive(Default, Clone)]
struct Window {
    generation: String,
    prior: HashMap<String, String>,
    pending: HashSet<String>,
}
impl Window {
    fn reconcile(
        &mut self,
        ledger: &mut Ledger,
        generation: &str,
        rows: Option<&[Observation]>,
    ) -> Vec<(usize, &'static str)> {
        let Some(rows) = rows else {
            *self = Self::default();
            return vec![];
        };
        let baseline = self.generation != generation;
        let mut current = HashMap::new();
        let mut pending = HashSet::new();
        let mut jobs = vec![];
        for (index, row) in rows.iter().enumerate() {
            let first = ledger.known.insert(fingerprint(&row.id)) || self.pending.contains(&row.id);
            let Some(revision) = &row.revision else {
                if !baseline {
                    if first {
                        pending.insert(row.id.clone());
                    }
                    if let Some(last) = self.prior.get(&row.id) {
                        current.insert(row.id.clone(), last.clone());
                    }
                }
                continue;
            };
            current.insert(row.id.clone(), revision.clone());
            let unseen = ledger.observed.insert(version_key(&row.id, revision));
            let changed = matches!(self.prior.get(&row.id),Some(old) if old!=revision);
            if !baseline && unseen && row.eligible && (changed || first) {
                jobs.push((index, if changed { "newRevision" } else { "reviewRequested" }));
            }
        }
        self.generation = generation.into();
        self.pending = pending;
        self.prior = current;
        jobs
    }
}

use crate::{
    automation_policy::Rule,
    incoming::{Batch, Incoming},
    review_runner,
};
use std::{
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};
use tauri::{Emitter, Manager};

pub(crate) fn charge_routine(dir: &Path, key: &str, day: u32) -> Result<(), String> {
    let mut storage = Storage::open(dir)?;
    if day != today()? || !storage.state.reserve(&fingerprint(&format!("routine:{key}")), day) {
        return Err("limit".into());
    }
    storage.save()
}

#[cfg(windows)]
fn today() -> Result<u32, String> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLocalTime(time: *mut [u16; 8]);
    }
    let mut time = [0u16; 8];
    // SYSTEMTIME consists of eight WORDs, with day-of-week at index 2.
    unsafe {
        GetLocalTime(&mut time);
    }
    Ok(time[0] as u32 * 10000 + time[1] as u32 * 100 + time[3] as u32)
}
#[cfg(not(windows))]
fn today() -> Result<u32, String> {
    Err("unsupported".into())
}

#[derive(Default, Serialize)]
struct Summary {
    used: u8,
    baseline: bool,
    manual: usize,
    finished: usize,
    failed: usize,
}
#[derive(Serialize)]
pub struct Poll {
    batches: Vec<Batch>,
    summary: Summary,
}

const MAX_POLL: Duration = Duration::from_secs(15 * 60);

// The system clock covers sleep even on platforms whose monotonic clock stops.
fn timely(started: SystemTime) -> bool {
    started.elapsed().is_ok_and(|elapsed| elapsed < MAX_POLL)
}

#[derive(Default)]
struct Clock {
    last: Option<(String, Instant)>,
    ended: Option<Instant>,
    active_rules: String,
    windows: HashMap<u64, Window>,
}
impl Clock {
    fn finished(&mut self, now: Instant) {
        if self
            .last
            .as_ref()
            .is_some_and(|(_, start)| now.saturating_duration_since(*start) >= MAX_POLL)
        {
            self.windows.clear();
        }
        self.ended = Some(now);
    }
    fn start_rules(&mut self, key: String, rules: &[Rule], now: Instant) -> bool {
        let current = fingerprint(&serde_json::json!(rules).to_string());
        if current != self.active_rules {
            // Allow an immediate snapshot. Each affected project has its own generation.
            self.active_rules = current;
            if self.last.as_ref().is_some_and(|(previous, at)| {
                previous == &key && now.saturating_duration_since(self.ended.unwrap_or(*at)) < Duration::from_secs(600)
            }) {
                self.last = None;
            }
        }
        self.start(key, now)
    }
    fn start(&mut self, key: String, now: Instant) -> bool {
        if let Some((previous, at)) = &self.last {
            let gap = now.saturating_duration_since(*at);
            if previous == &key && gap < Duration::from_secs(299) {
                return false;
            }
            if previous != &key || now.saturating_duration_since(self.ended.unwrap_or(*at)) >= Duration::from_secs(600)
            {
                self.windows.clear();
            }
        }
        self.ended = None;
        self.last = Some((key, now));
        true
    }
}

static CLOCK: LazyLock<Mutex<Clock>> = LazyLock::new(Default::default);
static EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// Invalidate queued work even if the old selection is restored before the next tick.
#[tauri::command]
pub fn reset_review_schedule() {
    EPOCH.fetch_add(1, Ordering::AcqRel);
}
static RUNNING: AtomicBool = AtomicBool::new(false);
struct Guard(bool);
impl Drop for Guard {
    fn drop(&mut self) {
        if !self.0
            && let Ok(mut clock) = CLOCK.lock()
        {
            clock.windows.clear();
        }
        RUNNING.store(false, Ordering::Release);
    }
}

fn applies(rule: &Rule, mr: &Incoming) -> bool {
    rule.remote_ids.contains(&mr.scope.project_id)
        && rule.filters.get("author").is_none_or(|v| v == &mr.author)
        && rule
            .filters
            .get("prefix")
            .is_none_or(|v| mr.source_branch.starts_with(v))
}
pub(crate) fn eligible(mr: &Incoming) -> bool {
    !mr.done
        && mr.my_approval == "absent"
        && !matches!(mr.attention.as_deref(), Some("Reatribuído" | "Aprovação retirada"))
}
fn observe(mr: &Incoming) -> Observation {
    Observation {
        id: mr.id.clone(),
        revision: mr.revision.clone(),
        eligible: eligible(mr),
    }
}

#[derive(Default)]
struct Outcomes {
    uncertain: HashSet<String>,
    removed: HashSet<String>,
    denied: HashSet<u64>,
}
impl Outcomes {
    fn record(&mut self, summary: &mut Summary, project: u64, id: &str, outcome: Result<(), String>) {
        match outcome {
            Ok(()) => summary.finished += 1,
            Err(e) if e == "denied" => {
                self.denied.insert(project);
                summary.failed += 1;
            }
            Err(e) if e == crate::incoming::review_diff::APPROVAL_UNKNOWN => {
                self.uncertain.insert(id.to_owned());
                summary.manual += 1;
            }
            Err(e) if e == "not_requested" => {
                self.removed.insert(id.to_owned());
            }
            Err(e)
                if matches!(
                    e.as_str(),
                    "busy" | "manual" | "changed" | "interrupted" | "context_changed"
                ) =>
            {
                summary.manual += 1
            }
            Err(_) => {
                summary.failed += 1;
                summary.manual += 1;
            }
        }
    }
    fn apply(&self, batches: &mut [Batch]) {
        for batch in batches {
            if batch
                .scope
                .as_ref()
                .is_some_and(|s| self.denied.contains(&s.project_id))
            {
                batch.rows.clear();
                batch.state = "denied";
                batch.message = Some("O acesso a este projeto mudou. Consulte os pedidos de novo.".into());
            } else {
                batch.rows.retain(|mr| !self.removed.contains(&mr.id));
                for mr in &mut batch.rows {
                    if self.uncertain.contains(&mr.id) {
                        mr.my_approval = "unknown";
                    }
                }
            }
        }
    }
}

use automation_store::PollCheck;

struct Account {
    started: SystemTime,
    app: tauri::AppHandle,
    base: String,
    user: u64,
    version: u64,
    linked_cards: HashMap<String, String>,
    epoch: u64,
    poll_id: String,
}
impl Account {
    fn rules(&self, check: PollCheck<'_>) -> Result<Vec<Rule>, String> {
        if self.epoch != EPOCH.load(Ordering::Acquire) {
            return Err("changed".into());
        }
        automation_store::automatic_rules(&self.app, &self.base, self.user, check)
    }
    fn process(&self, mut batches: Vec<Batch>, rules: Vec<Rule>) -> Result<Poll, String> {
        self.rules(PollCheck::Finish)?;
        let dir = self.app.path().app_data_dir().map_err(|_| BLOCKED)?;
        let mut summary = Summary::default();
        let mut jobs = vec![];
        let day = today()?;
        {
            let mut storage = Storage::open(&dir)?;
            if day < storage.state.day {
                return Err("clock".into());
            }
            if storage.state.day == day {
                summary.used = storage.state.used;
            }
            let mut clock = CLOCK.lock().map_err(|_| BLOCKED)?;
            let mut previous = std::mem::take(&mut clock.windows);
            for batch in &batches {
                let Some(scope) = batch.scope.as_ref() else {
                    summary.failed += 1;
                    continue;
                };
                let project = scope.project_id;
                let expected: HashSet<_> = rules
                    .iter()
                    .flat_map(|r| r.project_ids.iter().zip(&r.remote_ids))
                    .filter_map(|(id, p)| (*p == project).then_some(id))
                    .collect();
                if batch.state != "complete"
                    || batch.history_unavailable
                    || batch.history_warning.is_some()
                    || expected.is_empty()
                    || expected != batch.local_project_ids.iter().collect()
                    || scope.user_id != self.user
                    || scope.instance != self.base.trim_end_matches('/')
                    || batch.rows.iter().any(|mr| mr.scope != *scope)
                {
                    summary.failed += 1;
                    continue;
                }
                let mut window = previous.remove(&project).unwrap_or_default();
                let generation = serde_json::to_string(
                    &rules
                        .iter()
                        .filter(|r| r.remote_ids.contains(&project))
                        .map(|r| (&r.id, r.version))
                        .collect::<Vec<_>>(),
                )
                .map_err(|_| BLOCKED)?;
                summary.baseline |= window.generation != generation;
                let mut rows: Vec<_> = batch.rows.iter().map(observe).collect();
                rows.extend(batch.drafts.iter().map(|id| Observation {
                    id: id.clone(),
                    revision: None,
                    eligible: false,
                }));
                for (index, trigger) in window.reconcile(&mut storage.state, &generation, Some(&rows)) {
                    let mr = &batch.rows[index];
                    if let Some(rule) = rules.iter().find(|r| r.trigger == trigger && applies(r, mr))
                        && let Some(v) = &mr.revision
                    {
                        jobs.push((rule, project, mr.iid, &mr.id, v));
                    }
                }
                clock.windows.insert(project, window);
            }
            // Always persist all observations, including overflow, before considering work.
            storage.save()?;
        }
        let mut outcomes = Outcomes::default();
        for (rule, project, iid, id, revision) in jobs {
            if outcomes.denied.contains(&project) {
                continue;
            }
            if !timely(self.started) || summary.used >= LIMIT || today()? != day {
                summary.manual += 1;
                continue;
            }
            let key = version_key(id, revision);
            let allowed = || self.rules(PollCheck::Running(rule)).is_ok();
            let reserve = || {
                let mut storage = Storage::open(&dir)?;
                if !timely(self.started) || day != today()? || !storage.state.reserve(&key, day) {
                    return Err("manual".into());
                }
                storage.save()?;
                summary.used = storage.state.used;
                let _ = self.app.emit(
                    "review://progress",
                    serde_json::json!({"pollId":self.poll_id,"projectId":project,"iid":iid}),
                );
                Ok(())
            };
            let outcome = review_runner::run_automatic(
                &self.app,
                rule,
                id,
                revision,
                self.linked_cards.get(id).map(String::as_str),
                allowed,
                reserve,
            );
            outcomes.record(&mut summary, project, id, outcome);
        }
        self.rules(PollCheck::Finish)?;
        outcomes.apply(&mut batches);
        if summary.finished > 0 {
            crate::review_store::mark_ready(&self.app, &dir, &mut batches);
        }
        if !outcomes.denied.is_empty() {
            CLOCK
                .lock()
                .map_err(|_| BLOCKED)?
                .windows
                .retain(|project, _| !outcomes.denied.contains(project));
        }
        Ok(Poll { batches, summary })
    }
}

#[tauri::command]
pub async fn poll_review_rules(
    app: tauri::AppHandle,
    base: String,
    user_id: u64,
    expected_version: u64,
    poll_id: String,
    linked_cards: HashMap<String, String>,
) -> Result<Option<Poll>, String> {
    if RUNNING.swap(true, Ordering::AcqRel) {
        return Ok(None);
    }
    let mut guard = Guard(false);
    let started = SystemTime::now();
    let account = Account {
        started,
        app,
        base,
        user: user_id,
        version: expected_version,
        poll_id,
        linked_cards,
        epoch: EPOCH.load(Ordering::Acquire),
    };
    let (account, rs) = tauri::async_runtime::spawn_blocking(move || {
        let rs = account.rules(PollCheck::Start(account.version));
        (account, rs)
    })
    .await
    .map_err(|_| BLOCKED)?;
    let rules = rs?;
    let ids: HashSet<_> = rules.iter().flat_map(|r| r.project_ids.iter().cloned()).collect();
    let key = fingerprint(&serde_json::json!([account.base, user_id, account.epoch]).to_string());
    if ids.is_empty()
        || !CLOCK
            .lock()
            .map_err(|_| BLOCKED)?
            .start_rules(key, &rules, Instant::now())
    {
        guard.0 = true;
        return Ok(None);
    }
    let batches =
        crate::incoming::list_incoming_reviews(account.app.clone(), ids.into_iter().collect(), account.base.clone())
            .await?;
    let result = crate::mepro::run(true, move || account.process(batches, rules)).await?;
    CLOCK.lock().map_err(|_| BLOCKED)?.finished(Instant::now());
    guard.0 = timely(started);
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn item(id: &str, version: Option<&str>) -> Observation {
        Observation {
            id: id.into(),
            revision: version.map(str::to_owned),
            eligible: true,
        }
    }
    fn cycle(state: &mut Ledger, live: &mut Window, generation: &str, rows: Option<Vec<Observation>>) -> Vec<usize> {
        live.reconcile(state, generation, rows.as_deref())
            .into_iter()
            .map(|(i, _)| i)
            .collect()
    }
    #[test]
    fn lost_request_or_project_does_not_discard_other_runs() {
        let mut results = Outcomes::default();
        let mut summary = Summary::default();
        for (project, id, outcome) in [
            (1, "a", Err("not_requested".into())),
            (1, "b", Ok(())),
            (2, "c", Ok(())),
            (3, "d", Err("denied".into())),
            (4, "e", Err("interrupted".into())),
        ] {
            results.record(&mut summary, project, id, outcome);
        }
        assert!(results.removed.contains("a"));
        assert_eq!(results.denied, HashSet::from([3]));
        assert_eq!((summary.finished, summary.manual, summary.failed), (2, 1, 1));
    }
    #[test]
    fn uncertain_approval_preserves_request_for_manual_review() {
        let mut summary = Summary::default();
        let mut outcomes = Outcomes::default();
        outcomes.record(&mut summary, 17, "pending", Err("approval_unknown".into()));
        outcomes.record(&mut summary, 17, "approved", Err("not_requested".into()));
        assert_eq!(outcomes.removed, HashSet::from(["approved".to_owned()]));
        assert_eq!(outcomes.uncertain, HashSet::from(["pending".to_owned()]));
        assert_eq!((summary.manual, summary.failed, summary.finished), (1, 0, 0));
    }
    #[test]
    fn ledger_write_failure_is_a_local_error() {
        let dir = std::env::temp_dir().join(automation_store::new_id().unwrap());
        fs::create_dir(&dir).unwrap();
        let storage = Storage::open(&dir).unwrap();
        fs::create_dir(dir.join(FILE)).unwrap();
        let result = storage.save();
        drop(storage);
        fs::remove_dir(dir.join(FILE)).unwrap();
        fs::remove_file(dir.join(LOCK)).unwrap();
        fs::remove_dir(dir).unwrap();
        assert_eq!(result.unwrap_err(), "storage");
    }
    #[test]
    fn suspended_mid_poll_requires_a_new_baseline() {
        assert!(!timely(SystemTime::now() - MAX_POLL));
        assert!(!timely(SystemTime::now() + Duration::from_secs(60)));
        let start = Instant::now();
        let mut c = Clock::default();
        assert!(c.start("a".into(), start));
        c.windows.insert(1, Window::default());
        c.finished(start + Duration::from_secs(8 * 3600));
        assert!(c.start("a".into(), start + Duration::from_secs(8 * 3600 + 300)));
        assert!(c.windows.is_empty());
    }
    #[test]
    fn pending_after_activation_is_not_part_of_the_backlog() {
        let (mut ledger, mut live) = (Ledger::default(), Window::default());
        let ready = |id, rev| item(id, Some(rev));
        live.reconcile(&mut ledger, "r", Some(&[item("old", None), ready("versioned", "1")]));
        let waiting = [item("old", None), item("new", None), item("versioned", None)];
        for _ in 0..2 {
            assert!(live.reconcile(&mut ledger, "r", Some(&waiting)).is_empty());
        }
        let now = [ready("old", "1"), ready("new", "1"), ready("versioned", "2")];
        assert_eq!(
            live.reconcile(&mut ledger, "r", Some(&now)),
            [(1, "reviewRequested"), (2, "newRevision")]
        );
        assert!(live.reconcile(&mut ledger, "r", Some(&now)).is_empty());
        live.reconcile(&mut ledger, "r", Some(&[item("new", None)]));
        assert!(live.reconcile(&mut ledger, "r", Some(&[ready("new", "1")])).is_empty());
    }
    #[test]
    fn long_poll_preserves_window_until_actual_idle_timeout() {
        let now = Instant::now();
        let mut clock = Clock::default();
        assert!(clock.start("key".into(), now));
        clock.windows.insert(1, Window::default());
        clock.finished(now + Duration::from_secs(310));
        assert!(clock.start("key".into(), now + Duration::from_secs(600)));
        assert!(clock.windows.contains_key(&1));
        clock.finished(now + Duration::from_secs(601));
        assert!(clock.start("key".into(), now + Duration::from_secs(1201)));
        assert!(clock.windows.is_empty());
    }
    #[test]
    fn first_enable_has_zero_runs_and_first_new_mr_runs_once() {
        let (mut state, mut live) = (Ledger::default(), Window::default());
        let old = item("old", Some("v1"));
        let new = item("new", Some("v1"));
        assert!(
            cycle(
                &mut state,
                &mut live,
                "r",
                Some(vec![old.clone(), item("pending", None)])
            )
            .is_empty()
        );
        let rows = vec![old.clone(), item("pending", Some("v")), new];
        assert_eq!(cycle(&mut state, &mut live, "r", Some(rows.clone())), [2]);
        assert!(cycle(&mut state, &mut live, "r", Some(rows)).is_empty());
        assert_eq!(
            cycle(&mut state, &mut live, "r", Some(vec![item("old", Some("v2"))])),
            [0]
        );
        assert!(cycle(&mut state, &mut live, "r", Some(vec![old])).is_empty());
    }
    #[test]
    fn separates_new_requests_from_new_versions() {
        let (mut state, mut live) = (Ledger::default(), Window::default());
        live.reconcile(&mut state, "g", Some(&[item("a", Some("v1"))]));
        let decisions = live.reconcile(&mut state, "g", Some(&[item("a", Some("v2")), item("b", Some("v1"))]));
        assert_eq!(decisions, [(0, "newRevision"), (1, "reviewRequested")]);
    }
    #[test]
    fn account_clock_suppresses_duplicate_poll_and_expires_after_sleep() {
        let mut c = Clock::default();
        let now = Instant::now();
        assert!(c.start("a".into(), now));
        c.windows.insert(1, Window::default());
        assert!(!c.start("a".into(), now + Duration::from_secs(100)));
        assert!(c.start("a".into(), now + Duration::from_secs(300)));
        assert!(c.windows.contains_key(&1));
        assert!(c.start("restored".into(), now + Duration::from_secs(301)));
        assert!(c.windows.is_empty());
        c.windows.insert(1, Window::default());
        assert!(c.start("restored".into(), now + Duration::from_secs(1000)));
        assert!(c.windows.is_empty());
    }
    #[test]
    fn partial_baseline_and_reactivate_with_backlog() {
        let (mut state, mut live) = (Ledger::default(), Window::default());
        for (generation, rows) in [
            ("a", None),
            ("a", Some(vec![item("a", Some("1"))])),
            ("b", Some(vec![item("b", Some("1"))])),
            ("b", None),
            ("b", Some(vec![item("c", Some("1"))])),
        ] {
            assert!(cycle(&mut state, &mut live, generation, rows).is_empty());
        }
        let mut reopened = Window::default();
        assert!(cycle(&mut state, &mut reopened, "b", Some(vec![item("new", Some("1"))])).is_empty());
    }
    #[test]
    fn reassignment_and_uncertain_approval_stay_manual() {
        let (mut state, mut live) = (Ledger::default(), Window::default());
        let mut unknown = item("other", Some("1"));
        unknown.eligible = false;
        for rows in [
            vec![item("old", Some("1"))],
            vec![unknown],
            vec![item("old", Some("2")), item("other", Some("1"))],
        ] {
            assert!(cycle(&mut state, &mut live, "r", Some(rows)).is_empty());
        }
    }
    #[test]
    fn midnight_limit_and_no_overflow_queue() {
        let mut ledger = Ledger::default();
        for n in 0..3 {
            assert!(ledger.reserve(&format!("key-{n}"), 20261221));
        }
        assert!(!ledger.reserve("excess", 20261221));
        assert!(!ledger.reserve("excess", 20261222));
        assert!(ledger.reserve("tomorrow", 20261222));
        assert!(!ledger.reserve("rollback", 20261221));
    }
    #[test]
    #[cfg(windows)]
    fn shared_budget_for_reviews_and_reports() {
        let dir = std::env::temp_dir().join(automation_store::new_id().unwrap());
        fs::create_dir(&dir).unwrap();
        let day = today().unwrap();
        let mut ledger = Storage::open(&dir).unwrap();
        assert!(ledger.state.reserve("review", day));
        ledger.save().unwrap();
        drop(ledger);
        assert!(charge_routine(&dir, "first", day).is_ok());
        assert!(charge_routine(&dir, "first", day).is_err());
        assert!(charge_routine(&dir, "second", day).is_ok());
        assert!(charge_routine(&dir, "third", day).is_err());
        assert_eq!(Storage::open(&dir).unwrap().state.used, 3);
        fs::remove_file(dir.join(FILE)).unwrap();
        fs::remove_file(dir.join(LOCK)).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn same_revision_two_windows_and_restart_with_reserved_run() {
        let dir = std::env::temp_dir().join(format!("maestro-schedule-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut first = Storage::open(&dir).unwrap();
        assert!(Storage::open(&dir).is_err());
        assert!(first.state.reserve("same", 20261221));
        first.save().unwrap();
        drop(first);
        let mut second = Storage::open(&dir).unwrap();
        assert!(!second.state.reserve("same", 20261222));
        drop(second);
        std::fs::write(dir.join(FILE), b"broken").unwrap();
        assert!(Storage::open(&dir).is_err());
        assert_eq!(std::fs::read(dir.join(FILE)).unwrap(), b"broken");
        std::fs::remove_file(dir.join(FILE)).unwrap();
        std::fs::remove_file(dir.join(LOCK)).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
