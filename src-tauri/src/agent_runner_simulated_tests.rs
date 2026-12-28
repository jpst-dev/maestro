//! The whole cycle with a simulated group, on every system. The folder and the record are real.
use super::*;
use crate::agent_requests::{Change, Terms};
use crate::mcp_identity::Origin;
use std::{
    collections::VecDeque,
    fs, io,
    sync::atomic::{AtomicBool, Ordering::SeqCst},
};

const PATIENCE: Duration = Duration::from_secs(30);

pub(crate) enum Say {
    Line(&'static str),
    Flood,
    /// Closes the output and stays alive.
    Close,
    Exit(bool),
}
pub(crate) use Say::*;

type Stop = (&'static str, Sender<()>, Receiver<()>);
/// What a simulated consultation does, and what the executor did with it.
#[derive(Default)]
pub(crate) struct Sim {
    steps: Mutex<Vec<&'static str>>,
    hold: Mutex<Option<Stop>>,
    /// Bytes that reached the agent.
    written: Mutex<Vec<u8>>,
    /// The question arrived whole and the input was closed.
    pub heard: AtomicBool,
    /// The agent never reads its input, or closed it.
    deaf: AtomicBool,
    broken: AtomicBool,
    /// The prepared process is of another agent.
    swapped: AtomicBool,
    say: Mutex<VecDeque<Say>>,
    /// The system does not confirm that the group is empty.
    pub stuck: AtomicBool,
    /// Somebody asked the group to end.
    pub asked: AtomicBool,
    pub ended: AtomicBool,
    read: Mutex<Vec<String>>,
}
/// Stops the consultation at a step. Dropping it lets go, even when the test fails.
pub(crate) struct Hold {
    reached: Receiver<()>,
    _go: Sender<()>,
}
impl Hold {
    pub fn wait(self) -> Self {
        self.reached.recv_timeout(PATIENCE).expect("the step was never reached");
        self
    }
}
impl Sim {
    fn at(&self, step: &'static str) {
        self.steps.lock().unwrap().push(step);
        let hold = self.hold.lock().unwrap().take_if(|(at, ..)| *at == step);
        if let Some((_, reached, go)) = hold {
            let _ = reached.send(());
            let _ = go.recv_timeout(PATIENCE);
        }
    }
    pub fn hold(&self, step: &'static str) -> Hold {
        let ((reached, wait), (go, let_go)) = (channel(), channel());
        *self.hold.lock().unwrap() = Some((step, reached, let_go));
        Hold { reached: wait, _go: go }
    }
    pub fn says(&self, all: impl IntoIterator<Item = Say>) {
        self.say.lock().unwrap().extend(all);
    }
    pub fn steps(&self) -> Vec<&'static str> {
        self.steps.lock().unwrap().clone()
    }
    pub fn written(&self) -> String {
        String::from_utf8(self.written.lock().unwrap().clone()).unwrap()
    }
}
struct Input(Arc<Sim>);
impl Write for Input {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        // A full pipe only fails when the other side is gone.
        while self.0.deaf.load(SeqCst) {
            if self.0.ended.load(SeqCst) {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        if self.0.broken.load(SeqCst) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        self.0.written.lock().unwrap().extend(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Drop for Input {
    fn drop(&mut self) {
        self.0.heard.store(true, SeqCst);
    }
}
struct Group {
    sim: Arc<Sim>,
    input: Option<Box<dyn Write + Send>>,
    closed: bool,
    exit: Option<bool>,
}
impl Process for Group {
    fn input(&mut self) -> &mut Option<Box<dyn Write + Send>> {
        &mut self.input
    }
    fn next(&mut self, wait: Duration) -> Event {
        let said = if self.sim.heard.load(SeqCst) {
            self.sim.say.lock().unwrap().pop_front()
        } else {
            None
        };
        match said {
            Some(Line(line)) => return Event::Line(line.into()),
            Some(Flood) => return Event::Flood,
            Some(Close) => self.closed = true,
            Some(Exit(success)) => self.exit = Some(success),
            None => (),
        }
        if self.closed {
            return Event::Closed;
        }
        std::thread::sleep(wait.min(Duration::from_millis(2)));
        Event::Quiet
    }
    fn exit(&mut self) -> Option<bool> {
        self.exit
    }
    fn errors(&self) -> Vec<u8> {
        b"the end of the errors".into()
    }
    fn end(&mut self) -> bool {
        self.sim.asked.store(true, SeqCst);
        let ended = !self.sim.stuck.load(SeqCst);
        self.sim.ended.fetch_or(ended, SeqCst);
        ended
    }
}

pub(crate) struct Fake {
    pub sim: Arc<Sim>,
    pub agent: Agent,
    pub fail: Option<(&'static str, Cause)>,
    /// When it fails to start, a process that never ran is left.
    pub left: bool,
    pub verdict: fn(Vec<String>) -> Verdict,
    pub failed: fn(&Output) -> Cause,
    /// The check only ends when it is told to stop.
    pub patient: bool,
}
impl Fake {
    fn step(&self, step: &'static str) -> Result<(), Cause> {
        self.sim.at(step);
        self.fail
            .filter(|(at, _)| *at == step)
            .map_or(Ok(()), |(_, cause)| Err(cause))
    }
    fn group(&self) -> Box<dyn Process> {
        Box::new(Group {
            input: Some(Box::new(Input(self.sim.clone()))),
            sim: self.sim.clone(),
            closed: false,
            exit: None,
        })
    }
}
impl Consultant for Fake {
    fn agent(&self) -> Agent {
        if self.sim.swapped.load(SeqCst) {
            Agent::Claude
        } else {
            self.agent
        }
    }
    fn check(&mut self, _: &Order, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        self.step("check")?;
        let limit = Instant::now() + Duration::from_secs(5);
        while self.patient && Instant::now() < limit {
            if !alive() {
                return Err(Cause::Stopped);
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        Ok(())
    }
    fn failed(&self, output: &Output) -> Cause {
        (self.failed)(output)
    }
    fn prepare(&mut self, _: &Order, _: &dyn Fn() -> bool) -> Result<(), Cause> {
        self.step("prepare")
    }
    fn start(&mut self, _: &Order) -> Result<Box<dyn Process>, Unstarted> {
        match self.step("start") {
            Ok(()) => Ok(self.group()),
            Err(cause) => Err(Unstarted {
                cause,
                left: self.left.then(|| self.group()),
            }),
        }
    }
    fn policy(&mut self, _: &mut dyn Process, _: &dyn Fn() -> bool) -> Result<(), Cause> {
        self.step("policy")
    }
    fn question(&self, order: &Order) -> Vec<u8> {
        order.terms.question.clone().into_bytes()
    }
    fn read(&mut self, output: Output) -> Verdict {
        self.sim.at("read");
        assert_eq!(output.errors, b"the end of the errors");
        let lines: Vec<_> = output
            .lines
            .into_iter()
            .map(|l| String::from_utf8(l).unwrap())
            .collect();
        *self.sim.read.lock().unwrap() = lines.clone();
        (self.verdict)(lines)
    }
}
pub(crate) fn done(lines: Vec<String>) -> Verdict {
    Verdict {
        outcome: Outcome::Done(lines.concat()),
        outdated: false,
    }
}

/// One tab, one task with its own folder and one consultation.
struct Case {
    sim: Arc<Sim>,
    origin: Origin,
    tab: &'static str,
    terms: Terms,
}
struct Desk {
    t: Fixture,
    runner: Runner,
}
impl Desk {
    fn new() -> Self {
        Self {
            t: Fixture::new(),
            runner: Runner::default(),
        }
    }
    fn case(&self, tab: &'static str) -> Case {
        let folder = self.t.dir.join(tab);
        fs::create_dir_all(&folder).unwrap();
        let mut terms = terms(tab);
        terms.root = folder.to_string_lossy().into_owned();
        Case {
            sim: Arc::default(),
            origin: self.t.origin(tab),
            tab,
            terms,
        }
    }
    fn fake(&self, case: &Case) -> Fake {
        Fake {
            sim: case.sim.clone(),
            agent: Agent::Codex,
            fail: None,
            left: false,
            verdict: done,
            failed: |_| Cause::Exit,
            patient: false,
        }
    }
    fn consult(&self, case: &Case, fake: Fake) -> Result<String, NotStarted> {
        let permit = self.t.permit(&case.origin, case.terms.clone());
        let id = permit.order().unwrap().id;
        self.runner.consult(permit, fake).map(|()| id)
    }
    /// Started and waiting for an answer.
    fn silent(&self, case: &Case) -> String {
        let id = self.consult(case, self.fake(case)).unwrap();
        until("the question", || case.sim.heard.load(SeqCst));
        id
    }
    fn seen(&self, case: &Case) -> crate::agent_requests::View {
        let mut viewer = viewer(case.tab);
        viewer.task = case.terms.task.clone();
        viewer.root = case.terms.root.clone();
        self.t.control.view(&viewer).remove(0)
    }
    fn answer(&self, case: &Case) -> Option<String> {
        self.seen(case).content.and_then(|c| c.answer).map(|(_, text)| text)
    }
    fn cause(&self, case: &Case) -> Option<Cause> {
        self.seen(case).content.and_then(|c| c.cause)
    }
    fn over(&self) {
        until("the end of the consultations", || self.runner.live() == 0);
    }
    /// The hung reading of the terms, already happening.
    fn hang(&self) -> Arc<std::sync::Barrier> {
        let gate = Arc::new(std::sync::Barrier::new(2));
        *self.t.world.reading.lock().unwrap() = Some(gate.clone());
        gate
    }
    fn hung(&self, gate: &std::sync::Barrier) {
        until("a reading of the terms", || {
            self.t.world.reading.lock().unwrap().is_none()
        });
        gate.wait();
    }
}
fn used(case: &Case) -> bool {
    crate::worktree_close::in_use(&case.terms.root)
}
fn row(state: &str, ended: bool) -> (u8, String, bool) {
    (1, state.into(), ended)
}

#[test]
fn a_consultation_follows_its_steps_and_releases_everything_together() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let checking = case.sim.hold("check");
    let preparing = std::thread::scope(|s| {
        let started = s.spawn(|| d.consult(&case, d.fake(&case)));
        let checking = checking.wait();
        assert_eq!((d.t.rows(), used(&case)), (vec![], false), "checking is still free");
        let preparing = case.sim.hold("prepare");
        drop(checking);
        started.join().unwrap().unwrap();
        preparing.wait()
    });
    assert_eq!((d.t.rows(), used(&case)), (vec![row("running", false)], true));
    let policy = case.sim.hold("policy");
    drop(preparing);
    let policy = policy.wait();
    assert_eq!(case.sim.written(), "", "asked before the policy was checked");
    drop(policy);
    until("the question", || case.sim.heard.load(SeqCst));
    assert_eq!(case.sim.written(), case.terms.question);
    let reading = case.sim.hold("read");
    // What was written right before leaving is still read.
    case.sim.says([Line("pare"), Exit(true), Line("cer")]);
    let reading = reading.wait();
    assert!(case.sim.asked.load(SeqCst), "the group kept working after the answer");
    assert_eq!((d.t.rows(), used(&case)), (vec![row("running", false)], true));
    drop(reading);
    d.over();
    assert_eq!((d.t.rows(), used(&case)), (vec![row("done", true)], false));
    assert_eq!(case.sim.steps(), ["check", "prepare", "start", "policy", "read"]);
    assert_eq!(d.answer(&case).as_deref(), Some("parecer"));
}

#[test]
fn what_fails_before_the_reservation_spends_nothing() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let mut fake = d.fake(&case);
    fake.fail = Some(("check", Cause::Login));
    assert_eq!(d.consult(&case, fake), Err(NotStarted::Failed(Cause::Login)));
    assert_eq!(d.cause(&case), Some(Cause::Login), "the reason was lost");
    // A tab as the target belongs to P5.
    let to = d.t.tab(&case.origin, &d.t.codex("tab-b"));
    let id = d.t.control.propose(&case.origin, to, case.terms.clone()).unwrap();
    let permit = d.t.control.confirm(&id, "main").unwrap();
    assert_eq!(
        d.runner.consult(permit, d.fake(&case)),
        Err(NotStarted::Failed(Cause::Target))
    );
    d.over();
    assert_eq!(case.sim.steps(), ["check"]);
    assert_eq!((d.t.rows(), used(&case)), (vec![], false));
}

#[test]
fn a_failure_before_the_question_sends_nothing_and_ends_only_with_proof() {
    for (step, cause, left, created) in [
        ("prepare", Cause::Folder, false, false),
        ("start", Cause::Unsupported, false, false),
        ("start", Cause::Start, true, true),
        ("policy", Cause::Policy, false, true),
    ] {
        let d = Desk::new();
        let case = d.case("tab-a");
        case.sim.stuck.store(true, SeqCst);
        let mut fake = d.fake(&case);
        fake.fail = Some((step, cause));
        fake.left = left;
        d.consult(&case, fake).unwrap();
        if created {
            until("the failure", || d.t.rows() == [row("failed", false)]);
            until("a request to end", || case.sim.asked.load(SeqCst));
            assert!(d.seen(&case).held && used(&case), "{step}: released without proof");
            case.sim.stuck.store(false, SeqCst);
        }
        d.over();
        assert_eq!((d.t.rows(), used(&case)), (vec![row("failed", true)], false), "{step}");
        assert_eq!(d.cause(&case), Some(cause), "{step}");
        assert_eq!(case.sim.written(), "", "{step}");
        assert_eq!(case.sim.ended.load(SeqCst), created, "{step}");
    }
}

#[test]
fn an_agent_that_was_not_authorized_is_refused_before_anything_is_spent() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let mut fake = d.fake(&case);
    fake.agent = Agent::Claude;
    assert_eq!(d.consult(&case, fake), Err(NotStarted::Failed(Cause::Target)));
    d.over();
    assert_eq!((case.sim.steps(), d.t.rows()), (vec![], vec![]));
    assert_eq!(case.sim.written(), "");
}

#[test]
fn a_refused_consultation_frees_the_tab_before_it_answers() {
    let d = Desk::new();
    let case = d.case("tab-a");
    // Asks again at once, many times: a tab still held would refuse the next click.
    for _ in 0..500 {
        let mut fake = d.fake(&case);
        fake.fail = Some(("check", Cause::Login));
        let id =
            d.t.control
                .propose(&case.origin, Target::Isolated(Agent::Codex), case.terms.clone());
        let permit =
            d.t.control
                .confirm(&id.unwrap(), "main")
                .expect("the tab was still held");
        assert_eq!(d.runner.consult(permit, fake), Err(NotStarted::Failed(Cause::Login)));
    }
    d.over();
}

#[test]
fn the_question_goes_only_to_what_was_prepared_with_the_same_terms() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let permit = d.t.permit(&case.origin, case.terms.clone());
    let order = permit.order().unwrap();
    let mut other = case.terms.clone();
    other.question.push('x');
    let (codex, claude) = (Target::Isolated(Agent::Codex), Target::Isolated(Agent::Claude));
    for (agent, terms, target, expected) in [
        (Agent::Codex, &case.terms, &codex, true),
        (Agent::Codex, &other, &codex, false),
        (Agent::Codex, &case.terms, &claude, false),
        (Agent::Claude, &case.terms, &codex, false),
    ] {
        let mut input: Option<Box<dyn Write + Send>> = Some(Box::new(Input(case.sim.clone())));
        case.sim.written.lock().unwrap().clear();
        let sent = deliver_to(&order, agent, terms, target, &mut input, b"question".into());
        assert_eq!(
            sent.map(|done| done.recv() == Ok(true)),
            if expected { Ok(true) } else { Err(Cause::Target) }
        );
        assert_eq!(case.sim.written(), if expected { "question" } else { "" });
    }
}

#[test]
fn a_process_that_is_not_the_authorized_target_receives_nothing() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let policy = case.sim.hold("policy");
    d.consult(&case, d.fake(&case)).unwrap();
    let policy = policy.wait();
    case.sim.swapped.store(true, SeqCst);
    drop(policy);
    d.over();
    assert_eq!(case.sim.written(), "");
    assert_eq!(d.cause(&case), Some(Cause::Target));
    assert_eq!(d.t.rows(), [row("failed", true)]);
}

#[test]
fn cancelling_at_any_step_ends_the_group_and_accepts_nothing() {
    for (step, next) in [
        ("prepare", "start"),
        ("start", "policy"),
        ("policy", "read"),
        ("read", ""),
    ] {
        let d = Desk::new();
        let case = d.case("tab-a");
        let hold = case.sim.hold(step);
        case.sim.says([Line("parecer"), Exit(true)]);
        let id = d.consult(&case, d.fake(&case)).unwrap();
        let hold = hold.wait();
        d.t.control.cancel(&id);
        drop(hold);
        d.over();
        assert_eq!(
            (d.t.rows(), used(&case)),
            (vec![row("cancelled", true)], false),
            "{step}"
        );
        assert!(!case.sim.steps().contains(&next), "{step}: went on");
        assert_eq!(case.sim.written().is_empty(), step != "read", "{step}");
        assert_eq!(d.answer(&case), None, "{step}");
    }
    for deaf in [true, false] {
        let d = Desk::new();
        let case = d.case("tab-a");
        case.sim.deaf.store(deaf, SeqCst);
        let id = d.consult(&case, d.fake(&case)).unwrap();
        until("the wait", || case.sim.steps().contains(&"policy"));
        std::thread::sleep(PACE);
        d.t.control.cancel(&id);
        d.over();
        assert_eq!(d.t.rows(), [row("cancelled", true)], "deaf: {deaf}");
        assert!(case.sim.ended.load(SeqCst));
    }
}

#[test]
fn losing_the_context_or_the_access_ends_the_group_and_does_not_come_back() {
    let lost: [fn(&mut Terms); 4] = [
        |t| t.task.push('x'),
        |t| t.project.push('x'),
        |t| t.root.push('x'),
        |t| t.access.clear(),
    ];
    std::thread::scope(|s| {
        for (i, edit) in lost.into_iter().enumerate() {
            s.spawn(move || {
                let d = Desk::new();
                let case = d.case("tab-a");
                let id = d.silent(&case);
                d.t.edit(Some(edit));
                until("the interruption", || d.t.rows() != [row("running", false)]);
                d.t.edit(None);
                case.sim.says([Line("parecer"), Exit(true)]);
                d.over();
                assert_eq!(d.t.rows(), [row("interrupted", true)], "{i}: counted once");
                assert!(case.sim.ended.load(SeqCst) && !used(&case), "{i}");
                assert_eq!(d.answer(&case), None, "{i}");
                assert_eq!(d.t.control.collect(&id, &case.origin), Err(Refused::Changed), "{i}");
            });
        }
    });
}

#[test]
fn another_version_or_unreadable_terms_do_not_interrupt() {
    std::thread::scope(|s| {
        for unreadable in [true, false] {
            s.spawn(move || {
                let d = Desk::new();
                let case = d.case("tab-a");
                let id = d.silent(&case);
                if unreadable {
                    d.t.world.lost.store(true, SeqCst);
                } else {
                    d.t.edit(Some(|t| t.version.push('x')));
                }
                std::thread::sleep(READ * 2);
                assert_eq!(d.t.rows(), [row("running", false)], "unreadable: {unreadable}");
                case.sim.says([Line("parecer"), Exit(true)]);
                d.over();
                d.t.world.lost.store(false, SeqCst);
                d.t.edit(None);
                assert_eq!(d.t.rows(), [row("done", true)]);
                let content = d.seen(&case).content.unwrap();
                assert_eq!((content.current, content.answer.is_some()), (unreadable, true));
                assert_eq!(d.t.control.collect(&id, &case.origin).is_ok(), unreadable);
            });
        }
    });
}

#[test]
fn a_hung_reading_of_the_terms_holds_neither_the_deadline_nor_a_cancellation() {
    std::thread::scope(|s| {
        for (sending, cancel) in [(true, true), (true, false), (false, true), (false, false)] {
            s.spawn(move || {
                let d = Desk::new();
                let case = d.case("tab-a");
                let policy = case.sim.hold("policy");
                let id = d.consult(&case, d.fake(&case)).unwrap();
                let policy = policy.wait();
                let gate = if sending {
                    let gate = d.hang();
                    drop(policy);
                    gate
                } else {
                    drop(policy);
                    until("the question", || case.sim.heard.load(SeqCst));
                    d.hang()
                };
                d.hung(&gate);
                if cancel {
                    d.t.control.cancel(&id);
                } else {
                    d.t.wait(600);
                }
                let limit = Instant::now() + Duration::from_secs(5);
                while d.runner.live() > 0 && Instant::now() < limit {
                    std::thread::sleep(PACE);
                }
                let (left, rows, written) = (d.runner.live(), d.t.rows(), case.sim.written());
                gate.wait();
                assert_eq!(left, 0, "sending: {sending}, cancel: {cancel}");
                assert_eq!(rows, [row(if cancel { "cancelled" } else { "interrupted" }, true)]);
                assert_eq!(written.is_empty(), sending);
            });
        }
    });
}

#[test]
fn an_answer_is_delivered_before_the_end_is_proven_and_the_slot_waits_for_it() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.stuck.store(true, SeqCst);
    case.sim.says([Line("parecer"), Exit(true)]);
    d.consult(&case, d.fake(&case)).unwrap();
    until("the answer", || d.t.rows() == [row("done", false)]);
    assert_eq!(d.answer(&case).as_deref(), Some("parecer"));
    let mut other = d.case("tab-b");
    other.terms.root = case.terms.root.clone();
    let refused = d.consult(&other, d.fake(&other));
    assert!(matches!(refused, Err(NotStarted::Busy(Refused::TaskBusy, _))));
    std::thread::sleep(PACE * 3);
    assert!(d.seen(&case).held && used(&case) && d.runner.live() == 1);
    case.sim.stuck.store(false, SeqCst);
    d.over();
    assert_eq!((d.t.rows(), used(&case)), (vec![row("done", true)], false));
}

#[test]
fn a_failure_inside_the_executor_releases_nothing() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.stuck.store(true, SeqCst);
    case.sim.says([Exit(true)]);
    let mut fake = d.fake(&case);
    fake.verdict = |_| panic!("on purpose, inside the fake agent");
    d.consult(&case, fake).unwrap();
    d.over();
    assert_eq!(d.t.rows(), [row("uncertain", false)]);
    assert!(d.seen(&case).held && used(&case));
}

#[test]
fn an_output_that_is_not_an_answer_fails_with_its_cause() {
    for (broken, says, cause) in [
        (false, vec![Line("parecer"), Flood], Cause::Output),
        (false, vec![Exit(true), Flood], Cause::Output),
        (false, vec![Line("parecer"), Exit(false)], Cause::Exit),
        (true, vec![Line("parecer"), Exit(true)], Cause::Input),
    ] {
        let d = Desk::new();
        let case = d.case("tab-a");
        case.sim.broken.store(broken, SeqCst);
        case.sim.says(says);
        d.consult(&case, d.fake(&case)).unwrap();
        d.over();
        assert_eq!(d.cause(&case), Some(cause));
        assert_eq!(d.t.rows(), [row("failed", true)], "{cause:?}");
        assert!(!case.sim.steps().contains(&"read"), "{cause:?}");
    }
}

#[test]
fn an_agent_without_quota_that_did_not_read_the_question_says_so() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.broken.store(true, SeqCst);
    case.sim.says([Exit(false)]);
    let mut fake = d.fake(&case);
    fake.failed = |_| Cause::Quota;
    d.consult(&case, fake).unwrap();
    d.over();
    assert_eq!(d.cause(&case), Some(Cause::Quota));
    assert_eq!(
        (case.sim.written(), d.t.rows()),
        (String::new(), vec![row("failed", true)])
    );
}

