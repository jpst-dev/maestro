//! Only private counts and optional isolated drafting. Never persist report rows or generated text.
use crate::{
    automation_store::{new_id, write},
    mepro, mepro_reports, review_runner,
    review_scheduler::{charge_routine, fingerprint},
    routine_runner,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tauri_plugin_store::StoreExt;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
struct Local {
    day: u32,
    weekday: u8,
    time: String,
}
impl Local {
    fn within_slot(&self, time: &str) -> bool {
        let minutes = |value: &str| -> Option<u16> {
            let (h, m) = value.split_once(':')?;
            let (h, m) = (h.parse::<u16>().ok()?, m.parse::<u16>().ok()?);
            if h > 23 || m > 59 {
                return None;
            }
            Some(h * 60 + m)
        };
        minutes(&self.time)
            .zip(minutes(time))
            .is_some_and(|(now, due)| now >= due && now - due <= 2)
    }
    fn due(&self, days: &[u8], time: &str, zone: &str, current: &str, last: u32) -> bool {
        !zone.is_empty() && zone == current && days.contains(&self.weekday) && self.within_slot(time) && self.day > last
    }
}
#[cfg(windows)]
fn local() -> Result<Local, String> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLocalTime(time: *mut [u16; 8]);
    }
    let mut t = [0u16; 8];
    // Windows SYSTEMTIME uses eight WORDs. Index 2 is Sunday-based.
    unsafe {
        GetLocalTime(&mut t);
    }
    Ok(Local {
        day: u32::from(t[0]) * 10000 + u32::from(t[1]) * 100 + u32::from(t[3]),
        weekday: t[2] as u8,
        time: format!("{:02}:{:02}", t[4], t[5]),
    })
}
#[cfg(not(windows))]
fn local() -> Result<Local, String> {
    Err("unsupported".into())
}

fn edit<T: Default + Serialize + serde::de::DeserializeOwned, R>(
    path: &Path,
    change: impl FnOnce(&mut T) -> Result<R, String>,
) -> Result<R, String> {
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))
        .map_err(|_| "storage")?;
    // This lock only guards the short local read/modify/write. Never wait
    // for another invocation's execution lease or for a model reservation.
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
    let mut data: T = match fs::read(path) {
        Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "storage")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && lock.metadata().is_ok_and(|m| m.len() == 0) => {
            T::default()
        }
        _ => return Err("storage".into()),
    };
    let before = serde_json::to_vec(&data).map_err(|_| "storage")?;
    let result = change(&mut data)?;
    if before != serde_json::to_vec(&data).map_err(|_| "storage")? {
        write(path, &data).map_err(|_| "storage")?;
        lock.set_len(1).and_then(|_| lock.sync_all()).map_err(|_| "storage")?;
    }
    Ok(result)
}
fn claim_day(path: &Path, key: &str, day: u32) -> Result<bool, String> {
    edit(path, |days: &mut BTreeMap<String, u32>| {
        let last = days.entry(key.to_owned()).or_default();
        if *last >= day {
            return Ok(false);
        }
        *last = day;
        Ok(true)
    })
}
#[tauri::command]
pub async fn claim_reminder(app: tauri::AppHandle, id: String, time: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let slot = local()?;
        if id.is_empty()
            || id.len() > 256
            || !slot.within_slot(&time)
            || !(1..=5).contains(&slot.weekday)
            || crate::automation_pause::check(&app).is_err()
        {
            return Ok(false);
        }
        claim_day(
            &app.path()
                .app_data_dir()
                .map_err(|_| "storage")?
                .join("project-reminders.json"),
            &fingerprint(&id),
            slot.day,
        )
    })
    .await
    .map_err(|_| "storage")?
}

