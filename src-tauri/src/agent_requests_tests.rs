//! Fictional data, a fake clock and an executor that only records calls. Nothing opens a process.
use super::*;
use crate::mcp_identity::{Registry, fake_scope};
use std::sync::{
    Barrier,
    atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
};

#[derive(Default)]
pub(crate) struct World {
    now: AtomicU64,
    /// Monotonic seconds, which no change of date touches.
    up: AtomicU64,
    /// Zero simulates a system without a local date.
    day: AtomicU64,
    paused: AtomicBool,
    revision: AtomicU64,
    /// The change the app would find when reading the terms again.
    edit: Mutex<Option<fn(&mut Terms)>>,
    pub lost: AtomicBool,
    /// Holds one reading of the terms: once when it is done and once before it returns.
    pub reading: Mutex<Option<Arc<Barrier>>>,
}
struct Fake(Arc<World>);
impl Clock for Fake {
    fn now(&self) -> u64 {
        self.0.now.load(SeqCst)
    }
    fn today(&self) -> Result<u32, String> {
        match self.0.day.load(SeqCst) {
            0 => Err("unsupported".into()),
            day => Ok(day as u32),
        }
    }
    fn elapsed(&self) -> Duration {
        Duration::from_secs(self.0.up.load(SeqCst))
    }
}
impl Host for Fake {
    fn revision(&self) -> u64 {
        self.0.revision.load(SeqCst)
    }
    fn paused(&self) -> bool {
        self.0.paused.load(SeqCst)
    }
    fn current(&self, _: &Origin, terms: &Terms) -> Option<Terms> {
        let mut terms = terms.clone();
        if let Some(edit) = *self.0.edit.lock().unwrap() {
            edit(&mut terms);
        }
        let found = (!self.0.lost.load(SeqCst)).then_some(terms);
        let reading = self.0.reading.lock().unwrap().take();
        if let Some(gate) = reading {
            gate.wait();
            gate.wait();
        }
        found
    }
}

/// Folders whose disk does not answer, with how many readings are waiting there.
static STUCK: Mutex<Vec<(PathBuf, usize)>> = Mutex::new(vec![]);
fn stuck() -> MutexGuard<'static, Vec<(PathBuf, usize)>> {
    STUCK.lock().unwrap_or_else(PoisonError::into_inner)
}
/// Every use of the record passes here.
pub(super) fn disk(dir: &Path) {
    let limit = Instant::now() + Duration::from_secs(60);
    let mut counted = false;
    while Instant::now() < limit {
        match stuck().iter_mut().find(|(at, _)| at == dir) {
            Some((_, waiting)) if !counted => {
                *waiting += 1;
                counted = true;
            }
            Some(_) => (),
            None => return,
        }
        std::thread::sleep(Duration::from_millis(2));
    }
}
/// The disk answers again when it is dropped.
pub(crate) struct Stuck(PathBuf);
impl Stuck {
    pub fn waiting(&self) -> usize {
        stuck().iter().find(|(at, _)| *at == self.0).map_or(0, |(_, n)| *n)
    }
}
impl Drop for Stuck {
    fn drop(&mut self) {
        stuck().retain(|(at, _)| *at != self.0);
    }
}
/// Runs it on another thread and tells whether it came back while the disk was stuck.
pub(crate) fn returns(disk: Stuck, within: Duration, work: impl FnOnce() + Send) -> bool {
    std::thread::scope(|s| {
        let work = s.spawn(work);
        let limit = Instant::now() + within;
        while !work.is_finished() && Instant::now() < limit {
            std::thread::sleep(Duration::from_millis(5));
        }
        let back = work.is_finished();
        // Without this, a failure would never end.
        drop(disk);
        back
    })
}

pub(crate) struct Fixture {
    pub dir: PathBuf,
    pub world: Arc<World>,
    registry: Mutex<Registry>,
    pub control: Control,
    calls: Mutex<Vec<String>>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}
impl Fixture {
    pub fn new() -> Self {
        let name = crate::automation_store::new_id().unwrap();
        let dir = std::env::temp_dir().join(format!("maestro-requests-{name}"));
        fs::create_dir_all(&dir).unwrap();
        let world = Arc::new(World::default());
        world.now.store(1_798_194_600, SeqCst);
        world.up.store(5_000, SeqCst);
        world.day.store(20_261_225, SeqCst);
        let control = open(&dir, &world);
        Self {
            dir,
            world,
            registry: Mutex::default(),
            control,
            calls: Mutex::default(),
        }
    }
    pub fn origin(&self, tab: &str) -> Origin {
        self.registry.lock().unwrap().issue(fake_scope(tab)).unwrap().origin
    }
    pub fn codex(&self, tab: &str) -> Origin {
        let mut scope = fake_scope(tab);
        scope.agent = Agent::Codex;
        self.registry.lock().unwrap().issue(scope).unwrap().origin
    }
    fn answered(&self, origin: &Origin, terms: Terms) -> String {
        let run = self.permit(origin, terms).reserve().unwrap();
        self.call(&run).unwrap();
        run.finish(Outcome::Done("parecer".into())).unwrap();
        let id = run.id.clone();
        run.ended();
        id
    }
    pub fn stick(&self) -> Stuck {
        stuck().push((self.dir.clone(), 0));
        Stuck(self.dir.clone())
    }
    pub fn revoke(&self, origin: &Origin) {
        self.registry.lock().unwrap().revoke(&origin.instance);
    }
    pub fn rows(&self) -> Vec<(u8, String, bool)> {
        let Ok(raw) = fs::read(self.dir.join(FILE)) else {
            return vec![];
        };
        let raw: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        raw["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                let state = r["state"].as_str().unwrap().into();
                (r["round"].as_u64().unwrap() as u8, state, r["ended"].as_bool().unwrap())
            })
            .collect()
    }
    /// Fake executor: the external effect is the recorded call, checked against what was on disk.
    fn call(&self, run: &Running) -> Result<(), Refused> {
        run.send(|terms, target| {
            assert!(target.agent() == Agent::Codex, "sent to a target nobody authorized");
            let rows = self.rows();
            assert_eq!(
                rows.last().map(|r| r.1.as_str()),
                Some("running"),
                "sent without a reservation on disk"
            );
            self.calls.lock().unwrap().push(terms.question.clone());
        })
    }
    fn calls(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
    pub fn permit(&self, origin: &Origin, terms: Terms) -> Permit {
        let id = self.control.propose(origin, CODEX, terms).unwrap();
        self.control.confirm(&id, "main").unwrap()
    }
    fn start(&self, tab: &str, task: &str) -> Running {
        self.permit(&self.origin(tab), terms(task)).reserve().unwrap()
    }
}
fn open(dir: &Path, world: &Arc<World>) -> Control {
    Control::new(dir, Box::new(Fake(world.clone())), Box::new(Fake(world.clone())))
}
const CODEX: Target = Target::Isolated(Agent::Codex);
pub(crate) fn terms(task: &str) -> Terms {
    Terms {
        task: task.into(),
        project: "sample".into(),
        root: format!("sample/{task}"),
        question: "O desconto está certo?".into(),
        goal: "Revisar o cálculo".into(),
        roles: ["Avaliar a revisão".into(), "Revisar".into()],
        model: "fake-model".into(),
        effort: "medium".into(),
        material: "src/discount.ts".into(),
        version: "v1".into(),
        access: vec!["read:sample".into()],
        deliver: Deliver::Origin,
        seconds: 600,
        rounds: 1,
    }
}
fn row(round: u8, state: &str, ended: bool) -> (u8, String, bool) {
    (round, state.into(), ended)
}

#[test]
fn one_click_reserves_on_disk_before_a_single_send() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    let permit = t.control.confirm(&id, "main").unwrap();
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Used));
    assert!(t.rows().is_empty(), "confirming spends nothing yet");

    let run = permit.reserve().unwrap();
    assert_eq!(permit.reserve().err(), Some(Refused::Used));
    assert_eq!((t.rows(), t.calls()), (vec![row(1, "running", false)], 0));

    t.call(&run).unwrap();
    assert_eq!(t.call(&run), Err(Refused::Used));
    run.finish(Outcome::Done("parecer".into())).unwrap();
    run.ended();
    assert_eq!((t.rows(), t.calls()), (vec![row(1, "done", true)], 1));
}

// ---- Authorization and last check ----

#[test]
fn simultaneous_clicks_reservations_and_sends_reach_the_executor_once() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    let gate = Barrier::new(8);
    let race = |work: &(dyn Fn() -> bool + Sync)| {
        std::thread::scope(|s| {
            let all: Vec<_> = (0..8)
                .map(|_| {
                    s.spawn(|| {
                        gate.wait();
                        work()
                    })
                })
                .collect();
            all.into_iter().map(|h| h.join().unwrap()).filter(|won| *won).count()
        })
    };
    let permit = Mutex::new(None);
    assert_eq!(
        race(&|| t
            .control
            .confirm(&id, "main")
            .map(|p| *permit.lock().unwrap() = Some(p))
            .is_ok()),
        1
    );
    let permit = permit.into_inner().unwrap().unwrap();
    let run = Mutex::new(None);
    assert_eq!(
        race(&|| permit.reserve().map(|r| *run.lock().unwrap() = Some(r)).is_ok()),
        1
    );
    let run = run.into_inner().unwrap().unwrap();
    assert_eq!(race(&|| t.call(&run).is_ok()), 1);
    assert_eq!((t.calls(), t.rows().len()), (1, 1));
}

#[test]
fn a_repeated_request_is_the_same_and_a_different_one_waits_for_the_tab() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.control.propose(&origin, CODEX, terms("task")).unwrap();
    assert_eq!(t.control.propose(&origin, CODEX, terms("task")), Ok(id.clone()));
    let mut other = terms("task");
    other.question = "E o frete?".into();
    assert_eq!(t.control.propose(&origin, CODEX, other.clone()), Err(Refused::TabBusy));
    let run = t.control.confirm(&id, "main").unwrap().reserve().unwrap();
    assert_eq!(t.control.propose(&origin, CODEX, terms("task")), Ok(id));
    t.call(&run).unwrap();
    run.finish(Outcome::Failed(Cause::Exit)).unwrap();
    assert_eq!(
        t.control.propose(&origin, CODEX, other.clone()),
        Err(Refused::TabBusy),
        "without a proven end"
    );
    run.ended();
    assert!(t.control.propose(&origin, CODEX, other).is_ok());
}

#[test]
fn a_dead_or_expired_request_does_not_hold_the_tab() {
    let t = Fixture::new();
    let old = t.origin("tab-a");
    let id = t.control.propose(&old, CODEX, terms("task")).unwrap();
    t.revoke(&old);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Revoked));
    let new = t.origin("tab-a");
    let permit = t.permit(&new, terms("task"));
    t.wait(301);
    let id = t.control.propose(&new, CODEX, terms("task")).unwrap();
    assert_ne!(id, permit.id);
}

