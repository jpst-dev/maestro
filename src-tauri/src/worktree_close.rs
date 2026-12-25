//! One reservation per checkout. A vanished terminal is not proof of exit.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

const BLOCKED: &str = "Não foi possível confirmar a saída de todos os processos. A pasta foi mantida.";
const CHANGED: &str = "A sessão ou a worktree mudou. Confira a tarefa antes de fechar novamente.";
const NO_HISTORY: &str = "Não há registro da worktree nesta execução. Mantenha a pasta e confira os processos antes de decidir.";
const BUSY: &str = "A worktree está em uso ou em encerramento.";

#[derive(Default)]
struct State {
    active: HashSet<(String, String)>,
    revision: u64,
    unknown: bool,
    #[cfg(windows)]
    marker: Option<std::fs::File>,
    archiving: bool,
    #[cfg(windows)]
    jobs: Vec<std::os::windows::io::OwnedHandle>,
    reservation: Option<Reservation>,
}

struct Reservation {
    window: String,
    token: String,
    identity: Identity,
    origin: Option<Caller>,
    removing: bool,
    archive_started: bool,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Caller {
    pub request_id: u64,
    pub instance: String,
}
impl Caller {
    pub fn check(&self, state: &crate::mcp::McpState, window: &str) -> Result<(), String> {
        state
            .current(self.request_id, &self.instance, window)
            .then_some(())
            .ok_or(CHANGED.into())
    }
}

static REGISTRY: LazyLock<Mutex<HashMap<PathBuf, State>>> = LazyLock::new(Default::default);

fn canonical(path: &str) -> Result<PathBuf, String> {
    Path::new(path).canonicalize().map_err(|_| CHANGED.to_owned())
}

// A terminal started in a subdirectory is also a user of its linked checkout.
fn checkout(path: PathBuf) -> Result<PathBuf, String> {
    let mut outer = None;
    for dir in path.ancestors() {
        match dir.join(".git").symlink_metadata() {
            Ok(m) if m.is_file() => outer = Some(dir.to_owned()),
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(BLOCKED.into()),
            _ => {}
        }
    }
    // A submodule's .git file must not hide the enclosing worktree.
    Ok(outer.unwrap_or(path))
}

// Both editions share a durable marker per canonical checkout. A locked file prevents
// another process from starting work during a reservation. A clean byte or a verified change of boot
// or directory allows recovery. Corruption, crashes and failed writes fail closed.
#[cfg(windows)]
pub(crate) fn marker_file(path: &Path) -> std::io::Result<PathBuf> {
    use ring::digest::{SHA256, digest};
    #[cfg(not(test))]
    let dir = PathBuf::from(
        std::env::var_os("LOCALAPPDATA")
            .filter(|d| !d.is_empty())
            .ok_or_else(|| std::io::Error::other(BLOCKED))?,
    )
    .join("Maestro")
    .join("worktree-usage");
    #[cfg(test)]
    let dir = path.parent().unwrap().join("fixture-usage");
    std::fs::create_dir_all(&dir)?;
    let hash = digest(&SHA256, path.as_os_str().as_encoded_bytes());
    let name = hash.as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>();
    Ok(dir.join(name))
}

// The BCD entry GUID identifies the loader, not a particular Windows boot.
// Microsoft documents the kernel's BootId DWORD in "Memory integrity enablement".
#[cfg(windows)]
fn boot_counter() -> Option<u32> {
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            key: isize,
            subkey: *const u16,
            name: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut std::ffi::c_void,
            size: *mut u32,
        ) -> i32;
    }
    const HKLM: isize = 0x80000002u32 as i32 as isize;
    const DWORD_64_VIEW: u32 = 0x10 | 0x10000; // RRF_RT_REG_DWORD | RRF_SUBKEY_WOW6464KEY
    let key: Vec<_> = r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters"
        .encode_utf16()
        .chain([0])
        .collect();
    let name: Vec<_> = "BootId".encode_utf16().chain([0]).collect();
    let mut value = 0u32;
    let mut size = 4;
    // SAFETY: both strings are terminated and the output is a single DWORD.
    let status = unsafe {
        RegGetValueW(
            HKLM,
            key.as_ptr(),
            name.as_ptr(),
            DWORD_64_VIEW,
            std::ptr::null_mut(),
            std::ptr::from_mut(&mut value).cast(),
            &mut size,
        )
    };
    (status == 0 && size == 4).then_some(value)
}

#[cfg(windows)]
pub(crate) fn directory_id(path: &Path) -> Option<[u8; 24]> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: std::os::windows::io::RawHandle,
            class: u32,
            info: *mut std::ffi::c_void,
            length: u32,
        ) -> i32;
    }
    let dir = std::fs::OpenOptions::new().read(true).custom_flags(0x02000000).open(path).ok()?;
    let mut id = [0u64; 3];
    // SAFETY: FILE_ID_INFO (class 18) holds the volume serial and a 128-bit ID.
    let ok = unsafe { GetFileInformationByHandleEx(dir.as_raw_handle(), 18, id.as_mut_ptr().cast(), 24) };
    if ok == 0 || id[1..] == [0, 0] {
        return None;
    }
    let mut bytes = [0; 24];
    for (chunk, value) in bytes.as_chunks_mut::<8>().0.iter_mut().zip(id) {
        *chunk = value.to_le_bytes();
    }
    Some(bytes)
}

#[cfg(windows)]
const MARKER_V1: &[u8; 4] = b"MWT\x01";

#[cfg(windows)]
fn pending_marker(boot: Option<u32>, directory: Option<[u8; 24]>) -> Vec<u8> {
    use ring::digest::{SHA256, digest};
    let (Some(boot), Some(directory)) = (boot, directory) else {
        return vec![b'1'];
    };
    let mut bytes = Vec::with_capacity(64);
    bytes.extend(MARKER_V1);
    bytes.extend(boot.to_le_bytes());
    bytes.extend(directory);
    bytes.extend_from_slice(digest(&SHA256, &bytes).as_ref());
    bytes
}