type Snapshot = BTreeMap<String, String>;
#[derive(Default)]
struct Window {
    reading: bool,
    ignored: HashSet<String>,
    deferred: bool,
    last: Option<Snapshot>,
    at: u64,
}
impl Window {
    fn forget(&mut self, key: &str) {
        if let Some(rows) = self.last.as_mut() {
            rows.remove(key);
        }
        if self.reading {
            self.ignored.insert(key.to_owned());
        }
    }
    fn observe(&mut self, rows: Option<Snapshot>, reviews: bool) -> bool {
        self.reading = false;
        let Some(mut rows) = rows else {
            self.deferred = true;
            self.ignored.clear();
            return false;
        };
        for key in self.ignored.drain() {
            rows.remove(&key);
        }
        let stamp = now();
        let previous = self.last.replace(rows);
        // Allow two five-minute polls plus two frontend ticks only when
        // a transient error interrupted an otherwise continuous series.
        let max_age = if self.deferred { 630_000 } else { 600_000 };
        let recent = stamp.checked_sub(self.at).is_some_and(|age| age <= max_age);
        self.deferred = false;
        self.at = stamp;
        let (Some(old), Some(current)) = (previous, &self.last) else {
            return false;
        };
        recent
            && current.iter().any(|(key, value)| match old.get(key) {
                None => reviews && value == "pending",
                Some(before) => !reviews && before != value,
            })
    }
}
static WINDOWS: LazyLock<Mutex<HashMap<String, Window>>> = LazyLock::new(Default::default);
// The executor raises the shared flag when a manual review preempts a
// scheduled draft. Explicit stop also forbids restoring its proposal.
#[derive(Default)]
struct Cancellation {
    flag: Arc<AtomicBool>,
    stopped: AtomicBool,
}
impl Cancellation {
    fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        self.flag.store(true, Ordering::Release);
    }
    fn result(&self, outcome: Delivery, sent: bool) -> Delivery {
        if self.stopped.load(Ordering::Acquire) {
            return Err("cancelled".into());
        }
        if !sent && self.flag.load(Ordering::Acquire) && matches!(&outcome,Err(e) if e=="cancelled") {
            return Err("interrupted".into());
        }
        outcome
    }
}
static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<Cancellation>>>> = LazyLock::new(Default::default);
pub(crate) fn own_transition(key: &str) {
    if let Ok(mut windows) = WINDOWS.lock() {
        for window in windows.values_mut() {
            window.forget(key);
        }
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
struct Writing {
    model: String,
    effort: String,
    instructions: String,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
struct Source {
    base: String,
    user: u64,
    remote: u64,
    project: String,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
struct Plan {
    trigger: String,
    days: Vec<u8>,
    time: String,
    zone: String,
    mode: String,
    request: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    writing: Option<Writing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
}
impl Plan {
    fn valid(&self) -> bool {
        let valid_time = self.time.split_once(':').is_some_and(|(h, m)| {
            h.len() == 2
                && m.len() == 2
                && h <= "23"
                && m <= "59"
                && h.bytes().chain(m.bytes()).all(|c| c.is_ascii_digit())
        });
        self.request["kind"] == "myHygiene"
            && matches!(self.mode.as_str(), "ask" | "auto")
            && matches!(self.trigger.as_str(), "time" | "status" | "review")
            && (self.trigger == "review") == self.source.is_some()
            && !self.zone.is_empty()
            && self.zone.len() <= 100
            && valid_time
            && !self.days.is_empty()
            && self.days.len() <= 7
            && self.days.iter().all(|d| *d < 7)
            && self.writing.as_ref().is_none_or(|w| {
                !w.instructions.trim().is_empty()
                    && !w.instructions.contains('\0')
                    && w.instructions.chars().count() <= 1200
            })
    }
    fn overlaps(&self, other: &Self) -> bool {
        self.request == other.request
            && self.trigger == other.trigger
            && match self.trigger.as_str() {
                "time" => self.time == other.time && self.days.iter().any(|d| other.days.contains(d)),
                "review" => self
                    .source
                    .as_ref()
                    .zip(other.source.as_ref())
                    .is_some_and(|(a, b)| a.user == b.user && a.base == b.base && a.remote == b.remote),
                _ => true,
            }
    }
    fn suspended(&self, settings: &Value, zone: &str) -> Option<&'static str> {
        if !self.valid()
            || !settings["meproUrl"]
                .as_str()
                .is_some_and(|v| v.trim_end_matches('/') == "https://me.pro.mercadoe.rocks")
        {
            return Some("source");
        }
        if self.zone != zone {
            return Some("zone");
        }
        if self.writing.as_ref().is_some_and(|w| {
            settings["model"].as_str().unwrap_or_default() != w.model
                || settings["effort"].as_str().unwrap_or_default() != w.effort
        }) {
            return Some("model");
        }
        if let Some(s) = &self.source
            && (!settings["reviewProjects"]
                .as_array()
                .is_some_and(|a| a.iter().any(|p| p == &s.project))
                || settings["gitlabUrl"] != s.base
                || !crate::automation_store::same_owner(&s.base, s.user))
        {
            return Some("project");
        }
        None
    }
    fn check(&self, app: &tauri::AppHandle, zone: &str) -> Result<(), String> {
        let settings = app
            .store("workspace.json")
            .map_err(|_| "storage")?
            .get("settings")
            .ok_or("changed")?;
        if self.suspended(&settings, zone).is_some() {
            return Err("changed".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Job {
    id: String,
    plan: Plan,
    last: u32,
    at: u64,
    checked: u64,
    pending: Option<String>,
    state: String,
}
type Jobs = Vec<Job>;

// Do not send unverified instructions, scope or identifiers to the webview.
// Use a separate removal handle so a corrupt copy cannot erase a valid job.
fn blocked_id(job: &Job) -> String {
    format!("blocked:{}", fingerprint(&json!(job).to_string()))
}
fn listing(jobs: &[Job], token: &str, settings: &Value, zone: &str) -> Value {
    Value::Array(
        jobs.iter()
            .map(|job| {
                if !authorized(&job.plan, token, &job.id) {
                    return json!({"id":blocked_id(job),"blocked":true});
                }
                let mut row = json!(job);
                row["suspended"] = json!(job.plan.suspended(settings, zone));
                row
            })
            .collect(),
    )
}

// Bind all consented fields (including absence of writing) to this credential.
// A receipt for a read-only report cannot authorize different instructions.
fn seal(plan: &Plan, token: &str, salt: &str) -> Result<String, String> {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, token.as_bytes());
    let message = serde_json::to_vec(&("maestro-routine-v1", salt, plan)).map_err(|_| "invalid")?;
    let tag = ring::hmac::sign(&key, &message);
    let hex: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("{salt}-{hex}"))
}
fn authorized(plan: &Plan, token: &str, id: &str) -> bool {
    id.split_once('-')
        .is_some_and(|(salt, _)| seal(plan, token, salt).is_ok_and(|expected| expected == id))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    op: String,
    id: Option<String>,
    pending: Option<String>,
    plan: Option<Plan>,
    revision: Option<String>,
    zone: String,
}
struct Account {
    app: tauri::AppHandle,
    path: PathBuf,
    connection: u64,
    token: String,
    zone: String,
    started: u64,
}
fn lookup<'a>(jobs: &'a mut Jobs, id: &str) -> Result<&'a mut Job, String> {
    jobs.iter_mut().find(|j| j.id == id).ok_or("changed".into())
}
impl Account {
    fn open(app: tauri::AppHandle, zone: String) -> Result<Self, String> {
        if app.config().identifier != "com.maestro.me" {
            return Err("denied".into());
        }
        let connection = mepro::report_connection();
        let token = mepro::token_for(connection).map_err(|_| "denied")?;
        let path = app
            .path()
            .app_data_dir()
            .map_err(|_| "storage")?
            .join(format!("routines-{}.json", fingerprint(&token)));
        Ok(Self {
            app,
            path,
            connection,
            token,
            zone,
            started: now(),
        })
    }
    fn current(&self) -> Result<(), String> {
        if !mepro::token_for(self.connection).is_ok_and(|t| t == self.token) {
            return Err("denied".into());
        }
        if !now().checked_sub(self.started).is_some_and(|elapsed| elapsed < 900_000) {
            return Err("expired".into());
        }
        Ok(())
    }
    fn verify(&self, job: &Job) -> Result<(), String> {
        self.current()?;
        job.plan.check(&self.app, &self.zone)?;
        edit(&self.path, |jobs: &mut Jobs| {
            let stored = lookup(jobs, &job.id)?;
            if stored.plan != job.plan || stored.checked != job.checked {
                return Err("changed".into());
            }
            Ok(())
        })
    }
    fn manage(&self, cmd: Command) -> Result<Value, String> {
        self.current()?;
        let id = cmd.id.unwrap_or_default();
        let stop = cmd.op == "stop";
        if stop {
            if let Ok(mut windows) = WINDOWS.lock() {
                windows.remove(&id);
            }
            if let Ok(active) = ACTIVE.lock()
                && let Some(cancel) = active.get(&id)
            {
                cancel.stop();
            }
        }

        let result = edit(&self.path, |jobs: &mut Jobs| {
            match cmd.op.as_str() {
                "list" => return Ok(jobs.clone()),
                "add" => {
                    let plan = cmd.plan.ok_or("invalid")?;
                    plan.check(&self.app, &self.zone)?;
                    routine_runner::confirm_schedule(
                        cmd.revision.as_deref().ok_or("changed")?,
                        &plan.request,
                        &self.token,
                    )?;
                    if jobs.len() >= 10
                        || jobs
                            .iter()
                            .any(|j| authorized(&j.plan, &self.token, &j.id) && j.plan.overlaps(&plan))
                    {
                        return Err("duplicate".into());
                    }
                    let slot = local()?;
                    jobs.push(Job {
                        id: seal(&plan, &self.token, &new_id()?)?,
                        last: if slot.time >= plan.time {
                            slot.day
                        } else {
                            slot.day.saturating_sub(1)
                        },
                        plan,
                        at: 0,
                        checked: 0,
                        pending: None,
                        state: "ready".into(),
                    });
                }
                "stop" => {
                    jobs.retain(|j| {
                        if authorized(&j.plan, &self.token, &j.id) {
                            j.id != id
                        } else {
                            blocked_id(j) != id
                        }
                    });
                }
                "dismiss" => {
                    let job = lookup(jobs, &id)?;
                    if job.pending.is_none() || job.pending != cmd.pending {
                        return Err("changed".into());
                    }
                    job.pending = None;
                    job.state = "dismissed".into();
                    job.at = now();
                }
                _ => return Err("invalid".into()),
            }
            Ok(Vec::new())
        })?;
        let response = if cmd.op == "list" {
            let settings = self
                .app
                .store("workspace.json")
                .map_err(|_| "storage")?
                .get("settings")
                .unwrap_or(Value::Null);
            listing(&result, &self.token, &settings, &self.zone)
        } else {
            Value::Null
        };
        self.current()?;
        Ok(response)
    }
    fn start(&self, cmd: &Command) -> Result<Option<Job>, String> {
        self.current()?;
        let slot = local()?;
        edit(&self.path, |jobs: &mut Jobs| {
            let job = lookup(jobs, cmd.id.as_deref().ok_or("invalid")?)?;
            if !authorized(&job.plan, &self.token, &job.id) {
                return Err("changed".into());
            }
            job.plan.check(&self.app, &self.zone)?;
            if cmd.op == "execute" {
                if job.pending.is_none() || job.pending != cmd.pending {
                    return Err("changed".into());
                }
                job.pending = None;
            } else if job.plan.trigger == "time" {
                if !slot.due(&job.plan.days, &job.plan.time, &job.plan.zone, &self.zone, job.last) {
                    return Ok(None);
                }
                job.last = slot.day;
            } else {
                if now().saturating_sub(job.checked) < 295_000 {
                    return Ok(None);
                }
                job.checked = now();
                return Ok(Some(job.clone()));
            }
            Self::mark(job, cmd.op == "execute")?;
            Ok(Some(job.clone()))
        })
    }
    fn mark(job: &mut Job, manual: bool) -> Result<(), String> {
        job.at = now();
        if !manual && job.plan.mode == "ask" {
            job.pending = Some(new_id()?);
            job.state = "ask".into();
        } else {
            job.pending = None;
            job.state = "running".into();
        }
        Ok(())
    }
    fn read(&self, job: &Job, stop: &Arc<AtomicBool>) -> Result<Value, String> {
        self.verify(job)?;
        let rows = mepro::with_report_cancel(stop.clone(), || {
            mepro_reports::recheck(job.plan.request.clone(), &self.token, stop)
        })
        .map_err(|e| mepro_reports::report_error(e).code)?;
        self.verify(job)?;
        Ok(rows)
    }
    fn execute(
        &self,
        mut job: Job,
        manual: bool,
        requests: Option<Result<Snapshot, String>>,
        flag: Arc<AtomicBool>,
        sent: &mut bool,
    ) -> Result<Value, String> {
        let mut snapshot = None;
        if !manual && job.plan.trigger != "time" {
            if job.plan.trigger == "status" {
                WINDOWS
                    .lock()
                    .map_err(|_| "busy")?
                    .entry(job.id.clone())
                    .or_default()
                    .reading = true;
            }
            let events = match requests {
                Some(result) => result,
                None => self.read(&job, &flag).and_then(|data| {
                    let rows = statuses(&data)?;
                    snapshot = Some(data);
                    Ok(rows)
                }),
            };
            let changed = WINDOWS
                .lock()
                .map_err(|_| "busy")?
                .entry(job.id.clone())
                .or_default()
                .observe(events.as_ref().ok().cloned(), job.plan.trigger == "review");
            events?;
            if !changed {
                return Ok(Value::Null);
            }
            self.verify(&job)?;
            job = edit(&self.path, |jobs: &mut Jobs| {
                let current = lookup(jobs, &job.id)?;
                if current.checked != job.checked || current.plan != job.plan {
                    return Err("changed".into());
                }
                Self::mark(current, false)?;
                Ok(current.clone())
            })?;
        }
        if job.pending.is_some() {
            return Ok(Value::Null);
        }
        let data = match snapshot {
            Some(data) => data,
            None => self.read(&job, &flag)?,
        };
        let facts = if data["total"] == 0 && data["rows"] == json!([]) {
            json!({"Itens de trabalho":0})
        } else {
            routine_runner::aggregate(&job.plan.request, &data).ok_or("incomplete")?
        };
        let mut result = json!({"facts":facts});
        if let Some(w) = &job.plan.writing
            && data["total"] != 0
        {
            let run_id = new_id()?;
            let reservation =
                review_runner::Reservation::claim_with_flag(&run_id, (!manual).then(|| job.id.clone()), flag.clone())?;
            let stop = &reservation.0;
            let day = local()?.day;
            let value = review_runner::write_brief(
                w.model.clone(),
                w.effort.clone(),
                stop,
                || {
                    let fresh = self.read(&job, stop)?;
                    confirm_input(&data, &fresh)?;
                    Ok(json!({"sources":facts,"writingPreferences":w.instructions})
                        .to_string()
                        .into_bytes())
                },
                || {
                    self.verify(&job)?;
                    if flag.load(Ordering::Relaxed) {
                        return Err("cancelled".into());
                    }
                    if !manual {
                        crate::automation_pause::check(&self.app).map_err(|_| "interrupted")?;
                        reservation.send_routine(|| {
                            self.verify(&job)?;
                            charge_routine(
                                self.path.parent().ok_or("storage")?,
                                &format!("{}:{}", job.id, job.at),
                                day,
                            )
                        })?;
                    }
                    // Past the send boundary, the provider may have charged.
                    *sent = true;
                    Ok(())
                },
            )?;
            drop(reservation);
            let brief = routine_runner::validate(&value, &facts)?;
            let remaining = (self.started + 900_000).saturating_sub(now());
            let fresh = crate::mepro_budget::with_delivery_wait(Duration::from_millis(remaining.min(60_000)), || {
                self.read(&job, &flag)
            })?;
            if !routine_runner::same_delivery(&data, &fresh, &self.token, self.connection)
                || routine_runner::aggregate(&job.plan.request, &fresh).as_ref() != Some(&facts)
            {
                return Err("changed".into());
            }
            result["brief"] = json!(brief);
        }
        self.verify(&job)?;
        Ok(result)
    }
    fn finish(&self, job: &Job, outcome: Result<Value, String>, sent: bool) -> Result<Value, String> {
        edit(&self.path, |jobs: &mut Jobs| {
            let outcome = delivery(self.current(), outcome)?;
            let current = lookup(jobs, &job.id)?;
            if current.checked != job.checked || current.plan != job.plan {
                return Err("changed".into());
            }
            current.finish(outcome, sent)
        })
    }
}

fn confirm_input(data: &Value, fresh: &Value) -> Result<(), String> {
    if fresh["rows"] != data["rows"] || fresh["total"] != data["total"] {
        return Err("interrupted".into());
    }
    Ok(())
}
type Delivery = Result<Value, String>;
fn delivery(current: Result<(), String>, outcome: Delivery) -> Result<Delivery, String> {
    match current {
        Ok(()) => Ok(outcome),
        Err(e) if e == "expired" => Ok(Err(e)),
        Err(e) => Err(e),
    }
}
impl Job {
    fn finish(&mut self, outcome: Delivery, sent: bool) -> Delivery {
        let result = match outcome {
            Ok(value) if value.is_null() => return Ok(Value::Null),
            Ok(value) => {
                self.state = if value["brief"]["omitted"].as_u64().unwrap_or_default() > 0 {
                    "partial"
                } else {
                    "done"
                }
                .into();
                value
            }
            Err(e) => {
                let transient = matches!(
                    e.as_str(),
                    "busy" | "limit" | "limited" | "timeout" | "interrupted" | "incomplete"
                );
                // A poll without an occurrence must not replace the last delivery or pending consent.
                if self.state != "running" && transient {
                    return Ok(Value::Null);
                }
                if self.state == "running" {
                    self.pending = if !sent && transient { Some(new_id()?) } else { None };
                } else if matches!(e.as_str(), "denied" | "changed" | "cancelled") {
                    self.pending = None;
                }
                self.state = match e.as_str() {
                    "busy" | "limit" | "denied" | "changed" | "incomplete" | "limited" | "expired" | "interrupted"
                    | "timeout" => e,
                    _ => "failed".into(),
                };
                Value::Null
            }
        };
        self.at = now();
        Ok(result)
    }
}
fn statuses(data: &Value) -> Result<Snapshot, String> {
    let rows = data["rows"].as_array().ok_or("incomplete")?;
    if data["total"] != rows.len() {
        return Err("incomplete".into());
    }
    let mut result = Snapshot::new();
    for row in rows {
        let key = row["key"].as_str().ok_or("incomplete")?;
        let status = row["status"].as_str().ok_or("incomplete")?;
        if status.is_empty() || result.insert(key.into(), status.into()).is_some() {
            return Err("incomplete".into());
        }
    }
    Ok(result)
}
async fn reviews(app: tauri::AppHandle, s: &Source) -> Result<Snapshot, String> {
    let batches = crate::incoming::list_incoming_reviews(app, vec![s.project.clone()], s.base.clone())
        .await
        .map_err(|_| "denied")?;
    let [batch] = &batches[..] else {
        return Err("incomplete".into());
    };
    if batch.state != "complete"
        || batch.history_unavailable
        || batch.history_warning.is_some()
        || !batch.scope.as_ref().is_some_and(|scope| {
            scope.project_id == s.remote && scope.user_id == s.user && scope.instance == s.base.trim_end_matches('/')
        })
    {
        return Err("incomplete".into());
    }
    // Remember ineligible requests too. Resolving an uncertain approval later
    // is not a new request and must not consume a model call.
    Ok(batch
        .rows
        .iter()
        .map(|mr| {
            let pending = mr.revision.is_some() && crate::review_scheduler::eligible(mr);
            (mr.id.clone(), if pending { "pending" } else { "manual" }.to_owned())
        })
        .chain(batch.drafts.iter().map(|id| (id.clone(), "manual".into())))
        .collect())
}
struct Running(String);
impl Drop for Running {
    fn drop(&mut self) {
        if let Ok(mut map) = ACTIVE.lock() {
            map.remove(&self.0);
        }
    }
}
#[tauri::command]
pub async fn routine_agenda(app: tauri::AppHandle, cmd: Command) -> Result<Value, String> {
    if cmd.op == "tick" && crate::automation_pause::check(&app).is_err() {
        // Ao retomar, o que mudou durante a pausa vira a nova referência e não uma novidade.
        if let Some(id) = &cmd.id
            && let Ok(mut windows) = WINDOWS.lock()
        {
            windows.remove(id);
        }
        return Ok(Value::Null);
    }
    let zone = cmd.zone.clone();
    let account = tauri::async_runtime::spawn_blocking(move || Account::open(app, zone))
        .await
        .map_err(|_| "storage")??;
    if !matches!(cmd.op.as_str(), "tick" | "execute") {
        return tauri::async_runtime::spawn_blocking(move || account.manage(cmd))
            .await
            .map_err(|_| "storage")?;
    }
    let manual = cmd.op == "execute";
    let id = cmd.id.clone().ok_or("invalid")?;
    let cancel = Arc::new(Cancellation::default());
    {
        let mut active = ACTIVE.lock().map_err(|_| "busy")?;
        if active.contains_key(&id) {
            return Err("busy".into());
        }
        active.insert(id.clone(), cancel.clone());
    }
    let lease_path = account.path.with_extension(format!("{}.running", fingerprint(&id)));
    let guard = Running(id);
    let lease = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lease_path)
        .map_err(|_| "storage")?;
    lease.try_lock().map_err(|_| "busy")?;
    let (account, job) = tauri::async_runtime::spawn_blocking(move || account.start(&cmd).map(|j| (account, j)))
        .await
        .map_err(|_| "storage")??;
    let Some(job) = job else { return Ok(Value::Null) };
    let requests = if !manual && let Some(s) = &job.plan.source {
        Some(reviews(account.app.clone(), s).await)
    } else {
        None
    };
    mepro::run(!manual, move || {
        let _guard = (guard, lease);
        let mut sent = false;
        let outcome = account.execute(job.clone(), manual, requests, cancel.flag.clone(), &mut sent);
        let outcome = cancel.result(outcome, sent);
        if matches!(
            outcome.as_ref().err().map(String::as_str),
            Some("denied" | "changed" | "expired" | "cancelled")
        ) && let Ok(mut windows) = WINDOWS.lock()
        {
            windows.remove(&job.id);
        }
        account.finish(&job, outcome, sent)
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Local {
        Local {
            day: 20261221,
            weekday: 1,
            time: "09:00".into(),
        }
    }
    #[test]
    fn invalid_entry_is_isolated_and_model_change_is_per_plan() {
        let settings = json!({"meproUrl":"https://me.pro.mercadoe.rocks","model":"new"});
        let job = test_job();
        let mut invalid = test_job();
        invalid.plan.request["secret"] = json!("untrusted");
        let mut writing = test_job();
        writing.plan.writing = Some(Writing {
            model: "old".into(),
            effort: "".into(),
            instructions: "text".into(),
        });
        writing.id = seal(&writing.plan, "token", "second").unwrap();
        let list = listing(&[job, invalid, writing], "token", &settings, "UTC");
        assert_eq!(list[0]["suspended"], Value::Null);
        assert_eq!(list[1]["blocked"], true);
        assert!(!list.to_string().contains("untrusted"));
        assert_eq!(list[2]["suspended"], "model");
    }
    #[test]
    fn different_review_sources_can_share_the_report() {
        let mut first = test_job().plan;
        first.trigger = "review".into();
        first.source = Some(Source {
            base: "https://git.test".into(),
            user: 7,
            project: "a".into(),
            remote: 17,
        });
        let mut second = first.clone();
        assert!(first.overlaps(&second));
        second.source.as_mut().unwrap().remote = 18;
        assert!(!first.overlaps(&second));
    }
    #[test]
    fn edited_card_before_send_allows_only_a_manual_retry() {
        let old = json!({"total":1,"rows":[{"key":"X-1","version":1}]});
        let new = json!({"total":1,"rows":[{"key":"X-1","version":2}]});
        let mut job = test_job();
        job.state = "running".into();
        assert!(confirm_input(&old, &old).is_ok());
        let err = confirm_input(&old, &new).unwrap_err();
        job.finish(Err(err), false).unwrap();
        assert!(job.pending.is_some());
        assert_eq!(job.state, "interrupted");
        job.finish(Err("changed".into()), false).unwrap();
        assert!(job.pending.is_none());
    }

    #[test]
    fn monitor_deferral_preserves_completed_and_pending_occurrences() {
        for state in ["done", "partial", "ask", "ready"] {
            let mut job = test_job();
            job.plan.trigger = "status".into();
            job.state = state.into();
            job.at = 1234;
            let pending = (state == "ask").then(|| "proposal".to_string());
            job.pending = pending.clone();
            for error in ["limited", "timeout", "incomplete", "busy"] {
                job.finish(Err(error.into()), false).unwrap();
                job.finish(Ok(Value::Null), false).unwrap();
                assert_eq!(job.state, state);
                assert_eq!(job.pending, pending);
                assert_eq!(job.at, 1234);
            }
            job.finish(Err("denied".into()), false).unwrap();
            assert_eq!(job.state, "denied");
            assert!(job.pending.is_none());
        }
    }

    #[test]
    fn own_transition_observed_before_server_reply_is_not_an_event() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let id = "transition-in-flight";
        let rows = |status: &str| Some(BTreeMap::from([("TEST-999".into(), status.to_string())]));
        let mut w = Window::default();
        assert!(!w.observe(rows("DEV"), false));
        w.reading = true;
        WINDOWS.lock().unwrap().insert(id.into(), w);
        let task = std::thread::spawn(move || mepro::transition(&base, "tok", "TEST-999", "QA"));
        let req = server.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        let changed = WINDOWS.lock().unwrap().get_mut(id).unwrap().observe(rows("QA"), false);
        req.respond(tiny_http::Response::from_string(r#"{"key":"TEST-999","status":"QA"}"#))
            .unwrap();
        task.join().unwrap().unwrap();
        WINDOWS.lock().unwrap().remove(id);
        assert!(!changed);
    }

    #[test]
    fn retry_requires_an_actual_occurrence_and_no_send() {
        for mode in ["ask", "auto"] {
            let mut job = test_job();
            job.plan.mode = mode.into();
            for error in ["busy", "limit", "limited", "timeout", "interrupted", "incomplete"] {
                for sent in [false, true] {
                    job.pending = None;
                    job.state = "running".into();
                    job.finish(Err(error.into()), sent).unwrap();
                    assert_eq!(job.pending.is_some(), !sent);
                    assert_eq!(job.state, error);
                }
            }
            for error in ["changed", "denied", "cancelled"] {
                job.state = "running".into();
                job.finish(Err(error.into()), false).unwrap();
                assert!(job.pending.is_none());
            }
            job.state = "ready".into();
            job.finish(Err("limited".into()), false).unwrap();
            assert!(job.pending.is_none());
        }
    }
    fn test_job() -> Job {
        let plan: Plan = serde_json::from_value(
            json!({"mode":"ask","trigger":"time","days":[1],"time":"09:00","zone":"UTC",
            "request":{"kind":"myHygiene","projectCodes":["ALFA"],"types":{"mode":"exclude","values":[]}}}),
        )
        .unwrap();
        Job {
            id: seal(&plan, "token", "salt").unwrap(),
            plan,
            last: 0,
            at: 0,
            checked: 0,
            pending: None,
            state: "ready".into(),
        }
    }
    #[test]
    fn expired_delivery_discards_text_and_records_expiry() {
        let mut job = test_job();
        job.state = "running".into();
        let outcome = delivery(Err("expired".into()), Ok(json!({"private":true}))).unwrap();
        assert_eq!(job.finish(outcome, true).unwrap(), Value::Null);
        assert_eq!(job.state, "expired");
        assert!(job.pending.is_none());
        assert!(delivery(Err("denied".into()), Ok(Value::Null)).is_err());
    }
    #[test]
    fn own_change_during_read_cannot_be_reintroduced_by_old_snapshot() {
        let mut window = Window::default();
        let rows = |v: &str| Some(BTreeMap::from([("PI-1".into(), v.to_owned())]));
        assert!(!window.observe(rows("DEV"), false));
        window.reading = true;
        window.forget("PI-1");
        assert!(!window.observe(rows("DEV"), false));
        assert!(!window.observe(rows("QA"), false));
        assert!(window.observe(rows("DEPLOY"), false));
        assert!(!window.observe(Some(Snapshot::new()), false));
    }
    #[test]
    fn tolerates_short_contention_without_losing_writes() {
        let dir = std::env::temp_dir().join(new_id().unwrap());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("test.json");
        let (tx, rx) = std::sync::mpsc::channel();
        let second = std::thread::scope(|scope| {
            scope.spawn(|| {
                edit(&path, |days: &mut BTreeMap<String, u32>| {
                    tx.send(()).unwrap();
                    std::thread::sleep(std::time::Duration::from_millis(70));
                    days.insert("first".into(), 1);
                    Ok(())
                })
                .unwrap()
            });
            rx.recv().unwrap();
            claim_day(&path, "second", 1)
        });
        let rows: BTreeMap<String, u32> = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        fs::remove_file(&path).unwrap();
        fs::remove_file(path.with_extension("lock")).unwrap();
        fs::remove_dir(dir).unwrap();
        assert_eq!(second, Ok(true));
        assert_eq!(rows.len(), 2);
    }
    #[test]
    fn cancellation_during_preparation_is_retryable_only_for_preemption() {
        let run = Cancellation::default();
        run.flag.store(true, Ordering::Relaxed);
        assert_eq!(run.result(Err("cancelled".into()), false).unwrap_err(), "interrupted");
        assert_eq!(run.result(Err("cancelled".into()), true).unwrap_err(), "cancelled");
        assert_eq!(run.result(Err("denied".into()), false).unwrap_err(), "denied");
        run.stop();
        assert_eq!(run.result(Err("interrupted".into()), false).unwrap_err(), "cancelled");
        assert!(run.result(Ok(json!({"private":true})), true).is_err());
    }
    #[test]
    fn deferred_read_is_not_a_broken_page() {
        assert_eq!(
            mepro_reports::report_error(crate::mepro_budget::DEFERRED.into()).code,
            "limited"
        );
    }
    #[test]
    fn delayed_tick_within_two_minutes() {
        let slot = sample();
        assert!(slot.due(&[1], "08:59", "Zone", "Zone", 0));
        assert!(slot.due(&[1], "08:58", "Zone", "Zone", 0));
        assert!(!slot.due(&[1], "08:50", "Zone", "Zone", 0));
        assert!(!slot.due(&[1], "09:01", "Zone", "Zone", 0));
    }
    #[test]
    fn workday_time_zone_and_dst_repeated_hour() {
        let slot = sample();
        assert!(slot.due(&[1, 2], "09:00", "Zone", "Zone", 0));
        assert!(!slot.due(&[1], "09:00", "New", "Zone", 0));
        assert!(!slot.due(&[1], "09:00", "Zone", "Zone", slot.day));
        assert!(!slot.due(&[1], "08:57", "Zone", "Zone", 0));
        assert!(!slot.due(&[0], "09:00", "Zone", "Zone", 0));
    }
    #[test]
    fn burst_one_report_and_page_two_missing() {
        let snapshot = |v: &str| (0..7).map(|i| (i.to_string(), v.to_owned())).collect();
        let mut window = Window::default();
        assert!(!window.observe(Some(snapshot("a")), false));
        assert!(!window.observe(Some(snapshot("a")), false));
        assert!(window.observe(Some(snapshot("b")), false));
        assert!(!window.observe(None, false));
        assert!(window.observe(Some(snapshot("a")), false));
        assert!(!window.observe(Some(snapshot("b")), true));
        let mut more: BTreeMap<String, String> = snapshot("b");
        more.insert("8".into(), "pending".into());
        assert!(window.observe(Some(more), true));
    }
    #[test]
    fn no_self_loop_and_version_only_edits() {
        let page = |status: &str, v: u64| json!({"total":1,"rows":[{"key":"PI-10","status":status,"version":v}]});
        let mut window = Window::default();
        assert!(!window.observe(Some(statuses(&page("DEV", 1)).unwrap()), false));
        assert!(!window.observe(Some(statuses(&page("DEV", 2)).unwrap()), false));
        window.last.as_mut().unwrap().remove("PI-10");
        assert!(!window.observe(Some(statuses(&page("QA", 3)).unwrap()), false));
        assert!(statuses(&json!({"total":3,"rows":[]})).is_err());
    }
    #[test]
    fn fixed_plan_requires_separate_consent_for_changes_and_excludes_teams() {
        let mut plan: Plan = serde_json::from_value(
            json!({"mode":"auto","trigger":"time","days":[1],"time":"09:00","zone":"UTC",
            "request":{"kind":"myHygiene","projectCodes":["ALFA"],"types":{"mode":"exclude","values":[]}}}),
        )
        .unwrap();
        assert!(plan.valid());
        let id = seal(&plan, "token", "salt").unwrap();
        assert!(authorized(&plan, "token", &id));
        assert!(!authorized(&plan, "other", &id));
        plan.writing = Some(Writing {
            instructions: "Text".into(),
            model: "model".into(),
            effort: "high".into(),
        });
        assert!(!authorized(&plan, "token", &id));
        plan.request["kind"] = json!("sprint");
        assert!(!plan.valid());
    }
    #[test]
    fn approved_or_uncertain_request_is_not_a_new_event() {
        let mut window = Window::default();
        assert!(!window.observe(Some(Snapshot::new()), true));
        assert!(!window.observe(Some(BTreeMap::from([("id".into(), "manual".into())])), true));
        assert!(!window.observe(Some(BTreeMap::from([("id".into(), "pending".to_owned())])), true));
    }
    #[test]
    fn new_events_while_running_are_coalesced() {
        let mut w = Window::default();
        let snapshot = |n| Some((0..n).map(|i| (i.to_string(), "pending".to_owned())).collect());
        assert!(!w.observe(snapshot(1), true));
        assert!(w.observe(snapshot(8), true));
        assert!(w.observe(snapshot(10), true));
        assert!(!w.observe(snapshot(10), true));
        w.at = 0;
        assert!(!w.observe(snapshot(12), true));
    }
    #[test]
    fn two_windows_cannot_claim_the_same_occurrence() {
        let dir = std::env::temp_dir().join(new_id().unwrap());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("test.json");
        assert!(claim_day(&path, "rule", 20261221).unwrap());
        assert!(!claim_day(&path, "rule", 20261221).unwrap());
        assert!(!claim_day(&path, "rule", 20261220).unwrap());
        fs::write(&path, "broken").unwrap();
        assert!(claim_day(&path, "rule", 20261222).is_err());
        fs::remove_file(&path).unwrap();
        fs::remove_file(path.with_extension("lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