#[test]
fn only_the_personal_edition_asks_the_other_agent_within_the_limits() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let propose = |o: &Origin, target, edit: fn(&mut Terms)| {
        let mut terms = terms("task");
        edit(&mut terms);
        t.control.propose(o, target, terms).err()
    };
    let mut scope = fake_scope("tab-me");
    scope.edition = "com.maestro.me".into();
    let me = t.registry.lock().unwrap().issue(scope).unwrap().origin;
    assert_eq!(propose(&me, CODEX, |_| ()), Some(Refused::Edition));
    assert_eq!(
        propose(&origin, Target::Isolated(Agent::Claude), |_| ()),
        Some(Refused::Invalid)
    );
    let edits: [fn(&mut Terms); 8] = [
        |t| t.rounds = 0,
        |t| t.rounds = 3,
        |t| t.seconds = 0,
        |t| t.seconds = 601,
        |t| t.question = " ".into(),
        |t| t.task.clear(),
        |t| t.project.clear(),
        |t| t.root.clear(),
    ];
    for edit in edits {
        assert_eq!(propose(&origin, CODEX, edit), Some(Refused::Invalid));
    }
    t.world.day.store(0, SeqCst);
    assert_eq!(propose(&origin, CODEX, |_| ()), Some(Refused::Unsupported));
    assert!(!t.dir.join(FILE).exists());
}

/// Every field of the terms, so that none is left out of the authorization.
const EDITS: [fn(&mut Terms); 14] = [
    |t| t.task.push('x'),
    |t| t.project.push('x'),
    |t| t.root.push('x'),
    |t| t.question.push('x'),
    |t| t.goal.push('x'),
    |t| t.roles.swap(0, 1),
    |t| t.model.push('x'),
    |t| t.effort.push('x'),
    |t| t.material.push('x'),
    |t| t.version.push('x'),
    |t| t.access.clear(),
    |t| t.deliver = Deliver::Person,
    |t| t.seconds -= 1,
    |t| t.rounds += 1,
];

#[test]
fn any_change_to_the_terms_needs_a_new_click() {
    for edit in EDITS {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        t.edit(Some(edit));
        assert_eq!(t.control.propose(&origin, CODEX, terms("task")), Err(Refused::Changed));
        t.edit(None);
        let id = t.control.propose(&origin, CODEX, terms("task")).unwrap();
        *t.world.edit.lock().unwrap() = Some(edit);
        assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Changed));
        *t.world.edit.lock().unwrap() = None;
        assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Changed));
        let new = t.control.propose(&origin, CODEX, terms("task")).unwrap();
        assert_ne!(new, id, "the tab is free to propose again");
        let permit = t.control.confirm(&new, "main").unwrap();
        *t.world.edit.lock().unwrap() = Some(edit);
        assert_eq!(permit.reserve().err(), Some(Refused::Changed));
        *t.world.edit.lock().unwrap() = None;
        assert_eq!(
            permit.reserve().err(),
            Some(Refused::Changed),
            "a refused authorization does not come back"
        );
        assert!(t.rows().is_empty());
    }
}

#[test]
fn only_the_origin_window_confirms_and_the_click_lasts_five_minutes() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    assert_eq!(t.control.confirm(&id, "other").err(), Some(Refused::Window));
    let permit = t.control.confirm(&id, "main").unwrap();
    t.wait(301);
    assert_eq!(permit.reserve().err(), Some(Refused::Expired));

    let permit = t.permit(&t.origin("tab-b"), terms("task"));
    t.wait(299);
    assert_eq!(permit.reserve().map(Running::ended), Ok(()));
    let permit = t.permit(&t.origin("tab-c"), terms("task"));
    t.wait(300);
    assert_eq!(permit.reserve().err(), Some(Refused::Expired));
    assert_eq!(t.rows().len(), 1);
}

#[test]
fn nothing_is_sent_when_the_world_changes_after_the_reservation() {
    type Change = fn(&Fixture, &Origin, &str);
    let changes: [(Change, Refused, &str); 5] = [
        (|t, _, id| t.control.cancel(id), Refused::Cancelled, "cancelled"),
        (|t, origin, _| t.revoke(origin), Refused::Revoked, "interrupted"),
        (
            |t, _, _| *t.world.edit.lock().unwrap() = Some(|t| t.version.push('x')),
            Refused::Changed,
            "interrupted",
        ),
        (
            |t, _, _| t.world.lost.store(true, SeqCst),
            Refused::Unconfirmed,
            "interrupted",
        ),
        (|t, _, _| t.wait(600), Refused::Expired, "interrupted"),
    ];
    for (change, reason, state) in changes {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let run = t.permit(&origin, terms("task")).reserve().unwrap();
        change(&t, &origin, &run.id);
        assert_eq!(t.call(&run), Err(reason));
        // A stop is never undone, even if the world goes back.
        *t.world.edit.lock().unwrap() = None;
        t.world.lost.store(false, SeqCst);
        assert_eq!(t.call(&run), Err(reason));
        assert_eq!(run.finish(Outcome::Done("tarde".into())), Err(reason));
        run.ended();
        assert_eq!(
            (t.calls(), t.rows()),
            (0, vec![row(1, state, true)]),
            "the reserved use counts"
        );
    }
}

#[test]
fn cancelling_works_at_every_step() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.control.propose(&origin, CODEX, terms("task")).unwrap();
    t.control.cancel(&id);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Cancelled));
    let permit = t.permit(&origin, terms("task"));
    t.control.cancel(&permit.id);
    assert_eq!(permit.reserve().err(), Some(Refused::Cancelled));
    assert!(t.rows().is_empty());

    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&run).unwrap();
    assert_eq!(run.check(), Ok(()));
    t.control.cancel(&run.id);
    assert_eq!(run.check(), Err(Refused::Cancelled));
    assert_eq!(run.finish(Outcome::Done("tarde".into())), Err(Refused::Cancelled));
    assert_eq!(t.rows(), [row(1, "cancelled", false)]);
    run.ended();
    assert_eq!(t.rows(), [row(1, "cancelled", true)]);
}

#[test]
fn late_unsent_and_repeated_answers_are_discarded() {
    let t = Fixture::new();
    let late = t.start("tab-a", "a");
    t.call(&late).unwrap();
    t.wait(600);
    assert_eq!(late.finish(Outcome::Done("tarde".into())), Err(Refused::Expired));
    late.ended();

    let unsent = t.start("tab-c", "c");
    assert_eq!(unsent.finish(Outcome::Done("inventado".into())), Err(Refused::NotSent));
    unsent.ended();

    let done = t.start("tab-d", "d");
    t.call(&done).unwrap();
    done.finish(Outcome::Done("um".into())).unwrap();
    assert_eq!(done.finish(Outcome::Done("dois".into())), Err(Refused::Used));
    done.ended();
    let states: Vec<_> = t.rows().into_iter().map(|r| r.1).collect();
    assert_eq!(states, ["interrupted", "failed", "done"]);
}

// ---- End, targets, rounds, pause and access to the answer ----

#[test]
fn an_executor_that_leaves_without_reporting_is_uncertain_only_after_sending() {
    let t = Fixture::new();
    let sent = t.start("tab-a", "a");
    t.call(&sent).unwrap();
    drop(sent);
    let unsent = t.start("tab-b", "b");
    drop(unsent);
    assert_eq!(t.rows(), [row(1, "uncertain", false), row(1, "interrupted", false)]);

    let t = Fixture::new();
    let sent = t.start("tab-a", "a");
    t.call(&sent).unwrap();
    sent.ended();
    let unsent = t.start("tab-b", "b");
    unsent.ended();
    assert_eq!(t.rows(), [row(1, "uncertain", true), row(1, "interrupted", true)]);
}

#[test]
fn a_target_tab_must_stay_the_same_instance() {
    let t = Fixture::new();
    let (origin, target) = (t.origin("tab-a"), t.codex("tab-b"));
    let itself = t.codex("tab-a");
    let to = |target: &Origin| {
        t.control
            .propose(&origin, Target::Tab(Box::new(target.clone())), terms("task"))
    };
    assert_eq!(to(&itself), Err(Refused::Invalid));

    let run = t
        .control
        .confirm(&to(&target).unwrap(), "main")
        .unwrap()
        .reserve()
        .unwrap();
    t.call(&run).unwrap();
    t.revoke(&target);
    t.codex("tab-b");
    assert_eq!(run.check(), Err(Refused::Revoked));
    assert_eq!(run.finish(Outcome::Done("de outra aba".into())), Err(Refused::Revoked));
    run.ended();
    assert_eq!(to(&target), Err(Refused::Revoked));

    let target = t.codex("tab-b");
    let id = to(&target).unwrap();
    t.revoke(&target);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Revoked));

    let target = t.codex("tab-c");
    t.control.cancel(&id);
    let permit = t.control.confirm(&to(&target).unwrap(), "main").unwrap();
    t.revoke(&target);
    assert_eq!(permit.reserve().err(), Some(Refused::Revoked));

    let target = t.codex("tab-c");
    let run = t
        .control
        .confirm(&to(&target).unwrap(), "main")
        .unwrap()
        .reserve()
        .unwrap();
    t.revoke(&target);
    assert_eq!((t.call(&run), t.calls()), (Err(Refused::Revoked), 1));
}

/// The same battery for both targets.
fn targets(t: &Fixture) -> [Target; 2] {
    [CODEX, Target::Tab(Box::new(t.codex("tab-target")))]
}

#[test]
fn a_second_round_needs_permission_and_a_third_never_starts() {
    for i in 0..2 {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let target = targets(&t)[i].clone();
        let run_once = |permit: Permit| {
            let run = permit.reserve().unwrap();
            t.call(&run).unwrap();
            run.finish(Outcome::Done("parecer".into())).unwrap();
            assert_eq!(
                t.control.next(&run.id, &origin).err(),
                Some(Refused::NotReady),
                "without a proven end"
            );
            let id = run.id.clone();
            run.ended();
            id
        };
        let mut two = terms("task");
        two.rounds = 2;
        let id = t.control.propose(&origin, target.clone(), two).unwrap();
        assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::NotReady));
        let first = t.control.confirm(&id, "main").unwrap();
        run_once(Permit {
            control: t.control.clone(),
            id: id.clone(),
            round: 1,
        });
        let second = t.control.next(&id, &origin).unwrap();
        assert_eq!(
            first.reserve().err(),
            Some(Refused::Used),
            "the permit of the first round does not fit"
        );
        run_once(second);
        assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Rounds));
        assert_eq!(t.rows(), [row(1, "done", true), row(2, "done", true)]);

        let id = t.control.propose(&origin, target, terms("task")).unwrap();
        let id = run_once(t.control.confirm(&id, "main").unwrap());
        assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Rounds));
    }
}

