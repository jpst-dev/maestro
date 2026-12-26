//! What a consulted agent may read: a temporary copy of the project, never the real folder. Git only
//! lists the files. The bytes come from the disk, and nothing is written to the repository.
use crate::agent_requests::Cause;
use crate::prepare::is_link;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{RecvTimeoutError, channel},
    time::{Duration, Instant},
};

/// For each command of Git.
const PATIENCE: Duration = Duration::from_secs(30);
const PACE: Duration = Duration::from_millis(20);
/// Names of files that Git may list.
const LIST: u64 = 64 * 1024 * 1024;

#[derive(Clone, Copy)]
pub struct Limits {
    pub files: usize,
    pub bytes: u64,
    /// Of a single file.
    pub each: u64,
}
pub const LIMITS: Limits = Limits {
    files: 20_000,
    bytes: 300 * 1024 * 1024,
    each: 2 * 1024 * 1024,
};
/// Why something of the project is not in the copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Gap {
    /// The name suggests a secret.
    Secret,
    Submodule,
    Link,
    Binary,
    Size,
    /// It kept changing while it was read.
    Changing,
    Unreadable,
}
pub type Gaps = BTreeMap<Gap, BTreeSet<String>>;
fn note(gaps: &mut Gaps, gap: Gap, path: &str) {
    gaps.entry(gap).or_default().insert(path.into());
}

/// By name only. A secret inside ordinary code is not detected.
fn secret(path: &str) -> bool {
    const ENDS: [&str; 10] = [
        ".env",
        ".pem",
        ".key",
        ".pfx",
        ".p12",
        ".p8",
        ".ppk",
        ".jks",
        ".keystore",
        ".kdbx",
    ];
    const STARTS: [&str; 5] = [".env", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"];
    const NAMES: [&str; 9] = [
        ".npmrc",
        ".netrc",
        "_netrc",
        ".pypirc",
        ".pgpass",
        ".git-credentials",
        ".aws",
        "credentials.json",
        "secrets.json",
    ];
    /// `prod.env.js` is ordinary code that reads the variables. Formats that only keep values stay out.
    const CODE: [&str; 69] = [
        "js", "cjs", "mjs", "jsx", "ts", "cts", "mts", "tsx", "vue", "svelte", "astro", "html", "htm", "css", "scss",
        "sass", "less", "py", "pyi", "rb", "rs", "go", "java", "kt", "kts", "scala", "groovy", "gradle", "clj", "cs",
        "fs", "vb", "php", "c", "cc", "cpp", "cxx", "h", "hh", "hpp", "hxx", "m", "mm", "swift", "dart", "zig", "nim",
        "lua", "pl", "pm", "r", "jl", "ex", "exs", "erl", "hs", "elm", "sh", "bash", "zsh", "fish", "ps1", "psm1",
        "bat", "cmd", "sql", "graphql", "proto", "md",
    ];
    path.split('/').any(|name| {
        let name = name.to_lowercase();
        let mut name = name.as_str();
        while let Some(original) = name.strip_suffix(".bak").or_else(|| name.strip_suffix(".old")) {
            name = original;
        }
        let code = name.rsplit_once('.').is_some_and(|(_, end)| CODE.contains(&end));
        ENDS.iter().any(|end| name.ends_with(end))
            || STARTS.iter().any(|start| name.starts_with(start))
            || NAMES.contains(&name)
            || name.contains(".env.") && !code
    })
}
/// A relative path that means the same for Git and for the system, and never the repository itself.
pub(crate) fn ordinary(path: &str) -> bool {
    path.split('/').all(|name| {
        !matches!(name, "" | "." | "..") && !name.contains(['\\', ':']) && !name.eq_ignore_ascii_case(".git")
    })
}
/// By component: a verbatim Windows path does not accept `/`.
fn inside(root: &Path, path: &str) -> PathBuf {
    let mut full = root.to_owned();
    full.extend(path.split('/'));
    full
}

/// The same folder, and not only the same path.
#[cfg(windows)]
pub(crate) fn identity(path: &Path) -> Option<[u8; 24]> {
    crate::worktree_close::directory_id(path)
}
#[cfg(unix)]
pub(crate) fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|found| (found.dev(), found.ino()))
}
#[cfg(windows)]
type Identity = [u8; 24];
#[cfg(unix)]
type Identity = (u64, u64);