#[test]
fn a_closed_output_is_not_the_end_of_the_process() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.says([Line("parecer"), Close]);
    d.silent(&case);
    until("the closed output", || case.sim.say.lock().unwrap().is_empty());
    std::thread::sleep(PACE * 3);
    assert!(!case.sim.asked.load(SeqCst), "the process was still working");
    assert_eq!((d.t.rows(), used(&case)), (vec![row("running", false)], true));
    case.sim.says([Exit(true)]);
    d.over();
    assert_eq!(d.answer(&case).as_deref(), Some("parecer"));
}

#[test]
fn cancelling_one_of_two_consultations_does_not_touch_the_other() {
    let d = Desk::new();
    let (one, two) = (d.case("tab-a"), d.case("tab-b"));
    let id = d.silent(&one);
    d.silent(&two);
    d.t.control.cancel(&id);
    until("the end of the first one", || d.runner.live() == 1);
    assert!(one.sim.ended.load(SeqCst) && !two.sim.asked.load(SeqCst));
    assert_eq!((used(&one), used(&two)), (false, true));
    two.sim.says([Line("parecer"), Exit(true)]);
    d.over();
    assert_eq!(d.t.rows(), [row("cancelled", true), row("done", true)]);
}

#[test]
fn reloading_or_closing_the_tab_does_not_release_the_folder() {
    let d = Desk::new();
    let case = d.case("tab-a");
    d.silent(&case);
    d.t.revoke(&case.origin);
    std::thread::sleep(PACE * 3);
    assert_eq!((d.t.rows(), used(&case)), (vec![row("running", false)], true));
    case.sim.says([Line("parecer"), Exit(true)]);
    d.over();
    assert_eq!((d.t.rows(), used(&case)), (vec![row("done", true)], false));
    assert_eq!(d.answer(&case).as_deref(), Some("parecer"), "the person still sees it");
}