#[test]
fn a_new_round_is_checked_like_the_first() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let mut two = terms("task");
    two.rounds = 2;
    let id = t.answered(&origin, two);
    assert_eq!(t.control.next(&id, &t.origin("tab-a")).err(), Some(Refused::Revoked));
    *t.world.edit.lock().unwrap() = Some(|t| t.version.push('x'));
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Changed));
    *t.world.edit.lock().unwrap() = None;
    t.control.cancel(&id);
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Cancelled));
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Cancelled));
}

#[test]
fn pausing_holds_what_acts_alone_and_keeps_the_click() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let mut two = terms("task");
    two.rounds = 2;
    let pause = |value| t.world.paused.store(value, SeqCst);
    pause(true);
    // The click goes through to the end.
    let id = t.answered(&origin, two);
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Paused));
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Paused));
    pause(false);
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));

    let second = t.control.next(&id, &origin).unwrap();
    pause(true);
    assert_eq!(second.reserve().err(), Some(Refused::Paused));
    pause(false);
    assert_eq!(
        second.reserve().err(),
        Some(Refused::Used),
        "it does not leave by itself when the pause ends"
    );

    for sent in [false, true] {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let mut two = terms("task");
        two.rounds = 2;
        let id = t.answered(&origin, two);
        let run = t.control.next(&id, &origin).unwrap().reserve().unwrap();
        if sent {
            t.call(&run).unwrap();
        }
        t.world.paused.store(true, SeqCst);
        assert_eq!(if sent { run.check() } else { t.call(&run) }, Err(Refused::Paused));
        t.world.paused.store(false, SeqCst);
        assert_eq!(run.finish(Outcome::Done("dois".into())), Err(Refused::Paused));
        assert_eq!(t.rows()[1], row(2, "interrupted", false));
        assert_eq!(t.calls(), 1 + usize::from(sent));
    }
}

#[test]
fn only_the_same_live_origin_collects_what_was_authorized() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&run).unwrap();
    assert_eq!(t.control.collect(&run.id, &origin), Err(Refused::NotReady));
    run.finish(Outcome::Done("parecer".into())).unwrap();
    let id = run.id.clone();
    run.ended();
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
    assert_eq!(t.control.collect(&id, &t.origin("tab-a")), Err(Refused::Revoked));
    assert_eq!(t.control.collect(&id, &t.origin("tab-b")), Err(Refused::Revoked));
    *t.world.edit.lock().unwrap() = Some(|t| t.version.push('x'));
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Changed));
    *t.world.edit.lock().unwrap() = None;
    t.revoke(&origin);
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Revoked));

    let origin = t.origin("tab-c");
    let mut private = terms("task");
    private.deliver = Deliver::Person;
    let id = t.answered(&origin, private);
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Private));
}

#[test]
fn a_second_round_refused_before_its_reservation_keeps_the_first_answer() {
    type Refuse = fn(&Fixture, Permit);
    let refusals: [Refuse; 3] = [
        |t, permit| {
            t.world.paused.store(true, SeqCst);
            assert_eq!(permit.reserve().err(), Some(Refused::Paused));
            t.world.paused.store(false, SeqCst);
        },
        |t, permit| {
            for n in 0..9 {
                t.spend(n).unwrap();
            }
            assert_eq!(permit.reserve().err(), Some(Refused::Limit));
        },
        |_, permit| drop(permit),
    ];
    for refuse in refusals {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let mut two = terms("task");
        two.rounds = 2;
        let id = t.answered(&origin, two);
        refuse(&t, t.control.next(&id, &origin).unwrap());
        assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
        t.control.cancel(&id);
        assert_eq!(t.control.collect(&id, &origin), Err(Refused::Cancelled));
    }
}

#[test]
fn a_second_round_that_started_never_passes_the_old_answer_as_its_own() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let mut two = terms("task");
    two.rounds = 2;
    let id = t.answered(&origin, two);
    let run = t.control.next(&id, &origin).unwrap().reserve().unwrap();
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::NotReady));
    t.call(&run).unwrap();
    run.finish(Outcome::Failed(Cause::Exit)).unwrap();
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::NotReady));
    run.ended();
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::NotReady));
}

pub(crate) fn viewer(tab: &str) -> Viewer {
    let Terms {
        task, project, root, ..
    } = terms("task");
    Viewer {
        edition: PERSONAL.into(),
        window: "main".into(),
        tab: tab.into(),
        task,
        project,
        root,
    }
}

#[test]
fn after_a_reload_only_the_authorized_context_finds_the_answer() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&run).unwrap();
    // Reloading revokes the instance. A run already sent belongs to Rust.
    t.revoke(&origin);
    let new = t.origin("tab-a");
    assert_eq!(run.check(), Ok(()));
    let seen = t.seen("tab-a");
    assert_eq!((seen.stage, seen.held, answer(&seen)), (Stage::Running, true, None));
    run.finish(Outcome::Done("parecer".into())).unwrap();
    let id = run.id.clone();
    run.ended();

    let seen = t.seen("tab-a");
    assert_eq!(
        (&seen.id, seen.stage, seen.held),
        (&id, Stage::Closed(Status::Done), false)
    );
    let content = Content {
        terms: terms("task"),
        current: true,
        answer: Some((1, "parecer".into())),
        gaps: vec![],
        cause: None,
    };
    assert_eq!(seen.content, Some(content));
    let others: [fn(&mut Viewer); 6] = [
        |v| v.edition = "com.maestro.me".into(),
        |v| v.window.push('x'),
        |v| v.tab.push('x'),
        |v| v.task.push('x'),
        |v| v.project.push('x'),
        |v| v.root.push('x'),
    ];
    for edit in others {
        let mut other = viewer("tab-a");
        edit(&mut other);
        assert!(t.control.view(&other).is_empty());
    }
    assert_eq!(
        t.control.collect(&id, &new),
        Err(Refused::Revoked),
        "the new instance does not inherit"
    );

    t.edit(Some(|t| t.version.push('x')));
    let content = t.seen("tab-a").content.unwrap();
    assert!(content.answer.is_some() && !content.current, "outdated but readable");
    t.world.lost.store(true, SeqCst);
    assert_eq!(t.seen("tab-a").content, None, "a context that cannot be confirmed");
}

// ---- Record on disk, lock and limits ----

impl Fixture {
    /// A complete run in its own tab and task.
    fn spend(&self, n: usize) -> Result<(), Refused> {
        let permit = self.permit(&self.origin(&format!("spend-{n}")), terms(&format!("spend-{n}")));
        permit.reserve().map(Running::ended)
    }
    fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&fs::read(self.dir.join(FILE)).unwrap()).unwrap()
    }
    fn restart(&mut self) {
        // Releases the lock before opening again, as the process exit would.
        self.control = Control::new(
            &self.dir.join("none"),
            Box::new(Fake(self.world.clone())),
            Box::new(Fake(self.world.clone())),
        );
        self.control = open(&self.dir, &self.world);
    }
}

#[test]
fn two_tasks_run_together_and_the_same_task_or_a_third_waits() {
    let t = Fixture::new();
    let first = t.start("tab-a", "a");
    let same_task = t.permit(&t.origin("tab-b"), terms("a"));
    assert_eq!(same_task.reserve().err(), Some(Refused::TaskBusy));
    let mut same_root = terms("alias");
    same_root.root = terms("a").root;
    assert_eq!(
        t.permit(&t.origin("tab-c"), same_root).reserve().err(),
        Some(Refused::TaskBusy)
    );

    let second = t.start("tab-d", "d");
    let third = t.permit(&t.origin("tab-e"), terms("e"));
    assert_eq!(third.reserve().err(), Some(Refused::Full));
    first.finish(Outcome::Failed(Cause::Exit)).unwrap();
    assert_eq!(
        same_task.reserve().err(),
        Some(Refused::TaskBusy),
        "finished without proof of exit"
    );
    first.ended();
    // The click of whoever waited is still valid.
    let same_task = same_task.reserve().unwrap();
    assert_eq!(third.reserve().err(), Some(Refused::Full));
    second.ended();
    third.reserve().unwrap().ended();
    same_task.ended();
    assert_eq!(t.rows().len(), 4);
}

#[test]
fn an_unproven_exit_keeps_the_task_and_the_lock() {
    let t = Fixture::new();
    drop(t.start("tab-a", "a"));
    assert_eq!(
        t.permit(&t.origin("tab-b"), terms("a")).reserve().err(),
        Some(Refused::TaskBusy)
    );
    t.start("tab-c", "c").ended();
    let other = open(&t.dir, &t.world);
    let id = other.propose(&t.origin("tab-d"), CODEX, terms("d")).unwrap();
    assert_eq!(
        other.confirm(&id, "main").unwrap().reserve().err(),
        Some(Refused::InUse)
    );
}

#[test]
fn a_proven_end_frees_the_lock_even_with_a_copied_descriptor() {
    let t = Fixture::new();
    let run = t.start("tab-a", "a");
    // On Unix, a process being started elsewhere in the app holds such a copy for a moment.
    let copy = t.control.ledger().as_ref().unwrap().lock.0.try_clone().unwrap();
    run.ended();
    let next = t.permit(&t.origin("tab-b"), terms("b")).reserve();
    assert_eq!(next.map(Running::ended), Ok(()));
    drop(copy);
}

#[test]
fn a_second_process_waits_and_never_rewrites_what_is_running() {
    let t = Fixture::new();
    let run = t.start("tab-a", "a");
    let other = open(&t.dir, &t.world);
    let id = other.propose(&t.origin("tab-b"), CODEX, terms("b")).unwrap();
    let permit = other.confirm(&id, "main").unwrap();
    assert_eq!(permit.reserve().err(), Some(Refused::InUse));
    let states = |c: &Control| {
        c.history("tab-a")
            .unwrap()
            .iter()
            .map(|r| (r.state, r.ended))
            .collect::<Vec<_>>()
    };
    assert_eq!(states(&other), [(Status::Running, false)]);
    assert_eq!(t.rows(), [row(1, "running", false)]);
    t.call(&run).unwrap();
    run.finish(Outcome::Done("parecer".into())).unwrap();
    run.ended();
    permit.reserve().unwrap().ended();
    assert_eq!(states(&t.control), [(Status::Done, true)]);
    assert_eq!(
        t.rows().len(),
        2,
        "the second window preserves what the first one wrote"
    );
}

