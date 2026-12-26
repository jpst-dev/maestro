//! Shared control of consultations between agents. It decides, reserves and counts. It never runs
//! a model, opens a process or writes to a terminal: that belongs to the executor (P3b).
use crate::mcp_identity::{Agent, Origin};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError, mpsc},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const FILE: &str = "agent-requests.json";
const LOCK: &str = "agent-requests.lock";
pub(crate) const PERSONAL: &str = "com.claudeworkspace.app";
/// How long a click stays valid until the reservation.
const CLICK: Duration = Duration::from_secs(5 * 60);
/// How long a request waits for the click.
const PROPOSAL: Duration = Duration::from_secs(5 * 60);
/// From the request to the reservation, with the click and every new attempt. With the time of the run it
/// stays below what the call of the agent waits.
const OPENING: Duration = Duration::from_secs(8 * 60);
const RUN_SECONDS: u64 = 10 * 60;
const ROUNDS: u8 = 2;
/// Counts reservations, including failed and uncertain ones.
pub const DAILY: usize = 10;
const TOGETHER: usize = 2;
const KEEP_SECONDS: u64 = 30 * 86_400;
/// The last reading of the terms, when an answer arrives, never holds the end of a run for longer.
const READING: Duration = Duration::from_secs(2);
/// How often a send that waits for the terms looks at the deadline and at a cancellation.
const PACE: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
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
    #[cfg_attr(not(test), expect(dead_code, reason = "only one round is offered for now"))]
    Rounds,
    /// Applies only to what acts without a click.
    Paused,
    /// The answer was authorized for the person only.
    Private,
    /// The answer has gaps, so only the person may use it.
    Partial,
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
    /// The record was written by a newer Maestro.
    Newer,
}