#[cfg(windows)]
fn dirty_marker(path: &Path) -> Vec<u8> {
    pending_marker(boot_counter(), directory_id(path))
}

#[cfg(windows)]
fn valid_payload(bytes: &[u8], size: usize) -> bool {
    bytes.len() == size + 32 && ring::digest::digest(&ring::digest::SHA256, &bytes[..size]).as_ref() == &bytes[size..]
}

#[cfg(windows)]
fn legacy_pending(bytes: &[u8]) -> bool {
    bytes == b"1" || (bytes.starts_with(b"1") && valid_payload(bytes, 49))
}

#[cfg(windows)]
fn current_pending(bytes: &[u8]) -> bool {
    bytes.starts_with(MARKER_V1) && valid_payload(bytes, 32)
}

#[cfg(windows)]
fn recovered(previous: &[u8], next: &[u8]) -> bool {
    if previous == b"0" {
        return true;
    }
    if !current_pending(previous) || !current_pending(next) {
        return false;
    }
    let boot = |bytes: &[u8]| u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    // A reset or wrap of the counter alone cannot prove exit.
    boot(next) > boot(previous) || previous[8..32] != next[8..32]
}

impl State {
    #[cfg(windows)]
    fn record(&mut self, path: &Path) -> Result<(), String> {
        self.lock_marker(path, true)
    }

    #[cfg(windows)]
    fn lock_marker(&mut self, path: &Path, create: bool) -> Result<(), String> {
        self.lock_marker_with(path, create, dirty_marker)
    }

    #[cfg(windows)]
    fn lock_marker_with(&mut self, path: &Path, create: bool, read: impl FnOnce(&Path) -> Vec<u8>) -> Result<(), String> {
        use std::io::{Read, Seek, Write};
        use std::os::windows::fs::OpenOptionsExt;
        if self.marker.is_some() {
            return Ok(());
        }
        let marker = marker_file(path).map_err(|_| BLOCKED)?;
        let mut open = std::fs::OpenOptions::new();
        // FILE_SHARE_READ | FILE_SHARE_WRITE. Deny deletion or replacement while in use.
        open.read(true).write(true).share_mode(3);
        const OTHER: &str =
            "A worktree está em uso por outra janela ou edição do Maestro. Aguarde o encerramento antes de tentar de novo.";
        let (mut file, fresh) = if !create {
            (
                open.open(&marker).map_err(|e| {
                    if e.kind() == std::io::ErrorKind::NotFound {
                        NO_HISTORY
                    } else {
                        BLOCKED
                    }
                })?,
                false,
            )
        } else {
            match open.clone().create_new(true).open(&marker) {
                Ok(file) => (file, true),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (open.open(marker).map_err(|_| BLOCKED)?, false),
                Err(_) => return Err(BLOCKED.into()),
            }
        };
        file.try_lock().map_err(|_| OTHER)?;
        let next = read(path);
        if !fresh {
            let mut previous = Vec::new();
            (&mut file).take(82).read_to_end(&mut previous).map_err(|_| BLOCKED)?;
            if recovered(&previous, &next) {
                self.unknown = false;
            } else {
                if !create {
                    return Err(BLOCKED.into());
                }
                self.unknown = true;
                // Before launching without an identity, invalidate a stale V1 baseline.
                // A later successful read must not count this launch as a previous boot.
                let refresh = if next == b"1" {
                    current_pending(&previous)
                } else {
                    legacy_pending(&previous)
                };
                if !refresh {
                    self.marker = Some(file);
                    return Ok(());
                }
            }
        }
        file.rewind()
            .and_then(|_| file.write_all(&next))
            .and_then(|_| file.set_len(next.len() as u64))
            .and_then(|_| file.sync_all())
            .map_err(|_| BLOCKED)?;
        self.marker = Some(file);
        Ok(())
    }

    fn settle(&mut self) {
        #[cfg(windows)]
        if self.marker.is_some() && self.active.is_empty() && self.reservation.is_none() && !self.archiving {
            use std::io::{Seek, Write};
            self.jobs.retain(|job| crate::review_runner::job::active(job) != Some(0));
            if !self.jobs.is_empty() {
                return;
            }
            if self.unknown {
                // Release the lock, not the evidence. An unchanged checkout stays
                // blocked, even if another edition or window reopens it.
                self.marker.take();
                return;
            }
            let mut file = self.marker.take().unwrap();
            if file
                .rewind()
                .and_then(|_| file.write_all(b"0"))
                .and_then(|_| file.set_len(1))
                .and_then(|_| file.sync_all())
                .is_err()
            {
                self.unknown = true;
            }
        }
    }

    fn uncertain(&mut self) -> bool {
        self.archiving || self.background().is_err()
    }

    fn background(&mut self) -> Result<(), String> {
        #[cfg(windows)]
        {
            self.jobs.retain(|job| crate::review_runner::job::active(job) != Some(0));
            if !self.jobs.is_empty() {
                let mut names: Vec<_> = self.jobs.iter().flat_map(crate::review_runner::job::names).collect();
                names.sort();
                names.dedup();
                if !names.is_empty() {
                    return Err(format!(
                        "Ainda em execução: {}. Feche os programas e tente de novo. A pasta foi mantida.",
                        names.join(", ")
                    ));
                }
                return Err(BLOCKED.into());
            }
        }
        if self.unknown {
            return Err(BLOCKED.into());
        }
        Ok(())
    }
}