#[test]
fn a_restart_keeps_the_count_and_can_not_resend() {
    let mut t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&run).unwrap();
    let id = run.id.clone();
    // The process crashes: no `finish`, no `ended`, no Drop.
    let disk = fs::read(t.dir.join(FILE)).unwrap();
    drop(run);
    t.restart();
    fs::write(t.dir.join(FILE), &disk).unwrap();

    let raw = String::from_utf8(disk).unwrap();
    for secret in [
        "desconto",
        "Revisar",
        "sample",
        "fake-model",
        "discount",
        "medium",
        &origin.instance,
    ] {
        assert!(!raw.contains(secret), "{secret}");
    }
    let rows = t.control.history("tab-a").unwrap();
    assert_eq!((rows[0].state, rows[0].ended), (Status::Interrupted, false));
    assert_eq!(t.rows(), [row(1, "interrupted", false)]);
    assert!(t.control.history("tab-b").unwrap().is_empty());
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Unknown));
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Unknown));
    assert!(t.control.view(&viewer("tab-a")).is_empty());
    for n in 0..9 {
        t.spend(n).unwrap();
    }
    assert_eq!((t.spend(9), t.calls()), (Err(Refused::Limit), 1));
}

#[test]
fn ten_a_day_counting_every_reservation() {
    let t = Fixture::new();
    for n in 0..10 {
        t.spend(n).unwrap();
    }
    assert_eq!(t.spend(10), Err(Refused::Limit));
    assert_eq!(t.rows().len(), 10);
    t.world.day.store(20_261_226, SeqCst);
    assert_eq!(t.spend(11), Ok(()));
}

impl Fixture {
    fn clock(&self, seconds: i64, day: u64) {
        let now = self.world.now.load(SeqCst);
        self.world.now.store(now.checked_add_signed(seconds).unwrap(), SeqCst);
        self.world.day.store(day, SeqCst);
    }
}

#[test]
fn a_clock_that_goes_back_and_returns_does_not_free_the_day() {
    let t = Fixture::new();
    for n in 0..10 {
        t.spend(n).unwrap();
    }
    t.clock(-3600, 20_261_224);
    assert_eq!(t.spend(10), Err(Refused::Limit));
    t.clock(3600, 20_261_225);
    assert_eq!(t.spend(11), Err(Refused::Limit));

    let t = Fixture::new();
    t.spend(0).unwrap();
    t.clock(-3600, 20_261_225);
    assert_eq!(t.spend(1), Ok(()), "a small step back does not block free uses");
    assert_eq!(t.rows().len(), 2);
}

#[test]
fn a_clock_that_moved_neither_frees_uses_nor_blocks_forever() {
    let t = Fixture::new();
    let years = 1_103 * 86_400;
    t.clock(years, 20_300_101);
    for n in 0..10 {
        t.spend(n).unwrap();
    }
    t.clock(-years, 20_261_225);
    assert_eq!(t.spend(10), Err(Refused::Limit));
    t.clock(86_400, 20_261_226);
    assert_eq!(t.spend(11), Ok(()));
}

#[test]
fn rows_older_than_thirty_days_leave_on_the_next_write() {
    let t = Fixture::new();
    t.spend(0).unwrap();
    t.world.now.fetch_add(30 * 86_400, SeqCst);
    t.world.day.store(20_270_124, SeqCst);
    t.spend(1).unwrap();
    assert_eq!(t.rows().len(), 2);
    t.world.now.fetch_add(1, SeqCst);
    t.spend(2).unwrap();
    assert_eq!(t.rows().len(), 2);
}

#[test]
fn a_failed_reservation_sends_nothing_and_a_failed_ending_keeps_the_answer() {
    let t = Fixture::new();
    t.spend(0).unwrap();
    let file = t.dir.join(FILE);
    let good = fs::read(&file).unwrap();
    let block = || {
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        fs::write(file.join("x"), "x").unwrap();
    };
    let unblock = |data: &[u8]| {
        fs::remove_dir_all(&file).unwrap();
        fs::write(&file, data).unwrap();
    };
    // Another run holds the lock, so the failure comes from writing and not from opening.
    let other = t.start("tab-z", "z");
    let held = fs::read(&file).unwrap();
    block();
    let permit = t.permit(&t.origin("tab-a"), terms("task"));
    assert_eq!(permit.reserve().err(), Some(Refused::Storage));
    unblock(&held);
    assert_eq!((permit.reserve().err(), t.calls()), (Some(Refused::Used), 0));

    let run = t.permit(&t.origin("tab-a"), terms("task")).reserve().unwrap();
    assert_eq!(t.rows().len(), 3, "a failed reservation does not count");
    t.call(&run).unwrap();
    let running = fs::read(&file).unwrap();
    block();
    run.finish(Outcome::Done("parecer".into())).unwrap();
    assert!(answer(&t.seen("tab-a")).is_some());
    unblock(&running);
    run.ended();
    other.ended();
    assert_eq!(t.rows()[2], row(1, "done", true));
    assert!(good.len() < running.len());
}

#[test]
fn a_missing_record_is_only_a_first_use_while_the_lock_is_unmarked() {
    let mut t = Fixture::new();
    // A lock created by a read, or by a first reservation that did not finish.
    assert!(t.control.history("tab-a").unwrap().is_empty());
    assert!(t.dir.join(LOCK).exists());
    t.restart();
    t.spend(0).unwrap();
    for _ in 0..2 {
        fs::remove_file(t.dir.join(FILE)).unwrap_or_default();
        assert_eq!(t.spend(1), Err(Refused::Storage));
        assert_eq!(t.control.history("tab-a").err(), Some(Refused::Storage));
        assert!(!t.dir.join(FILE).exists());
        t.restart();
    }
}

#[test]
fn damaged_or_newer_records_stay_intact_and_block() {
    let t = Fixture::new();
    t.spend(0).unwrap();
    let mut newer = t.json();
    newer["version"] = 2.into();
    let mut extra = t.json();
    extra["rows"][0]["note"] = "x".into();
    let mut repeated = t.json();
    let first = repeated["rows"][0].clone();
    repeated["rows"].as_array_mut().unwrap().push(first);
    for (raw, reason) in [
        ("".into(), Refused::Storage),
        ("{".into(), Refused::Storage),
        (newer.to_string(), Refused::Newer),
        (extra.to_string(), Refused::Storage),
        (repeated.to_string(), Refused::Storage),
    ] {
        fs::write(t.dir.join(FILE), &raw).unwrap();
        assert_eq!(t.spend(1), Err(reason), "{raw}");
        assert_eq!(fs::read_to_string(t.dir.join(FILE)).unwrap(), raw);
    }
}

#[test]
fn the_local_day_comes_from_the_system_only_on_windows() {
    let today = SystemClock.today();
    if cfg!(windows) {
        assert!((20_260_101..30_000_101).contains(&today.unwrap()));
    } else {
        assert!(today.is_err());
    }
    assert!(SystemClock.now() > 1_798_000_000);
    let start = SystemClock.elapsed();
    std::thread::sleep(Duration::from_millis(5));
    assert!(SystemClock.elapsed() > start);
}

#[test]
fn waiting_for_the_exit_does_not_spoil_a_finished_answer() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&run).unwrap();
    run.finish(Outcome::Done("parecer".into())).unwrap();
    t.wait(600);
    let _ = run.check();
    let id = run.id.clone();
    run.ended();
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
}

#[test]
fn cancelling_during_the_effect_does_not_wait_and_discards_the_answer() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    run.send(|_, _| t.control.cancel(&run.id)).unwrap();
    assert_eq!(run.check(), Err(Refused::Cancelled));
    assert_eq!(run.finish(Outcome::Done("tarde".into())), Err(Refused::Cancelled));
    assert_eq!(answer(&t.seen("tab-a")), None);
}

// ---- Second review ----

impl Fixture {
    pub fn edit(&self, edit: Option<fn(&mut Terms)>) {
        let mut current = self.world.edit.lock().unwrap();
        *current = edit;
        self.world.revision.fetch_add(1, SeqCst);
    }
    pub fn wait(&self, seconds: u64) {
        self.world.now.fetch_add(seconds, SeqCst);
        self.world.up.fetch_add(seconds, SeqCst);
    }
    /// The newest request of the tab, as the person sees it.
    fn seen(&self, tab: &str) -> View {
        self.control.view(&viewer(tab)).remove(0)
    }
    /// Another run keeps the state busy, as a slow disk does, and the material changes meanwhile.
    fn change_while_busy<T: Send>(&self, act: impl FnOnce() -> T + Send) -> T {
        let gate = Arc::new(Barrier::new(2));
        *self.world.reading.lock().unwrap() = Some(gate.clone());
        std::thread::scope(|s| {
            let done = s.spawn(act);
            gate.wait();
            let busy = self.control.state();
            gate.wait();
            self.edit(Some(|t| t.version.push('x')));
            std::thread::sleep(Duration::from_millis(200));
            drop(busy);
            done.join().unwrap()
        })
    }
}
fn answer(view: &View) -> Option<&str> {
    view.content.as_ref()?.answer.as_ref().map(|(_, text)| text.as_str())
}
fn two_rounds() -> Terms {
    let mut two = terms("task");
    two.rounds = 2;
    two
}

#[test]
fn a_revocation_during_a_read_blocks_the_send() {
    let t = Fixture::new();
    let run = t.start("tab-a", "a");
    let gate = Arc::new(Barrier::new(2));
    *t.world.reading.lock().unwrap() = Some(gate.clone());
    std::thread::scope(|s| {
        let send = s.spawn(|| t.call(&run));
        gate.wait();
        t.edit(Some(|terms| terms.access.clear()));
        gate.wait();
        assert_eq!(send.join().unwrap(), Err(Refused::Changed));
    });
    assert_eq!(t.calls(), 0);
    run.ended();
}

#[test]
fn a_loss_seen_while_the_control_is_busy_still_counts() {
    let t = Fixture::new();
    let run = t.start("tab-a", "a");
    let gate = Arc::new(Barrier::new(2));
    *t.world.reading.lock().unwrap() = Some(gate.clone());
    t.edit(Some(|terms| terms.access.clear()));
    std::thread::scope(|s| {
        let send = s.spawn(|| t.call(&run));
        gate.wait();
        let busy = t.control.state();
        gate.wait();
        // Keep the lock through the first attempt, as in change_while_busy.
        std::thread::sleep(Duration::from_millis(150));
        t.edit(None);
        drop(busy);
        assert_eq!(send.join().unwrap(), Err(Refused::Changed));
    });
    assert_eq!(t.calls(), 0);
    run.ended();
}

#[test]
fn a_change_while_waiting_for_another_run_stops_the_send() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    assert_eq!(t.change_while_busy(|| t.call(&run)), Err(Refused::Changed));
    assert_eq!(t.calls(), 0);
}