struct Source {
    root: PathBuf,
    id: Identity,
}
enum Found {
    Bytes(Vec<u8>),
    Gone,
    Out(Gap),
}
impl Source {
    fn same(&self) -> bool {
        identity(&self.root) == Some(self.id)
    }
    /// The first link on the way, checked folder by folder: Git may see a junction as a folder.
    fn link<'a>(&self, path: &'a str) -> Option<&'a str> {
        self.link_known(path, &mut HashMap::new())
    }
    /// The same for many files at once, when nothing is read yet.
    fn link_known<'a>(&self, path: &'a str, known: &mut HashMap<&'a str, bool>) -> Option<&'a str> {
        path.match_indices('/')
            .map(|(at, _)| &path[..at])
            .find(|dir| *known.entry(dir).or_insert_with(|| is_link(&inside(&self.root, dir))))
    }
    /// `middle` runs between reading and checking again. Only the tests use it.
    fn read(&self, path: &str, each: u64, middle: &dyn Fn()) -> Found {
        for _ in 0..3 {
            match self.read_once(path, each, middle) {
                Ok(Some(read)) => return read,
                Ok(None) => (),
                Err(e) if e.kind() == ErrorKind::NotFound => return Found::Gone,
                Err(_) => return Found::Out(Gap::Unreadable),
            }
        }
        Found::Out(Gap::Changing)
    }
    /// `None` when it changed in the middle.
    fn read_once(&self, path: &str, each: u64, middle: &dyn Fn()) -> std::io::Result<Option<Found>> {
        let full = inside(&self.root, path);
        if is_link(&full) {
            return Ok(Some(Found::Out(Gap::Link)));
        }
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Opens a link itself, if one takes the place of the file right now.
            options.custom_flags(0x0020_0000);
        }
        let mut file = options.open(full)?;
        let before = file.metadata()?;
        if !before.is_file() {
            return Ok(Some(Found::Out(Gap::Link)));
        }
        if before.len() > each {
            return Ok(Some(Found::Out(Gap::Size)));
        }
        let mut bytes = vec![];
        file.by_ref().take(each + 1).read_to_end(&mut bytes)?;
        middle();
        let after = file.metadata()?;
        // A folder of the way may have become a link after the caller checked it.
        if self.link(path).is_some() {
            return Ok(Some(Found::Out(Gap::Link)));
        }
        let still = before.len() == after.len() && before.modified()? == after.modified()?;
        Ok((still && bytes.len() as u64 == after.len()).then_some(Found::Bytes(bytes)))
    }
}