// Keep the original command and environment. The script can spawn a server that
// outlives it, so the shell must join the job before interpreting the first line.
pub fn script_output(cmd: &mut std::process::Command, cwd: &Path) -> std::io::Result<std::process::Output> {
    let folder = checkout(cwd.canonicalize()?).map_err(std::io::Error::other)?;
    #[cfg(not(windows))]
    {
        if let Some(s) = REGISTRY.lock().unwrap().get_mut(&folder) {
            s.unknown = true;
        }
        cmd.output()
    }
    #[cfg(windows)]
    {
        use crate::review_runner::job;
        use base64::Engine;
        use std::io::Write;
        use std::process::Stdio;
        let script = if cmd.get_program() == "powershell.exe" {
            cmd.get_args().last().unwrap().to_string_lossy().into_owned()
        } else {
            let args = std::iter::once(cmd.get_program())
                .chain(cmd.get_args())
                .map(|arg| crate::pty::ps_quote(&arg.to_string_lossy()))
                .collect::<Vec<_>>()
                .join(" ");
            format!("& {args}; exit $LASTEXITCODE")
        };
        let body = format!("if ([Console]::ReadLine() -ne 'start') {{ exit 1 }}\n{script}");
        let encoded =
            base64::engine::general_purpose::STANDARD.encode(body.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>());
        let mut shell = crate::hidden_command("powershell.exe");
        shell
            .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
            .current_dir(cwd);
        for (key, value) in cmd.get_envs() {
            if let Some(v) = value {
                shell.env(key, v);
            }
        }
        let mut child = shell.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the process remains owned until the command completes.
        let mut job = unsafe { job::attach_handle(child.as_raw_handle()) }.ok();
        if let Some(state) = REGISTRY.lock().unwrap().get_mut(&folder) {
            if let Some(job) = job.take() {
                state.jobs.push(job);
            } else {
                if state.archiving {
                    drop(child.stdin.take());
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                    return Err(std::io::Error::other(BLOCKED));
                }
                state.unknown = true;
            }
        }
        child.stdin.take().unwrap().write_all(b"start\r\n")?;
        child.wait_with_output()
    }
}

pub struct Usage {
    path: PathBuf,
    key: (String, String),
    pub proven: bool,
}

pub fn enter(path: &str, key: &str, launch: &str) -> Result<Usage, String> {
    let path = checkout(canonical(path)?)?;
    #[cfg(windows)]
    let linked = path.join(".git").is_file();
    let key = (key.to_owned(), launch.to_owned());
    let mut map = REGISTRY.lock().unwrap();
    if map
        .iter()
        .any(|(p, state)| path.starts_with(p) && (state.reservation.is_some() || state.archiving))
    {
        return Err(BUSY.into());
    }
    let state = map.entry(path.clone()).or_default();
    #[cfg(windows)]
    if linked {
        state.record(&path)?;
    }
    if !state.active.insert(key.clone()) {
        return Err(BUSY.into());
    }
    state.revision += 1;
    Ok(Usage { path, key, proven: true })
}

#[cfg(windows)]
impl Usage {
    pub fn observe(&mut self, job: std::os::windows::io::OwnedHandle) {
        let mut map = REGISTRY.lock().unwrap();
        let state = map.get_mut(&self.path).unwrap();
        state.jobs.retain(|j| crate::review_runner::job::active(j) != Some(0));
        if crate::review_runner::job::active(&job) != Some(0) {
            state.jobs.push(job);
        }
        self.proven = true;
    }
}