#[test]
fn a_change_while_waiting_for_another_run_stops_the_delivery() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.answered(&origin, terms("task"));
    let got = t.change_while_busy(|| t.control.collect(&id, &origin));
    assert_eq!(got, Err(Refused::Changed));
}

#[test]
fn a_cancellation_during_the_last_reading_is_respected() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    let gate = Arc::new(Barrier::new(2));
    *t.world.reading.lock().unwrap() = Some(gate.clone());
    let sent = std::thread::scope(|s| {
        let sent = s.spawn(|| t.call(&run));
        gate.wait();
        t.control.cancel(&run.id);
        gate.wait();
        sent.join().unwrap()
    });
    assert_eq!((sent, t.calls()), (Err(Refused::Cancelled), 0));
}

#[test]
fn only_the_authorized_context_and_access_show_the_answer_and_the_terms() {
    for (i, edit) in EDITS.into_iter().enumerate() {
        let t = Fixture::new();
        t.answered(&t.origin("tab-a"), terms("task"));
        t.edit(Some(edit));
        let seen = t.seen("tab-a");
        // Task, project, folder and access. The other fields only make it outdated.
        if matches!(i, 0..=2 | 10) {
            assert_eq!(seen.content, None, "{i}");
            assert_eq!(seen.stage, Stage::Closed(Status::Done));
        } else {
            let content = seen.content.unwrap();
            assert_eq!((content.current, content.terms), (false, terms("task")), "{i}");
            assert!(content.answer.is_some(), "{i}");
        }
        t.edit(None);
        assert!(answer(&t.seen("tab-a")).is_some(), "reading follows the access of now");
    }
}

#[test]
fn a_record_changed_by_others_during_a_run_is_never_overwritten() {
    type Tamper = fn(&Fixture);
    let tampers: [Tamper; 4] = [
        |t| fs::remove_file(t.dir.join(FILE)).unwrap(),
        |t| fs::write(t.dir.join(FILE), "{").unwrap(),
        |t| {
            let mut newer = t.json();
            newer["version"] = 2.into();
            fs::write(t.dir.join(FILE), newer.to_string()).unwrap();
        },
        |t| {
            let mut other = t.json();
            other["rows"][0]["tab"] = "someone".into();
            fs::write(t.dir.join(FILE), other.to_string()).unwrap();
        },
    ];
    for (i, tamper) in tampers.into_iter().enumerate() {
        let t = Fixture::new();
        let run = t.start("tab-a", "task");
        t.call(&run).unwrap();
        tamper(&t);
        let disk = || fs::read(t.dir.join(FILE)).ok();
        let foreign = disk();
        let reason = if i == 2 { Refused::Newer } else { Refused::Storage };
        assert_eq!(t.spend(1), Err(reason), "{i}");
        assert_eq!(disk(), foreign, "{i}: a reservation");
        run.finish(Outcome::Done("parecer".into())).unwrap();
        assert_eq!(disk(), foreign, "{i}: a conclusion");
        run.ended();
        assert_eq!(disk(), foreign, "{i}: an end");
        assert!(answer(&t.seen("tab-a")).is_some(), "{i}: the answer stays in memory");
        if i < 3 {
            assert_eq!(t.spend(2), Err(reason), "{i}: still blocked without a run");
            assert_eq!(disk(), foreign, "{i}: a new opening");
        }
    }
}

#[test]
fn the_previous_answer_stays_until_a_new_one_arrives() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let mut private = terms("task");
    private.deliver = Deliver::Person;
    let old = t.answered(&origin, private);
    let ids = || {
        t.control
            .view(&viewer("tab-a"))
            .into_iter()
            .map(|v| v.id)
            .collect::<Vec<_>>()
    };
    let kept = || {
        t.control
            .view(&viewer("tab-a"))
            .iter()
            .any(|v| v.id == old && answer(v).is_some())
    };
    let other_tab = t.answered(&t.origin("tab-b"), terms("other"));

    let first = t.control.propose(&origin, CODEX, terms("task")).unwrap();
    assert_eq!(ids(), [first.clone(), old.clone()], "newest first");
    t.control.cancel(&first);
    let permit = t.permit(&origin, terms("task"));
    assert_eq!(
        ids(),
        [permit.id.clone(), old.clone()],
        "discarded requests do not pile up"
    );
    t.edit(Some(|t| t.version.push('x')));
    assert_eq!(permit.reserve().err(), Some(Refused::Changed));
    t.edit(None);
    assert!(kept());

    let failed = t.permit(&origin, terms("task")).reserve().unwrap();
    t.call(&failed).unwrap();
    failed.finish(Outcome::Failed(Cause::Exit)).unwrap();
    failed.ended();
    assert!(kept(), "a run without an answer does not erase the previous one");
    let new = t.answered(&origin, terms("task"));
    assert_eq!(ids(), [new], "the new answer replaces it");
    assert!(
        t.control.state().jobs.contains_key(&other_tab),
        "other tabs are not touched"
    );
}

#[test]
fn a_kept_request_does_not_open_a_second_one_in_the_tab() {
    for task in ["task", "elsewhere"] {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let old = t.answered(&origin, two_rounds());
        let new = t.control.propose(&origin, CODEX, terms(task)).unwrap();
        assert_eq!(t.control.next(&old, &origin).err(), Some(Refused::TabBusy));
        let run = t.control.confirm(&new, "main").unwrap().reserve().unwrap();
        assert_eq!(t.control.next(&old, &origin).err(), Some(Refused::TabBusy));
        assert_eq!(t.control.collect(&old, &origin), Ok("parecer".into()));
        run.ended();
        let _second = t.control.next(&old, &origin).unwrap();
        assert_eq!(t.control.propose(&origin, CODEX, terms(task)), Err(Refused::TabBusy));
    }
}

#[test]
fn a_change_once_seen_ends_the_authorization_even_if_undone() {
    type See = fn(&Fixture, &str, &Origin);
    let seen_by: [See; 3] = [
        |t, id, origin| assert_eq!(t.control.collect(id, origin), Err(Refused::Changed)),
        |t, id, origin| assert_eq!(t.control.next(id, origin).err(), Some(Refused::Changed)),
        |t, _, _| drop(t.seen("tab-a")),
    ];
    for see in seen_by {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let id = t.answered(&origin, two_rounds());
        t.edit(Some(|t| t.access.clear()));
        see(&t, &id, &origin);
        t.edit(None);
        assert_eq!(t.control.collect(&id, &origin), Err(Refused::Changed));
        assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Changed));
        assert!(t.permit(&origin, terms("task")).reserve().is_ok(), "a new click works");
    }
}

#[test]
fn terms_that_cannot_be_read_now_refuse_without_ending_the_authorization() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let lost = |value| t.world.lost.store(value, SeqCst);
    lost(true);
    let refused = t.control.propose(&origin, CODEX, two_rounds());
    assert_eq!(refused, Err(Refused::Unconfirmed));
    lost(false);
    let id = t.control.propose(&origin, CODEX, two_rounds()).unwrap();
    lost(true);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Unconfirmed));
    lost(false);
    let run = t.control.confirm(&id, "main").unwrap().reserve().unwrap();
    t.call(&run).unwrap();
    run.finish(Outcome::Done("parecer".into())).unwrap();
    run.ended();
    lost(true);
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Unconfirmed));
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Unconfirmed));
    lost(false);
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
    let permit = t.control.next(&id, &origin).unwrap();
    // From the reservation on, not being able to confirm costs the permission.
    lost(true);
    assert_eq!(permit.reserve().err(), Some(Refused::Unconfirmed));
    lost(false);
    assert_eq!(permit.reserve().err(), Some(Refused::Used));
}

#[test]
fn a_change_seen_before_the_send_stops_it() {
    let access: fn(&mut Terms) = |t| t.access.clear();
    let glance = |t: &Fixture, tab: &str| {
        t.edit(Some(access));
        t.seen(tab);
        t.edit(None);
    };
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.control.propose(&origin, CODEX, terms("task")).unwrap();
    glance(&t, "tab-a");
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Changed));
    let permit = t.permit(&origin, terms("task"));
    glance(&t, "tab-a");
    assert_eq!(permit.reserve().err(), Some(Refused::Changed));

    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    glance(&t, "tab-a");
    assert_eq!((t.call(&run), t.calls()), (Err(Refused::Changed), 0));
    run.ended();
}

/// Task, project, folder and access, by their position in `EDITS`.
fn is_context(edit: usize) -> bool {
    matches!(edit, 0..=2 | 10)
}

#[test]
fn losing_the_context_or_the_access_stops_a_run_for_good_and_other_changes_do_not() {
    for (i, edit) in EDITS.into_iter().enumerate() {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let run = t.permit(&origin, terms("task")).reserve().unwrap();
        t.call(&run).unwrap();
        t.edit(Some(edit));
        // The screen is who notices it here. Any reading counts.
        t.seen("tab-a");
        t.edit(None);
        let lost = is_context(i);
        let expected = if lost { Err(Refused::Changed) } else { Ok(()) };
        assert_eq!(run.check(), expected, "{i}");
        assert_eq!(run.finish(Outcome::Done("parecer".into())), expected, "{i}");
        let id = run.id.clone();
        run.ended();
        let state = if lost { "interrupted" } else { "done" };
        assert_eq!(t.rows(), [row(1, state, true)], "{i}: counted once");
        assert_eq!(answer(&t.seen("tab-a")).is_some(), !lost, "{i}");
        assert_eq!(t.control.collect(&id, &origin), Err(Refused::Changed), "{i}");
    }
}

#[test]
fn an_answer_that_arrives_with_the_loss_of_access_is_not_accepted() {
    for (i, edit) in EDITS.into_iter().enumerate() {
        let t = Fixture::new();
        let run = t.start("tab-a", "task");
        t.call(&run).unwrap();
        t.edit(Some(edit));
        let finished = run.finish(Outcome::Done("parecer".into()));
        t.edit(None);
        if is_context(i) {
            assert_eq!(finished, Err(Refused::Changed), "{i}");
            assert_eq!(answer(&t.seen("tab-a")), None, "{i}");
        } else {
            assert_eq!(finished, Ok(()), "{i}");
            assert!(!t.seen("tab-a").content.unwrap().current, "{i}: outdated");
        }
    }
}

#[test]
fn terms_that_cannot_be_read_do_not_stop_a_run_and_hide_its_answer() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    t.call(&run).unwrap();
    t.world.lost.store(true, SeqCst);
    t.seen("tab-a");
    assert_eq!(run.check(), Ok(()));
    assert_eq!(run.finish(Outcome::Done("parecer".into())), Ok(()));
    assert_eq!(t.seen("tab-a").content, None);
    t.world.lost.store(false, SeqCst);
    assert_eq!(answer(&t.seen("tab-a")), Some("parecer"));
}

