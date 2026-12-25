//! Shared control of consultations between agents. It decides, reserves and counts. It never runs
//! a model, opens a process or writes to a terminal: that belongs to the executor (P3b).
use crate::mcp_identity::{Agent, Origin};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const FILE: &str = "agent-requests.json";
const LOCK: &str = "agent-requests.lock";
const PERSONAL: &str = "com.claudeworkspace.app";
/// How long a click stays valid until the reservation.
const CLICK: Duration = Duration::from_secs(5 * 60);
const RUN_SECONDS: u64 = 10 * 60;
const ROUNDS: u8 = 2;
/// Counts reservations, including failed and uncertain ones.
const DAILY: usize = 10;
const TOGETHER: usize = 2;
const KEEP_SECONDS: u64 = 30 * 86_400;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Only the personal edition consults.
    Edition,
    /// No reliable local date on this system.
    Unsupported,
    Invalid,
    Unknown,
    /// The origin or target tab was closed or reopened.
    Revoked,
    Window,
    /// The authorized terms were seen to change. Final, even if the change is undone.
    Changed,
    /// The current terms could not be read now.
    Unconfirmed,
    Used,
    Cancelled,
    Expired,
    NotSent,
    NotReady,
    Rounds,
    /// Applies only to what acts without a click.
    Paused,
    /// The answer was authorized for the person only.
    Private,
    TabBusy,
    /// Another run in the same task, or one that left without proving its end.
    TaskBusy,
    /// The app limit of simultaneous runs.
    Full,
    /// Another Maestro process holds the lock.
    InUse,
    /// The daily limit.
    Limit,
    Storage,
}

/// Everything the person saw and authorized, besides origin and target. Never edited.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    /// Working folder inside the project. Several tabs may share the same task.
    pub task: String,
    pub project: String,
    pub root: String,
    pub question: String,
    pub goal: String,
    /// Roles of who asks and who answers. They grant no access.
    pub roles: [String; 2],
    pub model: String,
    pub effort: String,
    pub material: String,
    pub version: String,
    pub access: Vec<String>,
    pub deliver: Deliver,
    pub seconds: u64,
    pub rounds: u8,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deliver {
    Person,
    Origin,
}
#[derive(Clone)]
pub enum Target {
    Isolated(Agent),
    Tab(Box<Origin>),
}
impl Target {
    fn agent(&self) -> Agent {
        match self {
            Self::Isolated(agent) => *agent,
            Self::Tab(tab) => tab.scope.agent,
        }
    }
    fn active(&self) -> bool {
        match self {
            Self::Isolated(_) => true,
            Self::Tab(tab) => tab.active(),
        }
    }
    /// A tab never answers itself, and neither does another edition.
    fn valid(&self, origin: &Origin) -> bool {
        self.agent() != origin.scope.agent
            && match self {
                Self::Isolated(_) => true,
                Self::Tab(tab) => tab.scope.edition == PERSONAL && tab.scope.tab != origin.scope.tab,
            }
    }
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Isolated(a), Self::Isolated(b)) => a == b,
            (Self::Tab(a), Self::Tab(b)) => a.instance == b.instance,
            _ => false,
        }
    }
}
impl Terms {
    fn valid(&self) -> bool {
        (1..=ROUNDS).contains(&self.rounds)
            && (1..=RUN_SECONDS).contains(&self.seconds)
            && [&self.task, &self.project, &self.root, &self.question]
                .iter()
                .all(|v| !v.trim().is_empty())
    }
    /// Whether what was authorized may still be shown. Only the context and the access decide it:
    /// any other difference makes the answer outdated, not private.
    fn visible(&self, current: &Self) -> bool {
        // Exhaustive on purpose: a new field has to choose a side.
        let Self {
            task,
            project,
            root,
            access,
            question: _,
            goal: _,
            roles: _,
            model: _,
            effort: _,
            material: _,
            version: _,
            deliver: _,
            seconds: _,
            rounds: _,
        } = self;
        *task == current.task && *project == current.project && *root == current.root && *access == current.access
    }
}

