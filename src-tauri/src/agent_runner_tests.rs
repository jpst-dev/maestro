//! Fictional data and fake agents. The real processes are this same test program.
use super::*;
use crate::agent_requests::{
    Stage, Status, Target,
    tests::{Fixture, terms, viewer},
};
use std::{
    sync::mpsc::{Receiver, Sender, channel},
    time::Instant,
};

/// Waits for something that another thread or process does. Generous, because it only fails late.
pub(crate) fn until(what: &str, mut done: impl FnMut() -> bool) {
    let limit = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < limit, "never happened: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[path = "agent_runner_simulated_tests.rs"]
pub(crate) mod simulated;

#[cfg(windows)]
mod real {
    use super::*;
    use crate::{contained, worktree_close};
    use std::{
        fs,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        path::{Path, PathBuf},
        process::{Command, Stdio},
    };

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, id: u32) -> RawHandle;
        fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
    }
    /// Keeps the identity of a process, so a reused PID can not confuse the test.
    struct Witness(OwnedHandle);
    impl Witness {
        fn new(pid: u32) -> Self {
            // SAFETY: SYNCHRONIZE only. The handle is checked before being owned.
            unsafe {
                let raw = OpenProcess(0x0010_0000, 0, pid);
                assert!(!raw.is_null(), "the process {pid} is already gone");
                Self(OwnedHandle::from_raw_handle(raw))
            }
        }
        fn alive(&self) -> bool {
            // SAFETY: the handle is owned and has SYNCHRONIZE.
            unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) != 0 }
        }
    }

    const MODE: &str = "MAESTRO_TEST_CONSULTED";
    pub fn fake(mode: &str) -> Command {
        let mut cmd = contained::command(&std::env::current_exe().unwrap(), &std::env::temp_dir());
        cmd.env(MODE, mode)
            .args(["--exact", "agent_runner::tests::real::consulted_child", "--nocapture"]);
        cmd
    }
    /// The consulted agent, played by the test program itself.
    #[test]
    #[allow(clippy::zombie_processes, reason = "the executor has to end what is left behind")]
    fn consulted_child() {
        let Ok(mode) = std::env::var(MODE) else { return };
        match mode.as_str() {
            "sleeper" => std::thread::sleep(Duration::from_secs(60)),
            // One line without an end, over the limit.
            "giant" => {
                let _ = std::io::stdout().write_all(&vec![b'x'; contained::LIMIT + 1]);
                std::thread::sleep(Duration::from_secs(60));
            }
            "noisy" => {
                let noise = vec![b'e'; 1024 * 1024];
                std::io::stderr().write_all(&noise).unwrap();
                std::io::stderr().write_all(b"the reason").unwrap();
                std::io::stdout().write_all(b"\n\xff\xfe\xe9\nanswer\n").unwrap();
                std::io::stdout().flush().unwrap();
                std::process::exit(0);
            }
            // Leaves a child that keeps the output open.
            "holder" => {
                let child = fake("sleeper").stdin(Stdio::null()).spawn().unwrap();
                println!("\n{}", serde_json::json!({"child": child.id()}));
                std::process::exit(0);
            }
            "env" => {
                let keys: Vec<_> = std::env::vars_os()
                    .map(|(key, _)| key.to_string_lossy().into_owned())
                    .collect();
                println!("\n{}", serde_json::json!({"keys": keys}));
            }
            "mark" => fs::write(std::env::var_os("MAESTRO_TEST_RECORD").unwrap(), "ran").unwrap(),
            // Maestro itself, which will be killed.
            "maestro" => {
                let mut process =
                    contained::start_with(fake("waiting"), crate::review_runner::job::attach, contained::resume)
                        .ok()
                        .unwrap();
                let line = loop {
                    if let Event::Line(line) = process.next(Duration::from_secs(1))
                        && json(&line).is_some()
                    {
                        break line;
                    }
                };
                println!("\n{}", String::from_utf8(line).unwrap());
                std::thread::sleep(Duration::from_secs(60));
            }
            "waiting" => {
                println!("\n{}", serde_json::json!({"child": std::process::id()}));
                std::thread::sleep(Duration::from_secs(60));
            }
            "family" => {
                let child = fake("sleeper")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap();
                println!("\n{}", serde_json::json!({"child": child.id()}));
                let question = std::io::read_to_string(std::io::stdin()).unwrap();
                let path = |key| PathBuf::from(std::env::var_os(key).unwrap());
                let record = fs::read_to_string(path("MAESTRO_TEST_RECORD")).unwrap_or_default();
                // The marker of a folder in use is locked or not clean.
                let used = fs::read(path("MAESTRO_TEST_MARKER")).map_or(true, |mark| mark != b"0");
                println!(
                    "\n{}",
                    serde_json::json!({"question": question, "reserved": record.contains("\"running\""), "used": used})
                );
            }
            other => panic!("unknown mode {other}"),
        }
    }
    fn json(line: &[u8]) -> Option<serde_json::Value> {
        serde_json::from_slice(line).ok().filter(serde_json::Value::is_object)
    }

    /// Stops the executor right before each request to end the group.
    struct Held {
        inner: contained::Contained,
        seen: Sender<Vec<String>>,
        go: Receiver<()>,
    }
    impl Process for Held {
        fn input(&mut self) -> &mut Option<Box<dyn Write + Send>> {
            self.inner.input()
        }
        fn next(&mut self, wait: Duration) -> Event {
            self.inner.next(wait)
        }
        fn exit(&mut self) -> Option<bool> {
            self.inner.exit()
        }
        fn errors(&self) -> Vec<u8> {
            self.inner.errors()
        }
        fn end(&mut self) -> bool {
            let _ = self.seen.send(self.inner.members());
            let _ = self.go.recv();
            self.inner.end()
        }
    }
    struct Family {
        record: PathBuf,
        marker: PathBuf,
        gates: Option<(Sender<Vec<String>>, Receiver<()>)>,
        answer: Sender<Vec<serde_json::Value>>,
    }
    impl Consultant for Family {
        fn agent(&self) -> Agent {
            Agent::Codex
        }
        fn check(&mut self, _: &Order, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn prepare(&mut self, _: &Order, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn start(&mut self, _: &Order) -> Result<Box<dyn Process>, Unstarted> {
            let mut cmd = fake("family");
            cmd.env("MAESTRO_TEST_RECORD", &self.record)
                .env("MAESTRO_TEST_MARKER", &self.marker);
            // Slow on purpose: whatever runs before joining the Job escapes from it.
            let slow = |child: &std::process::Child| {
                std::thread::sleep(Duration::from_millis(1500));
                crate::review_runner::job::attach(child)
            };
            let inner = contained::start_with(cmd, slow, contained::resume)?;
            let (seen, go) = self.gates.take().unwrap();
            Ok(Box::new(Held { inner, seen, go }))
        }
        fn policy(&mut self, _: &mut dyn Process, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn question(&self, order: &Order) -> Vec<u8> {
            order.terms.question.clone().into_bytes()
        }
        fn read(&mut self, output: Output) -> Verdict {
            let found: Vec<_> = output.lines.iter().filter_map(|line| json(line)).collect();
            self.answer.send(found).unwrap();
            Verdict {
                outcome: Outcome::Done("parecer".into()),
                outdated: false,
            }
        }
    }

    pub struct Checkout {
        pub repo: PathBuf,
        pub path: String,
        branch: Option<String>,
    }
    impl Checkout {
        pub fn new(name: &str) -> Self {
            let repo = crate::git::tests::temp_repo(name);
            let root = repo.to_string_lossy().into_owned();
            let made = crate::git::worktree_create(root, name.into(), None, None, None, None, None).unwrap();
            Self {
                repo,
                path: made.path,
                branch: made.branch,
            }
        }
        fn removing(&self) -> Option<String> {
            worktree_close::removing(self.repo.to_str().unwrap(), &self.path, self.branch.clone())
        }
        pub fn removable(&self) -> bool {
            let token = self.removing();
            if let Some(token) = &token {
                worktree_close::release("removing", Some(token));
            }
            token.is_some()
        }
    }
    impl Drop for Checkout {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.repo.parent().unwrap());
        }
    }

    #[test]
    fn a_child_born_at_once_is_contained_and_holds_the_slot() {
        let t = Fixture::new();
        let place = Checkout::new("consulted");
        let mut asked = terms("task");
        asked.root = place.path.clone();
        let (seen, at_the_end) = channel();
        let (go, wait) = channel();
        let (answer, answered) = channel();
        let runner = Runner::default();
        let family = Family {
            record: t.dir.join("agent-requests.json"),
            marker: worktree_close::marker_file(&Path::new(&place.path).canonicalize().unwrap()).unwrap(),
            gates: Some((seen, wait)),
            answer,
        };
        let started = runner.consult(t.permit(&t.origin("tab-a"), asked.clone()), family);
        assert_eq!(started, Ok(()));

        // The main process left and the executor is about to end the group.
        let members = at_the_end.recv_timeout(Duration::from_secs(30)).unwrap();
        let busy = t.permit(&t.origin("tab-b"), asked.clone()).reserve().err();
        let removable = place.removable();
        go.send(()).unwrap();
        let found = answered.recv_timeout(Duration::from_secs(30)).unwrap();
        let born = found[0]["child"].as_u64().unwrap() as u32;
        assert!(
            members.iter().any(|m| m.contains(&format!("(PID {born})"))),
            "the child {born} escaped: {members:?}"
        );
        assert_eq!(found[1]["question"], asked.question);
        assert_eq!(found[1]["reserved"], true, "asked before the reservation was on disk");
        assert_eq!(found[1]["used"], true, "asked before the folder was in use");
        assert_eq!(busy, Some(Refused::TaskBusy));
        assert!(!removable, "the folder could be removed during the consultation");

        drop(go);
        until("the end of the consultation", || runner.live() == 0);
        assert_eq!(t.rows(), [(1, "done".into(), true)]);
        assert!(place.removable(), "the folder stayed held");
        // SAFETY: only queries whether the PID still names a running process.
        let raw = unsafe { OpenProcess(0x0010_0000, 0, born) };
        if !raw.is_null() {
            // SAFETY: non-null handle that nobody else owns.
            let left = Witness(unsafe { OwnedHandle::from_raw_handle(raw) });
            assert!(!left.alive(), "the child survived the consultation");
        }
        let mut viewer = viewer("tab-a");
        viewer.root = place.path.clone();
        assert_eq!(t.control.view(&viewer)[0].stage, Stage::Closed(Status::Done));
    }

    /// Asks a real process of the given mode and hands over what came out.
    struct Plain {
        mode: &'static str,
        output: Sender<Output>,
    }
    impl Consultant for Plain {
        fn agent(&self) -> Agent {
            Agent::Codex
        }
        fn check(&mut self, _: &Order, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn prepare(&mut self, _: &Order, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn start(&mut self, _: &Order) -> Result<Box<dyn Process>, Unstarted> {
            contained::start(fake(self.mode))
        }
        fn policy(&mut self, _: &mut dyn Process, _: &dyn Fn() -> bool) -> Result<(), Cause> {
            Ok(())
        }
        fn question(&self, order: &Order) -> Vec<u8> {
            order.terms.question.clone().into_bytes()
        }
        fn read(&mut self, output: Output) -> Verdict {
            self.output.send(output).unwrap();
            Verdict {
                outcome: Outcome::Done("parecer".into()),
                outdated: false,
            }
        }
    }
    struct Asked {
        t: Fixture,
        place: Checkout,
        runner: Runner,
        output: Receiver<Output>,
    }
    impl Asked {
        fn new(mode: &'static str) -> Self {
            Self::after(mode, mode, |_| ())
        }
        /// The name of the folder is not shared with another test.
        fn after(name: &str, mode: &'static str, before: impl FnOnce(&Checkout)) -> Self {
            let (t, place, runner) = (Fixture::new(), Checkout::new(name), Runner::default());
            before(&place);
            let mut asked = terms("task");
            asked.root = place.path.clone();
            let (output, received) = channel();
            let started = runner.consult(t.permit(&t.origin("tab-a"), asked), Plain { mode, output });
            assert_eq!(started, Ok(()));
            Self {
                t,
                place,
                runner,
                output: received,
            }
        }
        fn over(&self) {
            until("the end of the consultation", || self.runner.live() == 0);
        }
        fn cause(&self) -> Option<Cause> {
            let mut viewer = viewer("tab-a");
            viewer.root = self.place.path.clone();
            self.t.control.view(&viewer).remove(0).content.and_then(|c| c.cause)
        }
        fn output(&self) -> Output {
            self.over();
            assert_eq!(self.t.rows(), [(1, "done".into(), true)]);
            assert!(self.place.removable());
            self.output.try_recv().unwrap()
        }
    }

    #[test]
    fn a_giant_line_stops_at_the_limit() {
        let asked = Asked::new("giant");
        asked.over();
        assert_eq!(asked.cause(), Some(Cause::Output));
        assert_eq!(asked.t.rows(), [(1, "failed".into(), true)]);
    }

    #[test]
    fn invalid_bytes_arrive_intact_and_only_the_end_of_the_errors_is_kept() {
        let output = Asked::new("noisy").output();
        assert!(output.lines.iter().any(|line| line == b"\xff\xfe\xe9"));
        assert!(output.lines.iter().any(|line| line == b"answer"));
        assert_eq!(output.errors.len(), contained::TAIL);
        assert!(output.errors.ends_with(b"the reason"));
    }

    #[test]
    fn a_child_that_keeps_the_output_open_does_not_hold_the_consultation() {
        let output = Asked::new("holder").output();
        let born = output.lines.iter().find_map(|line| json(line)).unwrap()["child"]
            .as_u64()
            .unwrap() as u32;
        // SAFETY: only queries whether the PID still names a running process.
        let raw = unsafe { OpenProcess(0x0010_0000, 0, born) };
        // SAFETY: non-null handle that nobody else owns.
        let left = (!raw.is_null()).then(|| Witness(unsafe { OwnedHandle::from_raw_handle(raw) }));
        assert!(left.is_none_or(|left| !left.alive()), "the child survived");
    }

    #[test]
    fn the_agent_inherits_only_the_listed_variables() {
        assert!(std::env::var_os("PATH").is_some(), "there was something to inherit");
        let output = Asked::new("env").output();
        let found = output.lines.iter().find_map(|line| json(line)).unwrap();
        let keys: Vec<_> = found["keys"]
            .as_array()
            .unwrap()
            .iter()
            .map(|k| k.as_str().unwrap())
            .collect();
        assert!(keys.contains(&"USERPROFILE"));
        let extra: Vec<_> = keys
            .into_iter()
            .filter(|key| *key != MODE && !contained::KEPT.iter().any(|kept| kept.eq_ignore_ascii_case(key)))
            .collect();
        assert!(extra.is_empty(), "{extra:?}");
    }

    #[test]
    fn a_process_that_can_not_be_contained_or_released_never_runs() {
        let job = crate::review_runner::job::attach;
        let cases: [(&str, contained::Attach, contained::Resume); 2] = [
            ("contain", |_| Err("refused"), contained::resume),
            ("release", job, |_| false),
        ];
        for (name, attach, resume) in cases {
            let t = Fixture::new();
            let mark = t.dir.join("mark");
            let mut cmd = fake("mark");
            cmd.env("MAESTRO_TEST_RECORD", &mark);
            let Err(unstarted) = contained::start_with(cmd, attach, resume) else {
                panic!("{name}: started");
            };
            assert_eq!(unstarted.cause, Cause::Start);
            std::thread::sleep(Duration::from_millis(500));
            let mut left = unstarted.left.expect("the created process still has to end");
            assert_eq!(left.exit(), None, "{name}: it was not suspended");
            until("the end of the process", || left.end());
            assert!(left.exit().is_some(), "{name}: declared over while alive");
            assert!(!mark.exists(), "{name}: it ran");
        }
        // The same program does leave the mark when it is released.
        let t = Fixture::new();
        let mark = t.dir.join("mark");
        let mut cmd = fake("mark");
        cmd.env("MAESTRO_TEST_RECORD", &mark);
        let mut process = contained::start(cmd).ok().unwrap();
        until("the mark", || mark.exists());
        until("the end", || process.end());
    }

    #[test]
    fn a_program_that_does_not_exist_leaves_nothing_behind() {
        let cmd = contained::command(Path::new("Z:/maestro/missing.exe"), &std::env::temp_dir());
        let unstarted = contained::start(cmd).err().unwrap();
        assert_eq!(unstarted.cause, Cause::Start);
        assert!(unstarted.left.is_none());
    }

    #[test]
    fn a_group_that_can_not_be_read_is_never_proof() {
        let file = fs::File::open(std::env::current_exe().unwrap()).unwrap();
        let not_a_job = OwnedHandle::from(file);
        assert_eq!(crate::review_runner::job::active(&not_a_job), None);
        assert!(!crate::review_runner::job::finish(&not_a_job));
    }

    #[test]
    fn the_agent_dies_with_maestro() {
        use std::io::BufRead;
        let mut maestro = fake("maestro")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let lines = std::io::BufReader::new(maestro.stdout.take().unwrap()).lines();
        let found = lines
            .map_while(Result::ok)
            .find_map(|line| json(line.as_bytes()))
            .unwrap();
        let agent = Witness::new(found["child"].as_u64().unwrap() as u32);
        assert!(agent.alive());
        maestro.kill().unwrap();
        maestro.wait().unwrap();
        until("the end of the agent", || !agent.alive());
    }

    #[test]
    fn leaving_the_app_frees_the_folder() {
        let asked = Asked::new("sleeper");
        until("the folder in use", || !asked.place.removable());
        crate::stop_everything(&asked.runner, &crate::pty::PtyManager::default());
        assert_eq!(asked.runner.live(), 0);
        assert!(asked.place.removable());
        assert_eq!(asked.t.rows(), [(1, "cancelled".into(), true)]);
    }

    #[test]
    fn a_folder_being_removed_refuses_the_consultation() {
        let asked = Asked::after("removing", "sleeper", |place| {
            // Only a folder with a known history can be reserved.
            drop(worktree_close::enter(&place.path, "earlier", "1").unwrap());
            assert!(place.removing().is_some());
        });
        asked.over();
        assert_eq!(asked.cause(), Some(Cause::Folder));
        assert_eq!(asked.t.rows(), [(1, "failed".into(), true)]);
    }
}