#[test]
fn a_reading_that_hangs_does_not_hold_the_end_of_a_run() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    t.call(&run).unwrap();
    let gate = Arc::new(Barrier::new(2));
    *t.world.reading.lock().unwrap() = Some(gate.clone());
    let (tx, finished) = std::sync::mpsc::channel();
    let result = std::thread::scope(|s| {
        s.spawn(|| tx.send(run.finish(Outcome::Done("parecer".into()))));
        let result = finished.recv_timeout(Duration::from_secs(10));
        // Nobody waits at the gate when the terms were not read at all.
        let read = t.world.reading.lock().unwrap().take().is_none();
        if read {
            gate.wait();
            gate.wait();
        }
        assert!(read, "the terms were not read again");
        result
    });
    assert_eq!(result, Ok(Ok(())));
    assert_eq!(answer(&t.seen("tab-a")), Some("parecer"));
}

#[test]
fn a_partial_answer_is_only_for_the_person() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, two_rounds()).reserve().unwrap();
    t.call(&run).unwrap();
    let gaps = vec!["src/tax.ts".to_owned()];
    run.finish(Outcome::Partial("parecer".into(), gaps.clone())).unwrap();
    let id = run.id.clone();
    run.ended();
    let seen = t.seen("tab-a").content.unwrap();
    assert_eq!((seen.answer, seen.gaps), (Some((1, "parecer".into())), gaps));
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::Partial));
    assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Partial));
    assert_eq!(t.rows(), [row(1, "done", true)], "the record keeps its format");
}

#[test]
fn a_failure_tells_its_cause_only_to_who_may_see_the_request() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    run.finish(Outcome::Failed(Cause::Login)).unwrap();
    run.ended();
    assert_eq!(t.seen("tab-a").content.unwrap().cause, Some(Cause::Login));
    assert!(!fs::read_to_string(t.dir.join(FILE)).unwrap().contains("ogin"));
    t.edit(Some(|t| t.access.clear()));
    assert_eq!(t.seen("tab-a").content, None);
}

#[test]
fn a_failed_second_round_tells_its_own_cause_beside_the_first_answer() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.answered(&origin, two_rounds());
    let run = t.control.next(&id, &origin).unwrap().reserve().unwrap();
    run.finish(Outcome::Failed(Cause::Policy)).unwrap();
    run.ended();
    let seen = t.seen("tab-a").content.unwrap();
    assert_eq!(
        (seen.answer, seen.cause),
        (Some((1, "parecer".into())), Some(Cause::Policy))
    );
    assert_eq!(t.control.collect(&id, &origin), Err(Refused::NotReady));
}

#[test]
fn a_change_noticed_by_the_executor_counts_like_one_that_was_read() {
    for (change, expected) in [(Change::Context, Err(Refused::Changed)), (Change::Material, Ok(()))] {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let run = t.permit(&origin, terms("task")).reserve().unwrap();
        t.call(&run).unwrap();
        run.notice(change);
        assert_eq!(run.check(), expected);
        assert_eq!(run.finish(Outcome::Done("parecer".into())), expected);
        let seen = t.seen("tab-a").content.unwrap();
        assert_eq!((seen.current, seen.answer.is_some()), (false, expected.is_ok()));
        assert_eq!(t.control.collect(&run.id, &origin), Err(Refused::Changed));
    }
}

#[test]
fn the_order_shows_what_was_authorized_and_spends_nothing() {
    let t = Fixture::new();
    let permit = t.permit(&t.origin("tab-a"), terms("task"));
    let order = permit.order().unwrap();
    assert_eq!(
        (order.id, order.round, order.terms),
        (permit.id.clone(), 1, terms("task"))
    );
    assert!(order.target.same(&CODEX));
    assert!(t.rows().is_empty());
    assert!(permit.reserve().is_ok(), "reading the order does not use the click");
}

#[test]
fn changing_the_date_neither_extends_nor_shortens_a_deadline() {
    for step in [-150, -100_000, 100_000] {
        let t = Fixture::new();
        let permit = t.permit(&t.origin("tab-a"), terms("task"));
        t.wait(200);
        t.clock(step, 20_261_225);
        t.wait(99);
        let run = permit.reserve().unwrap();
        t.call(&run).unwrap();
        t.wait(400);
        t.clock(step, 20_261_225);
        t.wait(199);
        assert_eq!(run.check(), Ok(()));
        t.wait(1);
        assert_eq!(run.check(), Err(Refused::Expired));
        run.ended();

        let permit = t.permit(&t.origin("tab-b"), terms("task"));
        t.wait(200);
        t.clock(step, 20_261_225);
        t.wait(100);
        assert_eq!(permit.reserve().err(), Some(Refused::Expired));
    }
}

#[test]
fn impossible_rows_stay_intact_and_block() {
    type Break = fn(&mut serde_json::Value);
    let breaks: [Break; 8] = [
        |r| r[1]["state"] = "running".into(),
        |r| r[0]["round"] = 0.into(),
        |r| r[0]["round"] = 3.into(),
        |r| r[0]["id"] = "".into(),
        |r| r[0]["tab"] = "".into(),
        |r| r[0]["day"] = 20_261_325.into(),
        |r| r[0]["day"] = 20_261_200.into(),
        |r| r[1]["day"] = 0.into(),
    ];
    for (i, edit) in breaks.into_iter().enumerate() {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let id = t.answered(&origin, two_rounds());
        t.control.next(&id, &origin).unwrap().reserve().unwrap().ended();
        let mut book = t.json();
        edit(&mut book["rows"]);
        let raw = book.to_string();
        fs::write(t.dir.join(FILE), &raw).unwrap();
        assert_eq!(t.spend(1), Err(Refused::Storage), "{i}");
        assert_eq!(t.control.history("tab-a").err(), Some(Refused::Storage), "{i}");
        assert_eq!(fs::read_to_string(t.dir.join(FILE)).unwrap(), raw, "{i}");
    }
}

#[test]
fn a_second_round_stays_valid_after_the_first_one_expires() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.answered(&origin, two_rounds());
    t.control.next(&id, &origin).unwrap().reserve().unwrap().ended();
    let mut book = t.json();
    book["rows"].as_array_mut().unwrap().remove(0);
    fs::write(t.dir.join(FILE), book.to_string()).unwrap();
    assert_eq!(t.spend(1), Ok(()));
}

#[test]
fn the_effect_receives_the_authorized_target() {
    let t = Fixture::new();
    let target = t.codex("tab-b");
    let to = Target::Tab(Box::new(target.clone()));
    let id = t
        .control
        .propose(&t.origin("tab-a"), to.clone(), terms("task"))
        .unwrap();
    let run = t.control.confirm(&id, "main").unwrap().reserve().unwrap();
    assert_eq!(run.send(|_, sent| sent.same(&to)), Ok(true));
}

#[test]
fn a_first_round_whose_end_was_not_saved_does_not_block_the_record() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let file = t.dir.join(FILE);
    let run = t.permit(&origin, two_rounds()).reserve().unwrap();
    t.call(&run).unwrap();
    let running = fs::read(&file).unwrap();
    // The disk refuses the end of the first round and then recovers.
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    run.finish(Outcome::Done("um".into())).unwrap();
    let id = run.id.clone();
    run.ended();
    fs::remove_dir(&file).unwrap();
    fs::write(&file, &running).unwrap();

    let second = t.control.next(&id, &origin).unwrap().reserve().unwrap();
    t.call(&second).unwrap();
    second.finish(Outcome::Done("dois".into())).unwrap();
    second.ended();
    let states: Vec<_> = t
        .control
        .history("tab-a")
        .unwrap()
        .into_iter()
        .map(|r| (r.round, r.state, r.ended))
        .collect();
    assert_eq!(states.len(), 2);
    assert!(states.contains(&(1, Status::Interrupted, false)) && states.contains(&(2, Status::Done, true)));
    assert_eq!(t.spend(1), Ok(()));
    let again = open(&t.dir, &t.world);
    assert_eq!(again.history("tab-a").unwrap().len(), 2);
    let id = again.propose(&t.origin("tab-z"), CODEX, terms("z")).unwrap();
    assert!(again.confirm(&id, "main").unwrap().reserve().is_ok());
}

#[test]
fn a_row_that_could_not_be_read_back_is_never_written() {
    let t = Fixture::new();
    t.spend(1).unwrap();
    let before = fs::read(t.dir.join(FILE)).unwrap();
    t.world.day.store(20_261_232, SeqCst);
    assert_eq!(t.spend(2), Err(Refused::Storage));
    assert_eq!(fs::read(t.dir.join(FILE)).unwrap(), before);
    t.world.day.store(20_261_225, SeqCst);
    assert_eq!(t.spend(3), Ok(()));
}

// ---- Third review ----

#[test]
fn an_outdated_request_gives_the_tab_to_the_current_one() {
    for clicked in [false, true] {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let old = t.control.propose(&origin, CODEX, terms("task")).unwrap();
        let permit = clicked.then(|| t.control.confirm(&old, "main").unwrap());
        // The material moved on, so what is read for any terms is always the new version.
        t.edit(Some(|t| t.version = "v2".into()));
        let mut newer = terms("task");
        newer.version = "v2".into();
        let new = t.control.propose(&origin, CODEX, newer).unwrap();
        assert_ne!(new, old);
        assert_eq!(t.control.confirm(&old, "main").err(), Some(Refused::Unknown));
        assert!(permit.is_none_or(|p| p.reserve().is_err()));
        assert!(t.control.confirm(&new, "main").is_ok());
    }
}

#[test]
fn an_answer_that_saw_a_change_is_never_current_again() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    t.call(&run).unwrap();
    t.edit(Some(|t| t.version.push('x')));
    assert!(!t.seen("tab-a").content.unwrap().current);
    run.finish(Outcome::Done("parecer".into())).unwrap();
    t.edit(None);
    let content = t.seen("tab-a").content.unwrap();
    assert!(content.answer.is_some() && !content.current);
}

#[test]
fn an_abandoned_permission_frees_the_tab_and_keeps_the_previous_answer() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    drop(t.permit(&origin, terms("task")));
    let id = t.answered(&origin, two_rounds());
    let second = t.control.next(&id, &origin).unwrap();
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
    drop(second);
    assert_eq!(t.control.collect(&id, &origin), Ok("parecer".into()));
    assert!(t.control.propose(&origin, CODEX, terms("task")).is_ok());
}

#[cfg(windows)]
#[test]
fn the_lock_can_not_be_deleted_during_a_run() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    assert!(fs::remove_file(t.dir.join(LOCK)).is_err());
    let other = open(&t.dir, &t.world);
    let id = other.propose(&t.origin("tab-b"), CODEX, terms("task")).unwrap();
    let permit = other.confirm(&id, "main").unwrap();
    assert_eq!(permit.reserve().err(), Some(Refused::InUse));
    run.ended();
}