pub trait Clock: Send + Sync {
    /// Wall clock, only for the record, the retention and the daily limit.
    fn now(&self) -> u64;
    /// Monotonic time, for the deadlines. Changing the date does not move it.
    fn elapsed(&self) -> Duration;
    /// Local day as YYYYMMDD. Refuses where the system cannot tell it.
    fn today(&self) -> Result<u32, String>;
}
pub struct SystemClock;
static START: LazyLock<Instant> = LazyLock::new(Instant::now);
impl Clock for SystemClock {
    fn now(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |t| t.as_secs())
    }
    /// On Windows it also counts sleep. Elsewhere it may not, but there `today` refuses every request.
    fn elapsed(&self) -> Duration {
        START.elapsed()
    }
    fn today(&self) -> Result<u32, String> {
        crate::review_scheduler::today()
    }
}
pub trait Host: Send + Sync {
    fn paused(&self) -> bool;
    /// The same terms read again from the current app state. A lost access must come back as different
    /// terms. `None` only means that they cannot be read now, which is temporary.
    fn current(&self, terms: &Terms) -> Option<Terms>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Done(String),
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Running,
    Done,
    Failed,
    Cancelled,
    Interrupted,
    Uncertain,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    id: String,
    tab: String,
    round: u8,
    day: u32,
    at: u64,
    pub state: Status,
    /// The end of the whole process tree was proven. The lock alone does not prove it.
    pub ended: bool,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Book {
    version: u32,
    rows: Vec<Row>,
}

impl Row {
    /// Limits of format 1, not the constants above: a future limit must not invalidate old rows.
    fn valid(&self) -> bool {
        let (month, date) = (self.day / 100 % 100, self.day % 100);
        matches!(self.round, 1 | 2)
            && !(self.ended && self.state == Status::Running)
            && !self.id.is_empty()
            && !self.tab.is_empty()
            && (1..=12).contains(&month)
            && (1..=31).contains(&date)
    }
}
impl Book {
    /// It does not relate the rounds of a request: the end of the first one may have failed to be
    /// written, or the retention may have removed it.
    fn valid(&self) -> bool {
        let mut keys = HashSet::new();
        self.version == 1 && self.rows.iter().all(|r| r.valid() && keys.insert((&r.id, r.round)))
    }
    fn read(dir: &Path) -> Result<Option<Self>, Refused> {
        let raw = match fs::read(dir.join(FILE)) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            raw => raw.map_err(|_| Refused::Storage)?,
        };
        let book: Self = serde_json::from_slice(&raw).map_err(|_| Refused::Storage)?;
        if book.valid() {
            Ok(Some(book))
        } else {
            Err(Refused::Storage)
        }
    }
}