/// Outcome of returning the answer over MCP, never proof that the agent read it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Delivery {
    Kept(Refused),
    Uncertain,
    Returned,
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
    #[cfg_attr(not(test), expect(dead_code, reason = "every answer goes back to its tab for now"))]
    Person,
    Origin,
}
#[derive(Clone)]
pub enum Target {
    Isolated(Agent),
    #[cfg_attr(not(test), expect(dead_code, reason = "P5 is the first use"))]
    Tab(Box<Origin>),
}
impl Target {
    pub fn agent(&self) -> Agent {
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
    pub fn same(&self, other: &Self) -> bool {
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
    /// Changes with the workspace. Must never wait for the store or the disk.
    fn revision(&self) -> u64;
    /// The same terms read again from the current app state, for the tab that asked. A lost access must come back as different
    /// terms. `None` only means that they cannot be read now, which is temporary.
    fn current(&self, origin: &Origin, terms: &Terms) -> Option<Terms>;
}

/// Why nothing useful came back. Fixed, so the raw text of an agent never reaches the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Cause {
    /// Containment does not exist on this system.
    Unsupported,
    /// The agent is not installed where Maestro looks for it.
    Missing,
    Login,
    /// The real policy of the agent is not the required one.
    Policy,
    /// The prepared process is not the authorized target.
    Target,
    /// The folder is being removed, or can not be protected.
    Folder,
    /// The folder is not the authorized one any more.
    Moved,
    /// The files could not be listed or copied.
    Material,
    /// More files or bytes than one consultation may copy.
    Large,
    /// The process could not be created, contained or released.
    Start,
    /// The question was not fully delivered.
    Input,
    /// The agent wrote more than the limit.
    Output,
    /// The agent left with an error.
    Exit,
    /// The agent said that the account has no use left for now.
    Quota,
    /// It answered, but nothing proves that it analyzed the project.
    Unproven,
    /// The control stopped the run. The recorded state tells why.
    Stopped,
}
/// What was authorized, to prepare the execution.
#[derive(Clone)]
pub struct Order {
    pub id: String,
    pub round: u8,
    pub terms: Terms,
    pub target: Target,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Done(String),
    /// Useful to the person, with what is missing. It never goes back to the origin.
    Partial(String, Vec<String>),
    Failed(Cause),
}
/// A change that the executor noticed by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    /// The folder is not the authorized one any more.
    Context,
    /// Something that was read is different now.
    Material,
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
    fn new() -> Self {
        Self {
            version: 1,
            rows: vec![],
        }
    }
    /// It does not relate the rounds of a request: the end of the first one may have failed to be
    /// written, or the retention may have removed it.
    fn valid(&self) -> bool {
        let mut keys = HashSet::new();
        self.version == 1 && self.rows.iter().all(|r| r.valid() && keys.insert((&r.id, r.round)))
    }
    /// How many reservations count for a day.
    fn used(&self, day: u32) -> usize {
        self.rows.iter().filter(|r| r.day >= day).count()
    }
    fn read(dir: &Path) -> Result<Option<Self>, Refused> {
        Self::load(dir)?.as_deref().map(Self::parse).transpose()
    }
    fn load(dir: &Path) -> Result<Option<Vec<u8>>, Refused> {
        #[cfg(test)]
        tests::disk(dir);
        match fs::read(dir.join(FILE)) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            raw => raw.map(Some).map_err(|_| Refused::Storage),
        }
    }
    fn parse(raw: &[u8]) -> Result<Self, Refused> {
        // Another version may have other fields, so it is asked before them.
        let raw: serde_json::Value = serde_json::from_slice(raw).map_err(|_| Refused::Storage)?;
        if raw["version"].as_u64().is_some_and(|version| version > 1) {
            return Err(Refused::Newer);
        }
        let book: Self = serde_json::from_value(raw).map_err(|_| Refused::Storage)?;
        if book.valid() { Ok(book) } else { Err(Refused::Storage) }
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
impl Lock {
    fn take(dir: &Path) -> Result<Self, Refused> {
        #[cfg(test)]
        tests::disk(dir);
        fs::create_dir_all(dir).map_err(|_| Refused::Storage)?;
        let lock = lock_file(&dir.join(LOCK)).map_err(|_| Refused::Storage)?;
        lock.try_lock().map_err(|e| match e {
            fs::TryLockError::WouldBlock => Refused::InUse,
            fs::TryLockError::Error(_) => Refused::Storage,
        })?;
        Ok(Self(lock))
    }
    /// It is only marked after the first write: without the mark, this is the first use.
    fn unused(&self) -> bool {
        self.0.metadata().is_ok_and(|m| m.len() == 0)
    }
}
impl Ledger {
    fn open(dir: &Path) -> Result<Self, Refused> {
        let lock = Lock::take(dir)?;
        let saved = Book::read(dir)?;
        let book = match &saved {
            Some(book) => book.clone(),
            None if lock.unused() => Book::new(),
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
        self.save_if(|| Ok(()))
    }
    fn save_if(&mut self, check: impl FnOnce() -> Result<(), Refused>) -> Result<(), Refused> {
        if !self.book.valid() || Book::read(&self.dir)? != self.saved {
            return Err(Refused::Storage);
        }
        check()?;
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
    fn reserve(&mut self, row: Row, check: impl FnOnce() -> Result<(), Refused>) -> Result<(), Refused> {
        let (now, day) = (row.at, row.day);
        // A row more than a day ahead came from a wrong clock. It counts as today and is rewritten, so
        // it does not block until that date. A smaller step back keeps the day it was spent on.
        let mut moved = false;
        for row in self.book.rows.iter_mut().filter(|r| r.at > now + 86_400) {
            row.day = row.day.min(day);
            row.at = row.at.min(now);
            moved = true;
        }
        if self.book.used(day) >= DAILY {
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
        self.save_if(check).inspect_err(|_| self.book.rows = before)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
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
    /// When the tab asked.
    asked: Duration,
    /// The click while approved, the reservation while running.
    since: Duration,
    sent: bool,
    /// First reason to stop. It is never undone.
    stopped: Option<Refused>,
    /// The terms were seen to change. The authorization is over, but not what was already sent.
    changed: bool,
    /// Why it was discarded. Unlike `stopped`, it leaves a previous answer available.
    refused: Option<Refused>,
    /// The tab was closed. It only stays here because its end was not proven.
    forgotten: bool,
    /// Reservation without a proven end.
    held: bool,
    answer: Option<(u8, String)>,
    delivery: Option<Delivery>,
    /// What is missing in the answer.
    gaps: Vec<String>,
    /// Why the last round failed. Only in memory.
    cause: Option<Cause>,
}
impl Job {
    fn open(&self, now: Duration) -> bool {
        self.held || (matches!(self.stage, Stage::Proposed | Stage::Approved) && self.linked() && !self.late(now))
    }
    /// Until the request, the click or the run expires.
    fn left(&self, now: Duration) -> Option<Duration> {
        let end = match self.stage {
            Stage::Proposed => self.asked + PROPOSAL,
            Stage::Approved => (self.since + CLICK).min(self.asked + OPENING),
            Stage::Running => self.since + Duration::from_secs(self.terms.seconds),
            _ => return None,
        };
        Some(end.saturating_sub(now))
    }
    fn late(&self, now: Duration) -> bool {
        self.left(now) == Some(Duration::ZERO)
    }
    fn discard(&mut self, reason: Refused) {
        self.stage = Stage::Discarded;
        self.refused.get_or_insert(reason);
    }
    /// A request that nobody can use any more ends by itself.
    fn lapse(&mut self, now: Duration) {
        if matches!(self.stage, Stage::Proposed | Stage::Approved) && !self.open(now) {
            self.discard(if self.linked() {
                Refused::Expired
            } else {
                Refused::Revoked
            });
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
    /// Remembers a change of the authorized terms. A request that has not started ends with it. One
    /// that is running only stops if the context or the access was lost, and then for good.
    fn observe(&mut self, current: Option<&Terms>) {
        let Some(now) = current.filter(|now| **now != self.terms) else {
            return;
        };
        let change = if self.terms.visible(now) {
            Change::Material
        } else {
            Change::Context
        };
        self.change(change);
    }
    fn change(&mut self, change: Change) {
        self.changed = true;
        match self.stage {
            Stage::Proposed | Stage::Approved => self.discard(Refused::Changed),
            Stage::Running if change == Change::Context => {
                self.stopped.get_or_insert(Refused::Changed);
            }
            _ => (),
        }
    }
    /// First final reason not to use the authorization any more.
    fn over(&self) -> Option<Refused> {
        self.stopped.or(self.changed.then_some(Refused::Changed))
    }
    /// Why it can not start any more.
    fn ended(&self) -> Option<Refused> {
        self.over().or(self.refused)
    }
    fn owned_by(&self, origin: &Origin) -> Result<(), Refused> {
        let same = self.origin.instance == origin.instance && self.origin.active();
        if same { Ok(()) } else { Err(Refused::Revoked) }
    }
}

#[derive(Clone)]
pub struct Control(Arc<Inner>);
impl std::fmt::Debug for Control {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Control")
    }
}
impl PartialEq for Control {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}
impl Eq for Control {}
struct Inner {
    dir: PathBuf,
    clock: Box<dyn Clock>,
    host: Box<dyn Host>,
    /// Only from memory, so a cancellation, a deadline or leaving the app never waits for the disk.
    state: Mutex<State>,
    /// Open while any slot is held. Whoever uses the disk waits here. Taken before `state`, never while
    /// holding it.
    ledger: Mutex<Option<Ledger>>,
}
struct State {
    jobs: HashMap<String, Job>,
    order: u64,
}
impl State {
    fn job(&mut self, id: &str) -> Result<&mut Job, Refused> {
        self.jobs.get_mut(id).ok_or(Refused::Unknown)
    }
    /// The open request of a tab. There is at most one.
    fn open(&self, tab: &str, now: Duration) -> Option<(&String, &Job)> {
        self.jobs.iter().find(|(_, j)| j.origin.scope.tab == tab && j.open(now))
    }
}

#[derive(Debug, PartialEq, Eq)]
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
    pub delivery: Option<Delivery>,
    /// Who answers.
    pub agent: Agent,
    /// Reservation without a proven end.
    pub held: bool,
    /// Seconds until the request or the run expires.
    pub left: Option<u64>,
    /// Why it stopped or was refused.
    pub reason: Option<Refused>,
    /// Only while the context and the access are confirmed to be the authorized ones.
    pub content: Option<Content>,
}
/// Where a request is. It says nothing about its content.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Phase {
    pub stage: Stage,
    /// Reservation without a proven end.
    pub held: bool,
    /// Why it stopped or was refused.
    pub reason: Option<Refused>,
}
impl Phase {
    /// Nothing else happens to it.
    pub fn over(&self) -> bool {
        !self.held && matches!(self.stage, Stage::Discarded | Stage::Closed(_))
    }
}
#[derive(Debug, PartialEq, Eq)]
pub struct Content {
    pub terms: Terms,
    /// The authorized terms are still the current ones and were never seen to change.
    pub current: bool,
    /// Round and text.
    pub answer: Option<(u8, String)>,
    /// What is missing in the answer. Empty when it is complete.
    pub gaps: Vec<String>,
    /// Why the last round brought no answer, when the executor told.
    pub cause: Option<Cause>,
}
impl Control {
    pub fn new(dir: &Path, clock: Box<dyn Clock>, host: Box<dyn Host>) -> Self {
        let state = Mutex::new(State {
            jobs: HashMap::new(),
            order: 0,
        });
        Self(Arc::new(Inner {
            dir: dir.into(),
            clock,
            host,
            state,
            ledger: Mutex::default(),
        }))
    }
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn ledger(&self) -> MutexGuard<'_, Option<Ledger>> {
        self.0.ledger.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn record(ledger: &mut Option<Ledger>, id: &str, round: u8, edit: impl FnOnce(&mut Row)) {
        let Some(ledger) = ledger else { return };
        if let Some(row) = ledger.book.rows.iter_mut().find(|r| r.id == id && r.round == round) {
            edit(row);
        }
        // On failure the row on disk stays "running", already counted, and the result stays in memory.
        let _ = ledger.save();
    }
    /// Gives the lock back to the other processes when no slot is held.
    fn release(&self, mut ledger: MutexGuard<'_, Option<Ledger>>) {
        let held = self.state().jobs.values().any(|j| j.held);
        if !held {
            *ledger = None;
        }
    }
    pub fn elapsed(&self) -> Duration {
        self.0.clock.elapsed()
    }
    /// Reads the terms again and enters the state right after. The mutex is free during the reading,
    /// which may use the disk, so that it never delays a cancellation. If the mutex was busy, the
    /// terms may have changed during the wait, so they are read once more.
    fn enter(&self, id: &str) -> Result<(MutexGuard<'_, State>, Option<Terms>), Refused> {
        let (origin, terms) = {
            let mut state = self.state();
            let job = state.job(id)?;
            (job.origin.clone(), job.terms.clone())
        };
        loop {
            let revision = self.0.host.revision();
            let current = self.0.host.current(&origin, &terms);
            let (mut state, waited) = match self.0.state.try_lock() {
                Ok(state) => (state, false),
                Err(TryLockError::Poisoned(e)) => (e.into_inner(), false),
                Err(TryLockError::WouldBlock) => (self.state(), true),
            };
            // Never throw away a loss we saw, even if the next reading restores access.
            state.job(id)?.observe(current.as_ref());
            if !waited && revision == self.0.host.revision() {
                return Ok((state, current));
            }
        }
    }
    /// Reads the terms now, so that a loss of access is remembered. It may take as long as the disk.
    pub fn refresh(&self, id: &str) {
        let _ = self.enter(id).map(drop);
    }
    pub fn propose(&self, origin: &Origin, target: Target, terms: Terms) -> Result<String, Refused> {
        if origin.scope.edition != PERSONAL {
            return Err(Refused::Edition);
        }
        if !terms.valid() || !target.valid(origin) {
            return Err(Refused::Invalid);
        }
        self.0.clock.today().map_err(|_| Refused::Unsupported)?;
        match self.0.host.current(origin, &terms) {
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
        let same = |job: &Job| {
            let same = job.origin.instance == origin.instance && job.target.same(&target) && job.terms == terms;
            same && job.over().is_none()
        };
        // The same question again gets the answer that is already here.
        let done = |job: &Job| job.stage == Stage::Closed(Status::Done) && same(job);
        if let Some((id, _)) = state.jobs.iter().find(|(_, job)| done(job)) {
            return Ok(id.clone());
        }
        if let Some((id, job)) = state.open(tab, now) {
            return if same(job) && !matches!(job.stage, Stage::Closed(_)) {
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
            asked: now,
            since: now,
            sent: false,
            stopped: None,
            changed: false,
            refused: None,
            forgotten: false,
            held: false,
            answer: None,
            delivery: None,
            gaps: vec![],
            cause: None,
        };
        state.jobs.insert(id.clone(), job);
        Ok(id)
    }
    pub fn confirm(&self, id: &str, window: &str) -> Result<Permit, Refused> {
        let (mut state, current) = self.enter(id)?;
        let now = self.0.clock.elapsed();
        let job = state.job(id)?;
        job.lapse(now);
        if let Some(reason) = job.ended() {
            return Err(reason);
        }
        if job.stage != Stage::Proposed {
            return Err(Refused::Used);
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
    #[cfg_attr(not(test), expect(dead_code, reason = "only one round is offered for now"))]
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
        if !job.gaps.is_empty() {
            return Err(Refused::Partial);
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
        job.refused = None;
        job.asked = now;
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
        if !job.gaps.is_empty() {
            return Err(Refused::Partial);
        }
        if current.is_none() {
            return Err(Refused::Unconfirmed);
        }
        if self.0.host.paused() {
            return Err(Refused::Paused);
        }
        Ok(text.clone())
    }
    /// The HTTP thread may have waited after collection. Do not read the disk again here.
    pub fn can_return(&self, id: &str, origin: &Origin, revision: u64) -> Result<(), Refused> {
        let mut state = self.state();
        let job = state.job(id)?;
        job.owned_by(origin)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        if job.stage != Stage::Closed(Status::Done) || job.answer.is_none() {
            return Err(Refused::NotReady);
        }
        if self.0.host.paused() {
            return Err(Refused::Paused);
        }
        if revision != self.0.host.revision() {
            return Err(Refused::Unconfirmed);
        }
        Ok(())
    }
    pub fn delivery(&self, id: &str, status: Delivery) -> bool {
        let mut state = self.state();
        let Ok(job) = state.job(id) else { return false };
        if job.forgotten
            || job.delivery == Some(Delivery::Returned)
            || (job.delivery == Some(Delivery::Uncertain) && status != Delivery::Returned)
        {
            return false;
        }
        job.delivery = Some(status);
        true
    }
    /// On a reload these tabs must survive the next session autosave, even with resume disabled.
    pub fn retained_tabs(&self, window: &str) -> Vec<String> {
        let now = self.elapsed();
        self.state()
            .jobs
            .values()
            .filter(|job| job.origin.scope.window == window && !job.forgotten)
            .filter(|job| job.held || job.answer.is_some() || job.stage == Stage::Approved && !job.late(now))
            .map(|job| job.origin.scope.tab.clone())
            .collect()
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
        let now = self.0.clock.elapsed();
        let job = state.job(&id).ok().filter(|job| !job.forgotten)?;
        job.lapse(now);
        let content = current
            .as_ref()
            .filter(|now| job.terms.visible(now))
            .map(|now| Content {
                terms: job.terms.clone(),
                current: !job.changed && *now == job.terms,
                answer: job.answer.clone(),
                gaps: job.gaps.clone(),
                cause: job.cause,
            });
        Some(View {
            stage: job.stage,
            delivery: job.answer.as_ref().and(job.delivery),
            agent: job.target.agent(),
            held: job.held,
            left: job.left(now).map(|left| left.as_secs()),
            reason: job.ended(),
            content,
            id,
        })
    }
    /// Only from memory, so it can be asked often.
    pub fn phase(&self, id: &str) -> Option<Phase> {
        let mut state = self.state();
        let job = state.job(id).ok()?;
        job.lapse(self.0.clock.elapsed());
        Some(Phase {
            stage: job.stage,
            held: job.held,
            reason: job.ended(),
        })
    }
    /// The agent gave up. After the click, only the person stops it.
    pub fn withdraw(&self, id: &str) {
        if let Ok(job) = self.state().job(id)
            && job.stage == Stage::Proposed
        {
            job.discard(Refused::Cancelled);
        }
    }
    /// The person closed the tab. Everything about it goes away, but a run keeps its slot, hidden, until
    /// its end is proven.
    pub fn forget(&self, tab: &str) {
        self.state().jobs.retain(|_, job| {
            if job.origin.scope.tab != tab {
                return true;
            }
            job.stopped.get_or_insert(Refused::Cancelled);
            job.forgotten = true;
            job.answer = None;
            job.gaps.clear();
            job.held
        });
    }
    /// The window and the tab of a request.
    pub fn place(&self, id: &str) -> Option<(String, String)> {
        let state = self.state();
        let scope = &state.jobs.get(id)?.origin.scope;
        Some((scope.window.clone(), scope.tab.clone()))
    }
    /// The only use of a reservation, decided right after reading the terms.
    fn claim(&self, id: &str) -> Result<(Terms, Target), Refused> {
        let (mut state, current) = self.enter(id)?;
        let job = state.job(id)?;
        job.stop(&self.0)?;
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
        Ok((job.terms.clone(), job.target.clone()))
    }
    /// Recorded state of the consultations of a tab, even from before a restart. Never the answer.
    pub fn history(&self, tab: &str) -> Result<Vec<Row>, Refused> {
        let rows = self.book()?.rows;
        Ok(rows.into_iter().filter(|r| r.tab == tab).collect())
    }
    /// How much of the daily limit is spent.
    pub fn used(&self) -> Result<usize, Refused> {
        let day = self.0.clock.today().map_err(|_| Refused::Unsupported)?;
        Ok(self.book()?.used(day))
    }
    fn book(&self) -> Result<Book, Refused> {
        match &*self.ledger() {
            Some(ledger) => Ok(ledger.book.clone()),
            None => match Ledger::open(&self.0.dir) {
                Ok(ledger) => Ok(ledger.book),
                // Another process is running: read without recovering or rewriting.
                Err(Refused::InUse) => Ok(Book::read(&self.0.dir)?.unwrap_or_else(Book::new)),
                Err(reason) => Err(reason),
            },
        }
    }
    /// Only when the person asks: keeps the damaged record under another name, which it returns, and
    /// starts a new one. The count of the day starts again. `Invalid` when nothing is damaged.
    pub fn recover(&self) -> Result<Option<String>, Refused> {
        let ledger = self.ledger();
        if ledger.is_some() || self.state().jobs.values().any(|j| j.held) {
            return Err(Refused::TaskBusy);
        }
        let dir = &self.0.dir;
        let lock = Lock::take(dir)?;
        // An I/O error says nothing about corruption. Only move bytes we actually read.
        let raw = Book::load(dir)?;
        let kept = match raw.as_deref().map(Book::parse).transpose() {
            Ok(None) if !lock.unused() => None,
            Ok(_) => return Err(Refused::Invalid),
            Err(Refused::Storage) => {
                let now = self.0.clock.now();
                let mut names = (0..100).map(|n| format!("agent-requests.damaged-{now}-{n}.json"));
                let free = |name: &String| {
                    let found = fs::symlink_metadata(dir.join(name));
                    found.is_err_and(|e| e.kind() == ErrorKind::NotFound)
                };
                let name = names.find(free).ok_or(Refused::Storage)?;
                fs::rename(dir.join(FILE), dir.join(&name)).map_err(|_| Refused::Storage)?;
                Some(name)
            }
            Err(reason) => return Err(reason),
        };
        let (dir, book) = (dir.clone(), Book::new());
        let saved = None;
        Ledger { lock, dir, book, saved }.save()?;
        Ok(kept)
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
    pub fn control(&self) -> Control {
        self.control.clone()
    }
    /// Whether the click still counts. Only from memory.
    pub fn check(&self) -> Result<(), Refused> {
        let mut state = self.control.state();
        let job = state.job(&self.id)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        if job.stage != Stage::Approved || job.round != self.round {
            return Err(Refused::Used);
        }
        if !job.linked() {
            return Err(Refused::Revoked);
        }
        let late = job.late(self.control.0.clock.elapsed());
        if late { Err(Refused::Expired) } else { Ok(()) }
    }
    /// The executor could not even reserve. The click is spent, and the person can see why.
    pub fn fail(self, cause: Cause) {
        if let Ok(job) = self.control.state().job(&self.id)
            && job.stage == Stage::Approved
            && job.round == self.round
        {
            job.cause = Some(cause);
        }
    }
    /// What to prepare. Reading it reserves and authorizes nothing.
    pub fn order(&self) -> Result<Order, Refused> {
        let mut state = self.control.state();
        let job = state.job(&self.id)?;
        Ok(Order {
            id: self.id.clone(),
            round: self.round,
            terms: job.terms.clone(),
            target: job.target.clone(),
        })
    }
    /// The slot is taken in memory first, and given back if the record refuses.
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
        } else if job.late(now) {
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
            job.refused = Some(reason);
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
        let job = state.job(&self.id)?;
        let clicked = std::mem::replace(&mut job.since, now);
        let deadline = (clicked + CLICK).min(job.asked + OPENING);
        job.stage = Stage::Running;
        job.held = true;
        drop(state);

        let mut ledger = self.control.ledger();
        if let Err(reason) = self.write(&mut ledger, row, deadline) {
            let mut state = self.control.state();
            let job = state.job(&self.id)?;
            job.held = false;
            job.since = clicked;
            let waits = reason == Refused::InUse && job.over().is_none();
            if waits {
                job.stage = Stage::Approved;
            } else {
                job.discard(reason);
            }
            if job.forgotten {
                state.jobs.remove(&self.id);
            }
            drop(state);
            self.control.release(ledger);
            return Err(reason);
        }
        Ok(Running {
            control: self.control.clone(),
            id: self.id.clone(),
            round: self.round,
            proven: false,
        })
    }
}
impl Permit {
    fn write(&self, ledger: &mut Option<Ledger>, row: Row, deadline: Duration) -> Result<(), Refused> {
        let timely = || {
            (self.control.elapsed() < deadline)
                .then_some(())
                .ok_or(Refused::Expired)
        };
        timely()?;
        {
            // It may have waited for another use of the disk. Stopped meanwhile, it spends nothing.
            let mut state = self.control.state();
            let job = state.job(&self.id)?;
            job.stop(&self.control.0)?;
            job.over().map_or(Ok(()), Err)?;
        }
        let ledger = match ledger {
            Some(ledger) => ledger,
            none => none.insert(Ledger::open(&self.control.0.dir)?),
        };
        ledger.reserve(row, timely)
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
    /// The terms are read on another thread: one that does not return must hold neither the deadline
    /// nor a cancellation. Both are final, so the claim that is left behind finds the run stopped.
    pub fn send<T>(&self, effect: impl FnOnce(&Terms, &Target) -> T) -> Result<T, Refused> {
        let (control, id) = (self.control.clone(), self.id.clone());
        let (tx, claimed) = mpsc::channel();
        std::thread::Builder::new()
            .spawn(move || {
                let _ = tx.send(control.claim(&id));
            })
            .map_err(|_| Refused::Unconfirmed)?;
        let (terms, target) = loop {
            match claimed.recv_timeout(PACE) {
                Ok(claim) => break claim?,
                Err(mpsc::RecvTimeoutError::Timeout) => self.check()?,
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(Refused::Unconfirmed),
            }
        };
        // Without holding the mutex: a slow send must not prevent a cancellation.
        Ok(effect(&terms, &target))
    }
    pub fn check(&self) -> Result<(), Refused> {
        self.control.state().job(&self.id)?.stop(&self.control.0)
    }
    /// Reads the terms once more: an answer that arrives together with the loss of access is refused.
    pub fn finish(&self, outcome: Outcome) -> Result<(), Refused> {
        if self.check().is_ok() {
            self.reread();
        }
        let mut state = self.control.state();
        let job = state.job(&self.id)?;
        if job.stage != Stage::Running {
            return Err(Refused::Used);
        }
        let (status, result) = match (job.stop(&self.control.0), outcome) {
            (Err(Refused::Cancelled), _) => (Status::Cancelled, Err(Refused::Cancelled)),
            (Err(reason), _) => (Status::Interrupted, Err(reason)),
            (_, Outcome::Failed(cause)) => {
                job.cause = Some(cause);
                (Status::Failed, Ok(()))
            }
            _ if !job.sent => (Status::Failed, Err(Refused::NotSent)),
            (_, Outcome::Done(text)) => {
                job.answer = Some((self.round, text));
                (Status::Done, Ok(()))
            }
            (_, Outcome::Partial(text, gaps)) => {
                job.answer = Some((self.round, text));
                job.gaps = gaps;
                (Status::Done, Ok(()))
            }
        };
        job.stage = Stage::Closed(status);
        if status == Status::Done {
            let tab = job.origin.scope.tab.clone();
            state.jobs.retain(|id, j| *id == self.id || j.origin.scope.tab != tab);
        }
        drop(state);
        Control::record(&mut self.control.ledger(), &self.id, self.round, |row| {
            row.state = status
        });
        result
    }
    /// On its own thread, which may stay behind. A reading that does not return counts as one that
    /// could not be done, and that alone interrupts nothing.
    fn reread(&self) {
        let (control, id) = (self.control.clone(), self.id.clone());
        let (tx, done) = mpsc::channel();
        let reading = std::thread::Builder::new().spawn(move || {
            control.refresh(&id);
            let _ = tx.send(());
        });
        if reading.is_ok() {
            let _ = done.recv_timeout(READING);
        }
    }
    /// What the executor noticed by itself counts like a change that was read.
    pub fn notice(&self, change: Change) {
        if let Ok(job) = self.control.state().job(&self.id) {
            job.change(change);
        }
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
        let stage = job.stage;
        drop(state);
        // The slot waits for the record, so nobody closes it in between.
        let mut ledger = self.control.ledger();
        Control::record(&mut ledger, &self.id, self.round, |row| {
            row.ended = self.proven;
            if let Stage::Closed(status) = stage {
                row.state = status;
            }
        });
        {
            let mut state = self.control.state();
            if let Ok(job) = state.job(&self.id) {
                job.held = !self.proven;
                if job.forgotten && self.proven {
                    state.jobs.remove(&self.id);
                }
            }
        }
        self.control.release(ledger);
    }
}

#[cfg(test)]
#[path = "agent_requests_tests.rs"]
pub(crate) mod tests;