#[test]
fn a_repeated_request_is_only_returned_to_who_can_use_it() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let again = |origin: &Origin, target| t.control.propose(origin, target, terms("task"));
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    assert_eq!(again(&origin, CODEX), Ok(run.id.clone()));
    let tab = Target::Tab(Box::new(t.codex("tab-b")));
    assert_eq!(again(&origin, tab), Err(Refused::TabBusy), "another target");
    t.revoke(&origin);
    assert_eq!(again(&origin, CODEX), Err(Refused::Revoked), "a closed origin");
    let origin = t.origin("tab-a");
    assert_eq!(again(&origin, CODEX), Err(Refused::TabBusy), "another instance");
    run.ended();
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    t.control.cancel(&run.id);
    assert_eq!(again(&origin, CODEX), Err(Refused::TabBusy), "cancelled");
    run.ended();
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    run.finish(Outcome::Failed(Cause::Exit)).unwrap();
    assert_eq!(again(&origin, CODEX), Err(Refused::TabBusy), "over");
}

#[test]
fn a_tab_of_the_other_edition_is_not_a_target() {
    let t = Fixture::new();
    let mut scope = fake_scope("tab-b");
    scope.agent = Agent::Codex;
    scope.edition = "com.maestro.me".into();
    let other = t.registry.lock().unwrap().issue(scope).unwrap().origin;
    let target = Target::Tab(Box::new(other));
    assert_eq!(
        t.control.propose(&t.origin("tab-a"), target, terms("task")),
        Err(Refused::Invalid)
    );
}

#[test]
fn a_refused_reservation_gives_the_lock_back() {
    let t = Fixture::new();
    for n in 0..10 {
        t.spend(n).unwrap();
    }
    assert_eq!(t.spend(10), Err(Refused::Limit));
    t.clock(86_400, 20_261_226);
    let other = open(&t.dir, &t.world);
    let id = other.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    assert!(other.confirm(&id, "main").unwrap().reserve().is_ok());
}

#[test]
fn a_click_confirmed_before_a_reload_does_not_hold_the_tab() {
    let t = Fixture::new();
    let old = t.origin("tab-a");
    let permit = t.permit(&old, terms("task"));
    t.revoke(&old);
    assert!(t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).is_ok());
    assert!(permit.reserve().is_err());
}

#[test]
fn the_second_round_has_its_own_time_and_needs_the_target() {
    for closed in [false, true] {
        let t = Fixture::new();
        let origin = t.origin("tab-a");
        let target = t.codex("tab-b");
        let to = Target::Tab(Box::new(target.clone()));
        let id = t.control.propose(&origin, to, two_rounds()).unwrap();
        let run = t.control.confirm(&id, "main").unwrap().reserve().unwrap();
        t.call(&run).unwrap();
        run.finish(Outcome::Done("parecer".into())).unwrap();
        run.ended();
        t.wait(1_000);
        if closed {
            t.revoke(&target);
            assert_eq!(t.control.next(&id, &origin).err(), Some(Refused::Revoked));
        } else {
            assert!(t.control.next(&id, &origin).unwrap().reserve().is_ok());
        }
    }
}

#[test]
fn a_cancelled_run_that_leaves_without_a_result_is_recorded_as_cancelled() {
    let t = Fixture::new();
    let run = t.start("tab-a", "task");
    t.call(&run).unwrap();
    t.control.cancel(&run.id);
    drop(run);
    assert_eq!(t.rows(), [row(1, "cancelled", false)]);
}

#[test]
fn a_running_row_is_not_dropped_by_the_retention() {
    let t = Fixture::new();
    let _run = t.start("tab-a", "task");
    t.clock(31 * 86_400, 20_270_125);
    t.spend(1).unwrap();
    assert_eq!(t.rows()[0], row(1, "running", false));
}

// ---- Fourth review ----

fn waits(disk: &Stuck) {
    let limit = Instant::now() + Duration::from_secs(10);
    while disk.waiting() == 0 {
        assert!(Instant::now() < limit, "nothing used the disk");
        std::thread::sleep(Duration::from_millis(2));
    }
}
const SOON: Duration = Duration::from_secs(2);

#[test]
fn a_disk_that_does_not_answer_holds_neither_a_cancellation_nor_a_check() {
    for step in ["reserve", "finish", "ended"] {
        let t = Fixture::new();
        let first = t.start("tab-a", "a");
        let permit = t.permit(&t.origin("tab-b"), terms("b"));
        let second = (step != "reserve").then(|| permit.reserve().unwrap());
        let disk = t.stick();
        std::thread::scope(|s| {
            s.spawn(|| match (step, second) {
                ("finish", Some(run)) => {
                    let _ = run.finish(Outcome::Failed(Cause::Exit));
                }
                (_, Some(run)) => run.ended(),
                (_, None) => drop(permit.reserve()),
            });
            waits(&disk);
            let back = returns(disk, SOON, || {
                assert_eq!(first.check(), Ok(()));
                t.control.cancel(&first.id);
                assert_eq!(first.check(), Err(Refused::Cancelled));
            });
            assert!(back, "{step}: it waited for the disk");
        });
    }
}

#[test]
fn reading_the_history_on_a_stuck_disk_does_not_hold_a_cancellation() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    let disk = t.stick();
    std::thread::scope(|s| {
        s.spawn(|| t.control.history("tab-a"));
        waits(&disk);
        assert!(returns(disk, SOON, || t.control.cancel(&id)));
    });
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Cancelled));
}

#[test]
fn the_click_and_opening_deadlines_still_apply_while_reserving() {
    for (click, wait, block_history) in [(290, 189, true), (0, 299, false)] {
        let t = Fixture::new();
        let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("a")).unwrap();
        t.wait(click);
        let permit = t.control.confirm(&id, "main").unwrap();
        t.wait(wait);
        let disk = t.stick();
        std::thread::scope(|s| {
            if block_history {
                s.spawn(|| t.control.history("tab-a"));
                waits(&disk);
            }
            let writing = s.spawn(|| permit.reserve());
            crate::agent_runner::tests::until("reservation", || t.control.phase(&id).unwrap().held);
            waits(&disk);
            t.wait(2);
            drop(disk);
            assert_eq!(writing.join().unwrap().err(), Some(Refused::Expired));
        });
        assert!(t.rows().is_empty());
        assert!(!t.control.phase(&id).unwrap().held);
    }
}

#[test]
fn a_reservation_being_written_already_holds_its_slot_and_can_be_cancelled() {
    let t = Fixture::new();
    let permit = t.permit(&t.origin("tab-a"), terms("a"));
    let same = t.permit(&t.origin("tab-b"), terms("a"));
    let disk = t.stick();
    std::thread::scope(|s| {
        let writing = s.spawn(|| permit.reserve());
        waits(&disk);
        let mut refused = None;
        let back = returns(disk, SOON, || {
            refused = same.reserve().err();
            t.control.cancel(&permit.id);
        });
        assert!(back);
        assert_eq!(refused, Some(Refused::TaskBusy));
        let run = writing.join().unwrap().unwrap();
        assert_eq!(t.call(&run), Err(Refused::Cancelled));
        run.ended();
    });
    assert_eq!((t.rows(), t.calls()), (vec![row(1, "cancelled", true)], 0));
    assert!(same.reserve().is_ok());
}

#[test]
fn a_cancellation_that_comes_before_the_write_spends_nothing() {
    let t = Fixture::new();
    let first = t.start("tab-a", "a");
    let permit = t.permit(&t.origin("tab-b"), terms("b"));
    let disk = t.stick();
    std::thread::scope(|s| {
        s.spawn(|| first.finish(Outcome::Failed(Cause::Exit)));
        waits(&disk);
        // It waits for its turn, before touching the disk.
        let waiting = s.spawn(|| permit.reserve().err());
        let mut seen = false;
        let back = returns(disk, SOON, || {
            let limit = Instant::now() + Duration::from_secs(5);
            while !seen && Instant::now() < limit {
                seen = t.control.state().jobs[&permit.id].held;
            }
            t.control.cancel(&permit.id);
        });
        assert!(back);
        assert_eq!(waiting.join().unwrap(), Some(Refused::Cancelled));
    });
    assert_eq!(t.rows(), [row(1, "failed", false)]);
    assert!(!t.control.state().jobs[&permit.id].held);
}

#[test]
fn a_permission_tells_whether_it_still_counts() {
    let t = Fixture::new();
    let permit = t.permit(&t.origin("tab-a"), terms("a"));
    assert_eq!(permit.check(), Ok(()));
    t.control.cancel(&permit.id);
    assert_eq!(permit.check(), Err(Refused::Cancelled));
    let permit = t.permit(&t.origin("tab-b"), terms("b"));
    t.wait(301);
    assert_eq!(permit.check(), Err(Refused::Expired));
    let origin = t.origin("tab-c");
    let permit = t.permit(&origin, terms("c"));
    t.revoke(&origin);
    assert_eq!(permit.check(), Err(Refused::Revoked));
    let permit = t.permit(&t.origin("tab-d"), terms("d"));
    let run = permit.reserve().unwrap();
    assert_eq!(permit.check(), Err(Refused::Used));
    run.ended();
}

#[test]
fn a_click_given_back_keeps_its_own_five_minutes_and_a_cancelled_one_frees_the_tab() {
    let t = Fixture::new();
    let run = t.start("tab-a", "a");
    let other = open(&t.dir, &t.world);
    let origin = t.origin("tab-b");
    let click = |task: &str| {
        let id = other.propose(&origin, CODEX, terms(task)).unwrap();
        other.confirm(&id, "main").unwrap()
    };
    let permit = click("b");
    t.wait(200);
    assert_eq!(permit.reserve().err(), Some(Refused::InUse));
    assert_eq!(permit.check(), Ok(()));
    t.wait(150);
    assert_eq!(permit.reserve().err(), Some(Refused::Expired));

    let permit = click("c");
    let disk = t.stick();
    std::thread::scope(|s| {
        let waiting = s.spawn(|| permit.reserve().err());
        waits(&disk);
        assert!(returns(disk, SOON, || other.cancel(&permit.id)));
        assert_eq!(waiting.join().unwrap(), Some(Refused::InUse));
    });
    // Whoever still keeps the cancelled click does not hold the tab.
    drop(click("d"));
    drop(permit);
    run.ended();
}

// ---- What the tool needs (P4) ----

