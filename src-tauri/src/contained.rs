//! A process that can not leave anything behind. It is created suspended, joins a Job that ends with
//! Maestro and only then runs its first instruction. Outside Windows it refuses.
use crate::agent_requests::Cause;
use crate::agent_runner::{Process, Unstarted};
use std::{path::Path, process::Command};

/// Without PATH, API keys, integration tokens or variables of the session.
pub const KEPT: [&str; 10] = [
    "SystemRoot",
    "USERPROFILE",
    "HOME",
    "LOCALAPPDATA",
    "APPDATA",
    "ProgramFiles",
    "ProgramData",
    "TEMP",
    "TMP",
    "COMSPEC",
];
pub fn command(exe: &Path, dir: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir).env_clear();
    for key in KEPT {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd
}

#[cfg(not(windows))]
pub fn start(_: Command) -> Result<Box<dyn Process>, Unstarted> {
    Err(Unstarted {
        cause: Cause::Unsupported,
        left: None,
    })
}
#[cfg(windows)]
pub fn start(cmd: Command) -> Result<Box<dyn Process>, Unstarted> {
    start_with(cmd, crate::review_runner::job::attach, resume).map(|process| Box::new(process) as _)
}
#[cfg(windows)]
pub use windows::*;
#[cfg(windows)]
mod windows {
    use super::*;
    use crate::agent_runner::Event;
    use crate::review_runner::job;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        os::windows::{
            io::{AsRawHandle, OwnedHandle, RawHandle},
            process::{ChildExt, CommandExt},
        },
        process::{Child, Stdio},
        sync::{
            Arc, Mutex, PoisonError,
            mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel},
        },
        time::Duration,
    };

    const CREATE_SUSPENDED: u32 = 0x4;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    /// Everything the agent may write in one consultation.
    pub const LIMIT: usize = 4 * 1024 * 1024;
    /// Kept from the end of the error output.
    pub const TAIL: usize = 8 * 1024;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ResumeThread(thread: RawHandle) -> u32;
    }

    pub type Attach = fn(&Child) -> Result<OwnedHandle, &'static str>;
    pub type Resume = fn(&Child) -> bool;
    pub struct Contained {
        child: Child,
        /// Missing only when it could not join. It was never released then, so it created nothing and
        /// its own exit is the proof.
        job: Option<OwnedHandle>,
        input: Option<Box<dyn Write + Send>>,
        lines: Receiver<Event>,
        errors: Arc<Mutex<Vec<u8>>>,
    }
    pub fn resume(child: &Child) -> bool {
        // SAFETY: the thread handle is borrowed from the live Child. The answer is the previous count:
        // anything but one means that it was not the thread we left suspended.
        unsafe { ResumeThread(child.main_thread_handle().as_raw_handle()) == 1 }
    }
    /// The two steps are parameters only so that their failures can be tested.
    pub fn start_with(mut cmd: Command, attach: Attach, resume: Resume) -> Result<Contained, Unstarted> {
        let refused = |left: Option<Contained>| Unstarted {
            cause: Cause::Start,
            left: left.map(|process| Box::new(process) as _),
        };
        let spawned = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn();
        let mut child = spawned.map_err(|_| refused(None))?;
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let (tx, lines) = sync_channel(256);
        let mut process = Contained {
            input: child.stdin.take().map(|input| Box::new(input) as _),
            child,
            job: None,
            lines,
            errors: Arc::default(),
        };
        match attach(&process.child) {
            Ok(job) => process.job = Some(job),
            Err(_) => return Err(refused(Some(process))),
        }
        if !resume(&process.child) {
            return Err(refused(Some(process)));
        }
        // Detached: another process may hold a copy of these pipes long after the group ended.
        if let Some(stdout) = stdout {
            std::thread::spawn(move || read_lines(stdout, &tx));
        }
        if let Some(stderr) = stderr {
            let errors = process.errors.clone();
            std::thread::spawn(move || keep_tail(stderr, &errors));
        }
        Ok(process)
    }
    fn read_lines(output: impl Read, lines: &SyncSender<Event>) {
        let mut output = BufReader::new(output);
        let mut room = LIMIT;
        loop {
            let mut line = vec![];
            match output.by_ref().take(room as u64 + 1).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => return,
                Ok(read) if read > room => {
                    let _ = lines.send(Event::Flood);
                    return;
                }
                Ok(read) => room -= read,
            }
            if line.last() == Some(&b'\n') {
                line.pop();
            }
            if !line.is_empty() && lines.send(Event::Line(line)).is_err() {
                return;
            }
        }
    }
    /// Always reads, so that a talkative agent never blocks on its error output.
    fn keep_tail(mut output: impl Read, tail: &Mutex<Vec<u8>>) {
        let mut chunk = [0; 4096];
        while let Ok(read @ 1..) = output.read(&mut chunk) {
            let mut tail = tail.lock().unwrap_or_else(PoisonError::into_inner);
            tail.extend_from_slice(&chunk[..read]);
            let extra = tail.len().saturating_sub(TAIL);
            tail.drain(..extra);
        }
    }
    impl Contained {
        #[cfg(test)]
        pub fn members(&self) -> Vec<String> {
            self.job.as_ref().map(job::names).unwrap_or_default()
        }
    }
    impl Process for Contained {
        fn input(&mut self) -> &mut Option<Box<dyn Write + Send>> {
            &mut self.input
        }
        fn next(&mut self, wait: Duration) -> Event {
            match self.lines.recv_timeout(wait) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) => Event::Quiet,
                Err(RecvTimeoutError::Disconnected) => Event::Closed,
            }
        }
        fn exit(&mut self) -> Option<bool> {
            self.child.try_wait().ok().flatten().map(|status| status.success())
        }
        fn errors(&self) -> Vec<u8> {
            self.errors.lock().unwrap_or_else(PoisonError::into_inner).clone()
        }
        fn end(&mut self) -> bool {
            let empty = match &self.job {
                Some(job) => job::finish(job),
                None => {
                    let _ = self.child.kill();
                    true
                }
            };
            // The Job counts zero a moment before the exit of the main process is confirmed.
            empty && self.exit().is_some()
        }
    }
    impl Drop for Contained {
        fn drop(&mut self) {
            // With a Job, closing its only handle ends the group.
            if self.job.is_none() {
                let _ = self.child.kill();
            }
        }
    }
}