/// Unlocks explicitly. On Unix, closing alone is not enough while a process being started
/// by another part of the app still holds a copy of the descriptor.
struct Lock(fs::File);
impl Drop for Lock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}
/// The record opened by this process. The lock lasts while any slot is held and covers all of its
/// runs. Getting it proves that the previous Maestro left, not that its children did.
struct Ledger {
    lock: Lock,
    dir: PathBuf,
    book: Book,
    /// What this process last read or wrote. `None` before the first write.
    saved: Option<Book>,
}
fn lock_file(path: &Path) -> std::io::Result<fs::File> {
    let file = crate::review_store::private_file(path, false)?;
    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::OpenOptionsExt;
        drop(file);
        // FILE_SHARE_READ | FILE_SHARE_WRITE. Without it, another process could delete the lock
        // during a run and create a second one.
        fs::OpenOptions::new().read(true).write(true).share_mode(3).open(path)?
    };
    Ok(file)
}
impl Ledger {
    fn open(dir: &Path) -> Result<Self, Refused> {
        fs::create_dir_all(dir).map_err(|_| Refused::Storage)?;
        let lock = lock_file(&dir.join(LOCK)).map_err(|_| Refused::Storage)?;
        lock.try_lock().map_err(|e| match e {
            fs::TryLockError::WouldBlock => Refused::InUse,
            fs::TryLockError::Error(_) => Refused::Storage,
        })?;
        let lock = Lock(lock);
        let saved = Book::read(dir)?;
        let book = match &saved {
            Some(book) => book.clone(),
            // The lock is only marked after the first write: without the mark, this is the first use.
            None if lock.0.metadata().is_ok_and(|m| m.len() == 0) => Book {
                version: 1,
                rows: vec![],
            },
            None => return Err(Refused::Storage),
        };
        let mut ledger = Self {
            lock,
            dir: dir.into(),
            book,
            saved,
        };
        let mut lost = false;
        for row in ledger.book.rows.iter_mut().filter(|r| r.state == Status::Running) {
            row.state = Status::Interrupted;
            lost = true;
        }
        if lost {
            ledger.save()?;
        }
        Ok(ledger)
    }
    /// A reservation only counts after the record and the mark that reveals its disappearance.
    /// A file that others removed or changed meanwhile is never written over, and nothing is written
    /// that could not be read back.
    fn save(&mut self) -> Result<(), Refused> {
        if !self.book.valid() || Book::read(&self.dir)? != self.saved {
            return Err(Refused::Storage);
        }
        crate::automation_store::write(&self.dir.join(FILE), &self.book).map_err(|_| Refused::Storage)?;
        self.saved = Some(self.book.clone());
        if self.lock.0.metadata().is_ok_and(|m| m.len() > 0) {
            return Ok(());
        }
        self.lock
            .0
            .set_len(1)
            .and_then(|()| self.lock.0.sync_all())
            .map_err(|_| Refused::Storage)
    }
    fn reserve(&mut self, row: Row) -> Result<(), Refused> {
        let (now, day) = (row.at, row.day);
        // A row more than a day ahead came from a wrong clock. It counts as today and is rewritten, so
        // it does not block until that date. A smaller step back keeps the day it was spent on.
        let mut moved = false;
        for row in self.book.rows.iter_mut().filter(|r| r.at > now + 86_400) {
            row.day = row.day.min(day);
            row.at = row.at.min(now);
            moved = true;
        }
        if self.book.rows.iter().filter(|r| r.day >= day).count() >= DAILY {
            if moved {
                self.save()?;
            }
            return Err(Refused::Limit);
        }
        let before = self.book.rows.clone();
        self.book
            .rows
            .retain(|r| r.state == Status::Running || now.saturating_sub(r.at) <= KEEP_SECONDS);
        self.book.rows.push(row);
        self.save().inspect_err(|_| self.book.rows = before)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Proposed,
    Approved,
    Running,
    /// Refused or cancelled before the reservation. It never reached the disk and does not count.
    Discarded,
    Closed(Status),
}
struct Job {
    origin: Origin,
    target: Target,
    terms: Terms,
    round: u8,
    stage: Stage,
    /// Order of the proposals.
    order: u64,
    /// The click while approved, the reservation while running.
    since: Duration,
    sent: bool,
    /// First reason to stop. It is never undone.
    stopped: Option<Refused>,
    /// The terms were seen to change. The authorization is over, but not what was already sent.
    changed: bool,
    /// Reservation without a proven end.
    held: bool,
    answer: Option<(u8, String)>,
}
impl Job {
    fn open(&self, now: Duration) -> bool {
        self.held
            || match self.stage {
                Stage::Proposed => self.linked(),
                Stage::Approved => self.linked() && now.saturating_sub(self.since) < CLICK,
                _ => false,
            }
    }
    fn linked(&self) -> bool {
        self.origin.active() && self.target.active()
    }
    /// The first round comes from a click. The next one acts alone and respects the pause.
    fn held_by_pause(&self, host: &dyn Host) -> bool {
        self.round > 1 && host.paused()
    }
    /// Checks a running reservation. The origin is left out: it may have been reloaded.
    fn stop(&mut self, inner: &Inner) -> Result<(), Refused> {
        // After the result, waiting for the processes to end does not invalidate it.
        if self.stopped.is_none() && self.stage == Stage::Running {
            self.stopped =
                if inner.clock.elapsed().saturating_sub(self.since) >= Duration::from_secs(self.terms.seconds) {
                    Some(Refused::Expired)
                } else if !self.target.active() {
                    Some(Refused::Revoked)
                } else {
                    self.held_by_pause(&*inner.host).then_some(Refused::Paused)
                };
        }
        self.stopped.map_or(Ok(()), Err)
    }
    /// Remembers a change of the authorized terms. A request that has not started ends with it.
    fn observe(&mut self, current: Option<&Terms>) {
        if current.is_some_and(|now| *now != self.terms) {
            self.changed = true;
            if matches!(self.stage, Stage::Proposed | Stage::Approved) {
                self.stage = Stage::Discarded;
            }
        }
    }
    /// First final reason not to use the authorization any more.
    fn over(&self) -> Option<Refused> {
        self.stopped.or(self.changed.then_some(Refused::Changed))
    }
    fn owned_by(&self, origin: &Origin) -> Result<(), Refused> {
        let same = self.origin.instance == origin.instance && self.origin.active();
        if same { Ok(()) } else { Err(Refused::Revoked) }
    }
}

#[derive(Clone)]
pub struct Control(Arc<Inner>);
struct Inner {
    dir: PathBuf,
    clock: Box<dyn Clock>,
    host: Box<dyn Host>,
    state: Mutex<State>,
}
struct State {
    jobs: HashMap<String, Job>,
    order: u64,
    ledger: Option<Ledger>,
}
impl State {
    fn job(&mut self, id: &str) -> Result<&mut Job, Refused> {
        self.jobs.get_mut(id).ok_or(Refused::Unknown)
    }
    /// The open request of a tab. There is at most one.
    fn open(&self, tab: &str, now: Duration) -> Option<(&String, &Job)> {
        self.jobs.iter().find(|(_, j)| j.origin.scope.tab == tab && j.open(now))
    }
    fn record(&mut self, id: &str, round: u8, edit: impl FnOnce(&mut Row)) {
        let Some(ledger) = &mut self.ledger else { return };
        if let Some(row) = ledger.book.rows.iter_mut().find(|r| r.id == id && r.round == round) {
            edit(row);
        }
        // On failure the row on disk stays "running", already counted, and the result stays in memory.
        let _ = ledger.save();
    }
    fn reserve(&mut self, dir: &Path, row: Row) -> Result<(), Refused> {
        let ledger = match &mut self.ledger {
            Some(ledger) => ledger,
            none => none.insert(Ledger::open(dir)?),
        };
        ledger.reserve(row)
    }
    fn release(&mut self) {
        if !self.jobs.values().any(|j| j.held) {
            self.ledger = None;
        }
    }
}
pub struct Permit {
    control: Control,
    id: String,
    round: u8,
}
/// Dropping it without `ended` keeps the slot held: nobody proved that the processes are gone.
pub struct Running {
    control: Control,
    id: String,
    round: u8,
    proven: bool,
}

pub struct Viewer {
    pub edition: String,
    pub window: String,
    pub tab: String,
    pub task: String,
    pub project: String,
    pub root: String,
}
pub struct View {
    pub id: String,
    pub stage: Stage,
    /// Reservation without a proven end.
    pub held: bool,
    /// Only while the context and the access are confirmed to be the authorized ones.
    pub content: Option<Content>,
}
#[derive(Debug, PartialEq, Eq)]
pub struct Content {
    pub terms: Terms,
    /// The authorized terms are still the current ones and were never seen to change.
    pub current: bool,
    /// Round and text.
    pub answer: Option<(u8, String)>,
}
impl Control {
    pub fn new(dir: &Path, clock: Box<dyn Clock>, host: Box<dyn Host>) -> Self {
        let state = Mutex::new(State {
            jobs: HashMap::new(),
            order: 0,
            ledger: None,
        });
        Self(Arc::new(Inner {
            dir: dir.into(),
            clock,
            host,
            state,
        }))
    }
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
    /// Reads the terms again and enters the state right after. The mutex is free during the reading,
    /// which may use the disk, so that it never delays a cancellation. If the mutex was busy, the
    /// terms may have changed during the wait, so they are read once more.
    fn enter(&self, id: &str) -> Result<(MutexGuard<'_, State>, Option<Terms>), Refused> {
        let terms = self.state().job(id)?.terms.clone();
        loop {
            let current = self.0.host.current(&terms);
            let mut state = match self.0.state.try_lock() {
                Ok(state) => state,
                Err(TryLockError::Poisoned(e)) => e.into_inner(),
                Err(TryLockError::WouldBlock) => {
                    drop(self.state());
                    continue;
                }
            };
            state.job(id)?.observe(current.as_ref());
            return Ok((state, current));
        }
    }
    pub fn propose(&self, origin: &Origin, target: Target, terms: Terms) -> Result<String, Refused> {
        if origin.scope.edition != PERSONAL {
            return Err(Refused::Edition);
        }
        if !terms.valid() || !target.valid(origin) {
            return Err(Refused::Invalid);
        }
        self.0.clock.today().map_err(|_| Refused::Unsupported)?;
        match self.0.host.current(&terms) {
            Some(current) if current == terms => (),
            Some(_) => return Err(Refused::Changed),
            None => return Err(Refused::Unconfirmed),
        }
        if !origin.active() || !target.active() {
            return Err(Refused::Revoked);
        }
        let mut state = self.state();
        let tab = &origin.scope.tab;
        let waiting = state.open(tab, self.0.clock.elapsed()).filter(|(_, j)| !j.held);
        if let Some(id) = waiting.map(|(id, _)| id.clone()) {
            // An outdated request can no longer be used, so it must not hold the tab.
            drop(state);
            state = self.enter(&id).map_or_else(|_| self.state(), |(state, _)| state);
        }
        let now = self.0.clock.elapsed();
        if let Some((id, job)) = state.open(tab, now) {
            let same = job.origin.instance == origin.instance && job.target.same(&target) && job.terms == terms;
            let live = !matches!(job.stage, Stage::Closed(_)) && job.stopped.is_none() && !job.changed;
            return if same && live {
                Ok(id.clone())
            } else {
                Err(Refused::TabBusy)
            };
        }
        let id = crate::mcp_identity::random_id().map_err(|_| Refused::Storage)?;
        // A tab keeps its latest answer until a new one arrives. A proposal alone cannot erase it.
        state
            .jobs
            .retain(|_, j| j.origin.scope.tab != *tab || j.answer.is_some());
        state.order += 1;
        let job = Job {
            origin: origin.clone(),
            target,
            terms,
            round: 1,
            stage: Stage::Proposed,
            order: state.order,
            since: now,
            sent: false,
            stopped: None,
            changed: false,
            held: false,
            answer: None,
        };
        state.jobs.insert(id.clone(), job);
        Ok(id)
    }
    pub fn confirm(&self, id: &str, window: &str) -> Result<Permit, Refused> {
        let (mut state, current) = self.enter(id)?;
        let now = self.0.clock.elapsed();
        let job = state.job(id)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        if job.stage != Stage::Proposed {
            return Err(Refused::Used);
        }
        if !job.linked() {
            return Err(Refused::Revoked);
        }
        if job.origin.scope.window != window {
            return Err(Refused::Window);
        }
        if current.is_none() {
            return Err(Refused::Unconfirmed);
        }
        job.stage = Stage::Approved;
        job.since = now;
        Ok(Permit {
            control: self.clone(),
            id: id.into(),
            round: job.round,
        })
    }
    /// Before the reservation, discards. After it, asks to stop: only a proven end frees the slot.
    pub fn cancel(&self, id: &str) {
        let mut state = self.state();
        let Ok(job) = state.job(id) else { return };
        job.stopped.get_or_insert(Refused::Cancelled);
        if matches!(job.stage, Stage::Proposed | Stage::Approved) {
            job.stage = Stage::Discarded;
        }
    }
    /// A new round of the same terms, without another click.
    pub fn next(&self, id: &str, origin: &Origin) -> Result<Permit, Refused> {
        let (mut state, current) = self.enter(id)?;
        let now = self.0.clock.elapsed();
        let busy = state.open(&origin.scope.tab, now).is_some();
        let job = state.job(id)?;
        job.owned_by(origin)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        if job.stage != Stage::Closed(Status::Done) || job.held {
            return Err(Refused::NotReady);
        }
        if job.round >= job.terms.rounds {
            return Err(Refused::Rounds);
        }
        if !job.target.active() {
            return Err(Refused::Revoked);
        }
        if current.is_none() {
            return Err(Refused::Unconfirmed);
        }
        // The tab may already have another request, since the previous answer is kept beside it.
        if busy {
            return Err(Refused::TabBusy);
        }
        if self.0.host.paused() {
            return Err(Refused::Paused);
        }
        job.round += 1;
        job.stage = Stage::Approved;
        job.since = now;
        job.sent = false;
        Ok(Permit {
            control: self.clone(),
            id: id.into(),
            round: job.round,
        })
    }
    /// Returns the answer to the instance that asked. It acts without a click, so it respects the pause.
    pub fn collect(&self, id: &str, origin: &Origin) -> Result<String, Refused> {
        let (mut state, current) = self.enter(id)?;
        let job = state.job(id)?;
        job.owned_by(origin)?;
        if job.terms.deliver != Deliver::Origin {
            return Err(Refused::Private);
        }
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        // A next round that never started keeps the previous answer. One that started replaces it.
        let kept = matches!(
            job.stage,
            Stage::Closed(Status::Done) | Stage::Approved | Stage::Discarded
        );
        let answer = job.answer.as_ref().filter(|_| kept);
        let (_, text) = answer.ok_or(Refused::NotReady)?;
        if current.is_none() {
            return Err(Refused::Unconfirmed);
        }
        if self.0.host.paused() {
            return Err(Refused::Paused);
        }
        Ok(text.clone())
    }
    /// For the person, even after a reload. The tab alone is not enough: the context must be the
    /// authorized one. The caller builds `viewer` from the app state, never from screen data.
    /// Newest first: the previous answer may stand beside the open request.
    pub fn view(&self, viewer: &Viewer) -> Vec<View> {
        let mut found: Vec<_> = {
            let state = self.state();
            let seen = state.jobs.iter().filter(|(_, j)| viewer.sees(j));
            seen.map(|(id, j)| (j.order, id.clone())).collect()
        };
        found.sort_by(|a, b| b.cmp(a));
        found.into_iter().filter_map(|(_, id)| self.look(id)).collect()
    }
    fn look(&self, id: String) -> Option<View> {
        let (mut state, current) = self.enter(&id).ok()?;
        let job = state.job(&id).ok()?;
        let content = current
            .as_ref()
            .filter(|now| job.terms.visible(now))
            .map(|now| Content {
                terms: job.terms.clone(),
                current: !job.changed && *now == job.terms,
                answer: job.answer.clone(),
            });
        Some(View {
            stage: job.stage,
            held: job.held,
            content,
            id,
        })
    }
    /// Recorded state of the consultations of a tab, even from before a restart. Never the answer.
    pub fn history(&self, tab: &str) -> Result<Vec<Row>, Refused> {
        let state = self.state();
        let rows = match &state.ledger {
            Some(ledger) => ledger.book.rows.clone(),
            None => match Ledger::open(&self.0.dir) {
                Ok(ledger) => ledger.book.rows,
                // Another process is running: read without recovering or rewriting.
                Err(Refused::InUse) => Book::read(&self.0.dir)?.map_or(vec![], |b| b.rows),
                Err(reason) => return Err(reason),
            },
        };
        Ok(rows.into_iter().filter(|r| r.tab == tab).collect())
    }
}
impl Viewer {
    fn sees(&self, job: &Job) -> bool {
        let (scope, terms) = (&job.origin.scope, &job.terms);
        self.edition == scope.edition
            && self.window == scope.window
            && self.tab == scope.tab
            && self.task == terms.task
            && self.project == terms.project
            && self.root == terms.root
    }
}
impl Permit {
    pub fn reserve(&self) -> Result<Running, Refused> {
        let (mut state, current) = self.control.enter(&self.id)?;
        let control = &self.control.0;
        let now = control.clock.elapsed();
        let job = state.job(&self.id)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        if job.stage != Stage::Approved || job.round != self.round {
            return Err(Refused::Used);
        }
        let refusal = if !job.linked() {
            Some(Refused::Revoked)
        } else if now.saturating_sub(job.since) >= CLICK {
            Some(Refused::Expired)
        } else if current.is_none() {
            Some(Refused::Unconfirmed)
        } else {
            job.held_by_pause(&*control.host).then_some(Refused::Paused)
        };
        if refusal.is_none() {
            // Waiting for a turn does not spend the click, which keeps its five minutes.
            let (root, task, project) = (
                job.terms.root.clone(),
                job.terms.task.clone(),
                job.terms.project.clone(),
            );
            let held: Vec<_> = state.jobs.values().filter(|j| j.held).map(|j| &j.terms).collect();
            if held
                .iter()
                .any(|t| t.root == root || (t.task == task && t.project == project))
            {
                return Err(Refused::TaskBusy);
            }
            if held.len() >= TOGETHER {
                return Err(Refused::Full);
            }
        }
        let job = state.job(&self.id)?;
        let tab = job.origin.scope.tab.clone();
        // An authorization refused from here on does not come back: it takes another click.
        job.stage = Stage::Discarded;
        if let Some(reason) = refusal {
            return Err(reason);
        }
        let day = control.clock.today().map_err(|_| Refused::Unsupported)?;
        let (id, round) = (self.id.clone(), self.round);
        let row = Row {
            id,
            tab,
            round,
            day,
            at: control.clock.now(),
            state: Status::Running,
            ended: false,
        };
        let reserved = state.reserve(&control.dir, row);
        let job = state.job(&self.id)?;
        match reserved {
            Ok(()) => {
                job.stage = Stage::Running;
                job.since = now;
                job.held = true;
            }
            Err(reason) => {
                if reason == Refused::InUse {
                    job.stage = Stage::Approved;
                }
                state.release();
                return Err(reason);
            }
        }
        Ok(Running {
            control: self.control.clone(),
            id: self.id.clone(),
            round: self.round,
            proven: false,
        })
    }
}
/// Giving up before the reservation needs no other call. A previous answer stays available.
impl Drop for Permit {
    fn drop(&mut self) {
        let mut state = self.control.state();
        if let Ok(job) = state.job(&self.id)
            && job.stage == Stage::Approved
            && job.round == self.round
        {
            job.stage = Stage::Discarded;
        }
    }
}
impl Running {
    /// Last check, right before the external effect. The effect is called at most once.
    /// It receives the target that was authorized, so that no other one can be used.
    pub fn send<T>(&self, effect: impl FnOnce(&Terms, &Target) -> T) -> Result<T, Refused> {
        let (mut state, current) = self.control.enter(&self.id)?;
        let job = state.job(&self.id)?;
        job.stop(&self.control.0)?;
        if job.sent || job.stage != Stage::Running {
            return Err(Refused::Used);
        }
        if !job.origin.active() {
            job.stopped = Some(Refused::Revoked);
        } else if job.changed {
            job.stopped = Some(Refused::Changed);
        } else if current.is_none() {
            job.stopped = Some(Refused::Unconfirmed);
        }
        job.stopped.map_or(Ok(()), Err)?;
        job.sent = true;
        let (terms, target) = (job.terms.clone(), job.target.clone());
        // Without holding the mutex: a slow send must not prevent a cancellation.
        drop(state);
        Ok(effect(&terms, &target))
    }
    pub fn check(&self) -> Result<(), Refused> {
        self.control.state().job(&self.id)?.stop(&self.control.0)
    }
    pub fn finish(&self, outcome: Outcome) -> Result<(), Refused> {
        let mut state = self.control.state();
        let job = state.job(&self.id)?;
        if job.stage != Stage::Running {
            return Err(Refused::Used);
        }
        let (status, result) = match (job.stop(&self.control.0), outcome) {
            (Err(Refused::Cancelled), _) => (Status::Cancelled, Err(Refused::Cancelled)),
            (Err(reason), _) => (Status::Interrupted, Err(reason)),
            (_, Outcome::Failed) => (Status::Failed, Ok(())),
            _ if !job.sent => (Status::Failed, Err(Refused::NotSent)),
            (_, Outcome::Done(text)) => {
                job.answer = Some((self.round, text));
                (Status::Done, Ok(()))
            }
        };
        job.stage = Stage::Closed(status);
        if status == Status::Done {
            let tab = job.origin.scope.tab.clone();
            state.jobs.retain(|id, j| *id == self.id || j.origin.scope.tab != tab);
        }
        state.record(&self.id, self.round, |row| row.state = status);
        result
    }
    /// Only after proving the end of the whole process tree, or that none was created.
    pub fn ended(mut self) {
        self.proven = true;
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        let mut state = self.control.state();
        let Ok(job) = state.job(&self.id) else { return };
        if job.stage == Stage::Running {
            job.stage = Stage::Closed(match job.stop(&self.control.0) {
                Err(Refused::Cancelled) => Status::Cancelled,
                Ok(()) if job.sent => Status::Uncertain,
                _ => Status::Interrupted,
            });
        }
        job.held = !self.proven;
        let stage = job.stage;
        state.record(&self.id, self.round, |row| {
            row.ended = self.proven;
            if let Stage::Closed(status) = stage {
                row.state = status;
            }
        });
        state.release();
    }
}

#[cfg(test)]
#[path = "agent_requests_tests.rs"]
mod tests;