#[test]
fn a_request_without_a_click_expires_in_five_minutes() {
    let t = Fixture::new();
    let propose = |tab| t.control.propose(&t.origin(tab), CODEX, terms(tab)).unwrap();
    let id = propose("tab-a");
    t.wait(299);
    assert!(t.control.confirm(&id, "main").is_ok());

    let id = propose("tab-b");
    t.wait(300);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Expired));
    let phase = t.control.phase(&id).unwrap();
    assert_eq!((phase.stage, phase.reason), (Stage::Discarded, Some(Refused::Expired)));
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Expired));

    // Nobody has to click for it to end.
    let id = propose("tab-c");
    t.wait(300);
    assert_eq!(t.control.phase(&id).unwrap().stage, Stage::Discarded);
    assert_eq!((t.rows(), t.calls()), (vec![], 0));
}

#[test]
fn every_consultation_starts_within_eight_minutes_of_the_request() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("a")).unwrap();
    t.wait(290);
    let permit = t.control.confirm(&id, "main").unwrap();
    t.wait(189);
    assert_eq!(permit.check(), Ok(()));
    t.wait(1);
    assert_eq!(permit.check(), Err(Refused::Expired));
    assert_eq!(permit.reserve().err(), Some(Refused::Expired));
    assert_eq!((t.rows(), t.calls()), (vec![], 0));

    let id = t.control.propose(&t.origin("tab-b"), CODEX, terms("b")).unwrap();
    t.wait(290);
    let permit = t.control.confirm(&id, "main").unwrap();
    t.wait(189);
    assert!(permit.reserve().is_ok());
}

#[test]
fn the_deadline_of_the_request_ignores_the_date() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("a")).unwrap();
    t.world.now.fetch_add(86_400, SeqCst);
    assert_eq!(t.control.phase(&id).unwrap().stage, Stage::Proposed);
    t.world.now.fetch_sub(2 * 86_400, SeqCst);
    t.world.up.fetch_add(300, SeqCst);
    assert_eq!(t.control.phase(&id).unwrap().stage, Stage::Discarded);
}

#[test]
fn the_person_sees_the_time_left_and_the_reason_of_the_end() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    t.wait(100);
    assert_eq!(t.seen("tab-a").left, Some(200));
    let permit = t.control.confirm(&id, "main").unwrap();
    t.wait(100);
    assert_eq!(t.seen("tab-a").left, Some(200), "five minutes from the click");
    t.wait(190);
    assert_eq!(t.seen("tab-a").left, Some(10));
    let run = permit.reserve().unwrap();
    t.wait(150);
    assert_eq!(t.seen("tab-a").left, Some(450));
    t.control.cancel(&id);
    run.ended();
    let seen = t.seen("tab-a");
    assert_eq!((seen.left, seen.reason), (None, Some(Refused::Cancelled)));

    // Late in the eight minutes, those are the ones that count.
    let id = t.control.propose(&t.origin("tab-b"), CODEX, terms("task")).unwrap();
    t.wait(280);
    let _permit = t.control.confirm(&id, "main").unwrap();
    assert_eq!(t.seen("tab-b").left, Some(200));
}

#[test]
fn what_refused_a_click_is_remembered() {
    let t = Fixture::new();
    for tab in ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] {
        t.answered(&t.origin(tab), terms(tab));
    }
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("task")).unwrap();
    let permit = t.control.confirm(&id, "main").unwrap();
    assert_eq!(permit.reserve().err(), Some(Refused::Limit));
    drop(permit);
    assert_eq!(t.control.phase(&id).unwrap().reason, Some(Refused::Limit));
    assert_eq!(t.control.used(), Ok(10));
    t.world.day.store(20_261_226, SeqCst);
    assert_eq!(t.control.used(), Ok(0));

    let id = t.control.propose(&t.origin("tab-b"), CODEX, terms("task")).unwrap();
    t.control.confirm(&id, "main").unwrap().fail(Cause::Login);
    let seen = t.seen("tab-b");
    assert_eq!(
        (seen.stage, seen.content.unwrap().cause),
        (Stage::Discarded, Some(Cause::Login))
    );
}

#[test]
fn the_same_question_gets_the_kept_answer_until_something_changes() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.answered(&origin, terms("task"));
    assert_eq!(t.control.propose(&origin, CODEX, terms("task")), Ok(id.clone()));
    assert_eq!(t.rows().len(), 1);
    // The new instance of the tab does not inherit it.
    let reloaded = t.origin("tab-a");
    let other = t.control.propose(&reloaded, CODEX, terms("task")).unwrap();
    assert_ne!(other, id);
    t.control.cancel(&other);

    t.edit(Some(|t| t.version.push('x')));
    t.control.refresh(&id);
    t.edit(None);
    assert_ne!(
        t.control.propose(&origin, CODEX, terms("task")),
        Ok(id),
        "it is outdated"
    );
}

#[test]
fn a_failed_question_can_be_asked_again() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let run = t.permit(&origin, terms("task")).reserve().unwrap();
    let id = run.id.clone();
    t.call(&run).unwrap();
    run.finish(Outcome::Failed(Cause::Exit)).unwrap();
    run.ended();
    assert_ne!(t.control.propose(&origin, CODEX, terms("task")).unwrap(), id);
}

#[test]
fn the_agent_gives_up_only_before_the_click() {
    let t = Fixture::new();
    let origin = t.origin("tab-a");
    let id = t.control.propose(&origin, CODEX, terms("task")).unwrap();
    t.control.withdraw(&id);
    assert_eq!(t.control.confirm(&id, "main").err(), Some(Refused::Cancelled));
    let permit = t.permit(&origin, terms("task"));
    t.control.withdraw(&permit.id);
    let run = permit.reserve().unwrap();
    t.control.withdraw(&run.id);
    assert_eq!(run.check(), Ok(()));
}

#[test]
fn closing_a_tab_forgets_its_requests_and_keeps_a_stuck_run_held() {
    let t = Fixture::new();
    let id = t.control.propose(&t.origin("tab-a"), CODEX, terms("a")).unwrap();
    t.control.forget("tab-a");
    assert_eq!(t.control.phase(&id), None);
    let id = t.answered(&t.origin("tab-a"), terms("a"));
    let permit = t.permit(&t.origin("tab-b"), terms("b"));
    t.control.forget("tab-b");
    assert_eq!(permit.reserve().err(), Some(Refused::Unknown));
    assert!(t.control.phase(&id).is_some(), "another tab was forgotten");
    t.control.forget("tab-a");
    assert_eq!(t.control.phase(&id), None);

    let run = t.start("tab-c", "task");
    let id = run.id.clone();
    t.call(&run).unwrap();
    t.control.forget("tab-c");
    assert_eq!(run.check(), Err(Refused::Cancelled));
    assert_eq!(run.finish(Outcome::Done("tarde".into())), Err(Refused::Cancelled));
    assert!(t.control.view(&viewer("tab-c")).is_empty());
    let busy = t.permit(&t.origin("tab-d"), terms("task"));
    assert_eq!(busy.reserve().err(), Some(Refused::TaskBusy), "nothing proved its end");
    run.ended();
    assert!(busy.reserve().is_ok());
    assert_eq!(t.control.phase(&id), None);
    assert_eq!(t.rows()[1], row(1, "cancelled", true));

    // Closed between the answer and the proof of the end.
    let run = t.start("tab-e", "e");
    t.call(&run).unwrap();
    run.finish(Outcome::Done("parecer".into())).unwrap();
    t.control.forget("tab-e");
    let mut viewer = viewer("tab-e");
    (viewer.task, viewer.root) = ("e".into(), "sample/e".into());
    assert!(t.control.view(&viewer).is_empty());
}

#[test]
#[cfg(windows)]
fn recovery_never_moves_a_record_it_cannot_read() {
    use std::os::windows::fs::OpenOptionsExt;
    let t = Fixture::new();
    let path = t.dir.join(FILE);
    let raw = r#"{"version":2,"rows":[]}"#;
    fs::write(&path, raw).unwrap();
    let busy = fs::OpenOptions::new().read(true).share_mode(4).open(&path).unwrap();
    let result = t.control.recover();
    drop(busy);
    assert_eq!(result, Err(Refused::Storage));
    assert_eq!(fs::read_to_string(path).unwrap(), raw);
    assert_eq!(t.control.recover(), Err(Refused::Newer));
}

#[test]
fn a_record_from_a_newer_maestro_is_left_alone() {
    let t = Fixture::new();
    let raw = r#"{"version":2,"rows":[],"extra":1}"#;
    fs::write(t.dir.join(FILE), raw).unwrap();
    let permit = t.permit(&t.origin("tab-a"), terms("task"));
    assert_eq!(permit.reserve().err(), Some(Refused::Newer));
    assert_eq!(t.control.history("tab-a").err(), Some(Refused::Newer));
    assert_eq!(t.control.recover(), Err(Refused::Newer));
    assert_eq!(fs::read_to_string(t.dir.join(FILE)).unwrap(), raw);
}

#[test]
fn a_damaged_record_is_kept_aside_only_when_the_person_asks() {
    let t = Fixture::new();
    // Nothing to recover.
    assert_eq!(t.control.recover(), Err(Refused::Invalid));
    t.answered(&t.origin("tab-a"), terms("a"));
    let healthy = fs::read(t.dir.join(FILE)).unwrap();
    assert_eq!(t.control.recover(), Err(Refused::Invalid));
    assert_eq!(fs::read(t.dir.join(FILE)).unwrap(), healthy);

    // During a run, not even a damaged one is touched.
    let run = t.start("tab-b", "b");
    fs::write(t.dir.join(FILE), "damaged").unwrap();
    assert_eq!(t.control.recover(), Err(Refused::TaskBusy));
    run.ended();
    assert_eq!(fs::read_to_string(t.dir.join(FILE)).unwrap(), "damaged");

    // Another Maestro holds it.
    let lock = lock_file(&t.dir.join(LOCK)).unwrap();
    lock.lock().unwrap();
    assert_eq!(t.control.recover(), Err(Refused::InUse));
    lock.unlock().unwrap();
    drop(lock);

    let mut kept = vec![];
    for raw in ["damaged", "damaged again"] {
        fs::write(t.dir.join(FILE), raw).unwrap();
        assert_eq!(t.control.used(), Err(Refused::Storage));
        let name = t.control.recover().unwrap().unwrap();
        assert_eq!(fs::read_to_string(t.dir.join(&name)).unwrap(), raw);
        kept.push(name);
        assert_eq!((t.control.used(), t.rows()), (Ok(0), vec![]));
    }
    assert_ne!(kept[0], kept[1], "the first copy was written over");
    t.answered(&t.origin("tab-c"), terms("c"));

    // The record disappeared after being used.
    fs::remove_file(t.dir.join(FILE)).unwrap();
    assert_eq!(t.control.used(), Err(Refused::Storage));
    assert_eq!(t.control.recover(), Ok(None));
    assert_eq!(t.control.used(), Ok(0));
}