#[test]
fn a_folder_that_moved_interrupts_and_a_file_that_changed_only_marks_the_answer() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let mut fake = d.fake(&case);
    fake.fail = Some(("prepare", Cause::Moved));
    d.consult(&case, fake).unwrap();
    d.over();
    assert_eq!(d.t.rows(), [row("interrupted", true)]);
    assert_eq!(case.sim.steps(), ["check", "prepare"]);

    let case = d.case("tab-b");
    case.sim.says([Line("parecer"), Exit(true)]);
    let mut fake = d.fake(&case);
    fake.verdict = |lines| Verdict {
        outdated: true,
        ..done(lines)
    };
    let id = d.consult(&case, fake).unwrap();
    d.over();
    let content = d.seen(&case).content.unwrap();
    assert_eq!((content.current, content.answer.is_some()), (false, true));
    assert_eq!(d.t.control.collect(&id, &case.origin), Err(Refused::Changed));
}

#[test]
fn a_folder_that_can_not_be_protected_stops_before_any_process() {
    let d = Desk::new();
    let case = d.case("tab-a");
    fs::remove_dir(&case.terms.root).unwrap();
    d.consult(&case, d.fake(&case)).unwrap();
    d.over();
    assert_eq!(d.cause(&case), Some(Cause::Folder));
    assert_eq!(case.sim.steps(), ["check"]);
    assert_eq!(d.t.rows(), [row("failed", true)]);
}

