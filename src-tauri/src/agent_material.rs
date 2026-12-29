//! What a consulted agent may read: a temporary copy of the project, never the real folder. Git only
//! lists the files for open questions. Exact reviews use the two sides of the authorized version.
#[path = "agent_review.rs"]
pub(crate) mod review;
use std::sync::Arc;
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
    const NAMES: [&str; 11] = [
        ".claude",
        ".codex",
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

pub(crate) struct Source {
    root: PathBuf,
    id: Identity,
}
enum Found {
    Bytes(Vec<u8>),
    Gone,
    Out(Gap),
}
#[derive(Debug)]
enum ReadFailure {
    Gone,
    Out(Gap),
}
impl From<std::io::Error> for ReadFailure {
    fn from(error: std::io::Error) -> Self {
        if error.kind() == ErrorKind::NotFound {
            return Self::Gone;
        }
        // O_DIRECTORY can report a refused link as ENOTDIR instead of ELOOP.
        #[cfg(unix)]
        if matches!(error.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR)) {
            return Self::Out(Gap::Link);
        }
        Self::Out(Gap::Unreadable)
    }
}
impl Source {
    pub fn open(root: &Path) -> std::io::Result<Self> {
        let root = root.canonicalize()?;
        let id = identity(&root).ok_or_else(|| std::io::Error::other("folder identity"))?;
        Ok(Self { root, id })
    }
    pub fn path(&self) -> &Path {
        &self.root
    }
    pub fn task(&self, project: &str) -> String {
        format!("{project}\n{:?}\n{}", self.id, self.root.display())
    }
    fn same(&self) -> bool {
        !is_link(&self.root) && identity(&self.root) == Some(self.id)
    }
    /// Git lists names relative to the session folder. Check its own components as far as the repository
    /// boundary, so a checkout under a private tool's worktrees still works.
    fn shareable(&self) -> Result<(), Cause> {
        for dir in self.root.ancestors() {
            if dir.file_name().and_then(|s| s.to_str()).is_some_and(secret) {
                return Err(Cause::Material);
            }
            if dir.join(".git").try_exists().map_err(|_| Cause::Material)? {
                break;
            }
        }
        Ok(())
    }
    /// Keep the directory itself from being renamed or deleted until the pass ends.
    #[cfg(windows)]
    fn pin(&self) -> Result<fs::File, Cause> {
        use std::os::windows::fs::OpenOptionsExt;
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(3) // FILE_SHARE_READ | FILE_SHARE_WRITE
            .custom_flags(0x0200_0000) // FILE_FLAG_BACKUP_SEMANTICS
            .open(&self.root)
            .map_err(|_| Cause::Moved)?;
        self.same().then_some(handle).ok_or(Cause::Moved)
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
    // Each open uses the parent we actually checked. A rename cannot redirect the next step.
    #[cfg(unix)]
    fn open_relative(&self, path: &str) -> std::io::Result<fs::File> {
        use std::{
            ffi::CString,
            os::{
                fd::{AsRawFd, FromRawFd},
                unix::fs::{MetadataExt, OpenOptionsExt},
            },
        };

        if !ordinary(path) {
            return Err(ErrorKind::InvalidInput.into());
        }
        const FLAGS: libc::c_int = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        let mut parent = fs::OpenOptions::new()
            .read(true)
            .custom_flags(FLAGS | libc::O_DIRECTORY)
            .open(&self.root)?;
        let root = parent.metadata()?;
        if (root.dev(), root.ino()) != self.id {
            return Err(std::io::Error::other("folder changed"));
        }
        let mut parts = path.split('/').peekable();
        while let Some(name) = parts.next() {
            let name = CString::new(name)?;
            let flags = FLAGS | if parts.peek().is_some() { libc::O_DIRECTORY } else { libc::O_NONBLOCK };
            // SAFETY: parent and the single NUL-terminated component live through the call.
            // No creation flags are used, so openat needs no mode argument.
            let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
            if fd < 0 {
                return Err(std::io::Error::last_os_error());
            }
            // SAFETY: openat returned a new descriptor owned exclusively by this File.
            parent = unsafe { fs::File::from_raw_fd(fd) };
        }
        Ok(parent)
    }
    /// The folders on the way, from the first one, so that none is replaced until the reading ends.
    #[cfg(windows)]
    fn hold(&self, path: &str) -> Result<Vec<fs::File>, ReadFailure> {
        path.match_indices('/')
            .map(|(at, _)| review::hold(&inside(&self.root, &path[..at])))
            .collect::<Result<_, _>>()
            .map_err(|kind| match kind {
                ErrorKind::NotFound => ReadFailure::Gone,
                ErrorKind::Other => ReadFailure::Out(Gap::Link),
                _ => ReadFailure::Out(Gap::Unreadable),
            })
    }
    /// `middle` runs between reading and checking again. Only the tests use it.
    fn read(&self, path: &str, each: u64, middle: &dyn Fn()) -> Found {
        match self.inspect(path, Some(each), middle) {
            Ok((bytes, _)) => Found::Bytes(bytes),
            Err(ReadFailure::Gone) => Found::Gone,
            Err(ReadFailure::Out(gap)) => Found::Out(gap),
        }
    }
    /// With no byte limit requested, inspect only the file's metadata, even for large Git indexes.
    fn inspect(
        &self,
        path: &str,
        each: Option<u64>,
        middle: &dyn Fn(),
    ) -> Result<(Vec<u8>, fs::Metadata), ReadFailure> {
        #[cfg(windows)]
        let _held = self.hold(path)?;
        for _ in 0..3 {
            #[cfg(windows)]
            let mut file = {
                use std::os::windows::fs::OpenOptionsExt;
                let full = inside(&self.root, path);
                if is_link(&full) {
                    return Err(ReadFailure::Out(Gap::Link));
                }
                // Opens a link itself, if one takes the place of the file right now.
                fs::OpenOptions::new().read(true).custom_flags(0x0020_0000).open(full)?
            };
            #[cfg(unix)]
            let mut file = self.open_relative(path)?;
            let before = file.metadata()?;
            if !before.is_file() {
                return Err(ReadFailure::Out(Gap::Link));
            }
            let Some(each) = each else {
                return Ok((Vec::new(), before));
            };
            if before.len() > each {
                return Err(ReadFailure::Out(Gap::Size));
            }
            let mut bytes = vec![];
            file.by_ref().take(each + 1).read_to_end(&mut bytes)?;
            middle();
            let after = file.metadata()?;
            if self.link(path).is_some() {
                return Err(ReadFailure::Out(Gap::Link));
            }
            let still = before.len() == after.len() && before.modified()? == after.modified()?;
            if still && bytes.len() as u64 == after.len() {
                return Ok((bytes, after));
            }
        }
        Err(ReadFailure::Out(Gap::Changing))
    }
}

/// What would be copied. Nothing was copied yet, so refusing here costs nothing.
pub struct Survey {
    review: Option<Arc<review::Review>>,
    source: Source,
    files: Vec<String>,
    gaps: Gaps,
    limits: Limits,
}
impl Survey {
    /// Bind the survey to the grant before running Git, even if a redirected alias is restored later.
    pub fn authorized(terms: &crate::agent_requests::Terms, alive: &dyn Fn() -> bool) -> Result<Self, Cause> {
        let source = Source::open(Path::new(&terms.root)).map_err(|_| Cause::Folder)?;
        if source.task(&terms.project) != terms.task {
            return Err(Cause::Moved);
        }
        if let Some(review) = &terms.review {
            if review.files.is_empty() || review.matches(terms) != Some(true) {
                return Err(Cause::Material);
            }
            return Ok(Self {
                review: Some(review.clone()),
                source,
                files: vec![],
                gaps: Gaps::new(),
                limits: LIMITS,
            });
        }
        Self::scan(source, LIMITS, alive)
    }
    pub fn root(&self) -> &Path {
        self.source.path()
    }
    #[cfg(test)]
    pub fn new(root: &Path, limits: Limits, alive: &dyn Fn() -> bool) -> Result<Self, Cause> {
        Self::scan(Source::open(root).map_err(|_| Cause::Folder)?, limits, alive)
    }
    fn listed(source: &Source, alive: &dyn Fn() -> bool) -> Result<(BTreeSet<String>, Gaps), Cause> {
        let root = source.path();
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
        Ok((listed, gaps))
    }
    fn scan(source: Source, limits: Limits, alive: &dyn Fn() -> bool) -> Result<Self, Cause> {
        #[cfg(windows)]
        let _root = source.pin()?;
        source.shareable()?;
        let (listed, mut gaps) = Self::listed(&source, alive)?;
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
            review: None,
            source,
            files,
            gaps,
            limits,
        })
    }
    /// `alive` is asked before each file.
    pub fn copy(mut self, base: &Path, name: &str, alive: &dyn Fn() -> bool) -> Result<Material, Cause> {
        #[cfg(windows)]
        let _root = self.source.pin()?;
        #[cfg(not(windows))]
        if !self.source.same() {
            return Err(Cause::Moved);
        }
        let home = Home::new(base, name)?;
        let target = home.long.join("project");
        fs::create_dir(&target).map_err(|_| Cause::Material)?;
        // For a review there is no second source of bytes, even when a file disappears.
        if let Some(review) = self.review {
            for (path, text) in &review.files {
                if !alive() {
                    return Err(Cause::Stopped);
                }
                let to = inside(&target, path);
                fs::create_dir_all(to.parent().unwrap())
                    .and_then(|()| fs::write(to, text))
                    .map_err(|_| Cause::Material)?;
            }
            return Ok(Material {
                source: self.source,
                limits: self.limits,
                files: review.files.keys().cloned().collect(),
                review: Some(review),
                gaps: self.gaps,
                home,
            });
        }
        let mut files = BTreeSet::new();
        let mut bytes = 0;
        for path in &self.files {
            if !alive() {
                return Err(Cause::Stopped);
            }
            // Checked again for each file: a folder may be replaced in the middle.
            #[cfg(not(windows))]
            if !self.source.same() {
                return Err(Cause::Moved);
            }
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
        // Login and copying take time. Only release files Git still permits.
        let (allowed, _) = Self::listed(&self.source, alive)?;
        if !self.source.same() {
            return Err(Cause::Moved);
        }
        if !files.is_subset(&allowed) {
            return Err(Cause::Material);
        }
        Ok(Material {
            review: None,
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
    review: Option<Arc<review::Review>>,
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
        if let Some(review) = &self.review {
            // The control checks the original version. These paths only exist in the copy.
            return self.read(path).as_deref() != review.files.get(path).map(String::as_bytes);
        }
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
    id: Identity,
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
        use std::io::Write;
        fs::create_dir_all(base).ok()?;
        if is_link(base) {
            return None;
        }
        let long = base.canonicalize().ok()?.join(name);
        if long.try_exists().ok()? {
            return None;
        }
        let mut lock = hold(&long, true)?;
        fs::create_dir(&long).ok()?;
        let id = identity(&long)?;
        lock.write_all(&marker(id)).ok()?;
        Some(Self {
            path: base.join(name),
            id,
            long,
            lock: Some(lock),
        })
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        // The lock and the original directory must still be ours, even on a retry.
        if self.lock.is_none() {
            return;
        }
        for _ in 0..5 {
            if is_link(&self.long) || identity(&self.long) != Some(self.id) {
                return;
            }
            match fs::remove_dir_all(&self.long) {
                Err(e) if e.kind() != ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(100)),
                _ => {
                    self.lock = None;
                    let _ = fs::remove_file(self.long.with_extension("lock"));
                    return;
                }
            }
        }
    }
}
/// A temporary lock contains only the identity of the copy, never a path or project data.
fn marker(id: Identity) -> Vec<u8> {
    #[cfg(windows)]
    let bytes = id.to_vec();
    #[cfg(unix)]
    let bytes = [id.0.to_le_bytes(), id.1.to_le_bytes()].concat();
    [b"maestro-copy-v1\0".as_slice(), &bytes].concat()
}
fn hold(folder: &Path, create: bool) -> Option<fs::File> {
    let path = folder.with_extension("lock");
    if !create && (is_link(&path) || !path.is_file()) {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(3);
    }
    let file = options.create_new(create).read(true).write(true).open(path).ok()?;
    file.try_lock().ok()?;
    Some(file)
}

/// Never adopt an empty, damaged, busy or mismatched lock, even for a valid request name.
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
        let Some(name) = name.to_str() else { continue };
        let run = name.strip_suffix("-check").unwrap_or(name);
        let Some((key, "1" | "2")) = run.rsplit_once('-') else {
            continue;
        };
        if key.len() != 43 || !ours(key) || is_link(&path) || !path.is_dir() {
            continue;
        }
        let Some(mut lock) = hold(&path, false) else { continue };
        let Some(id) = identity(&path) else { continue };
        let expected = marker(id);
        let mut found = vec![0; expected.len()];
        if lock.metadata().is_ok_and(|m| m.len() == expected.len() as u64)
            && lock.read_exact(&mut found).is_ok()
            && found == expected
        {
            drop(Home {
                long: path.clone(),
                path,
                id,
                lock: Some(lock),
            });
        }
    }
}

/// `None` where consultations do not exist.
pub fn base() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").filter(|dir| cfg!(windows) && !dir.is_empty())?;
    Some(PathBuf::from(local).join("Maestro").join("consultations"))
}

#[cfg(test)]
#[path = "agent_material_tests.rs"]
pub(crate) mod tests;
