//! Runs one authorized consultation from beginning to end, on its own thread. It owns the
//! reservation, the process group, the use of the folder and the material, and releases them
//! together, only after the end of the whole group is proven.
use crate::agent_requests::{Cause, Change, Control, Order, Outcome, Permit, Refused, Running, Target, Terms};
use crate::mcp_identity::Agent;
use crate::worktree_close::{self, Usage};
use std::{
    collections::HashMap,
    io::Write,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};

#[cfg_attr(not(any(test, windows)), expect(dead_code, reason = "only Windows starts a process"))]
pub enum Event {
    Line(Vec<u8>),
    /// Nothing arrived within the wait.
    Quiet,
    /// The output ended. It says nothing about the processes.
    Closed,
    /// More output than the limit.
    Flood,
}
/// A contained group of processes.
pub trait Process: Send {
    fn input(&mut self) -> &mut Option<Box<dyn Write + Send>>;
    fn next(&mut self, wait: Duration) -> Event;
    /// Whether the main process succeeded, once it left. Its children may still be running.
    fn exit(&mut self) -> Option<bool>;
    /// Only the end of the error output, to identify the cause. Never shown or written.
    fn errors(&self) -> Vec<u8>;
    /// Ends the whole group. `true` only when its end is proven. It can be repeated.
    fn end(&mut self) -> bool;
}
pub struct Unstarted {
    pub cause: Cause,
    /// Created, but unable to run. Its end still has to be proven.
    pub left: Option<Box<dyn Process>>,
}
pub struct Output {
    pub lines: Vec<Vec<u8>>,
    pub errors: Vec<u8>,
}
/// What the consulted agent answered, already checked by its adapter.
pub struct Verdict {
    pub outcome: Outcome,
    /// The project changed under what was read.
    pub outdated: bool,
}
/// One consultation of one agent. It is dropped after the end is proven, with everything it keeps.
pub trait Consultant: Send + 'static {
    fn agent(&self) -> Agent;
    /// Everything that can fail without spending one of the uses of the day.
    /// `alive` tells whether the click still counts.
    fn check(&mut self, order: &Order, alive: &dyn Fn() -> bool) -> Result<(), Cause>;
    /// Hold the same checkout that was checked, even when the tab uses an alias.
    fn folder<'a>(&'a self, order: &'a Order) -> Result<&'a str, Cause> {
        Ok(&order.terms.root)
    }
    /// After the reservation, with the folder protected. No process of the agent exists yet.
    fn prepare(&mut self, order: &Order, alive: &dyn Fn() -> bool) -> Result<(), Cause>;
    /// Creates the process, contained. The question is never part of the command line.
    fn start(&mut self, order: &Order) -> Result<Box<dyn Process>, Unstarted>;
    /// Checks the real policy of the running process, still without the question.
    fn policy(&mut self, process: &mut dyn Process, alive: &dyn Fn() -> bool) -> Result<(), Cause>;
    fn question(&self, order: &Order) -> Vec<u8>;
    fn read(&mut self, output: Output) -> Verdict;
    /// Why the agent left with an error. What it wrote is never an answer then.
    fn failed(&self, _: &Output) -> Cause {
        Cause::Exit
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum NotStarted {
    Refused(Refused),
    /// Another consultation is in the way. The click still counts, and comes back.
    Busy(Refused, Permit),
    Failed(Cause),
    /// Maestro is leaving.
    Closing,
}
impl From<Refused> for NotStarted {
    fn from(reason: Refused) -> Self {
        Self::Refused(reason)
    }
}

/// How often the executor looks at the control while it waits.
const PACE: Duration = Duration::from_millis(100);
/// For what the main process wrote right before leaving, and for the question to be fully delivered.
const DRAIN: Duration = Duration::from_secs(2);
/// The longest interval between two attempts to prove the end.
const RETRY: Duration = Duration::from_secs(5);
/// How often the terms are read again.
const READ: Duration = Duration::from_secs(1);
/// How long leaving the app waits for the proof.
const LEAVE: Duration = Duration::from_secs(5);

#[derive(Clone, Default)]
pub struct Runner(Arc<(Mutex<Runs>, Condvar)>);
#[derive(Default)]
struct Runs {
    /// Each one by its own number: a round may start before the thread of the previous one is gone.
    live: HashMap<u64, (String, Control)>,
    last: u64,
    closing: bool,
}
impl Runner {
    /// Returns once the reservation is on disk, or with the reason why nothing was spent.
    pub fn consult(&self, permit: Permit, consultant: impl Consultant) -> Result<(), NotStarted> {
        let order = permit.order()?;
        let live = Live::new(self, &order.id, permit.control())?;
        let (tx, started) = sync_channel(1);
        std::thread::Builder::new()
            .name("consultation".into())
            .spawn(move || {
                // The last thing to go, after everything the consultation holds.
                let _live = live;
                run(permit, consultant, &order, &tx);
            })
            .map_err(|_| NotStarted::Failed(Cause::Start))?;
        started.recv().unwrap_or(Err(NotStarted::Failed(Cause::Start)))
    }
    /// Cancels everything, accepts nothing else and waits a limited time. `true` when every end was
    /// proven. Must come before the use of the folders is closed.
    pub fn shutdown(&self) -> bool {
        let limit = Instant::now() + LEAVE;
        let live: Vec<_> = {
            let mut runs = self.runs();
            runs.closing = true;
            runs.live.values().cloned().collect()
        };
        for (id, control) in live {
            control.cancel(&id);
        }
        let left = limit.saturating_duration_since(Instant::now());
        let waited = self
            .0
            .1
            .wait_timeout_while(self.runs(), left, |runs| !runs.live.is_empty());
        let (runs, _) = waited.unwrap_or_else(PoisonError::into_inner);
        runs.live.is_empty()
    }
    /// Consultations whose end was not proven yet.
    #[cfg(test)]
    pub fn live(&self) -> usize {
        self.runs().live.len()
    }
    fn runs(&self) -> MutexGuard<'_, Runs> {
        self.0.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
struct Live {
    runner: Runner,
    number: u64,
}
impl Live {
    fn new(runner: &Runner, id: &str, control: Control) -> Result<Self, NotStarted> {
        let mut runs = runner.runs();
        if runs.closing {
            return Err(NotStarted::Closing);
        }
        runs.last += 1;
        let number = runs.last;
        runs.live.insert(number, (id.into(), control));
        Ok(Self {
            runner: runner.clone(),
            number,
        })
    }
}
impl Drop for Live {
    fn drop(&mut self) {
        self.runner.runs().live.remove(&self.number);
        self.runner.0.1.notify_all();
    }
}

/// Reads the terms while the agent works. Detached: a reading that hangs stays behind alone.
fn watch(control: Control, id: String) -> Result<SyncSender<()>, Cause> {
    let (tx, over) = sync_channel(0);
    std::thread::Builder::new()
        .spawn(move || {
            while over.recv_timeout(READ) == Err(RecvTimeoutError::Timeout) {
                control.refresh(&id);
            }
        })
        .map_err(|_| Cause::Start)?;
    Ok(tx)
}

fn run(permit: Permit, mut consultant: impl Consultant, order: &Order, started: &SyncSender<Result<(), NotStarted>>) {
    let ready = if matches!(order.target, Target::Isolated(agent) if agent == consultant.agent()) {
        consultant.check(order, &|| permit.check().is_ok())
    } else {
        Err(Cause::Target)
    };
    // The preflight only knows that the click is over. Keep the reason for the person.
    let ready = ready.map_err(|cause| match permit.check() {
        Err(reason @ (Refused::Expired | Refused::OriginTurn)) if cause == Cause::Stopped => NotStarted::Refused(reason),
        _ => NotStarted::Failed(cause),
    });
    let control = permit.control();
    let running = match ready.and_then(|()| Ok(permit.reserve()?)) {
        Ok(running) => running,
        Err(reason) => {
            let reason = match reason {
                NotStarted::Refused(reason @ (Refused::TaskBusy | Refused::Full | Refused::InUse)) => {
                    NotStarted::Busy(reason, permit)
                }
                NotStarted::Failed(cause) => {
                    permit.fail(cause);
                    NotStarted::Failed(cause)
                }
                reason => {
                    // Whoever hears the refusal may ask again at once, so the tab is already free.
                    drop(permit);
                    reason
                }
            };
            let _ = started.send(Err(reason));
            return;
        }
    };
    let _ = started.send(Ok(()));

    let mut held = Held::default();
    let answered = watch(control, order.id.clone()).and_then(|watching| {
        let answered = ask(&running, &mut consultant, order, &mut held);
        drop(watching);
        answered
    });
    // Before anything else that may take time: nothing keeps working after the result is known.
    let mut proven = held.end();
    let answered = answered.and_then(|asked| {
        let (success, output) = asked.output(&mut held)?;
        if success {
            Ok(consultant.read(output))
        } else {
            Err(consultant.failed(&output))
        }
    });
    let verdict = answered.unwrap_or_else(|cause| Verdict {
        outcome: Outcome::Failed(cause),
        outdated: false,
    });
    if verdict.outcome == Outcome::Failed(Cause::Moved) {
        running.notice(Change::Context);
    }
    if verdict.outdated {
        running.notice(Change::Material);
    }
    let _ = running.finish(verdict.outcome);
    let mut pause = Duration::from_millis(50);
    while !proven {
        std::thread::sleep(pause);
        pause = (pause * 2).min(RETRY);
        proven = held.end();
    }
    if let Some(usage) = &mut held.usage {
        usage.proven = true;
    }
    drop(consultant);
    drop(held);
    running.ended();
}

/// What stays with the thread until the end is proven.
#[derive(Default)]
struct Held {
    process: Option<Box<dyn Process>>,
    usage: Option<Usage>,
}
impl Held {
    fn end(&mut self) -> bool {
        self.process.as_mut().is_none_or(|process| process.end())
    }
}
/// The main process left after receiving the question.
struct Asked {
    lines: Vec<Vec<u8>>,
    success: bool,
    written: Receiver<bool>,
}

/// From the protected folder to the exit of the main process.
fn ask(running: &Running, consultant: &mut impl Consultant, order: &Order, held: &mut Held) -> Result<Asked, Cause> {
    let check = || running.check().map_err(|_| Cause::Stopped);
    let key = format!("agent-request:{}", order.id);
    let usage =
        worktree_close::enter(consultant.folder(order)?, &key, &order.round.to_string()).map_err(|_| Cause::Folder)?;
    let usage = held.usage.insert(usage);
    consultant.prepare(order, &|| running.check().is_ok())?;
    check()?;
    // From here on, only a proven end gives the folder back.
    usage.proven = false;
    let process = match consultant.start(order) {
        Ok(process) => held.process.insert(process),
        Err(unstarted) => {
            held.process = unstarted.left;
            return Err(unstarted.cause);
        }
    };
    check()?;
    consultant.policy(process.as_mut(), &|| running.check().is_ok())?;
    let question = consultant.question(order);
    let agent = consultant.agent();
    let written = running
        .send(|terms, target| deliver_to(order, agent, terms, target, process.input(), question))
        .map_err(|_| Cause::Stopped)??;
    let mut lines = vec![];
    loop {
        check()?;
        match process.next(PACE) {
            Event::Line(line) => lines.push(line),
            Event::Quiet => (),
            Event::Closed => std::thread::sleep(PACE),
            Event::Flood => return Err(Cause::Output),
        }
        if let Some(success) = process.exit() {
            return Ok(Asked {
                lines,
                success,
                written,
            });
        }
    }
}
/// The prepared process has to be the authorized one. Otherwise nothing is written.
fn deliver_to(
    order: &Order,
    agent: Agent,
    terms: &Terms,
    target: &Target,
    input: &mut Option<Box<dyn Write + Send>>,
    question: Vec<u8>,
) -> Result<Receiver<bool>, Cause> {
    let same = *terms == order.terms && target.same(&order.target);
    if !same || !matches!(target, Target::Isolated(to) if *to == agent) {
        return Err(Cause::Target);
    }
    deliver(input.take(), question)
}
/// On its own thread: an agent that does not read its input must not hold the control.
fn deliver(input: Option<Box<dyn Write + Send>>, question: Vec<u8>) -> Result<Receiver<bool>, Cause> {
    let mut input = input.ok_or(Cause::Input)?;
    let (tx, written) = sync_channel(1);
    std::thread::Builder::new()
        .spawn(move || {
            let done = input.write_all(&question).and_then(|()| input.flush()).is_ok();
            drop(input);
            let _ = tx.send(done);
        })
        .map_err(|_| Cause::Input)?;
    Ok(written)
}
impl Asked {
    /// Already asked to end, the group no longer holds the output open. A foreign copy of the pipe
    /// may, so the wait is limited.
    fn output(mut self, held: &mut Held) -> Result<(bool, Output), Cause> {
        let process = held.process.as_mut().ok_or(Cause::Start)?;
        let limit = Instant::now() + DRAIN;
        while let Some(wait) = limit.checked_duration_since(Instant::now()) {
            match process.next(wait) {
                Event::Line(line) => self.lines.push(line),
                Event::Flood => return Err(Cause::Output),
                Event::Quiet | Event::Closed => break,
            }
        }
        // Leaving with an error explains more than a question that it did not read whole.
        if self.success && self.written.recv_timeout(DRAIN) != Ok(true) {
            return Err(Cause::Input);
        }
        let output = Output {
            lines: self.lines,
            errors: process.errors(),
        };
        Ok((self.success, output))
    }
}

#[cfg(test)]
#[path = "agent_runner_tests.rs"]
pub(crate) mod tests;