#[test]
fn leaving_the_app_ends_the_consultations_and_refuses_new_ones() {
    let d = Desk::new();
    let (one, two, late) = (d.case("tab-a"), d.case("tab-b"), d.case("tab-c"));
    d.silent(&one);
    let checking = two.sim.hold("check");
    std::thread::scope(|s| {
        let waiting = s.spawn(|| d.consult(&two, d.fake(&two)));
        let checking = checking.wait();
        let left = s.spawn(|| d.runner.shutdown());
        until("the end of the first one", || d.runner.live() == 1);
        drop(checking);
        assert_eq!(waiting.join().unwrap(), Err(NotStarted::Refused(Refused::Cancelled)));
        assert!(left.join().unwrap(), "the end was proven");
    });
    assert_eq!((d.runner.live(), used(&one), used(&two)), (0, false, false));
    assert_eq!(d.consult(&late, d.fake(&late)), Err(NotStarted::Closing));
    assert!(late.sim.steps().is_empty());
    assert_eq!(d.t.rows(), [row("cancelled", true)]);
}

#[test]
fn leaving_the_app_waits_a_limited_time_for_a_group_that_does_not_end() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.stuck.store(true, SeqCst);
    d.silent(&case);
    let start = Instant::now();
    assert!(!d.runner.shutdown(), "nobody proved it");
    let took = start.elapsed();
    assert!((LEAVE..LEAVE + Duration::from_secs(3)).contains(&took), "{took:?}");
    assert!(used(&case) && d.seen(&case).held);
    assert_eq!(d.t.rows(), [row("cancelled", false)]);
    case.sim.stuck.store(false, SeqCst);
    d.over();
}

