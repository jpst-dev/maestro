//! Shared control of consultations between agents. It decides, reserves and counts. It never runs
//! a model, opens a process or writes to a terminal: that belongs to the executor (P3b).
use crate::agent_material::review::{Kind, Review};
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

#[path = "agent_duo.rs"]
mod duo;
pub use duo::Round;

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
/// What the person sends in the tab that answers. A scheduled task, a helper agent and another session also
/// start turns, and nothing else in a prompt tells them apart.
pub const CALL: &str = "Atenda a consulta do Maestro.";
/// How long the other tab has to start after Maestro sent its message, before the person is asked to look.
const HEARING: Duration = Duration::from_secs(20);
/// Where Maestro puts the ticket in the input of a tool of Claude.
pub const TICKET: &str = "ticket";
/// The tool that asks. Its call has to prove the conversation, and not a turn that the person opened for it.
pub const ASK: &str = "ask_agent";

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
    /// The terminal showed something else after the screen was read.
    Redrawn,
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
    /// The turn that asked for the consultation ended.
    OriginTurn,
    /// The tab that answers has no open turn, or the one that read the question is over.
    Turn,
}

/// Outcome of returning the answer over MCP, never proof that the agent read it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Delivery {
    Kept(Refused),
    Uncertain,
    Returned,
}

/// Only the click can choose these. The question must already contain the origin's review.
#[derive(Clone, Copy)]
pub struct Plan<'a> {
    pub key: Option<&'a str>,
    pub reverse: bool,
    pub rounds: u8,
}
impl<'a> Plan<'a> {
    pub fn single(key: Option<&'a str>) -> Self {
        Self { key, reverse: false, rounds: 1 }
    }
}
pub fn has_analysis(question: &str) -> bool {
    question.lines().any(|line| {
        line.trim().strip_prefix("Análise:").is_some_and(|text| {
            text.split_whitespace().count() >= 3 && !text.trim_end().ends_with('?')
        })
    })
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
    pub review: Option<Arc<Review>>,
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

/// Proof for one opening of a conversation. Only the authenticated hooks of its tab issue it.
/// Resuming the same id needs a fresh proof, even if the instance never changed.
pub struct Conversation {
    /// Order of the openings. Never reused while the app is open.
    number: u64,
    /// How the screen names it in a choice. It changes each time the conversation starts to take part in a
    /// request, so that an older choice does not count any more, even if it is free again.
    offer: std::sync::atomic::AtomicU64,
    origin: Origin,
    id: String,
    live: std::sync::atomic::AtomicBool,
    /// The turn that is running now. Only changes while the state of the control is held.
    turn: Mutex<Option<Turn>>,
    /// The names of the turns that a message opened here. The same conversation, opened again, has its own.
    heard: Mutex<HashSet<String>>,
    /// Given to the calls and not used yet. Same rule as the turn.
    tickets: Mutex<Vec<Ticket>>,
}
/// Each turn has its own number, because the agent may not name it.
struct Turn {
    number: u64,
    id: Option<String>,
    /// When the person last asked it for a request, in the count of the openings and turns. Zero if never.
    asked: u64,
}
/// What the hook that comes before a call told about it. Counts once, for a single tool.
struct Ticket {
    /// How the CLI names the call in its hook. More than one when Claude repeated the changed input in
    /// another call: the last one has the ticket, and a contradiction about any of them ends it.
    calls: Vec<String>,
    /// Random for Claude, which carries it. For Codex, the name of the call.
    value: String,
    tool: String,
    /// The turn that the hook named.
    turn: String,
    /// When it was given, in the count of the openings and turns.
    made: u64,
    /// What the person had asked that turn for until then.
    asked: u64,
}
/// What one call proved about itself, before anything that waits: the conversation and the turn that made it.
#[derive(Clone)]
pub struct Proof {
    conversation: Arc<Conversation>,
    /// Zero without an open turn, which only a call that asks may do.
    turn: u64,
    /// What the person had asked that turn for when the call left. What comes later does not reach it.
    asked: u64,
    /// When the call left.
    made: u64,
    /// Whether the agent gave the call up.
    gone: Gone,
}
/// Tells that the agent gave a call up. Shared by the copies, and never undone.
#[derive(Clone, Default)]
pub struct Gone(Arc<std::sync::atomic::AtomicBool>);
impl Gone {
    pub fn set(&self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
    }
    fn get(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire)
    }
}
impl Proof {
    pub fn conversation(&self) -> &Arc<Conversation> {
        &self.conversation
    }
    /// Whether the call left after that moment, which `Control::moment` gave.
    pub fn after(&self, moment: u64) -> bool {
        self.made > moment
    }
    /// Once that tells that the call was given up, nothing else goes out to it. What it already got stays.
    pub fn until(self, gone: Gone) -> Self {
        Self { gone, ..self }
    }
    fn given_up(&self) -> bool {
        self.gone.get()
    }
}
/// A name that an event gives. A blank one names nothing.
fn name_in<'a>(event: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    event[key].as_str().filter(|name| !name.trim().is_empty())
}
/// Whether the person asked for a request with this prompt.
fn calls(prompt: &str) -> bool {
    let plain = |text: &str| text.trim().trim_end_matches('.').trim_end().to_lowercase();
    plain(prompt) == plain(CALL)
}
/// Where the code of a message of ours is, from the end of the phrase on, and the code. The spaces, the letters
/// and the punctuation may have changed on the way.
fn coded(text: &str) -> Vec<(std::ops::Range<usize>, String)> {
    // Almost nothing has one, and some texts are long.
    if !text.contains(['ó', 'Ó']) {
        return vec![];
    }
    let small = |c: char| c.to_lowercase().next().unwrap_or(c);
    let letters: Vec<_> = text.char_indices().filter(|(_, c)| c.is_alphanumeric()).collect();
    let bare = |text: &str| {
        text.chars()
            .filter(|c| c.is_alphanumeric())
            .map(small)
            .collect::<Vec<_>>()
    };
    let (phrase, word) = (bare(CALL), bare("código"));
    let start: Vec<_> = phrase.iter().chain(&word).copied().collect();
    let mut found = vec![];
    for at in 0..letters.len() {
        let rest = &letters[at..];
        if rest.len() <= start.len() || !rest.iter().zip(&start).all(|((_, c), wanted)| small(*c) == *wanted) {
            continue;
        }
        let code: String = rest[start.len()..]
            .iter()
            .map(|(_, c)| c)
            .take(crate::mcp_identity::CODE_LEN)
            .collect();
        if !crate::mcp_identity::is_code(&code) {
            continue;
        }
        // What is next to the phrase belongs to it, and the last point belongs to the code.
        let (last, c) = rest[phrase.len() - 1];
        let after = last + c.len_utf8();
        let point = text[after..]
            .find(|c: char| c.is_whitespace() || c.is_alphanumeric())
            .unwrap_or(0);
        let end = rest[start.len() + code.len() - 1].0 + 1;
        found.push((
            after + point..end + usize::from(text[end..].starts_with('.')),
            code.to_uppercase(),
        ));
    }
    found
}
/// The codes that a text has anywhere, in any case, also inside a word or with marks between their letters.
fn anywhere(text: &str) -> Vec<String> {
    let letters: String = text.chars().filter(char::is_ascii_alphanumeric).collect();
    let last = (letters.len() + 1).saturating_sub(crate::mcp_identity::CODE_LEN);
    let parts = (0..last).map(|at| &letters[at..at + crate::mcp_identity::CODE_LEN]);
    parts
        .filter(|part| crate::mcp_identity::is_code(part))
        .map(str::to_uppercase)
        .collect()
}
/// Where a known code is, in any case, also with spaces, line breaks or marks inside it.
fn spread(text: &str, code: &str) -> Vec<std::ops::Range<usize>> {
    let (text, code) = (text.as_bytes(), code.as_bytes());
    let mut found = vec![];
    let mut at = 0;
    while at < text.len() {
        let mut next = at;
        let whole = text[at].is_ascii_alphanumeric()
            && code.iter().all(|c| {
                while text.get(next).is_some_and(|c| !c.is_ascii_alphanumeric()) {
                    next += 1;
                }
                next += 1;
                text.get(next - 1).is_some_and(|there| there.eq_ignore_ascii_case(c))
            });
        if whole {
            found.push(at..next);
        }
        at = if whole { next } else { at + 1 };
    }
    found
}
/// Takes the codes of our messages out of everything that a value says. `known` are the ones already seen, which
/// also go away when they are split, and it learns the new ones.
pub fn conceal(value: &mut serde_json::Value, known: &mut HashSet<String>) {
    each(value, &mut |parts| {
        let text = parts.iter().map(|part| part.as_str()).collect::<String>();
        let (ranges, codes): (Vec<_>, Vec<_>) = coded(&text).into_iter().unzip();
        known.extend(codes);
        known.extend(anywhere(&text));
        cut(parts, ranges, "");
    });
    if !known.is_empty() {
        each(value, &mut |parts| {
            for code in &*known {
                let text = parts.iter().map(|part| part.as_str()).collect::<String>();
                cut(parts, spread(&text, code), "[código]");
            }
        });
    }
}
/// The names and the texts of a value. The parts of one message come together, because a code may be cut between
/// two of them.
fn each(value: &mut serde_json::Value, work: &mut dyn FnMut(&mut [&mut String])) {
    use serde_json::Value;
    match value {
        Value::String(text) => work(&mut [text]),
        Value::Array(all) => {
            let mut parts: Vec<(&str, Vec<&mut String>)> = vec![];
            for item in all.iter_mut() {
                let mut add = |key, text| match parts.iter_mut().find(|(name, _)| *name == key) {
                    Some((_, texts)) => texts.push(text),
                    None => parts.push((key, vec![text])),
                };
                match item {
                    Value::String(text) => add("", text),
                    Value::Object(fields) => {
                        for (key, field) in fields {
                            if let Value::String(text) = field {
                                add(key, text);
                            }
                        }
                    }
                    _ => (),
                }
            }
            for (_, mut texts) in parts {
                work(&mut texts);
            }
            all.iter_mut().for_each(|value| each(value, work));
        }
        Value::Object(all) => {
            let mut renamed = false;
            let names: Vec<_> = all
                .keys()
                .map(|name| {
                    let mut new = name.clone();
                    work(&mut [&mut new]);
                    renamed |= new != *name;
                    new
                })
                .collect();
            if renamed {
                let old = std::mem::take(all);
                for (mut name, (_, value)) in names.into_iter().zip(old) {
                    // Two of them may become the same one.
                    while all.contains_key(&name) {
                        name.push('_');
                    }
                    all.insert(name, value);
                }
            }
            all.values_mut().for_each(|value| each(value, work));
        }
        _ => (),
    }
}
/// Replaces ranges of the text that the parts form together.
fn cut(parts: &mut [&mut String], ranges: Vec<std::ops::Range<usize>>, new: &str) {
    for range in ranges.into_iter().rev() {
        let mut start = 0;
        let mut new = new;
        for part in parts.iter_mut() {
            let end = start + part.len();
            let (from, to) = (range.start.max(start), range.end.min(end));
            if from < to {
                part.replace_range(from - start..to - start, new);
                new = "";
            }
            start = end;
        }
    }
}
/// The same text without the codes of our messages.
pub fn uncoded(text: &str) -> String {
    let mut text = serde_json::Value::from(text);
    conceal(&mut text, &mut HashSet::new());
    text.as_str().unwrap_or_default().into()
}
/// Codex names the conversation in the call itself. A helper agent has another thread.
fn names(meta: &serde_json::Value, thread: &str) -> bool {
    let inner = &meta["x-codex-turn-metadata"];
    let threads = [
        &meta["threadId"],
        &meta["sessionId"],
        &inner["thread_id"],
        &inner["session_id"],
    ];
    threads.iter().all(|id| id.as_str() == Some(thread))
        && ["parent_thread_id", "subagent_kind"]
            .iter()
            .all(|key| inner[key].is_null())
}
impl Conversation {
    fn new(number: u64, origin: &Origin, id: &str) -> Self {
        Self {
            number,
            offer: std::sync::atomic::AtomicU64::new(number),
            origin: origin.clone(),
            id: id.into(),
            live: std::sync::atomic::AtomicBool::new(true),
            turn: Mutex::default(),
            heard: Mutex::default(),
            tickets: Mutex::default(),
        }
    }
    #[cfg(test)]
    pub fn id(&self) -> &str {
        &self.id
    }
    fn turn(&self) -> Option<u64> {
        let turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        turn.as_ref().map(|turn| turn.number)
    }
    fn offer(&self) -> u64 {
        self.offer.load(std::sync::atomic::Ordering::Acquire)
    }
    fn complete(&self) -> bool {
        let scope = &self.origin.scope;
        scope.edition == PERSONAL
            && [
                &self.origin.instance,
                &scope.window,
                &scope.launch,
                &scope.tab,
                &self.id,
            ]
            .iter()
            .all(|s| !s.is_empty() && s.trim() == *s)
    }
    fn belongs_to(&self, origin: &Origin) -> bool {
        let (a, b) = (&self.origin.scope, &origin.scope);
        self.origin.instance == origin.instance
            && a.edition == b.edition
            && a.window == b.window
            && a.launch == b.launch
            && a.tab == b.tab
            && a.agent == b.agent
    }
    fn active(&self) -> bool {
        self.origin.active() && self.live.load(std::sync::atomic::Ordering::Acquire)
    }
    fn occupies(&self, origin: &Origin) -> bool {
        self.origin.instance == origin.instance || self.origin.scope.tab == origin.scope.tab
    }
    fn overlaps(&self, other: &Self) -> bool {
        self.occupies(&other.origin) || (self.origin.scope.agent == other.origin.scope.agent && self.id == other.id)
    }
}
#[derive(Clone)]
pub struct TabPair {
    from: Arc<Conversation>,
    to: Arc<Conversation>,
}
impl TabPair {
    /// Whether that conversation takes part in it, in any tab.
    fn has(&self, conversation: &Conversation) -> bool {
        self.from.overlaps(conversation) || self.to.overlaps(conversation)
    }
}