impl Drop for Usage {
    fn drop(&mut self) {
        let mut map = REGISTRY.lock().unwrap();
        let state = map.get_mut(&self.path).unwrap();
        state.active.remove(&self.key);
        state.unknown |= !self.proven;
        state.settle();
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Identity {
    repo: PathBuf,
    path: PathBuf,
    gitdir: PathBuf,
    created: std::time::SystemTime,
    branch: Option<String>,
    revision: u64,
}

#[tauri::command(async)]
pub fn worktree_identity(repo: String, path: String, branch: Option<String>) -> Result<Identity, String> {
    let root = canonical(&repo)?;
    let folder = canonical(&path)?;
    let gitfile = folder.join(".git");
    if root == folder
        || !gitfile.is_file()
        || !crate::git::worktree_list(repo)?
            .iter()
            .any(|wt| !wt.main && wt.branch == branch && canonical(&wt.path).ok().as_ref() == Some(&folder))
    {
        return Err(CHANGED.into());
    }
    let created = gitfile.metadata().and_then(|m| m.created()).map_err(|_| CHANGED.to_owned())?;
    let text = std::fs::read_to_string(gitfile).map_err(|_| CHANGED.to_owned())?;
    let gitdir = folder
        .join(text.trim().strip_prefix("gitdir: ").ok_or(CHANGED)?)
        .canonicalize()
        .map_err(|_| CHANGED.to_owned())?;
    let revision = REGISTRY.lock().unwrap().get(&folder).map_or(0, |s| s.revision);
    Ok(Identity {
        repo: root,
        path: folder,
        gitdir,
        created,
        branch,
        revision,
    })
}

fn verify(identity: &Identity, repo: &str, path: &str) -> Result<(), String> {
    let now = worktree_identity(repo.into(), path.into(), identity.branch.clone())?;
    if now != *identity {
        return Err(CHANGED.into());
    }
    Ok(())
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn worktree_reserve(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::mcp::McpState>,
    repo: String,
    path: String,
    identity: Identity,
    terminals: Vec<(String, String)>,
    origin: Option<Caller>,
) -> Result<String, String> {
    if !cfg!(windows) {
        return Err("Esta plataforma não permite comprovar a saída de toda a árvore de processos. Mantenha a worktree.".into());
    }
    verify(&identity, &repo, &path)?;
    let label = window.label();
    if let Some(call) = &origin {
        call.check(&state, label)?;
    }
    let expected = terminals
        .into_iter()
        .map(|(id, launch)| (format!("{label}:{id}"), launch))
        .collect();
    reserve(identity, label, expected, origin)
}

fn reserve(identity: Identity, label: &str, expected: HashSet<(String, String)>, origin: Option<Caller>) -> Result<String, String> {
    let token = crate::mcp_identity::random_id().map_err(|_| BUSY.to_string())?;
    let mut map = REGISTRY.lock().unwrap();
    if map.iter_mut().any(|(p, s)| {
        p != &identity.path
            && ((p.starts_with(&identity.path) && (s.uncertain() || !s.active.is_empty() || s.reservation.is_some()))
                || (identity.path.starts_with(p) && (s.reservation.is_some() || s.archiving)))
    }) {
        return Err(BUSY.into());
    }
    #[cfg(windows)]
    if !map.contains_key(&identity.path) && expected.is_empty() && identity.revision == 0 {
        // An unopened tab cannot create its own proof. Require an existing clean marker.
        if checkout(identity.path.clone())? != identity.path {
            return Err(BLOCKED.into());
        }
        let mut paused = State::default();
        paused.lock_marker(&identity.path, false)?;
        map.insert(identity.path.clone(), paused);
    }
    let s = map.get_mut(&identity.path).ok_or(NO_HISTORY)?;
    if s.archiving {
        return Err("O scripts.archive ainda está em execução. Aguarde a saída antes de tentar remover. A pasta foi mantida.".into());
    }
    if s.revision != identity.revision || s.reservation.is_some() || s.active != expected {
        return Err(BUSY.into());
    }
    #[cfg(windows)]
    if s.unknown && s.marker.is_none() && s.active.is_empty() && s.jobs.is_empty() {
        s.lock_marker(&identity.path, false)?;
    }
    s.background()?;
    #[cfg(windows)]
    {
        s.record(&identity.path)?;
        if s.unknown {
            return Err(BLOCKED.into());
        }
    }
    s.reservation = Some(Reservation {
        window: label.into(),
        identity,
        token: token.clone(),
        origin,
        removing: false,
        archive_started: false,
    });
    Ok(token)
}

pub fn release(window: &str, token: Option<&str>) {
    for s in REGISTRY.lock().unwrap().values_mut() {
        if s.reservation
            .as_ref()
            .is_some_and(|r| !r.removing && r.window == window && token.is_none_or(|t| t == r.token))
        {
            s.reservation = None;
            s.settle();
        }
    }
}

#[tauri::command]
pub fn worktree_release(window: tauri::WebviewWindow, token: String) {
    release(window.label(), Some(&token));
}

pub fn finish_closing() {
    for state in REGISTRY.lock().unwrap().values_mut() {
        state.settle();
    }
}

// The window may disappear between authorization and creation of the script process.
pub struct Archive(PathBuf);
impl Archive {
    // A detached build server or an inherited output pipe must never hold the dialog open.
    // The worker retains the guard until completion, including after timeout or reload.
    pub fn run(self, limit: std::time::Duration, script: impl FnOnce() -> Result<(), String> + Send + 'static) -> Result<(), String> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            // The script's exit status and the Job's lifetime are separate.
            // Retain descendants for wait_for_exit and the final removal check.
            let result = script();
            drop(self);
            let _ = tx.send(result);
        });
        rx.recv_timeout(limit).map_err(|_| "ARCHIVE_TIMEOUT:A espera pelo scripts.archive acabou. Ele pode continuar em execução. Confira os processos antes de tentar de novo. A pasta foi mantida.".to_string())?
    }
}

impl Drop for Archive {
    fn drop(&mut self) {
        if let Some(s) = REGISTRY.lock().unwrap().get_mut(&self.0) {
            s.archiving = false;
            s.settle();
        }
    }
}

#[tauri::command(async)]
pub fn worktree_wait(window: tauri::WebviewWindow, token: String, path: String) -> Result<(), String> {
    wait_for_exit(window.label(), &token, &path)
}

// Wait before the final safety snapshot. Removal checks all evidence again.
fn wait_for_exit(window: &str, token: &str, path: &str) -> Result<(), String> {
    let folder = canonical(path)?;
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        {
            let mut map = REGISTRY.lock().unwrap();
            let s = map.get_mut(&folder).ok_or(BLOCKED)?;
            if !s
                .reservation
                .as_ref()
                .is_some_and(|r| r.window == window && r.token == token && !r.removing)
            {
                return Err(CHANGED.into());
            }
            if s.unknown || s.archiving || !s.active.is_empty() {
                return Err(BLOCKED.into());
            }
            #[cfg(windows)]
            s.jobs.retain(|job| crate::review_runner::job::active(job) != Some(0));
            #[cfg(windows)]
            if s.jobs.is_empty() {
                return Ok(());
            }
            if std::time::Instant::now() >= until || !cfg!(windows) {
                return s.background();
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

pub fn check(
    window: &str,
    token: &str,
    state: &crate::mcp::McpState,
    repo: &str,
    path: &str,
    removing: bool,
) -> Result<Option<Archive>, String> {
    let folder = canonical(path)?;
    let (identity, origin) = {
        let map = REGISTRY.lock().unwrap();
        let r = map.get(&folder).and_then(|s| s.reservation.as_ref()).ok_or(BLOCKED)?;
        (r.identity.clone(), r.origin.clone())
    };
    verify(&identity, repo, path)?;
    if let Some(call) = origin {
        call.check(state, window)?;
    }
    let mut map = REGISTRY.lock().unwrap();
    let s = map.get_mut(&folder).ok_or(BLOCKED)?;
    if removing {
        s.background()?;
        if s.archiving || !s.active.is_empty() {
            return Err(BLOCKED.into());
        }
    }
    let r = s.reservation.as_mut().ok_or(BLOCKED)?;
    if r.window != window || r.token != token || r.removing || r.identity != identity {
        return Err(CHANGED.into());
    }
    if removing {
        r.removing = true;
        return Ok(None);
    }
    if r.archive_started {
        return Err(BUSY.into());
    }
    r.archive_started = true;
    s.archiving = true;
    Ok(Some(Archive(folder)))
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn worktree_remove(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::mcp::McpState>,
    token: String,
    repo: String,
    path: String,
    force: bool,
    links: Option<Vec<String>>,
    root: Option<String>,
) -> Result<(), String> {
    remove(window.label(), &state, &token, &repo, &path, || {
        crate::git::remove_checkout(repo.clone(), path.clone(), force, links, root)
    })
}

pub(crate) fn remove(
    window: &str,
    state: &crate::mcp::McpState,
    token: &str,
    repo: &str,
    path: &str,
    action: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let _ = check(window, token, state, repo, path, true)?;
    let result = action();
    for s in REGISTRY.lock().unwrap().values_mut() {
        if s.reservation.as_ref().is_some_and(|r| r.token == token) {
            s.reservation = None;
            s.settle();
        }
    }
    result
}

#[cfg(test)]
pub(crate) fn in_use(path: &str) -> bool {
    let Ok(folder) = canonical(path) else { return false };
    let map = REGISTRY.lock().unwrap();
    map.get(&folder).is_some_and(|s| !s.active.is_empty() || s.unknown)
}

/// Reserves the checkout for removal, as closing it does, without other terminals.
#[cfg(all(test, windows))]
pub(crate) fn removing(repo: &str, path: &str, branch: Option<String>) -> Option<String> {
    let identity = worktree_identity(repo.into(), path.into(), branch).unwrap();
    reserve(identity, "removing", HashSet::new(), None).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn r4_marker_cannot_be_compared_to_a_new_boot_counter() {
        let repo = crate::git::tests::temp_repo("legacy-boot");
        let mut old = vec![b'1'];
        old.extend([0x55; 48]); // R4 GUID, physical directory ID and creation time.
        old.extend_from_slice(ring::digest::digest(&ring::digest::SHA256, &old).as_ref());
        let file = marker_file(&repo).unwrap();
        std::fs::write(&file, &old).unwrap();
        let mut state = State::default();
        state.record(&repo).unwrap();
        let blocked = state.unknown;
        state.settle();
        drop(state);
        let marker = std::fs::read(&file).unwrap();
        let mut reopened = State::default();
        reopened.record(&repo).unwrap();
        assert!(reopened.unknown, "migration must not release the mark within this boot");
        reopened.settle();
        assert_eq!(std::fs::read(&file).unwrap(), marker);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(blocked, "unknown R4 identity incorrectly counted as another boot");
        assert_ne!(marker, b"0");
    }

    #[cfg(windows)]
    #[test]
    fn reboot_marker_has_a_format_version_before_the_counter() {
        let repo = crate::git::tests::temp_repo("version");
        let bytes = dirty_marker(&repo);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        match boot_counter() {
            Some(counter) => {
                assert!(bytes.starts_with(b"MWT\x01"));
                assert_eq!(bytes[4..8], counter.to_le_bytes());
            }
            None => assert_eq!(bytes, b"1"),
        }
    }

    #[cfg(windows)]
    #[test]
    fn reboot_marker_allows_recovery_but_same_boot_never_does() {
        let repo = crate::git::tests::temp_repo("boot-marker");
        let mut owner = State::default();
        owner.record(&repo).unwrap();
        drop(owner);
        let file = marker_file(&repo).unwrap();
        let mut same = State::default();
        same.record(&repo).unwrap();
        assert!(same.unknown);
        drop(same);
        let Some(counter) = boot_counter().and_then(|n| n.checked_sub(1)) else {
            std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
            return;
        };
        std::fs::write(file, pending_marker(Some(counter), directory_id(&repo))).unwrap();
        let mut fresh = State::default();
        fresh.record(&repo).unwrap();
        assert!(!fresh.unknown);
        fresh.settle();
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn boot_counter_only_recovers_with_valid_comparable_evidence() {
        let directory = Some([5; 24]);
        let prior = pending_marker(Some(41), directory);
        let now = pending_marker(Some(42), directory);
        assert!(recovered(&prior, &now));
        assert!(!recovered(&now, &now));
        assert!(!recovered(&now, &prior));
        assert!(!recovered(&prior, &pending_marker(None, directory)));
        assert!(!recovered(&prior, &pending_marker(Some(42), None)));
        assert!(recovered(&now, &pending_marker(Some(42), Some([6; 24]))));
        let mut damaged = prior.clone();
        damaged[4] ^= 1;
        assert!(!recovered(&damaged, &now));
        let mut future = prior;
        future[3] = 2;
        let hash = ring::digest::digest(&ring::digest::SHA256, &future[..32]);
        future[32..].copy_from_slice(hash.as_ref());
        assert!(!recovered(&future, &now));
        assert!(!recovered(&now, &future));
    }

    #[cfg(windows)]
    #[test]
    fn paused_checkout_uses_existing_proof_only() {
        let repo = crate::git::tests::temp_repo("paused");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "paused".into(), None, None, None, None, None).unwrap();
        let folder = canonical(&wt.path).unwrap();
        drop(enter(&wt.path, "a:tab", "first").unwrap());
        REGISTRY.lock().unwrap().remove(&folder);
        let identity = worktree_identity(root, wt.path.clone(), wt.branch.clone()).unwrap();
        let result = reserve(identity.clone(), "paused", HashSet::new(), None);
        if let Ok(token) = &result {
            release("paused", Some(token));
        }
        REGISTRY.lock().unwrap().remove(&folder);
        std::fs::remove_file(marker_file(&folder).unwrap()).unwrap();
        assert!(reserve(identity, "paused", HashSet::new(), None).is_err());
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        result.unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn interrupted_submodule_protects_the_enclosing_checkout() {
        let repo = crate::git::tests::temp_repo("nested-marker");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "nested".into(), None, None, None, None, None).unwrap();
        let folder = canonical(&wt.path).unwrap();
        drop(enter(&wt.path, "m:tab", "clean").unwrap());
        let sub = folder.join("module");
        std::fs::create_dir(&sub).unwrap();
        std::fs::write(sub.join(".git"), "gitdir: ../modules/fixture").unwrap();
        let mut usage = enter(sub.to_str().unwrap(), "m:sub", "nested").unwrap();
        usage.proven = false;
        drop(usage);
        for path in [&sub, &folder] {
            REGISTRY.lock().unwrap().remove(path);
        }
        drop(enter(&wt.path, "m:tab", "new").unwrap());
        let id = worktree_identity(root, wt.path.clone(), wt.branch.clone()).unwrap();
        let result = reserve(id, "m", HashSet::new(), None);
        REGISTRY.lock().unwrap().remove(&folder);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(result.is_err());
    }

    #[cfg(windows)]
    #[test]
    fn recreated_checkout_can_use_the_same_path() {
        let repo = crate::git::tests::temp_repo("replacement");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "again".into(), None, None, None, None, None).unwrap();
        let folder = canonical(&wt.path).unwrap();
        let mut usage = enter(&wt.path, "m:tab", "first").unwrap();
        usage.proven = false;
        drop(usage);
        REGISTRY.lock().unwrap().remove(&folder);
        // The user has already reopened the uncertain checkout in this app.
        drop(enter(&wt.path, "m:tab", "inspect").unwrap());
        let old = folder.with_file_name("previous-checkout");
        std::fs::rename(&folder, &old).unwrap();
        std::fs::create_dir(&folder).unwrap();
        std::fs::copy(old.join(".git"), folder.join(".git")).unwrap();
        drop(enter(&wt.path, "m:tab", "second").unwrap());
        let id = worktree_identity(root, wt.path.clone(), wt.branch.clone()).unwrap();
        let result = reserve(id, "m", HashSet::new(), None);
        REGISTRY.lock().unwrap().remove(&folder);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        if boot_counter().is_some() {
            result.unwrap();
        } else {
            assert!(result.is_err(), "no boot evidence");
        }
    }

    #[cfg(windows)]
    #[test]
    fn locked_marker_mentions_the_other_edition() {
        let repo = crate::git::tests::temp_repo("held");
        let mut owner = State::default();
        owner.record(&repo).unwrap();
        let msg = State::default().record(&repo).unwrap_err();
        drop(owner);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(msg.contains("outra janela ou edição"), "{msg}");
    }

    #[cfg(windows)]
    #[test]
    fn clean_checkout_survives_restart_but_a_damaged_marker_never_authorizes_removal() {
        let repo = crate::git::tests::temp_repo("evidence");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "sample".into(), None, None, None, None, None).unwrap();
        let folder = canonical(&wt.path).unwrap();
        let file = marker_file(&folder).unwrap();
        let sub = folder.join("sub");
        std::fs::create_dir(&sub).unwrap();
        let usage = enter(sub.to_str().unwrap(), "main:a", "one").unwrap();
        assert!(file.is_file());
        assert!(State::default().record(&folder).is_err());
        assert!(std::fs::remove_file(&file).is_err(), "in-use marker can be unlinked");
        drop(usage);
        assert_eq!(std::fs::read(&file).unwrap(), b"0");
        REGISTRY.lock().unwrap().remove(&folder);
        drop(enter(&wt.path, "main:a", "two").unwrap());
        let identity = || worktree_identity(root.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        let token = reserve(identity(), "main", HashSet::new(), None).unwrap();
        release("main", Some(&token));
        std::fs::write(&file, b"?").unwrap();
        let result = reserve(identity(), "main", HashSet::new(), None);
        REGISTRY.lock().unwrap().remove(&folder);
        assert!(result.is_err());
        assert_eq!(std::fs::read(file).unwrap(), b"?");
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unavailable_identity_cannot_leave_a_stale_boot_as_proof() {
        use std::os::windows::io::AsRawHandle;
        let repo = crate::git::tests::temp_repo("stale-boot");
        let file = marker_file(&repo).unwrap();
        let directory = Some([7; 24]);
        let old = pending_marker(Some(41), directory);
        let now = pending_marker(Some(42), directory);
        for unavailable in [pending_marker(None, directory), pending_marker(Some(42), None)] {
            std::fs::write(&file, &old).unwrap();
            let mut owner = State::default();
            owner.lock_marker_with(&repo, true, |_| unavailable).unwrap();
            assert!(owner.unknown);

            let mut child = crate::hidden_command("powershell.exe")
                .args(["-NoProfile", "-Command", "[Console]::ReadLine() | Out-Null"])
                .stdin(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            // SAFETY: this test retains the child even after losing the Job.
            owner
                .jobs
                .push(unsafe { crate::review_runner::job::attach_handle(child.as_raw_handle()) }.unwrap());
            drop(owner);
            let persisted = std::fs::read(&file).unwrap();
            // Same check as a removal reservation with an empty registry.
            let mut reopened = State::default();
            let allowed = reopened.lock_marker_with(&repo, false, |_| now.clone()).is_ok();
            let alive = child.try_wait().unwrap().is_none();
            drop(child.stdin.take());
            child.wait().unwrap();
            assert!(alive);
            assert!(!allowed, "boot 41 incorrectly allowed removal with a live child on boot 42");
            assert_eq!(persisted, b"1");
            reopened.lock_marker_with(&repo, true, |_| now.clone()).unwrap();
            assert!(reopened.unknown);
            reopened.settle();
            assert_eq!(std::fs::read(&file).unwrap(), now);
        }
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unavailable_identity_preserves_corrupt_and_unknown_markers() {
        let repo = crate::git::tests::temp_repo("unknown-format");
        let file = marker_file(&repo).unwrap();
        let mut damaged = pending_marker(Some(41), Some([7; 24]));
        damaged[4] ^= 1;
        let mut future = damaged.clone();
        future[3] = 2;
        let hash = ring::digest::digest(&ring::digest::SHA256, &future[..32]);
        future[32..].copy_from_slice(hash.as_ref());
        for previous in [damaged, future] {
            std::fs::write(&file, &previous).unwrap();
            let mut state = State::default();
            state.lock_marker_with(&repo, true, |_| pending_marker(None, None)).unwrap();
            assert!(state.unknown);
            state.settle();
            assert_eq!(std::fs::read(&file).unwrap(), previous);
        }
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn reopening_does_not_erase_evidence_of_surviving_children() {
        use std::os::windows::io::AsRawHandle;
        let repo = crate::git::tests::temp_repo("persistence");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "restart".into(), None, None, None, None, None).unwrap();
        let folder = canonical(&wt.path).unwrap();
        let mut usage = enter(&wt.path, "main:old", "one").unwrap();
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-Command", "[Console]::ReadLine() | Out-Null"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // SAFETY: the child is owned by this test.
        let job = unsafe { crate::review_runner::job::attach_handle(child.as_raw_handle()) }.unwrap();
        usage.observe(job);
        drop(usage);
        REGISTRY.lock().unwrap().remove(&folder);
        assert!(child.try_wait().unwrap().is_none());
        drop(enter(&wt.path, "main:new", "two").unwrap());
        let id = worktree_identity(root, wt.path.clone(), wt.branch.clone()).unwrap();
        let result = reserve(id, "main", HashSet::new(), None);
        drop(child.stdin.take());
        child.wait().unwrap();
        REGISTRY.lock().unwrap().remove(&folder);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(result.is_err(), "lost handles cannot prove exit");
    }

    #[cfg(windows)]
    #[test]
    fn delayed_exit_is_rechecked_before_removing() {
        use std::os::windows::io::AsRawHandle;
        let repo = crate::git::tests::temp_repo("delayed");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "delayed".into(), None, None, None, None, None).unwrap();
        let mut usage = enter(&wt.path, "delay:tab", "one").unwrap();
        let id = worktree_identity(root.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        let token = reserve(id, "delay", HashSet::from([usage.key.clone()]), None).unwrap();
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 2"])
            .spawn()
            .unwrap();
        // SAFETY: child remains owned through assignment.
        let job = unsafe { crate::review_runner::job::attach_handle(child.as_raw_handle()) }.unwrap();
        usage.observe(job);
        drop(usage);
        assert!(wait_for_exit("other", &token, &wt.path).is_err());
        wait_for_exit("delay", &token, &wt.path).unwrap();
        let result = remove("delay", &Default::default(), &token, &root, &wt.path, || {
            assert!(child.try_wait().unwrap().is_some());
            Ok(())
        });
        child.wait().unwrap();
        release("delay", Some(&token));
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        result.unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unreadable_member_only_allows_closing_while_keeping_checkout() {
        use crate::review_runner::job;
        use std::os::windows::io::AsRawHandle;
        let repo = crate::git::tests::temp_repo("unreadable");
        let root = repo.to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(root.clone(), "unreadable".into(), None, None, None, None, None).unwrap();
        let mut usage = enter(&wt.path, "test:tab", "launch").unwrap();
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-Command", "[Console]::ReadLine() | Out-Null"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // SAFETY: the test owns the process throughout assignment.
        let group = unsafe { job::attach_handle(child.as_raw_handle()) }.unwrap();
        let strict = job::simulate_unreadable_member(&group, false);
        let keep = job::simulate_unreadable_member(&group, true);
        usage.observe(group);
        drop(usage);
        let id = worktree_identity(root, wt.path.clone(), wt.branch.clone()).unwrap();
        let reserve_result = reserve(id, "test", HashSet::new(), None);
        assert!(child.try_wait().unwrap().is_none());
        drop(child.stdin.take());
        child.wait().unwrap();
        REGISTRY.lock().unwrap().remove(&canonical(&wt.path).unwrap());
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert!(strict.is_err() && reserve_result.is_err());
        keep.unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn background_program_blocks_removal_without_being_killed() {
        use std::io::Write;
        use std::os::windows::io::AsRawHandle;
        use std::process::Stdio;
        let repo = crate::git::tests::temp_repo("tracked-child");
        let folder = repo.canonicalize().unwrap();
        let mut use_guard = enter(folder.to_str().unwrap(), "tab", "one").unwrap();
        let mut app = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-Command", "[Console]::ReadLine() | Out-Null; exit 7"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        // SAFETY: app owns this process through assignment.
        let job = unsafe { crate::review_runner::job::attach_handle(app.as_raw_handle()) }.unwrap();
        use_guard.proven = false;
        use_guard.observe(job);
        drop(use_guard);
        let check = || REGISTRY.lock().unwrap().get_mut(&folder).unwrap().background();
        let error = check().unwrap_err();
        assert!(
            error.to_lowercase().contains(&format!("powershell.exe (pid {})", app.id())),
            "{error}"
        );
        app.stdin.take().unwrap().write_all(b"exit\r\n").unwrap();
        assert_eq!(app.wait().unwrap().code(), Some(7));
        // The console host can exit after PowerShell. Require the whole Job to drain.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while let Err(error) = check() {
            assert!(std::time::Instant::now() < deadline, "{error}");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn archive_result_does_not_confuse_a_running_child_with_script_failure() {
        use std::os::windows::io::AsRawHandle;
        let folder = crate::git::tests::temp_repo("archive-child").canonicalize().unwrap();
        let usage = enter(folder.to_str().unwrap(), "archive-result", "sample").unwrap();
        let mut child = crate::hidden_command("powershell.exe")
            .args(["-NoProfile", "-Command", "[Console]::ReadLine() | Out-Null"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // SAFETY: child remains owned until wait.
        let job = unsafe { crate::review_runner::job::attach_handle(child.as_raw_handle()) }.unwrap();
        {
            let mut map = REGISTRY.lock().unwrap();
            let state = map.get_mut(&folder).unwrap();
            state.archiving = true;
            state.jobs.push(job);
        }
        let result = Archive(folder.clone()).run(std::time::Duration::from_secs(5), || Ok(()));
        assert!(REGISTRY.lock().unwrap().get_mut(&folder).unwrap().background().is_err());
        drop(child.stdin.take());
        child.wait().unwrap();
        drop(usage);
        std::fs::remove_dir_all(folder.parent().unwrap()).unwrap();
        result.unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn archive_deadline_keeps_live_processes_registered() {
        let folder = crate::git::tests::temp_repo("sandbox-timeout").canonicalize().unwrap();
        let _usage = enter(folder.to_str().unwrap(), "timeout", "sample").unwrap();
        REGISTRY.lock().unwrap().get_mut(&folder).unwrap().archiving = true;
        let archive = Archive(folder.clone());
        let cwd = folder.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let result = archive.run(std::time::Duration::from_millis(100), move || {
            let mut cmd = crate::hidden_command("powershell.exe");
            cmd.args(["-NoProfile", "-Command", "Start-Sleep -Milliseconds 700"]);
            let output = script_output(&mut cmd, &cwd);
            tx.send(output.as_ref().is_ok_and(|out| out.status.success())).unwrap();
            output.map(|_| ()).map_err(|e| e.to_string())
        });
        assert!(result.unwrap_err().contains("scripts.archive"));
        assert!(REGISTRY.lock().unwrap().get_mut(&folder).unwrap().uncertain());
        assert!(rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap());
        std::fs::remove_dir_all(folder.parent().unwrap()).unwrap();
    }

    #[test]
    fn missing_history_does_not_claim_a_running_terminal() {
        let repo = crate::git::tests::temp_repo("no-history").to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(repo.clone(), "sample".into(), None, None, None, None, None).unwrap();
        let identity = worktree_identity(repo.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        let error = reserve(identity, "main", HashSet::new(), None).unwrap_err();
        assert!(Path::new(&wt.path).exists());
        std::fs::remove_dir_all(Path::new(&repo).parent().unwrap()).unwrap();
        assert!(error.contains("nesta execução"), "{error}");
    }

    #[test]
    fn reservation_is_single_use_after_last_exit() {
        let repo = crate::git::tests::temp_repo("proof-ok").to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(repo.clone(), "sample".into(), None, None, None, None, None).unwrap();
        let usage = enter(&wt.path, "main:tab", "one").unwrap();
        let identity = worktree_identity(repo.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        let expected = HashSet::from([usage.key.clone()]);
        let token = reserve(identity.clone(), "main", expected.clone(), None).unwrap();
        assert!(reserve(identity, "main", expected, None).is_err());
        drop(usage);
        let state = Default::default();
        assert!(remove("other", &state, &token, &repo, &wt.path, || panic!("wrong window")).is_err());
        remove("main", &state, &token, &repo, &wt.path, || {
            assert!(enter(&wt.path, "main:tab", "new").is_err());
            Ok(())
        })
        .unwrap();
        assert!(remove("main", &state, &token, &repo, &wt.path, || panic!("repeated")).is_err());
        std::fs::remove_dir_all(Path::new(&repo).parent().unwrap()).unwrap();
    }

    #[test]
    fn archive_holds_checkout_across_window_reload() {
        let repo = crate::git::tests::temp_repo("archive-proof").to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(repo.clone(), "sample".into(), None, None, None, None, None).unwrap();
        let identity = || worktree_identity(repo.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        drop(enter(&wt.path, "archive:a", "one").unwrap());
        let token = reserve(identity(), "archive", HashSet::new(), None).unwrap();
        let archive = check("archive", &token, &Default::default(), &repo, &wt.path, false).unwrap();
        release("archive", None);
        let competing = reserve(identity(), "other", HashSet::new(), None);
        assert!(competing.is_err());
        drop(archive);
        let second = reserve(identity(), "other", HashSet::new(), None).unwrap();
        release("other", Some(&second));
        std::fs::remove_dir_all(Path::new(&repo).parent().unwrap()).unwrap();
    }

    #[test]
    fn active_and_uncertain_processes_block_removal() {
        let repo = crate::git::tests::temp_repo("proof").to_string_lossy().into_owned();
        let wt = crate::git::worktree_create(repo.clone(), "sample".into(), None, None, None, None, None).unwrap();
        let identity = || worktree_identity(repo.clone(), wt.path.clone(), wt.branch.clone()).unwrap();
        let main = enter(&wt.path, "w:a", "one").unwrap();
        let mut extra = enter(&wt.path, "w:b", "two").unwrap();
        let expected = HashSet::from([main.key.clone(), extra.key.clone()]);
        assert!(reserve(identity(), "w", HashSet::new(), None).is_err());
        let token = reserve(identity(), "w", expected, None).unwrap();
        drop(main);
        assert!(enter(&wt.path, "w:a", "new").is_err());
        let remove = || super::remove("w", &Default::default(), &token, &repo, &wt.path, || panic!("unsafe removal"));
        assert!(remove().is_err());
        extra.proven = false;
        drop(extra);
        assert!(remove().is_err());
        release("w", Some(&token));
        assert!(reserve(identity(), "w", HashSet::new(), None).is_err());
        REGISTRY.lock().unwrap().remove(&canonical(&wt.path).unwrap());
        std::fs::remove_dir_all(Path::new(&repo).parent().unwrap()).unwrap();
    }
}