#[test]
fn a_change_of_context_seen_by_the_executor_counts_before_the_question() {
    let d = Desk::new();
    let run = d.t.permit(&d.t.origin("tab-a"), terms("task")).reserve().unwrap();
    run.notice(Change::Context);
    assert_eq!(run.send(|_, _| ()), Err(Refused::Changed));
    run.ended();
}

#[test]
fn leaving_the_app_does_not_wait_for_a_stuck_disk() {
    let d = Desk::new();
    let (first, second) = (d.case("tab-a"), d.case("tab-b"));
    d.silent(&first);
    d.silent(&second);
    let disk = d.t.stick();
    first.sim.says([Line("parecer"), Exit(true)]);
    until("the use of the disk", || disk.waiting() > 0);
    let since = Instant::now();
    let mut ended = true;
    let back = crate::agent_requests::tests::returns(disk, LEAVE + Duration::from_secs(1), || {
        ended = d.runner.shutdown();
    });
    assert!(back, "still leaving after {:?}", since.elapsed());
    assert!(!ended, "the record was not written yet");
    assert!(second.sim.ended.load(SeqCst), "the other agent kept working");
    d.over();
    assert_eq!(d.cause(&second), None);
    assert!(d.t.rows().contains(&row("cancelled", true)), "{:?}", d.t.rows());
}