/// What would be copied. Nothing was copied yet, so refusing here costs nothing.
pub struct Survey {
    source: Source,
    files: Vec<String>,
    gaps: Gaps,
    limits: Limits,
}
impl Survey {
    /// `alive` is asked while Git works and before each file.
    pub fn new(root: &Path, limits: Limits, alive: &dyn Fn() -> bool) -> Result<Self, Cause> {
        let source = Source {
            root: root.canonicalize().map_err(|_| Cause::Folder)?,
            id: identity(root).ok_or(Cause::Folder)?,
        };
        let mut gaps = Gaps::new();
        let mut listed = BTreeSet::new();
        // Folders whose ignore file is not on the disk, in a sparse checkout.
        let mut unknown = vec![];
        for entry in list(root, &["--cached", "--stage", "-t"], alive)? {
            let (about, path) = entry.split_once('\t').ok_or(Cause::Material)?;
            let mut about = about.split(' ');
            let skipped = about.next() == Some("S");
            if skipped
                && let Some(folder) = path.strip_suffix(".gitignore")
                && (folder.is_empty() || folder.ends_with('/'))
                && !inside(&source.root, path).exists()
            {
                unknown.push(folder.to_owned());
            }
            match about.next() {
                Some("160000") => note(&mut gaps, Gap::Submodule, path),
                Some("120000") => note(&mut gaps, Gap::Link, path),
                _ => _ = listed.insert(path.to_owned()),
            }
        }
        for path in list(root, &["--others", "--exclude-standard"], alive)? {
            match path.strip_suffix('/') {
                // Another repository inside this one.
                Some(path) => note(&mut gaps, Gap::Submodule, path),
                // Git may not have what tells whether it is ignored, and is not allowed to fetch it.
                None if unknown.iter().any(|folder| path.starts_with(folder)) => {
                    note(&mut gaps, Gap::Unreadable, &path);
                }
                None => _ = listed.insert(path),
            }
        }
        let mut known = HashMap::new();
        let mut files = vec![];
        let mut bytes = 0;
        let mut some = false;
        for path in &listed {
            if !alive() {
                return Err(Cause::Stopped);
            }
            if !ordinary(path) {
                note(&mut gaps, Gap::Unreadable, path);
                continue;
            }
            if secret(path) {
                note(&mut gaps, Gap::Secret, path);
                continue;
            }
            if let Some(link) = source.link_known(path, &mut known) {
                note(&mut gaps, Gap::Link, link);
                continue;
            }
            // The copy decides about the rest. A deleted file is simply not there.
            let Ok(found) = inside(&source.root, path).symlink_metadata() else {
                continue;
            };
            files.push(path.clone());
            if found.len() <= limits.each {
                bytes += found.len();
                some |= found.is_file();
            }
            if files.len() > limits.files || bytes > limits.bytes {
                return Err(Cause::Large);
            }
        }
        // An agent without anything to read would only spend a use.
        if !some {
            return Err(Cause::Material);
        }
        Ok(Self {
            source,
            files,
            gaps,
            limits,
        })
    }
    /// `alive` is asked before each file.
    pub fn copy(mut self, base: &Path, name: &str, alive: &dyn Fn() -> bool) -> Result<Material, Cause> {
        if !self.source.same() {
            return Err(Cause::Moved);
        }
        let home = Home::new(base, name)?;
        let target = home.long.join("project");
        fs::create_dir(&target).map_err(|_| Cause::Material)?;
        let mut files = BTreeSet::new();
        let mut bytes = 0;
        for path in &self.files {
            if !alive() {
                return Err(Cause::Stopped);
            }
            // Checked again for each file: a folder may be replaced in the middle.
            if let Some(link) = self.source.link(path) {
                note(&mut self.gaps, Gap::Link, link);
                continue;
            }
            let read = match self.source.read(path, self.limits.each, &|| ()) {
                Found::Bytes(read) => read,
                Found::Gone => continue,
                Found::Out(gap) => {
                    note(&mut self.gaps, gap, path);
                    continue;
                }
            };
            if read.contains(&0) {
                note(&mut self.gaps, Gap::Binary, path);
                continue;
            }
            bytes += read.len() as u64;
            if bytes > self.limits.bytes {
                return Err(Cause::Large);
            }
            let to = inside(&target, path);
            let made = to.parent().map_or(Ok(()), fs::create_dir_all);
            made.and_then(|()| fs::write(&to, read)).map_err(|_| Cause::Material)?;
            files.insert(path.clone());
        }
        if !self.source.same() {
            return Err(Cause::Moved);
        }
        Ok(Material {
            source: self.source,
            limits: self.limits,
            files,
            gaps: self.gaps,
            home,
        })
    }
}
/// A Git command that must end by itself. Dropping it ends what is still running.
struct Running {
    child: Child,
    /// On Windows, `git` may only be the parent of the real one.
    #[cfg(windows)]
    _group: std::os::windows::io::OwnedHandle,
}
impl Running {
    #[cfg(windows)]
    fn start(cmd: &mut Command) -> Option<Self> {
        use std::os::windows::process::CommandExt;
        // Suspended and without a window, so its own children are born in the group.
        let mut child = cmd.creation_flags(0x0800_0004).spawn().ok()?;
        match crate::review_runner::job::attach(&child) {
            Ok(group) => {
                let running = Self { child, _group: group };
                crate::contained::resume(&running.child).then_some(running)
            }
            Err(_) => {
                let _ = child.kill();
                None
            }
        }
    }
    #[cfg(unix)]
    fn start(cmd: &mut Command) -> Option<Self> {
        cmd.spawn().ok().map(|child| Self { child })
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            return;
        }
        let _ = self.child.kill();
        // Limited, because a stuck disk may also hold the end.
        for _ in 0..50 {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(PACE);
        }
    }
}
fn output(mut cmd: Command, alive: &dyn Fn() -> bool, patience: Duration) -> Result<Vec<u8>, Cause> {
    let until = Instant::now() + patience;
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut git = Running::start(&mut cmd).ok_or(Cause::Material)?;
    let pipe = git.child.stdout.take().ok_or(Cause::Material)?;
    let (done, read) = channel();
    // Detached: the wait below never depends on it.
    std::thread::spawn(move || {
        let mut bytes = vec![];
        let whole = pipe.take(LIST + 1).read_to_end(&mut bytes).is_ok() && bytes.len() as u64 <= LIST;
        let _ = done.send(whole.then_some(bytes));
    });
    let mut bytes = None;
    loop {
        if !alive() {
            return Err(Cause::Stopped);
        }
        if Instant::now() >= until {
            return Err(Cause::Material);
        }
        if bytes.is_none() {
            match read.recv_timeout(PACE) {
                Ok(read) => bytes = Some(read.ok_or(Cause::Material)?),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => return Err(Cause::Material),
            }
        }
        match git.child.try_wait() {
            Ok(Some(status)) => return bytes.filter(|_| status.success()).ok_or(Cause::Material),
            Ok(None) => std::thread::sleep(PACE),
            Err(_) => return Err(Cause::Material),
        }
    }
}
/// Only the list. No filter, hook or monitor of the repository runs, the index is not refreshed, and
/// what a partial clone does not have is never fetched.
fn list(root: &Path, what: &[&str], alive: &dyn Fn() -> bool) -> Result<Vec<String>, Cause> {
    let mut git = crate::hidden_command("git");
    git.args([
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.longpaths=true",
        "-c",
        "protocol.allow=never",
        "ls-files",
        "-z",
    ])
    .args(what)
    .current_dir(root)
    .env("GIT_ALLOW_PROTOCOL", "")
    .env("GIT_NO_LAZY_FETCH", "1")
    .env("GIT_OPTIONAL_LOCKS", "0")
    .env("GIT_TERMINAL_PROMPT", "0");
    let out = output(git, alive, PATIENCE)?;
    let names = out.split(|byte| *byte == 0).filter(|name| !name.is_empty());
    // A name that is not UTF-8 stays recognizable, and is later refused as unreadable or missing.
    Ok(names.map(|name| String::from_utf8_lossy(name).into_owned()).collect())
}
/// The copy that one consultation reads. Dropped only after the end of its processes is proven.
pub struct Material {
    source: Source,
    limits: Limits,
    files: BTreeSet<String>,
    pub gaps: Gaps,
    home: Home,
}
impl Material {
    /// Where the agent works.
    pub fn dir(&self) -> PathBuf {
        self.home.path.join("project")
    }
    /// Beside the copy, so the agent does not see it as part of the project.
    pub fn home(&self) -> &Path {
        &self.home.path
    }
    pub fn files(&self) -> impl Iterator<Item = &str> {
        self.files.iter().map(String::as_str)
    }
    /// Only what was copied.
    pub fn read(&self, path: &str) -> Option<Vec<u8>> {
        let path = self.files.get(path)?;
        fs::read(inside(&self.home.long.join("project"), path)).ok()
    }
    /// Whether the project no longer has what was read.
    pub fn changed(&self, path: &str) -> bool {
        let now = match self.source.link(path) {
            None => self.source.read(path, self.limits.each, &|| ()),
            Some(_) => return true,
        };
        !matches!(now, Found::Bytes(now) if Some(&now) == self.read(path).as_ref())
    }
    /// Whether another folder took the place of the project.
    pub fn moved(&self) -> bool {
        !self.source.same()
    }
}