/// Returning to an open tab requires the calling conversation, even on the same instance.
#[derive(Clone, Copy)]
pub enum Caller<'a> {
    Instance(&'a Origin),
    Tab(&'a Arc<Conversation>),
}

#[derive(Clone)]
pub enum Target {
    Isolated(Agent),
    Tab(TabPair),
}
impl Target {
    pub fn agent(&self) -> Agent {
        match self {
            Self::Isolated(agent) => *agent,
            Self::Tab(pair) => pair.to.origin.scope.agent,
        }
    }
    /// The open conversation that answers, if it is not an isolated agent.
    pub fn conversation(&self) -> Option<&Arc<Conversation>> {
        match self {
            Self::Isolated(_) => None,
            Self::Tab(pair) => Some(&pair.to),
        }
    }
    pub fn tab(&self) -> Option<&str> {
        self.conversation().map(|to| to.origin.scope.tab.as_str())
    }
    fn active(&self) -> bool {
        match self {
            Self::Isolated(_) => true,
            Self::Tab(pair) => pair.from.active() && pair.to.active(),
        }
    }
    fn valid(&self, origin: &Origin) -> bool {
        match self {
            Self::Isolated(agent) => *agent != origin.scope.agent,
            Self::Tab(pair) => {
                pair.from.belongs_to(origin)
                    && pair.from.complete()
                    && pair.to.complete()
                    && !pair.from.overlaps(&pair.to)
            }
        }
    }
    /// For an open tab, a pause after the click is final even if it already ended.
    fn held_by_pause(&self, host: &dyn Host, pauses: u64) -> bool {
        self.tab().is_some() && (host.paused() || host.pauses() != pauses)
    }
    /// The isolated executor has no conversation proof. A tab must present its own opening.
    fn check_recipient(&self, recipient: Option<&Proof>) -> Result<(), Refused> {
        match (self, recipient) {
            (Self::Isolated(_), None) => Ok(()),
            (Self::Tab(pair), Some(peer)) if Arc::ptr_eq(&pair.to, &peer.conversation) => Ok(()),
            _ => Err(Refused::Revoked),
        }
    }
    pub fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Isolated(a), Self::Isolated(b)) => a == b,
            (Self::Tab(a), Self::Tab(b)) => Arc::ptr_eq(&a.from, &b.from) && Arc::ptr_eq(&a.to, &b.to),
            _ => false,
        }
    }
}
impl Terms {
    /// Whether these are the terms the person read, now for an open tab. That tab keeps its own model
    /// and adds its own access.
    fn leads_to(&self, tab: &Self) -> bool {
        let read = Self {
            model: self.model.clone(),
            effort: self.effort.clone(),
            access: self.access.clone(),
            ..tab.clone()
        };
        read == *self && self.access.iter().all(|access| tab.access.contains(access))
    }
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
            review: _,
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
    /// How many pauses there were. It tells about one that already ended.
    fn pauses(&self) -> u64;
    /// Changes with the workspace. Must never wait for the store or the disk.
    fn revision(&self) -> u64;
    /// The same terms read again from the current app state, for the tab that asked. A lost access must come back as different
    /// terms. `None` only means that they cannot be read now, which is temporary.
    fn current(&self, origin: &Origin, target: &Target, terms: &Terms) -> Option<Terms>;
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
/// What Maestro writes in the tab that answers, because of one click. The code in it is random, so the turn
/// that starts with this text is the one of that click, and of nothing else.
struct Message {
    text: String,
    step: Step,
    /// What the screen was last told.
    told: Option<Called>,
}
#[derive(Clone, Copy, PartialEq)]
enum Step {
    /// In the terminal, still without Enter.
    Typed,
    /// The terminal failed, so what is there is not known, and Maestro does not touch it any more.
    Torn,
    Sent(Duration),
    /// The turn that it started, and when it was heard. From then on the code is spent.
    Heard {
        turn: u64,
        at: u64,
    },
}
/// Where the message is, for the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Called {
    Typed,
    Sent,
    Heard,
    /// Nothing started in time, or it ended without reading the question. Only the person goes on.
    Missed,
}
struct Job {
    duo: duo::Duo,
    origin: Origin,
    /// The conversation that was open there when it asked.
    asker: Option<Arc<Conversation>>,
    target: Target,
    terms: Terms,
    /// What the agent asked for, before the person chose an open tab.
    first: Option<(Target, Terms)>,
    /// The turn of the other tab that took the question.
    turn: Option<u64>,
    /// The call that took it.
    reader: Option<Proof>,
    /// The last check passed, so the question goes out to that call.
    delivered: bool,
    /// The click asked Maestro to call the other tab. Then only the code of its message counts there, and never
    /// the phrase. Without it, only the phrase does.
    calls: bool,
    /// What Maestro wrote in the other tab. Never written again.
    message: Option<Message>,
    /// How many openings and turns there were at the click.
    clicked: u64,
    /// How many pauses there were at the click.
    pauses: u64,
    /// The screen was told that one of the two tabs is gone.
    told: bool,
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
    /// Both ends of a tab request are busy, including another tab on the same CLI conversation.
    /// `asker` is the conversation that asks for that target. Two isolated agents only share the tab.
    fn conflicts(&self, origin: &Origin, asker: Option<&Arc<Conversation>>, target: &Target) -> bool {
        if self.origin.scope.tab == origin.scope.tab {
            return true;
        }
        match (&self.target, target) {
            (Target::Tab(a), Target::Tab(b)) => [&a.from, &a.to]
                .iter()
                .any(|end| end.overlaps(&b.from) || end.overlaps(&b.to)),
            (Target::Tab(pair), _) => pair.to.occupies(origin) || asker.is_some_and(|asker| pair.has(asker)),
            (_, Target::Tab(pair)) => {
                pair.to.occupies(&self.origin) || self.asker.as_ref().is_some_and(|asker| pair.has(asker))
            }
            _ => false,
        }
    }
    fn open(&self, now: Duration) -> bool {
        self.held || self.between_rounds()
            || (matches!(self.stage, Stage::Proposed | Stage::Approved) && self.linked() && !self.late(now))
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
    fn lapse(&mut self, inner: &Inner) {
        let now = inner.clock.elapsed();
        self.lapse_continuation(inner);
        if self.stage == Stage::Approved && self.held_by_pause(&*inner.host) {
            return self.discard(Refused::Paused);
        }
        if matches!(self.stage, Stage::Proposed | Stage::Approved) && !self.open(now) {
            self.discard(if self.linked() {
                Refused::Expired
            } else {
                Refused::Revoked
            });
        } else {
            self.lapse_origin_turn();
        }
    }
    fn first_turn_ended(&self) -> bool {
        self.round == 1 && self.duo.origin_turn.is_some() && !self.origin_turn_open()
    }
    fn lapse_origin_turn(&mut self) {
        if matches!(self.stage, Stage::Proposed | Stage::Approved) && self.first_turn_ended() {
            self.discard(Refused::OriginTurn);
        }
    }
    fn origin_turn_open(&self) -> bool {
        self.duo.origin_turn.is_some() && self.asker.as_ref().and_then(|a| a.turn()) == self.duo.origin_turn
    }
    fn review_open(&self) -> bool {
        self.terms.review.is_none() || self.asker.as_ref().is_some_and(|asker| asker.active())
    }
    fn linked(&self) -> bool {
        self.origin.active() && self.target.active() && self.review_open()
    }
    /// The first round of an isolated agent comes from a click. The next one, and everything that an
    /// open tab does, acts without it and respects the pause.
    fn held_by_pause(&self, host: &dyn Host) -> bool {
        (self.terms.rounds > 1 && self.duo.origin_turn.is_some() && (host.paused() || self.pauses != host.pauses()))
            || (self.round > 1 && host.paused()) || self.target.held_by_pause(host, self.pauses)
    }
    /// An isolated report already returned to its conversation can be read again after resume.
    /// Keep the pause history for the first delivery, tab requests and all continuation checks.
    fn return_paused(&self, host: &dyn Host) -> bool {
        if self.delivery == Some(Delivery::Returned) && matches!(self.target, Target::Isolated(_)) {
            return host.paused();
        }
        host.paused() || self.held_by_pause(host)
    }
    /// The question was read in a turn that is not running any more.
    fn turn_over(&self) -> bool {
        matches!(&self.target, Target::Tab(pair) if self.turn.is_some() && pair.to.turn() != self.turn)
    }
    /// The same request, as the agent that asked knows it.
    fn asks(&self, target: &Target, terms: &Terms) -> bool {
        // The person chose the version here, so the agent does not know about it.
        let same = |asked: &Terms| {
            *terms
                == Terms {
                    review: None,
                    ..asked.clone()
                }
        };
        let first = |(old, asked): &(Target, Terms)| old.same(target) && same(asked) && self.linked();
        (self.target.same(target) && same(&self.terms)) || self.first.as_ref().is_some_and(first)
    }
    /// An isolated run can survive an origin reload. A tab pair requires both openings.
    fn stop(&mut self, inner: &Inner) -> Result<(), Refused> {
        // After the result, waiting for the processes to end does not invalidate it.
        if self.stopped.is_none() && self.stage == Stage::Running {
            self.stopped =
                if inner.clock.elapsed().saturating_sub(self.since) >= Duration::from_secs(self.terms.seconds) {
                    Some(Refused::Expired)
                } else if !self.target.active() || !self.review_open() {
                    Some(Refused::Revoked)
                } else if self.terms.rounds > 1 && self.duo.origin_turn.is_some()
                    && let Some(reason) = self.continuation_error(inner) {
                    Some(reason)
                } else if self.turn_over() {
                    Some(Refused::Turn)
                } else if !self.delivered && self.reader.as_ref().is_some_and(Proof::given_up) {
                    Some(Refused::Cancelled)
                } else {
                    self.held_by_pause(&*inner.host).then_some(Refused::Paused)
                };
        }
        self.stopped.map_or(Ok(()), Err)
    }
    /// Remembers a change of the authorized terms. A request that has not started ends with it. One
    /// that is running only stops if the context or the access was lost, and then for good.
    /// `read` is what the terms were read for: the person may have chosen an open tab meanwhile, and only
    /// the model and the access that come with that choice are no change.
    fn observe(&mut self, read: &Terms, current: Option<&Terms>) {
        let Some(now) = current.filter(|now| *now != read) else {
            return;
        };
        if self.terms != *read && read.leads_to(now) {
            return;
        }
        let change = if read.visible(now) {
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
    /// Decided right after reading the terms. What does not let the question go ends the run.
    fn deliverable(&mut self, current: Option<&Terms>) -> Result<(), Refused> {
        if !self.origin.active() {
            self.stopped = Some(Refused::Revoked);
        } else if self.changed {
            self.stopped = Some(Refused::Changed);
        } else if current.is_none() {
            self.stopped = Some(Refused::Unconfirmed);
        }
        self.stopped.map_or(Ok(()), Err)
    }
    /// Whether this call can still take the question. Only from memory. A refusal here takes nothing, so the
    /// request still waits for another call, unless it is over.
    fn free_for(&mut self, inner: &Inner, recipient: Option<&Proof>) -> Result<(), Refused> {
        self.target.check_recipient(recipient)?;
        self.stop(inner)?;
        if self.sent || self.stage != Stage::Running {
            return Err(Refused::Used);
        }
        if recipient.is_some_and(Proof::given_up) {
            return Err(Refused::Cancelled);
        }
        Ok(())
    }
    /// The only use of a reservation, decided right after reading the terms.
    fn claim(&mut self, current: Option<&Terms>, recipient: Option<&Proof>) -> Result<(Terms, Target), Refused> {
        // First, because a call that may not take it does not end it either.
        let mut called = None;
        if let Target::Tab(pair) = &self.target {
            // Only the turn that called, still running, and if the call left after it was asked for: with the
            // message of this click, or by the person after it. Otherwise the request still waits.
            let asked = |proof: &&Proof| match self.message.as_ref().map(|message| message.step) {
                _ if self.round > 1 && self.duo.tab_call.is_some() => {
                    self.duo.tab_call.as_ref().is_some_and(|call| call.made == proof.made && call.turn == proof.turn)
                }
                Some(Step::Heard { turn, at }) if self.calls => proof.turn == turn && proof.made > at,
                _ => !self.calls && proof.asked > self.clicked,
            };
            called = recipient.filter(asked).map(|proof| proof.turn);
            if called.is_none() || called != pair.to.turn() {
                return Err(Refused::Turn);
            }
        }
        self.deliverable(current)?;
        if called.is_some() {
            self.turn = called;
            self.reader = recipient.cloned();
        }
        self.sent = true;
        Ok((self.terms.clone(), self.target.clone()))
    }
    /// Whether Maestro may write in the tab that answers, now. Only from memory. Only Claude shows what is
    /// already in its box, so only there the message can not mix with something else.
    fn callable(&mut self, inner: &Inner, window: &str) -> Result<Origin, Refused> {
        if self.origin.scope.window != window {
            return Err(Refused::Window);
        }
        if self.stage != Stage::Running {
            return Err(self.ended().unwrap_or(Refused::Used));
        }
        let to = match self.target.conversation() {
            Some(to) if to.origin.scope.agent == Agent::Claude => to.clone(),
            _ => return Err(Refused::Unsupported),
        };
        if !self.calls || self.round != 1 {
            return Err(Refused::Unsupported);
        }
        self.stop(inner)?;
        self.over().map_or(Ok(()), Err)?;
        if self.sent {
            return Err(Refused::Used);
        }
        if to.turn().is_some() {
            return Err(Refused::TabBusy);
        }
        Ok(to.origin.clone())
    }
    fn called(&self, now: Duration) -> Option<Called> {
        let to = self.target.conversation().filter(|_| self.stage == Stage::Running)?;
        Some(match self.message.as_ref()?.step {
            Step::Typed | Step::Torn => Called::Typed,
            Step::Sent(at) if now.saturating_sub(at) < HEARING => Called::Sent,
            Step::Heard { turn, .. } if self.turn.is_some() || to.turn() == Some(turn) => Called::Heard,
            Step::Sent(_) | Step::Heard { .. } => Called::Missed,
        })
    }
    /// Whether what was claimed can still leave.
    fn leaving(&mut self, inner: &Inner) -> Result<(), Refused> {
        self.stop(inner)?;
        if self.stage == Stage::Running {
            Ok(())
        } else {
            Err(Refused::Used)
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
    /// Whether the click of that round still waits. Whoever looks at a late one first already closes it, and
    /// it was not used because of that.
    fn waits(&mut self, round: u8) -> Result<(), Refused> {
        self.lapse_origin_turn();
        if self.stage == Stage::Approved && self.round == round {
            return Ok(());
        }
        Err(self
            .refused
            .filter(|reason| matches!(reason, Refused::Expired | Refused::OriginTurn))
            .unwrap_or(Refused::Used))
    }
    fn owned_by(&self, caller: Caller<'_>) -> Result<(), Refused> {
        let same = match (&self.target, caller) {
            (Target::Isolated(_), Caller::Instance(origin)) => self.origin.instance == origin.instance,
            (Target::Tab(pair), Caller::Tab(from)) => Arc::ptr_eq(&pair.from, from),
            _ => false,
        };
        // An isolated run goes on without the conversation that asked, but only the person gets its answer.
        let there = self.asker.as_ref().is_none_or(|asker| asker.active());
        if same && there && self.linked() {
            Ok(())
        } else {
            Err(Refused::Revoked)
        }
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
fn turn_name(origin: &Origin, session: &str, turn: &str) -> [String; 3] {
    [origin.instance.clone(), session.into(), turn.into()]
}
struct State {
    jobs: HashMap<String, Job>,
    /// A tab can close during the very first reading, before there is a job to cancel.
    openings: HashMap<String, Arc<Conversation>>,
    /// Numbers openings, turns, offers, tickets and readings. Never reused, so none can pass for another one.
    turns: u64,
    /// The turns that are over: the instance, the conversation and the name of each one. What is told again
    /// about them opens nothing.
    ended: HashSet<[String; 3]>,
    /// The calls that a hook already told about: the instance and the name of each one. What is told again
    /// about them gives nothing new.
    told: HashSet<[String; 2]>,
    /// Every ticket that was given. One that is over is never changed for another.
    given: HashSet<String>,
    /// Every code that Maestro wrote in a tab, to keep it out of what it stores and shows.
    codes: HashSet<String>,
    /// Maestro is leaving. Nothing else opens or begins.
    closed: bool,
    order: u64,
}
impl State {
    fn recognizes(&self, opening: &Arc<Conversation>) -> bool {
        self.openings
            .get(&opening.origin.scope.tab)
            .is_some_and(|current| Arc::ptr_eq(current, opening))
    }
    fn revoke_opening(&mut self, tab: &str) {
        if let Some(opening) = self.openings.remove(tab) {
            opening.live.store(false, std::sync::atomic::Ordering::Release);
            self.replace_turn(&opening, None);
        }
    }
    /// An ASK ticket can still identify the conversation for a cached answer after the turn ends.
    fn replace_turn(&mut self, open: &Conversation, next: Option<Turn>) {
        if let Some(name) = next.as_ref().and_then(|next| next.id.clone()) {
            open.heard.lock().unwrap_or_else(PoisonError::into_inner).insert(name);
        }
        let mut turn = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(name) = std::mem::replace(&mut *turn, next).and_then(|old| old.id) {
            self.ended.insert(turn_name(&open.origin, &open.id, &name));
        }
        let mut tickets = open.tickets.lock().unwrap_or_else(PoisonError::into_inner);
        tickets.retain(|ticket| ticket.tool == ASK);
    }
    /// Spends the message that Maestro wrote for that conversation, if this is it. It counts once.
    fn hears(&mut self, open: &Arc<Conversation>, prompt: &str, turn: u64, at: u64) {
        let messages = self
            .jobs
            .values_mut()
            .filter(|job| job.stage == Stage::Running && job.over().is_none())
            .filter(|job| job.target.conversation().is_some_and(|to| Arc::ptr_eq(to, open)))
            .filter_map(|job| job.message.as_mut());
        for message in messages {
            if !matches!(message.step, Step::Heard { .. }) && message.text == prompt.trim() {
                message.step = Step::Heard { turn, at };
            }
        }
    }
    fn is_over(&self, origin: &Origin, session: Option<&str>, turn: Option<&str>) -> bool {
        session
            .zip(turn)
            .is_some_and(|(session, turn)| self.ended.contains(&turn_name(origin, session, turn)))
    }
    /// This conversation starts to take part in a request, in every tab where it is open.
    fn engage(&mut self, conversation: &Conversation) {
        for open in self.openings.values().filter(|open| open.overlaps(conversation)) {
            self.turns += 1;
            open.offer.store(self.turns, std::sync::atomic::Ordering::Release);
        }
    }
    fn open_conversation(&mut self, origin: &Origin, id: Option<&str>) {
        self.revoke_opening(&origin.scope.tab);
        if let Some(id) = id {
            self.turns += 1;
            let opening = Arc::new(Conversation::new(self.turns, origin, id));
            self.openings.insert(origin.scope.tab.clone(), opening);
        }
    }
    fn conversation(&self, origin: &Origin) -> Option<&Arc<Conversation>> {
        let opening = self.openings.get(&origin.scope.tab)?;
        (opening.belongs_to(origin) && opening.active()).then_some(opening)
    }
    /// Whether another request already uses either end of this pair.
    fn busy(&self, id: &str, target: &Target, now: Duration) -> bool {
        let Target::Tab(pair) = target else { return false };
        let mut others = self.jobs.iter().filter(|(other, _)| *other != id);
        others.any(|(_, job)| job.conflicts(&pair.from.origin, Some(&pair.from), target) && job.open(now))
    }
    fn job(&mut self, id: &str) -> Result<&mut Job, Refused> {
        self.jobs.get_mut(id).ok_or(Refused::Unknown)
    }
    fn open(
        &self,
        origin: &Origin,
        asker: Option<&Arc<Conversation>>,
        target: &Target,
        now: Duration,
    ) -> Option<(&String, &Job)> {
        self.jobs
            .iter()
            .find(|(_, j)| j.conflicts(origin, asker, target) && j.open(now))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Permit {
    control: Control,
    id: String,
    round: u8,
}
/// Dropping it without `ended` keeps the slot held: nobody proved that the processes are gone. An open
/// tab has none of Maestro behind the request, so its end is always proven.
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
/// A conversation that the person can choose to answer.
#[derive(PartialEq, Eq)]
pub struct Choice {
    pub opening: u64,
    pub tab: String,
    pub agent: Agent,
    /// It already takes part in another request.
    pub busy: bool,
}
pub struct View {
    pub round: u8,
    pub timeline: Vec<Round>,
    pub pending: bool,
    pub id: String,
    pub stage: Stage,
    pub delivery: Option<Delivery>,
    /// Who asked.
    pub from: Agent,
    /// Who answers.
    pub agent: Agent,
    /// The open tab that answers, and whether it already read the question. While it is `reading`, the
    /// question was taken but the last check did not end yet.
    pub tab: Option<String>,
    pub reading: bool,
    pub read: bool,
    /// Whether Maestro asks that tab, and not the person.
    pub calls: bool,
    /// Where the message that Maestro wrote there is. `None` when it wrote nothing.
    pub called: Option<Called>,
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
    pub round: u8,
    pending: bool,
    pub stage: Stage,
    /// Reservation without a proven end.
    pub held: bool,
    /// Why it stopped or was refused.
    pub reason: Option<Refused>,
}
impl Phase {
    /// Nothing else happens to it.
    pub fn over(&self) -> bool {
        !self.held && !self.pending && matches!(self.stage, Stage::Discarded | Stage::Closed(_))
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
            openings: HashMap::new(),
            turns: 0,
            ended: HashSet::new(),
            told: HashSet::new(),
            given: HashSet::new(),
            codes: HashSet::new(),
            closed: false,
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
        loop {
            let (origin, target, terms) = {
                let mut state = self.state();
                let job = state.job(id)?;
                (job.origin.clone(), job.target.clone(), job.terms.clone())
            };
            let revision = self.0.host.revision();
            // A link that was lost has nothing left to read, so what was shown goes away at once.
            let linked = target.active();
            let current = linked.then(|| self.0.host.current(&origin, &target, &terms)).flatten();
            let (mut state, waited) = match self.0.state.try_lock() {
                Ok(state) => (state, false),
                Err(TryLockError::Poisoned(e)) => (e.into_inner(), false),
                Err(TryLockError::WouldBlock) => (self.state(), true),
            };
            // Never throw away a loss we saw, even if the next reading restores access.
            let job = state.job(id)?;
            // A reading of an earlier selection does not judge the new preview.
            if linked && job.terms.review == terms.review
                && job.terms.roles == terms.roles && job.terms.rounds == terms.rounds
            {
                job.observe(&terms, current.as_ref());
            }
            // The person may have chosen another target meanwhile. Its terms were not read here.
            let same = job.target.same(&target) && job.terms == terms;
            if same && !waited && revision == self.0.host.revision() {
                return Ok((state, current));
            }
        }
    }
    /// Decides right after reading the terms, which happens on another thread: one that does not return must
    /// hold neither the deadline, nor a cancellation, nor the slot. While it waits, `able` tells from memory
    /// whether it still makes sense. Who stops waiting does it under the state, so that the reading that is
    /// left behind decides nothing.
    fn reading<T: Send + 'static>(
        &self,
        id: &str,
        able: impl Fn(&mut Job, &Inner) -> Result<(), Refused> + Clone + Send + 'static,
        decide: impl FnOnce(&mut Job, Option<&Terms>) -> Result<T, Refused> + Send + 'static,
    ) -> Result<T, Refused> {
        let (control, job_id, able_then) = (self.clone(), id.to_string(), able.clone());
        let (tx, done) = mpsc::channel();
        let waiting = Arc::new(());
        let waited = Arc::downgrade(&waiting);
        std::thread::Builder::new()
            .spawn(move || {
                let result = control.enter(&job_id).and_then(|(mut state, current)| {
                    if waited.strong_count() == 0 {
                        return Ok(());
                    }
                    let job = state.job(&job_id)?;
                    let decided = able_then(job, &control.0).and_then(|()| decide(job, current.as_ref()));
                    // Still under the state, so that whoever waits never misses what was decided.
                    let _ = tx.send(decided);
                    Ok(())
                });
                if let Err(reason) = result {
                    let _ = tx.send(Err(reason));
                }
            })
            .map_err(|_| Refused::Unconfirmed)?;
        loop {
            match done.recv_timeout(PACE) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let mut state = self.state();
                    if let Ok(result) = done.try_recv() {
                        return result;
                    }
                    if let Err(reason) = state.job(id).and_then(|job| able(job, &self.0)) {
                        drop(waiting);
                        return Err(reason);
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(Refused::Unconfirmed),
            }
        }
    }
    /// Reads the terms now, so that a loss of access is remembered. It may take as long as the disk.
    pub fn refresh(&self, id: &str) {
        let _ = self.enter(id).map(drop);
    }
    /// What a hook of a tab proves about the conversation that is open in it. In doubt, the proof ends.
    /// Tells whether another conversation, or none, is open there now.
    pub fn hear(&self, origin: &Origin, event: &serde_json::Value) -> bool {
        let text = |key: &str| name_in(event, key);
        // Subagents carry the id of the main conversation.
        if text("agent_id").is_some() {
            return false;
        }
        // It does not tell well who it is about. It may still end something, but it opens nothing.
        let unclear = !event["agent_id"].is_null();
        let id = text("session_id").filter(|id| crate::activity::is_session_id(id));
        let named = text(match origin.scope.agent {
            Agent::Codex => "turn_id",
            _ => "prompt_id",
        });
        let mut state = self.state();
        if state.closed || !origin.active() {
            return false;
        }
        let open = state.conversation(origin).cloned();
        let before = open.as_ref().map(Arc::as_ptr);
        let same = open.as_ref().is_some_and(|open| Some(open.id.as_str()) == id);
        let compacted = same && text("source") == Some("compact");
        match text("hook_event_name") {
            Some("SessionStart") if unclear => {
                if !compacted {
                    state.revoke_opening(&origin.scope.tab);
                }
            }
            Some("UserPromptSubmit") if unclear => {
                if !same {
                    state.revoke_opening(&origin.scope.tab);
                } else if let Some(open) = open.as_ref().filter(|_| !state.is_over(origin, id, named)) {
                    // Another message works there now, so the turn before it is over.
                    let running = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
                    let other = running
                        .as_ref()
                        .is_some_and(|turn| named.is_none() || turn.id.as_deref() != named);
                    drop(running);
                    if other {
                        state.replace_turn(open, None);
                    }
                }
            }
            // It comes late or twice. It says nothing about what runs now.
            Some("UserPromptSubmit") if state.is_over(origin, id, named) => return false,
            Some("UserPromptSubmit") => {
                if !same {
                    state.open_conversation(origin, id);
                }
                state.turns += 1;
                let number = state.turns;
                if let Some(open) = state.conversation(origin).cloned() {
                    let mut turn = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
                    let running = turn
                        .as_mut()
                        .filter(|turn| named.is_some() && turn.id.as_deref() == named);
                    let works = running.as_ref().map_or(number, |turn| turn.number);
                    let prompt = text("prompt").unwrap_or_default();
                    state.hears(&open, prompt, works, number);
                    let asked = if calls(prompt) { number } else { 0 };
                    if let Some(turn) = running {
                        // Another message in the same turn. The phrase counts once in each turn, because
                        // the same message told twice looks the same as another one.
                        if turn.asked == 0 {
                            turn.asked = asked;
                        }
                    } else {
                        drop(turn);
                        let id = named.map(Into::into);
                        state.replace_turn(&open, Some(Turn { number, id, asked }));
                    }
                }
            }
            // Compacting keeps the conversation. Any other start is a new opening, even with the same id.
            Some("SessionStart") if !compacted => state.open_conversation(origin, id),
            // Without its conversation it is still the end of something that runs here.
            Some("Stop" | "StopFailure" | "Interrupt") => {
                if let Some((session, turn)) = id.or(open.as_ref().map(|open| &*open.id)).zip(named) {
                    state.ended.insert(turn_name(origin, session, turn));
                }
                if let Some(open) = open.as_ref().filter(|_| same || id.is_none()) {
                    let other = |turn: &Turn| named.is_some() && turn.id.is_some() && turn.id.as_deref() != named;
                    let running = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
                    let other = running.as_ref().is_some_and(other);
                    drop(running);
                    if !other {
                        state.replace_turn(open, None);
                    }
                }
            }
            Some("SessionEnd") if same || id.is_none() => state.revoke_opening(&origin.scope.tab),
            // Another conversation is working here, and nobody told when it started.
            Some("PreToolUse" | "PermissionRequest") if !same => state.revoke_opening(&origin.scope.tab),
            _ => (),
        }
        before != state.conversation(origin).map(Arc::as_ptr)
    }
    /// The hook that comes before a call tells its turn, and what the person had asked until then. The ticket
    /// ties one to the other, and counts once. A call of Claude does not tell which one it is, so the ticket
    /// goes in the answer of that hook, for the input of that call. Codex already names the call in both.
    /// Only the first time that a call is told gives a ticket: told again, it has what it had, or nothing.
    /// A call that brings a ticket that is over gets no other one. `None` leaves the input as it is.
    pub fn ticket(&self, origin: &Origin, event: &serde_json::Value, tool: &str) -> Option<String> {
        self.told(origin, event, tool, true)
    }
    /// A hook that does not tell well which tool the call is for. The call can not be told again, and what it
    /// had, or brings, does not count any more.
    pub fn spoil(&self, origin: &Origin, event: &serde_json::Value, tool: &str) {
        self.told(origin, event, tool, false);
    }
    fn told(&self, origin: &Origin, event: &serde_json::Value, tool: &str, clear: bool) -> Option<String> {
        let text = |key: &str| name_in(event, key);
        let codex = origin.scope.agent == Agent::Codex;
        let call = text("tool_use_id");
        let mut state = self.state();
        let first = call.is_some_and(|call| state.told.insert([origin.instance.clone(), call.into()]));
        let open = state.conversation(origin)?.clone();
        let named = text(if codex { "turn_id" } else { "prompt_id" });
        let turn = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let turn = turn
            .as_ref()
            .filter(|turn| turn.id.is_some() && turn.id.as_deref() == named);
        // Whoever asks may go on after its turn, but not from a turn that this opening never heard about.
        let heard = open.heard.lock().unwrap_or_else(PoisonError::into_inner);
        let known = turn.is_some() || tool == ASK && named.is_some_and(|named| heard.contains(named));
        let ours = clear && known && event["agent_id"].is_null() && text("session_id") == Some(&*open.id);
        let mut tickets = open.tickets.lock().unwrap_or_else(PoisonError::into_inner);
        // In auto mode Claude may repeat the changed input in another call, and then it ignores another
        // change. It keeps what the person had asked before the first one, which has nothing left.
        let carried = event["tool_input"][TICKET].as_str().filter(|_| !codex);
        let brought = tickets.iter().position(|known| Some(&*known.value) == carried);
        let over = brought.is_none() && carried.is_some_and(|value| state.given.contains(value));
        let had = |known: &Ticket| call.is_some_and(|call| known.calls.iter().any(|had| had == call));
        let again = || tickets.iter().position(had);
        if let Some(at) = brought.or_else(again) {
            let known = &mut tickets[at];
            let same = known.tool == tool && Some(&*known.turn) == named;
            if let Some(call) = call.filter(|_| ours && !over && same) {
                if first {
                    known.calls.push(call.into());
                }
                if known.calls.last().is_some_and(|last| last == call) {
                    return (!codex && brought.is_none()).then(|| known.value.clone());
                }
                // Without a ticket, it is the hook of an earlier call, late. It agrees, and the ticket stays
                // with the last one.
                brought?;
            }
            // In a contradiction neither the call nor the ticket that it brings counts any more.
            tickets.retain(|known| Some(&*known.value) != carried && !had(known));
            return None;
        }
        if !ours || !first || over {
            return None;
        }
        let call = call?.to_string();
        let value = if codex {
            call.clone()
        } else {
            crate::mcp_identity::random_id().ok()?
        };
        state.given.insert(value.clone());
        state.turns += 1;
        tickets.push(Ticket {
            calls: vec![call],
            value: value.clone(),
            tool: tool.into(),
            turn: named?.into(),
            made: state.turns,
            asked: turn.map_or(0, |turn| turn.asked),
        });
        (!codex).then_some(value)
    }
    /// Which conversation and turn made this call. It never assumes the ones that are open now: the call has
    /// to tell them.
    pub fn prove(&self, origin: &Origin, tool: &str, ticket: Option<&str>, meta: &serde_json::Value) -> Option<Proof> {
        let state = self.state();
        let open = state.conversation(origin)?;
        let codex = origin.scope.agent == Agent::Codex;
        let carried = if codex { meta["callId"].as_str() } else { ticket };
        let turn = open.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let mut tickets = open.tickets.lock().unwrap_or_else(PoisonError::into_inner);
        let at = tickets.iter().position(|known| Some(&*known.value) == carried)?;
        let ticket = tickets.swap_remove(at);
        // Codex tells the turn again in the call. It has to be the one of the hook, also for whoever asks.
        let agrees =
            || names(meta, &open.id) && meta["x-codex-turn-metadata"]["turn_id"].as_str() == Some(&*ticket.turn);
        let turn = turn.as_ref().filter(|turn| turn.id.as_deref() == Some(&*ticket.turn));
        let proven = ticket.tool == tool && (tool == ASK || turn.is_some()) && (!codex || agrees());
        proven.then(|| Proof {
            conversation: open.clone(),
            turn: turn.map_or(0, |turn| turn.number),
            asked: ticket.asked,
            made: ticket.made,
            gone: Gone::default(),
        })
    }
    /// Marks this moment among the calls: `Proof::after` tells which ones left later.
    pub fn moment(&self) -> u64 {
        let mut state = self.state();
        state.turns += 1;
        state.turns
    }
    /// A tab pair or an exact review lost one of its conversations since the last check.
    pub fn lost(&self) -> Vec<String> {
        let mut state = self.state();
        let lost = state
            .jobs
            .iter_mut()
            .filter(|(_, job)| !job.told && (!job.target.active() || !job.review_open()));
        lost.map(|(id, job)| {
            job.told = true;
            id.clone()
        })
        .collect()
    }
    /// Where the requests that any of these tabs takes part in were asked.
    pub fn askers(&self, tabs: &[String]) -> HashSet<(String, String)> {
        let state = self.state();
        let ends = |job: &Job| match &job.target {
            Target::Tab(pair) => [&pair.from, &pair.to]
                .iter()
                .any(|end| tabs.contains(&end.origin.scope.tab)),
            Target::Isolated(_) => tabs.contains(&job.origin.scope.tab),
        };
        let touched = state.jobs.values().filter(|job| ends(job));
        touched
            .map(|job| (job.origin.scope.window.clone(), job.origin.scope.tab.clone()))
            .collect()
    }
    /// The requests that still wait for the click.
    pub fn proposed(&self) -> Vec<String> {
        let state = self.state();
        let waiting = state.jobs.iter().filter(|(_, job)| job.stage == Stage::Proposed);
        waiting.map(|(id, _)| id.clone()).collect()
    }
    pub fn asked_by(&self, id: &str) -> Option<Agent> {
        self.state().jobs.get(id).map(|job| job.origin.scope.agent)
    }
    /// Who was authorized to answer.
    pub fn target(&self, id: &str) -> Option<Target> {
        self.state().jobs.get(id).map(|job| job.target.clone())
    }
    /// The version that the person chose, and its branch.
    pub fn reviewed(&self, id: &str) -> Option<(Arc<Review>, String)> {
        let state = self.state();
        let terms = &state.jobs.get(id)?.terms;
        Some((terms.review.clone()?, terms.version.clone()))
    }
    /// The terms of an exact review.
    pub fn versioned(&self, id: &str) -> Option<Terms> {
        let state = self.state();
        let terms = &state.jobs.get(id)?.terms;
        terms.review.is_some().then(|| terms.clone())
    }
    /// Who calls for an answer. A request that went to a tab belongs to the conversation that asked.
    pub fn caller<'a>(&self, id: &str, origin: &'a Origin, asker: Option<&'a Arc<Conversation>>) -> Caller<'a> {
        let tab = self.target(id).is_some_and(|target| target.tab().is_some());
        asker.filter(|_| tab).map_or(Caller::Instance(origin), Caller::Tab)
    }
    /// The conversation that is open in a tab now. `None` when no hook proves one.
    pub fn conversation(&self, origin: &Origin) -> Option<Arc<Conversation>> {
        self.state().conversation(origin).cloned()
    }
    #[cfg(test)]
    pub fn propose(&self, origin: &Origin, target: Target, terms: Terms) -> Result<String, Refused> {
        self.propose_for(origin, self.conversation(origin).as_ref(), target, terms, None)
    }
    /// `asker` is the conversation that was open when the call arrived. If it ends meanwhile, the one that
    /// came after it does not take its place.
    pub fn propose_for(
        &self,
        origin: &Origin,
        asker: Option<&Arc<Conversation>>,
        target: Target,
        terms: Terms,
        proof: Option<&Proof>,
    ) -> Result<String, Refused> {
        let left = || asker.is_some_and(|asker| !asker.active());
        if origin.scope.edition != PERSONAL {
            return Err(Refused::Edition);
        }
        if !terms.valid() || !target.valid(origin) {
            return Err(Refused::Invalid);
        }
        if let Target::Tab(pair) = &target {
            let state = self.state();
            if !state.recognizes(&pair.from) || !state.recognizes(&pair.to) {
                return Err(Refused::Revoked);
            }
        }
        self.0.clock.today().map_err(|_| Refused::Unsupported)?;
        match self.0.host.current(origin, &target, &terms) {
            Some(current) if current == terms => (),
            Some(_) => return Err(Refused::Changed),
            None => return Err(Refused::Unconfirmed),
        }
        if !origin.active() || !target.active() || left() {
            return Err(Refused::Revoked);
        }
        let mut state = self.state();
        let tab = &origin.scope.tab;
        let waiting = state
            .open(origin, asker, &target, self.0.clock.elapsed())
            .filter(|(_, j)| !j.held);
        let mut known: Vec<_> = waiting.into_iter().map(|(id, _)| id.clone()).collect();
        // Nothing tells that the reviewed version changed after the answer.
        let reviewed = |job: &Job| job.origin.scope.tab == *tab && job.answer.is_some() && job.terms.review.is_some();
        known.extend(state.jobs.iter().filter(|(_, job)| reviewed(job)).map(|(id, _)| id.clone()));
        for id in known {
            // An outdated request can no longer be used, so it must not hold the tab.
            drop(state);
            state = self.enter(&id).map_or_else(|_| self.state(), |(state, _)| state);
        }
        if state.closed || !target.active() || left() {
            return Err(Refused::Revoked);
        }
        let now = self.0.clock.elapsed();
        // Neither a request nor an answer passes to another conversation of the same tab.
        let same = |job: &Job| {
            job.origin.instance == origin.instance
                && job.asker.as_ref().map(Arc::as_ptr) == asker.map(Arc::as_ptr)
                && job.asks(&target, &terms)
                && job.over().is_none()
        };
        // A new turn can arrive before the next poll closes an old proposal or assessment.
        for job in state.jobs.values_mut().filter(|job| job.origin.instance == origin.instance) {
            job.lapse(&self.0);
        }
        // Do not let a cached answer bypass a busy conversation, including a reverse request.
        let open = state.open(origin, asker, &target, now);
        if let Some((_, pending)) = open
            && (matches!(target, Target::Tab(_)) || matches!(pending.target, Target::Tab(_)))
            && !same(pending)
        {
            return Err(Refused::TabBusy);
        }
        // The same question again gets the answer that is already here.
        let ended = |job: &Job| job.target.held_by_pause(&*self.0.host, job.pauses);
        let done = |job: &Job| job.stage == Stage::Closed(Status::Done) && same(job) && !ended(job);
        if let Some((id, _)) = state.jobs.iter().find(|(_, job)| done(job)) {
            return Ok(id.clone());
        }
        // The hook can precede Stop even when the MCP call or its preparation finishes afterwards.
        if proof.is_some_and(|p| p.conversation().turn() != Some(p.turn)) {
            return Err(Refused::OriginTurn);
        }
        if let Some((id, job)) = open {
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
            duo: duo::Duo::new(proof),
            origin: origin.clone(),
            asker: asker.cloned(),
            target,
            terms,
            first: None,
            turn: None,
            reader: None,
            delivered: false,
            calls: false,
            message: None,
            clicked: 0,
            pauses: 0,
            told: false,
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
        if let Some(asker) = asker {
            state.engage(asker);
        }
        Ok(id)
    }
    /// Changing the preview grants nothing. Reading Git holds neither the requests nor the ledger.
    pub fn select(&self, id: &str, window: &str, kind: Option<Kind>) -> Result<(), Refused> {
        let proposed = || {
            let (mut state, current) = self.enter(id)?;
            let job = state.job(id)?;
            job.lapse(&self.0);
            if job.origin.scope.window != window {
                return Err(Refused::Window);
            }
            if job.stage != Stage::Proposed {
                return Err(job.ended().unwrap_or(Refused::Used));
            }
            if !job.asker.as_ref().is_some_and(|asker| asker.active()) {
                return Err(Refused::Revoked);
            }
            current.ok_or(Refused::Unconfirmed)?;
            Ok(state)
        };
        let terms = proposed()?.job(id)?.terms.clone();
        let review = kind
            .map(|k| Review::read(&terms, k))
            .transpose()
            .map_err(|_| Refused::Unconfirmed)?;
        let mut state = proposed()?;
        let job = state.job(id)?;
        if job.terms != terms {
            return Err(Refused::Changed);
        }
        job.terms.review = review.map(Arc::new);
        Ok(())
    }

    pub fn confirm_review(
        &self,
        id: &str,
        window: &str,
        opening: Option<u64>,
        calls: bool,
        key: &str,
    ) -> Result<Permit, Refused> {
        self.confirm_plan(id, window, opening, calls, Plan::single(Some(key)))
    }

    pub fn confirm_plan(
        &self, id: &str, window: &str, opening: Option<u64>, calls: bool, plan: Plan<'_>,
    ) -> Result<Permit, Refused> {
        match opening {
            Some(opening) => self.confirm_tab(id, window, opening, calls, plan),
            None => self.approve(id, window, self.0.host.pauses(), None, false, plan),
        }
    }

    pub fn confirm(&self, id: &str, window: &str) -> Result<Permit, Refused> {
        self.approve(id, window, self.0.host.pauses(), None, false, Plan::single(None))
    }
    /// The same click, sent to a conversation that is open in another tab. A choice that is refused
    /// leaves the request waiting for another one.
    pub fn confirm_to(&self, id: &str, window: &str, opening: u64) -> Result<Permit, Refused> {
        self.confirm_tab(id, window, opening, false, Plan::single(None))
    }
    /// The same, and Maestro asks that tab for the person. Only Claude has a box that Maestro can read.
    pub fn confirm_calling(&self, id: &str, window: &str, opening: u64) -> Result<Permit, Refused> {
        self.confirm_tab(id, window, opening, true, Plan::single(None))
    }
    fn confirm_tab(&self, id: &str, window: &str, opening: u64, calls: bool, plan: Plan<'_>) -> Result<Permit, Refused> {
        // Before reading the terms, which may take longer than a pause.
        let pauses = self.0.host.pauses();
        // This click never counts, even if the pause ends meanwhile. Another one may.
        if self.0.host.paused() {
            return Err(Refused::Paused);
        }
        let (origin, asked, target) = {
            let mut state = self.state();
            let to = state.openings.values().find(|open| open.offer() == opening).cloned();
            let job = state.job(id)?;
            if job.origin.scope.window != window {
                return Err(Refused::Window);
            }
            if job.stage != Stage::Proposed {
                return Err(job.ended().unwrap_or(Refused::Used));
            }
            let from = job.asker.clone().filter(|from| from.active());
            let (from, to) = from.zip(to).ok_or(Refused::Revoked)?;
            if to.origin.scope.window != window {
                return Err(Refused::Window);
            }
            if calls && to.origin.scope.agent != Agent::Claude {
                return Err(Refused::Unsupported);
            }
            let target = Target::Tab(TabPair { from, to });
            if !target.valid(&job.origin) {
                return Err(Refused::Invalid);
            }
            (job.origin.clone(), job.terms.clone(), target)
        };
        let current = self.0.host.current(&origin, &target, &asked);
        let terms = current.ok_or(Refused::Unconfirmed)?;
        if !asked.leads_to(&terms) {
            return Err(Refused::Changed);
        }
        self.approve(id, window, pauses, Some((target, terms, opening)), calls, plan)
    }
    /// The tab where Maestro may write for the person, if both tabs still have the access of the click. It reads
    /// the terms, so no lock may be held here. A loss is remembered for good, even if the access comes back. The
    /// number tells later whether anything changed since this reading.
    pub fn callee(&self, id: &str, window: &str) -> Result<(Origin, u64), Refused> {
        let to = self.state().job(id)?.callable(&self.0, window)?;
        let revision = self.0.host.revision();
        let window = window.to_string();
        self.reading(
            id,
            move |job, inner| job.callable(inner, &window).map(drop),
            // Not knowing it now is no loss, but nothing is written.
            |_, current| current.map(drop).ok_or(Refused::Unconfirmed),
        )?;
        Ok((to, revision))
    }
    /// The message for that tab, right before it is written there. Only one for each click. `now` is asked last,
    /// with nothing left to wait for, so what changes in the meantime still counts.
    pub fn message(&self, id: &str, window: &str, now: &dyn Fn() -> Result<(), Refused>) -> Result<String, Refused> {
        let code = crate::mcp_identity::random_code().map_err(|_| Refused::Storage)?;
        let mut state = self.state();
        let job = state.job(id)?;
        job.callable(&self.0, window)?;
        if job.message.is_some() {
            return Err(Refused::Used);
        }
        now()?;
        let text = format!("{CALL} Código {code}.");
        job.message = Some(Message {
            text: text.clone(),
            step: Step::Typed,
            told: None,
        });
        state.codes.insert(code);
        Ok(text)
    }
    /// Another click of the person, who asks that tab instead of Maestro. Only while Maestro wrote nothing there,
    /// and only what the person sends from here on counts.
    pub fn by_hand(&self, id: &str, window: &str) -> Result<(), Refused> {
        let mut state = self.state();
        let clicked = state.turns;
        let job = state.job(id)?;
        if job.origin.scope.window != window {
            return Err(Refused::Window);
        }
        if job.stage != Stage::Running {
            return Err(job.ended().unwrap_or(Refused::Used));
        }
        job.stop(&self.0)?;
        job.over().map_or(Ok(()), Err)?;
        if job.round != 1 || !job.calls || job.message.is_some() || job.sent {
            return Err(Refused::Used);
        }
        job.calls = false;
        job.clicked = clicked;
        Ok(())
    }
    /// Whether only the message of Maestro counts for that request.
    pub fn calls(&self, id: &str) -> bool {
        self.state().job(id).is_ok_and(|job| job.calls)
    }
    /// The codes that Maestro wrote since it opened.
    pub fn codes(&self) -> HashSet<String> {
        self.state().codes.clone()
    }
    /// Right before the Enter that sends it. It counts as sent from here on, because the other tab may start
    /// before the terminal returns. `seen` is all that the box of that tab shows: only the message itself may go.
    /// `now` is asked last, as in `message`.
    pub fn press(
        &self,
        id: &str,
        window: &str,
        seen: &str,
        now: &dyn Fn() -> Result<(), Refused>,
    ) -> Result<(), Refused> {
        let mut state = self.state();
        let sent = self.0.clock.elapsed();
        let job = state.job(id)?;
        job.callable(&self.0, window)?;
        let message = job.message.as_mut().filter(|message| message.step == Step::Typed);
        let message = message.ok_or(Refused::Used)?;
        if message.text != seen {
            return Err(Refused::NotReady);
        }
        now()?;
        message.step = Step::Sent(sent);
        Ok(())
    }
    /// The terminal failed after that. The message may be there, but Maestro does not go on.
    pub fn tear(&self, id: &str) {
        if let Ok(job) = self.state().job(id)
            && let Some(message) = &mut job.message
            && !matches!(message.step, Step::Heard { .. })
        {
            message.step = Step::Torn;
        }
    }
    /// The requests whose message is in another place since the last time this was asked.
    pub fn moved(&self) -> Vec<String> {
        let now = self.0.clock.elapsed();
        let mut state = self.state();
        let moved = state.jobs.iter_mut().filter_map(|(id, job)| {
            let called = job.called(now);
            let message = job.message.as_mut().filter(|message| message.told != called)?;
            message.told = called;
            Some(id.clone())
        });
        moved.collect()
    }
    /// The conversations that may receive a request that still waits for the click. `None` when the one
    /// that asked is not proven.
    pub fn choices(&self, id: &str) -> Option<Vec<Choice>> {
        let now = self.0.clock.elapsed();
        let state = self.state();
        let job = state.jobs.get(id).filter(|job| job.stage == Stage::Proposed)?;
        let from = job.asker.as_ref().filter(|from| from.active())?;
        let mut open: Vec<_> = state.openings.values().collect();
        open.sort_by_key(|open| open.number);
        let found = open
            .into_iter()
            .filter(|to| to.active() && to.origin.scope.window == job.origin.scope.window)
            .filter_map(|to| {
                let target = Target::Tab(TabPair {
                    from: from.clone(),
                    to: to.clone(),
                });
                target.valid(&job.origin).then(|| Choice {
                    opening: to.offer(),
                    tab: to.origin.scope.tab.clone(),
                    agent: to.origin.scope.agent,
                    busy: state.busy(id, &target, now),
                })
            })
            .collect();
        Some(found)
    }
    fn approve(
        &self,
        id: &str,
        window: &str,
        pauses: u64,
        choice: Option<(Target, Terms, u64)>,
        calls: bool,
        plan: Plan<'_>,
    ) -> Result<Permit, Refused> {
        let (mut state, current) = self.enter(id)?;
        let now = self.0.clock.elapsed();
        let job = state.job(id)?;
        job.lapse(&self.0);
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
        let review = job.terms.review.as_deref();
        if review.map(|v| v.key.as_str()) != plan.key || review.is_some_and(|v| v.files.is_empty()) {
            return Err(Refused::Changed);
        }
        if !(1..=ROUNDS).contains(&plan.rounds)
            || plan.rounds > 1 && (review.is_none() || job.duo.origin_turn.is_none())
            || plan.reverse && !has_analysis(&job.terms.question)
        {
            return Err(Refused::Invalid);
        }
        if plan.rounds > 1 && (self.0.host.paused() || pauses != self.0.host.pauses()) {
            return Err(Refused::Paused);
        }
        if choice.is_none() && review.is_some_and(|v| !v.quotable) {
            return Err(Refused::Invalid);
        }
        if let Some((target, terms, opening)) = &choice {
            if terms.review != job.terms.review {
                return Err(Refused::Changed);
            }
            if review.is_some_and(|v| !v.fits) {
                return Err(Refused::Invalid);
            }
            // It may have closed or been taken while the terms were read.
            let Target::Tab(pair) = target else {
                return Err(Refused::Invalid);
            };
            if !target.active() || !state.recognizes(&pair.from) || !state.recognizes(&pair.to) {
                return Err(Refused::Revoked);
            }
            if state.busy(id, target, now) || pair.to.offer() != *opening {
                return Err(Refused::TabBusy);
            }
            state.engage(&pair.to);
        }
        let clicked = state.turns;
        let job = state.job(id)?;
        if let Some((target, terms, _)) = choice {
            let asked = std::mem::replace(&mut job.terms, terms);
            job.first = Some((std::mem::replace(&mut job.target, target), asked));
        }
        if plan.reverse || plan.rounds > 1 {
            job.first.get_or_insert_with(|| (job.target.clone(), job.terms.clone()));
            if plan.reverse {
                job.terms.roles.swap(0, 1);
            }
            job.terms.rounds = plan.rounds;
        }
        job.stage = Stage::Approved;
        job.since = now;
        job.clicked = clicked;
        job.calls = calls;
        job.pauses = pauses;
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
    /// Maestro is leaving. Every conversation ends here, and with it whatever was asked, is being read or
    /// answered, or did not go back yet. No other one opens.
    pub fn close(&self) {
        let mut state = self.state();
        state.closed = true;
        let tabs: Vec<_> = state.openings.keys().cloned().collect();
        for tab in tabs {
            state.revoke_opening(&tab);
        }
        for job in state.jobs.values_mut() {
            match job.stage {
                Stage::Proposed | Stage::Approved => job.stage = Stage::Discarded,
                Stage::Running => (),
                _ => continue,
            }
            job.stopped.get_or_insert(Refused::Cancelled);
        }
    }
    /// A new round of the same terms, without another click.
    #[cfg(test)]
    pub fn next(&self, id: &str, origin: &Origin) -> Result<Permit, Refused> {
        self.next_for(id, Caller::Instance(origin))
    }
    fn next_for(&self, id: &str, caller: Caller<'_>) -> Result<Permit, Refused> {
        let (mut state, current) = self.enter(id)?;
        let now = self.0.clock.elapsed();
        let request = state.jobs.get(id).ok_or(Refused::Unknown)?;
        request.owned_by(caller)?;
        let busy = state.jobs.iter().any(|(other, job)| {
            other != id && job.open(now) && job.conflicts(&request.origin, request.asker.as_ref(), &request.target)
        });
        let job = state.job(id)?;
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
        if current.is_none() {
            return Err(Refused::Unconfirmed);
        }
        // The tab may already have another request, since the previous answer is kept beside it.
        if busy {
            return Err(Refused::TabBusy);
        }
        if self.0.host.paused() || job.held_by_pause(&*self.0.host) {
            return Err(Refused::Paused);
        }
        if job.duo.origin_turn.is_some() {
            if let Some(reason) = job.continuation_error(&self.0) {
                return Err(reason);
            }
            let question = job.clarification().ok_or(Refused::Invalid)?;
            job.duo.first = job.timeline().pop();
            job.duo.until = None;
            job.duo.assessment = None;
            job.terms.question = question;
            job.delivery = None;
            job.delivered = false;
            job.reader = None;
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
    #[cfg(test)]
    pub fn collect(&self, id: &str, origin: &Origin) -> Result<String, Refused> {
        self.collect_for(id, Caller::Instance(origin))
    }
    pub fn collect_for(&self, id: &str, caller: Caller<'_>) -> Result<String, Refused> {
        let (mut state, current) = self.enter(id)?;
        let job = state.job(id)?;
        job.owned_by(caller)?;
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
        if job.return_paused(&*self.0.host) {
            return Err(Refused::Paused);
        }
        Ok(text.clone())
    }
    #[cfg(test)]
    pub fn can_return(&self, id: &str, origin: &Origin, revision: u64) -> Result<(), Refused> {
        self.can_return_to(id, Caller::Instance(origin), revision)
    }
    /// Run on the worker covered by the HTTP deadline, after collecting and formatting the answer.
    pub fn can_return_to(&self, id: &str, caller: Caller<'_>, revision: u64) -> Result<(), Refused> {
        if self.state().job(id)?.terms.review.is_some() {
            let (_state, current) = self.enter(id)?;
            current.ok_or(Refused::Unconfirmed)?;
        }
        self.ready_to_return(id, caller, revision, None)
    }
    /// The HTTP thread may have waited after collection. Only memory under the calls lock.
    pub fn ready_to_return(&self, id: &str, caller: Caller<'_>, revision: u64, round: Option<u8>) -> Result<(), Refused> {
        let mut state = self.state();
        let job = state.job(id)?;
        job.owned_by(caller)?;
        if let Some(reason) = job.over() {
            return Err(reason);
        }
        // Replaying a delivered report in its conversation is not a continuation of the original turn.
        if job.delivery != Some(Delivery::Returned)
            && job.terms.rounds > 1
            && job.duo.origin_turn.is_some()
            && let Some(reason) = job.continuation_error(&self.0)
        {
            return Err(reason);
        }
        if job.stage != Stage::Closed(Status::Done) || job.answer.is_none() || round.is_some_and(|r| r != job.round) {
            return Err(Refused::NotReady);
        }
        if job.return_paused(&*self.0.host) {
            return Err(Refused::Paused);
        }
        if revision != self.0.host.revision() {
            return Err(Refused::Unconfirmed);
        }
        Ok(())
    }
    pub fn delivery(&self, id: &str, round: u8, status: Delivery) -> bool {
        let mut state = self.state();
        let Ok(job) = state.job(id) else { return false };
        if job.forgotten || job.round != round
            || job.delivery == Some(Delivery::Returned)
            || (job.delivery == Some(Delivery::Uncertain) && status != Delivery::Returned)
        {
            return false;
        }
        job.delivery = Some(status);
        if status != Delivery::Returned && job.between_rounds() {
            job.stopped = Some(match status {
                Delivery::Kept(reason) => reason,
                _ => Refused::Unconfirmed,
            });
        }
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
        job.lapse(&self.0);
        let content = current
            .as_ref()
            .filter(|now| job.target.active() && job.review_open() && job.terms.visible(now))
            .map(|now| Content {
                terms: job.terms.clone(),
                current: !job.changed && *now == job.terms,
                answer: job.answer.clone(),
                gaps: job.gaps.clone(),
                cause: job.cause,
            });
        Some(View {
            round: job.round,
            timeline: if content.is_some() { job.timeline() } else { vec![] },
            pending: job.between_rounds(),
            stage: job.stage,
            delivery: job.answer.as_ref().and(job.delivery),
            from: job.origin.scope.agent,
            agent: job.target.agent(),
            tab: job.target.tab().map(Into::into),
            reading: job.turn.is_some() && !job.delivered && job.stage == Stage::Running,
            read: job.delivered,
            calls: job.calls,
            called: job.called(now),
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
        job.lapse(&self.0);
        Some(Phase {
            round: job.round,
            pending: job.between_rounds(),
            stage: job.stage,
            held: job.held,
            reason: job.ended(),
        })
    }
    /// A single run survives the caller. A pair needs the last waiting call for its assessment.
    pub fn withdraw(&self, id: &str) {
        let mut state = self.state();
        let Ok(job) = state.job(id) else { return };
        if job.stage == Stage::Proposed {
            job.discard(Refused::Cancelled);
        } else if job.round == 1 && job.terms.rounds == 2 && job.delivery != Some(Delivery::Returned) {
            job.stopped.get_or_insert(Refused::Cancelled);
            if job.stage == Stage::Approved {
                job.discard(Refused::Cancelled);
            }
        }
    }
    /// The person closed the tab. Everything about it goes away, but a run keeps its slot, hidden, until
    /// its end is proven.
    pub fn forget(&self, tab: &str) {
        let mut state = self.state();
        state.revoke_opening(tab);
        state.jobs.retain(|_, job| {
            let destination = matches!(&job.target, Target::Tab(pair) if pair.to.origin.scope.tab == tab);
            if job.origin.scope.tab != tab && !destination {
                return true;
            }
            job.stopped.get_or_insert(Refused::Cancelled);
            job.forgotten = true;
            job.answer = None;
            job.duo = duo::Duo::default();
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
        job.waits(self.round)?;
        if !job.linked() {
            return Err(Refused::Revoked);
        }
        if job.late(self.control.0.clock.elapsed()) {
            // Whoever gives it back after this keeps the reason.
            job.discard(Refused::Expired);
            return Err(Refused::Expired);
        }
        Ok(())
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
        if !job.target.active() {
            return Err(Refused::Revoked);
        }
        job.lapse_origin_turn();
        if let Some(reason @ (Refused::Expired | Refused::OriginTurn)) = job.refused {
            return Err(reason);
        }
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
        job.waits(self.round)?;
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
        let proven = job.target.tab().is_some();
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
            proven,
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
        let (target, pauses, duo) = {
            // It may have waited for another use of the disk. Stopped meanwhile, it spends nothing.
            let mut state = self.control.state();
            let job = state.job(&self.id)?;
            job.stop(&self.control.0)?;
            job.over().map_or(Ok(()), Err)?;
            (job.target.clone(), job.pauses, job.terms.rounds == 2 && job.duo.origin_turn.is_some())
        };
        let ledger = match ledger {
            Some(ledger) => ledger,
            none => none.insert(Ledger::open(&self.control.0.dir)?),
        };
        ledger.reserve(row, || {
            timely()?;
            if duo {
                // Opening or reading the record can block. Count nothing until the same version,
                // both conversations, active calls, pause and deadline have survived that wait.
                let (mut state, current) = self.control.enter(&self.id)?;
                let job = state.job(&self.id)?;
                job.stop(&self.control.0)?;
                job.deliverable(current.as_ref())?;
                return timely();
            }
            if !target.active() {
                return Err(Refused::Revoked);
            }
            if target.held_by_pause(&*self.control.0.host, pauses) {
                return Err(Refused::Paused);
            }
            // The slot is held, but the first reservation has not been written yet.
            // A single round no longer needs its origin turn once this check passes.
            let mut state = self.control.state();
            if state.job(&self.id)?.first_turn_ended() {
                return Err(Refused::OriginTurn);
            }
            timely()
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
        self.send_to(None, effect)
    }
    pub fn send_to<T>(
        &self,
        recipient: Option<&Proof>,
        effect: impl FnOnce(&Terms, &Target) -> T,
    ) -> Result<T, Refused> {
        let (recipient, taker) = (recipient.cloned(), recipient.cloned());
        let (terms, target) = self.control.reading(
            &self.id,
            move |job, inner| job.free_for(inner, recipient.as_ref()),
            move |job, current| job.claim(current, taker.as_ref()),
        )?;
        // Without holding the mutex: a slow send must not prevent a cancellation.
        if !target.active() {
            return Err(Refused::Revoked);
        }
        Ok(effect(&terms, &target))
    }
    /// For an effect that only prepared what leaves: the access may have been lost since it was claimed. When
    /// it passes, it leaves, and nothing that comes later takes it back. So nothing may wait after this.
    pub fn confirm(&self) -> Result<(), Refused> {
        self.control.reading(&self.id, Job::leaving, |job, current| {
            job.deliverable(current)?;
            job.delivered = true;
            Ok(())
        })
    }
    pub fn check(&self) -> Result<(), Refused> {
        self.control.state().job(&self.id)?.stop(&self.control.0)
    }
    /// Reads the terms once more: an answer that arrives together with the loss of access is refused.
    pub fn finish(&self, outcome: Outcome) -> Result<(), Refused> {
        self.finish_from(None, outcome)
    }
    pub fn finish_from(&self, recipient: Option<&Proof>, outcome: Outcome) -> Result<(), Refused> {
        let (status, result) = self.settle(recipient, outcome)?;
        Control::record(&mut self.control.ledger(), &self.id, self.round, |row| {
            row.state = status
        });
        result
    }
    /// The same, without waiting for the record. Letting go of the run writes how it ended.
    pub fn settle_from(&self, recipient: Option<&Proof>, outcome: Outcome) -> Result<(), Refused> {
        self.settle(recipient, outcome)?.1
    }
    fn settle(&self, recipient: Option<&Proof>, outcome: Outcome) -> Result<(Status, Result<(), Refused>), Refused> {
        if self.check().is_ok() {
            self.reread();
        }
        let mut state = self.control.state();
        let job = state.job(&self.id)?;
        job.target.check_recipient(recipient)?;
        if job.stage != Stage::Running {
            return Err(Refused::Used);
        }
        if recipient.is_some_and(|proof| Some(proof.turn) != job.turn) {
            return Err(Refused::Turn);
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
            if job.duo.origin_turn.is_some() && job.gaps.is_empty() && job.over().is_none() {
                job.duo.until = Some(self.control.elapsed() + CLICK);
                if job.round == 1 && job.terms.rounds > 1 {
                    job.duo.tab_call = recipient.cloned();
                }
            }
            let tab = job.origin.scope.tab.clone();
            state.jobs.retain(|id, j| *id == self.id || j.origin.scope.tab != tab);
        }
        Ok((status, result))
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