#[test]
fn the_end_of_a_round_does_not_forget_the_next_one() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let id =
        d.t.control
            .propose(&case.origin, Target::Isolated(Agent::Codex), case.terms.clone());
    let id = id.unwrap();
    // The first one already gave its slot back, but its thread is still leaving.
    let first = Live::new(&d.runner, &id, d.t.control.clone()).unwrap();
    let second = Live::new(&d.runner, &id, d.t.control.clone()).unwrap();
    drop(first);
    assert_eq!(d.runner.live(), 1, "the next round was forgotten");
    drop(second);
    assert_eq!(d.runner.live(), 0);
}

#[test]
fn waiting_for_a_turn_gives_the_click_back() {
    let d = Desk::new();
    let case = d.case("tab-a");
    d.silent(&case);
    let mut other = d.case("tab-b");
    other.terms.root = case.terms.root.clone();
    let permit = d.t.permit(&other.origin, other.terms.clone());
    let Err(NotStarted::Busy(Refused::TaskBusy, permit)) = d.runner.consult(permit, d.fake(&other)) else {
        panic!("the click was lost");
    };
    case.sim.says([Exit(true)]);
    until("the end of the first one", || !d.seen(&case).held);
    other.sim.says([Line("outro"), Exit(true)]);
    assert_eq!(d.runner.consult(permit, d.fake(&other)), Ok(()));
    d.over();
    assert_eq!(d.answer(&other).as_deref(), Some("outro"));
}