fn ours(name: &str) -> bool {
    let valid = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    (1..=100).contains(&name.len()) && name.chars().all(valid)
}
/// A folder of one consultation. The lock beside it tells the other Maestro processes that it is in use.
pub struct Home {
    pub path: PathBuf,
    /// The same folder, in the form that accepts long paths.
    long: PathBuf,
    lock: Option<fs::File>,
}
impl Home {
    pub fn new(base: &Path, name: &str) -> Result<Self, Cause> {
        ours(name)
            .then(|| Self::create(base, name))
            .flatten()
            .ok_or(Cause::Material)
    }
    fn create(base: &Path, name: &str) -> Option<Self> {
        fs::create_dir_all(base).ok()?;
        if is_link(base) {
            return None;
        }
        let lock = hold(base, name)?;
        let long = base.canonicalize().ok()?.join(name);
        fs::create_dir(&long).ok()?;
        Some(Self {
            path: base.join(name),
            long,
            lock: Some(lock),
        })
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        // An antivirus may hold a new file for a moment. Whatever stays goes at the next opening.
        for _ in 0..5 {
            match fs::remove_dir_all(&self.long) {
                Err(e) if e.kind() != ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(100)),
                _ => {
                    self.lock = None;
                    let _ = fs::remove_file(self.path.with_extension("lock"));
                    return;
                }
            }
        }
    }
}
fn hold(base: &Path, name: &str) -> Option<fs::File> {
    let path = base.join(name).with_extension("lock");
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .ok()?;
    file.try_lock().ok()?;
    Some(file)
}

/// `None` where consultations do not exist.
pub fn base() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").filter(|dir| cfg!(windows) && !dir.is_empty())?;
    Some(PathBuf::from(local).join("Maestro").join("consultations"))
}
/// Deletes what a crash left behind. A copy in use by any Maestro process is locked, and stays.
pub fn sweep(base: &Path) {
    if is_link(base) {
        return;
    }
    let Ok(entries) = base.canonicalize().and_then(fs::read_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name
            .to_str()
            .filter(|name| ours(name) && path.is_dir() && !is_link(&path))
        else {
            continue;
        };
        if let Some(lock) = hold(base, name)
            && fs::remove_dir_all(&path).is_ok()
        {
            drop(lock);
            let _ = fs::remove_file(path.with_extension("lock"));
        }
    }
}

#[cfg(test)]
#[path = "agent_material_tests.rs"]
pub(crate) mod tests;