#[test]
fn a_cancellation_reaches_what_is_checked_before_the_reservation() {
    let d = Desk::new();
    let case = d.case("tab-a");
    let mut fake = d.fake(&case);
    fake.patient = true;
    let checking = case.sim.hold("check");
    std::thread::scope(|s| {
        let started = s.spawn(|| d.consult(&case, fake));
        let checking = checking.wait();
        drop(checking);
        std::thread::sleep(PACE);
        assert!(!started.is_finished(), "it should still be checking");
        assert!(d.runner.shutdown());
        assert_eq!(started.join().unwrap(), Err(NotStarted::Failed(Cause::Stopped)));
    });
    assert_eq!(d.t.rows(), []);
}

#[test]
fn an_agent_that_leaves_with_an_error_can_tell_why_but_never_answers() {
    let d = Desk::new();
    let case = d.case("tab-a");
    case.sim.says([Line("limite"), Exit(false)]);
    let mut fake = d.fake(&case);
    fake.failed = |output| {
        assert_eq!(
            (output.lines.concat(), &*output.errors),
            (b"limite".to_vec(), &b"the end of the errors"[..])
        );
        Cause::Login
    };
    d.consult(&case, fake).unwrap();
    d.over();
    assert_eq!((d.cause(&case), d.answer(&case)), (Some(Cause::Login), None));
    assert!(!case.sim.steps().contains(&"read"));
}
