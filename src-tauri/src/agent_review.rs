//! Exact reviews. Only the person can select a version. The preview itself is the material.
use super::{Cause, Found, Gap, Identity, LIMITS, PATIENCE, Source, identity, inside, is_link, ordinary, output, secret};
use crate::agent_requests::Terms;
#[cfg(windows)]
use std::io::ErrorKind;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Staged,
    Local,
}
/// What an open tab may take, in bytes. The rest of the answer of that tool is the question and the names.
const TAB: usize = 300_000;
const UNREAD: &str = "não pôde ser lido agora";
const UNAVAILABLE: &str = "objeto Git indisponível";
/// How long the last look before a terminal is written may take. A disk that does not answer holds no terminal.
const LOOK: Duration = Duration::from_millis(500);

#[cfg(test)]
thread_local! {
    /// Runs once, at the end of the next look of this thread.
    pub(crate) static LOOKED: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
}
/// What a version was read from, without running Git: small files whole, and only size, time and identity of the
/// others. Equal marks around a reading tell that it still holds. Different ones only ask for another reading.
#[derive(PartialEq, Eq)]
pub struct Mark(Vec<Sign>);
#[cfg(test)]
impl Mark {
    pub fn holds(&self, text: &str) -> bool {
        let read = |sign: &Sign| sign.text.as_ref().map(|bytes| String::from_utf8_lossy(bytes).contains(text));
        self.0.iter().filter_map(read).any(|found| found)
    }
}
#[derive(PartialEq, Eq, Default)]
struct Sign {
    text: Option<Vec<u8>>,
    saved: Option<(u64, SystemTime)>,
    file: Option<Identity>,
    /// It is behind a link, or could not be read. Nothing there was read.
    out: bool,
}
/// Windows pins the folders until the look ends. Unix opens each file relative to verified descriptors.
struct Place {
    source: Source,
    #[cfg(windows)]
    held: BTreeMap<String, Result<std::fs::File, ErrorKind>>,
}
impl Place {
    #[cfg(unix)]
    fn new(source: Source) -> Option<Self> {
        source.same().then_some(Self { source })
    }
    #[cfg(windows)]
    fn new(source: Source) -> Option<Self> {
        let root = hold(&source.root).ok()?;
        let held = BTreeMap::from([(String::new(), Ok(root))]);
        source.same().then_some(Self { source, held })
    }
    #[cfg(unix)]
    fn sign(&mut self, path: &str, whole: bool) -> Sign {
        use std::os::unix::fs::MetadataExt;

        let out = Sign {
            out: true,
            ..Sign::default()
        };
        let (bytes, meta) = match self.source.inspect(path, whole.then_some(LIMITS.each), &|| ()) {
            Ok(file) => file,
            Err(super::ReadFailure::Gone) => return Sign::default(),
            Err(super::ReadFailure::Out(_)) => return out,
        };
        let Ok(modified) = meta.modified() else { return out };
        Sign {
            text: whole.then_some(bytes),
            saved: Some((meta.len(), modified)),
            file: Some((meta.dev(), meta.ino())),
            out: false,
        }
    }
    #[cfg(windows)]
    fn sign(&mut self, path: &str, whole: bool) -> Sign {
        let out = Sign {
            out: true,
            ..Sign::default()
        };
        for (at, _) in path.match_indices('/') {
            let dir = &path[..at];
            let held = self.held.entry(dir.into());
            match held.or_insert_with(|| hold(&inside(&self.source.root, dir))) {
                Ok(_) => (),
                Err(ErrorKind::NotFound) => return Sign::default(),
                Err(_) => return out,
            }
        }
        let full = inside(&self.source.root, path);
        if is_link(&full) {
            return out;
        }
        let text = match whole.then(|| self.source.read(path, LIMITS.each, &|| ())) {
            None => None,
            Some(Found::Bytes(text)) => Some(text),
            Some(Found::Gone) => return Sign::default(),
            Some(Found::Out(_)) => return out,
        };
        let saved = |found: std::fs::Metadata| Some((found.len(), found.modified().ok()?));
        Sign {
            text,
            saved: full.symlink_metadata().ok().and_then(saved),
            file: identity(&full),
            out: false,
        }
    }
}
/// Keeps a folder from being renamed or deleted. A link is refused.
#[cfg(windows)]
pub(super) fn hold(dir: &Path) -> Result<std::fs::File, ErrorKind> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    // FILE_SHARE_READ | FILE_SHARE_WRITE, then FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT.
    options.share_mode(3).custom_flags(0x0220_0000);
    let held = options.open(dir).map_err(|e| e.kind())?;
    if is_link(dir) { Err(ErrorKind::Other) } else { Ok(held) }
}
/// What the worktrees of a repository share. A linked one tells where it is.
fn shared(git: &Source) -> Option<Source> {
    let dir = match git.read("commondir", LIMITS.each, &|| ()) {
        Found::Bytes(dir) => git.root.join(String::from_utf8(dir).ok()?.trim()),
        Found::Gone => git.root.clone(),
        Found::Out(_) => return None,
    };
    Source::open(&dir).ok()
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Review {
    pub key: String,
    pub kind: Kind,
    pub base: String,
    pub files: BTreeMap<String, String>,
    pub omitted: Vec<String>,
    /// Whether an open tab can get it whole.
    pub fits: bool,
    /// Whether an isolated agent can prove that it read any side.
    pub quotable: bool,
    #[serde(skip)]
    worktree: Identity,
    /// The Git folder of the worktree.
    #[serde(skip)]
    dir: PathBuf,
    /// The one with its branches, which may be in the main worktree.
    #[serde(skip)]
    common: Identity,
    // By path. Stage zero includes the mode and object name. Disk sides also bind the file identity. A file that
    // could not be read keeps what is known about it.
    #[serde(skip)]
    entries: BTreeMap<String, (String, Option<Identity>)>,
}

fn git(source: &Source, args: &[&str]) -> Result<Vec<u8>, Cause> {
    let cmd = crate::review_investigation::git_command(source.path(), args);
    output(cmd, &|| true, PATIENCE)
}

fn text(bytes: Vec<u8>) -> Result<String, Cause> {
    String::from_utf8(bytes).map_err(|_| Cause::Material)
}

fn regular(mode: &str) -> bool {
    matches!(mode, "100644" | "100755")
}

fn blob(source: &Source, oid: &str) -> Result<Vec<u8>, &'static str> {
    let read = |what| git(source, &["cat-file", what, oid]).map_err(|_| UNAVAILABLE);
    if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) || read("-t")? != b"blob\n" {
        return Err(UNAVAILABLE);
    }
    let size = text(read("-s")?)
        .ok()
        .and_then(|n| n.trim().parse::<u64>().ok())
        .ok_or(UNAVAILABLE)?;
    if size > LIMITS.each {
        return Err("arquivo grande demais");
    }
    let bytes = read("blob")?;
    (bytes.len() as u64 == size).then_some(bytes).ok_or(UNAVAILABLE)
}

fn content(bytes: Vec<u8>) -> Result<String, &'static str> {
    if bytes.contains(&0) {
        return Err("binário");
    }
    String::from_utf8(bytes).map_err(|_| "binário ou texto fora de UTF-8")
}

// No worktree diff: that could invoke a clean filter and substitute its output for the saved bytes.
struct Listing {
    index: BTreeMap<String, String>,
    changes: BTreeMap<String, String>,
    deleted: BTreeSet<String>,
}
impl Listing {
    fn read(source: &Source, kind: Kind, prefix: &str, base: &str, cited: &str) -> Result<Self, Cause> {
        let mut index = BTreeMap::new();
        let mut deleted = BTreeSet::new();
        for line in text(git(source, &["ls-files", "--stage", "-z"])?)?.split_terminator('\0') {
            let (entry, path) = line.split_once('\t').ok_or(Cause::Material)?;
            index.insert(path.to_owned(), entry.to_owned());
        }
        let unknown: Vec<_> = cited.lines().filter(|path| !index.contains_key(*path)).collect();
        if kind == Kind::Local && !unknown.is_empty() {
            // The raw object reader disables global Git config. The ordinary survey also honors
            // the person's excludes file and missing ignore files in sparse checkouts.
            let (listed, _) = super::Survey::listed(source, &|| true)?;
            index.extend(
                unknown
                    .into_iter()
                    .filter(|path| listed.contains(*path))
                    .map(|path| (path.into(), "?".into())),
            );
            // Without staging, Git shows a rename as a missing file and an untracked one.
            // With `--stage` it would list the whole index.
            for path in text(git(source, &["ls-files", "--deleted", "-z"])?)?.split_terminator('\0') {
                let entry = index.get(path).ok_or(Cause::Material)?;
                deleted.insert(entry.split_whitespace().nth(1).ok_or(Cause::Material)?.into());
            }
        }
        let mut changes = BTreeMap::new();
        let mut args = vec![
            "diff",
            "--cached",
            "--raw",
            "-z",
            "--no-abbrev",
            "--no-ext-diff",
            "--no-textconv",
            "--no-relative",
            "--find-renames",
        ];
        if !base.is_empty() {
            args.push(base);
        }
        args.push("--");
        let raw = text(git(source, &args)?)?;
        let mut fields = raw.split_terminator('\0');
        while let Some(header) = fields.next() {
            let rename = header.split_whitespace().last().is_some_and(|s| s.starts_with('R'));
            for _ in 0..if rename { 2 } else { 1 } {
                let path = fields.next().ok_or(Cause::Material)?;
                let here = path.strip_prefix(prefix);
                // Out of the index, it may still be saved.
                let saved = here.is_some_and(|path| inside(source.path(), path).symlink_metadata().is_ok());
                if header.ends_with(" D") && !saved {
                    deleted.insert(header.split_whitespace().nth(2).ok_or(Cause::Material)?.into());
                }
                if let Some(path) = here {
                    changes.insert(path.into(), header.into());
                }
            }
        }
        Ok(Self {
            index,
            changes,
            deleted,
        })
    }

    // Compare with the object names only. A checkout may have converted LF to CRLF.
    fn renamed(&self, text: &str) -> bool {
        use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
        let Some(oid) = self.deleted.first() else { return false };
        let matches = |text: &str| {
            let mut hash = Context::new(if oid.len() == 64 {
                &SHA256
            } else {
                &SHA1_FOR_LEGACY_USE_ONLY
            });
            hash.update(format!("blob {}\0", text.len()).as_bytes());
            hash.update(text.as_bytes());
            let id: String = hash.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect();
            self.deleted.contains(&id)
        };
        matches(text) || text.contains("\r\n") && matches(&text.replace("\r\n", "\n"))
    }
}

impl Review {
    pub fn description(&self, branch: &str) -> String {
        let sides = match self.kind {
            Kind::Staged => "Preparado para commit (before = base Git, after = índice)",
            Kind::Local => "Alteração local (before = índice, after = arquivo salvo)",
        };
        let base = if self.base.is_empty() { "sem commit" } else { &self.base };
        format!("{sides}. Arquivo sem before é novo. Branch ou HEAD: {branch}. Base: {base}.")
    }
    /// The cited files that are not in it, for whoever answers and whoever asked. Empty without any.
    pub fn left_out(&self) -> String {
        if self.omitted.is_empty() {
            return String::new();
        }
        format!("Arquivos citados que ficaram fora desta revisão: {}.", self.omitted.join("; "))
    }
    /// The files, without the side.
    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.files.keys().filter_map(|path| path.strip_prefix("after/"))
    }

    pub fn read(terms: &Terms, kind: Kind) -> Result<Self, Cause> {
        Self::capture(terms, kind, None)
    }

    /// With the authorized version, a change that is already known stops the reading.
    fn capture(terms: &Terms, kind: Kind, authorized: Option<&Self>) -> Result<Self, Cause> {
        let source = Source::open(Path::new(&terms.root)).map_err(|_| Cause::Folder)?;
        if source.task(&terms.project) != terms.task {
            return Err(Cause::Moved);
        }
        source.shareable()?;
        #[cfg(windows)]
        let _root = source.pin()?;
        let head = text(git(
            &source,
            &[
                "rev-parse",
                "--absolute-git-dir",
                "--show-prefix",
                "--revs-only",
                "HEAD",
            ],
        )?)?;
        let mut lines = head.lines();
        let dir = lines.next().ok_or(Cause::Folder)?;
        let prefix = lines.next().ok_or(Cause::Folder)?;
        let base = lines.next().unwrap_or_default();
        let worktree = identity(Path::new(dir)).ok_or(Cause::Folder)?;
        if authorized.is_some_and(|old| old.base != base || old.worktree != worktree) {
            return Err(Cause::Moved);
        }
        let common = Source::open(Path::new(dir)).ok().and_then(|git| shared(&git));
        let common = common.ok_or(Cause::Folder)?.id;
        let listing = Listing::read(&source, kind, prefix, base, &terms.material)?;
        let previous = terms.review.as_deref().filter(|v| v.kind == kind && v.base == base);
        let mut review = Self {
            key: match authorized {
                Some(old) => old.key.clone(),
                None => crate::mcp_identity::random_id().map_err(|_| Cause::Material)?,
            },
            kind,
            base: base.into(),
            worktree,
            dir: dir.into(),
            common,
            entries: BTreeMap::new(),
            files: BTreeMap::new(),
            omitted: vec![],
            fits: true,
            quotable: true,
        };
        for path in terms.material.lines() {
            if let Err(reason) = review.include(&source, &listing, path, previous) {
                if ![UNREAD, UNAVAILABLE].contains(&reason) {
                    review.entries.remove(path);
                }
                review.omitted.push(format!("{path} — {reason}"));
            }
        }
        review.fits = review.files.values().map(String::len).sum::<usize>() <= TAB;
        let short = |text: &String| crate::agent_evidence::short(text);
        review.quotable = review.files.is_empty() || !review.files.values().all(short);
        if !source.same() {
            return Err(Cause::Moved);
        }
        Ok(review)
    }

    /// Whether it is still the current version. `None` when that can not be read now and nothing that was read
    /// changed. A change that was read counts, even when another file could not be.
    pub fn matches(&self, terms: &Terms) -> Option<bool> {
        match Self::capture(terms, self.kind, Some(self)) {
            Ok(now) if now.differs(self) => Some(false),
            Ok(now) => (now.omitted == self.omitted).then_some(true),
            Err(Cause::Moved) => Some(false),
            Err(_) => None,
        }
    }
    /// `None` when the disk took too long, or when it can not be told that these are the same folders.
    pub fn mark(&self, terms: &Terms) -> Option<Mark> {
        let (review, terms) = (self.clone(), terms.clone());
        let (done, mark) = std::sync::mpsc::channel();
        std::thread::spawn(move || done.send(review.look(&terms)));
        let mark = mark.recv_timeout(LOOK).ok().flatten();
        #[cfg(test)]
        if let Some(then) = LOOKED.take() {
            then();
        }
        mark
    }
    /// Never through a link: `None` when any of the folders is not the one that was reviewed.
    fn look(&self, terms: &Terms) -> Option<Mark> {
        let root = Source::open(Path::new(&terms.root)).ok()?;
        if root.task(&terms.project) != terms.task {
            return None;
        }
        let git = Source::open(&self.dir).ok().filter(|git| git.id == self.worktree)?;
        let mut common = Place::new(shared(&git).filter(|common| common.id == self.common)?)?;
        let (mut root, mut git) = (Place::new(root)?, Place::new(git)?);
        let head = git.sign("HEAD", true);
        let mut mark = vec![git.sign("commondir", true), git.sign("index", false)];
        let name = String::from_utf8_lossy(head.text.as_ref()?).trim().to_owned();
        if let Some(branch) = name.strip_prefix("ref: ") {
            if !branch.starts_with("refs/") || !ordinary(branch) {
                return None;
            }
            mark.push(common.sign(branch, true));
        }
        mark.extend([
            head,
            common.sign("packed-refs", false),
            common.sign("reftable/tables.list", true),
        ]);
        if mark.iter().any(|sign| sign.out) {
            return None;
        }
        if self.kind == Kind::Local {
            for path in terms.material.lines().filter(|path| ordinary(path) && !secret(path)) {
                let reviewed = self.files.contains_key(&format!("after/{path}"));
                let sign = root.sign(path, reviewed);
                if reviewed && sign.out {
                    return None;
                }
                mark.push(sign);
            }
        }
        Some(Mark(mark))
    }
    /// Only by what could be read now.
    fn differs(&self, old: &Self) -> bool {
        let unread = |line: &String| line.ends_with(UNREAD) || line.ends_with(UNAVAILABLE);
        self.files.iter().any(|(path, text)| old.files.get(path) != Some(text))
            || self.omitted.iter().any(|line| !unread(line) && !old.omitted.contains(line))
            || self.entries.iter().any(|(path, (git, file))| {
                let known = old.entries.get(path);
                known.is_some_and(|(before, saved)| before != git || file.is_some() && saved != file)
            })
    }

    fn include(
        &mut self,
        source: &Source,
        listing: &Listing,
        path: &str,
        previous: Option<&Self>,
    ) -> Result<(), &'static str> {
        if !ordinary(path) || secret(path) {
            return Err("caminho sensível ou inválido");
        }
        let full = inside(source.path(), path);
        if source.link(path).is_some() || is_link(&full) {
            return Err("link ou junção");
        }
        let change = listing.changes.get(path).map_or("", String::as_str);
        let changed: Vec<_> = change.trim_start_matches(':').split_whitespace().collect();
        match changed.last().copied() {
            Some("U") => return Err("conflito"),
            Some("D") => return Err("removido"),
            Some(status) if status.starts_with('R') => return Err("renomeado"),
            Some("T") => return Err("tipo de arquivo alterado"),
            _ => (),
        }
        let entry = listing.index.get(path).ok_or(match self.kind {
            Kind::Staged => "ausente do índice ou pasta",
            Kind::Local => "ausente, pasta ou ignorado pelo Git",
        })?;
        let parts: Vec<_> = entry.split_whitespace().collect();
        let oid = match parts.as_slice() {
            ["?"] => "",
            [mode, oid, "0"] if regular(mode) => *oid,
            [_, _, "0"] => return Err("link ou submódulo"),
            _ => return Err("conflito"),
        };
        let file = match self.kind {
            Kind::Staged => None,
            Kind::Local => identity(&full),
        };
        let stamp = (format!("{entry}\n{change}"), file);
        self.entries.insert(path.into(), stamp.clone());
        if self.kind == Kind::Local && file.is_none() {
            return Err(match full.symlink_metadata() {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => "removido",
                _ => UNREAD,
            });
        }
        let before = format!("before/{path}");
        let after = format!("after/{path}");
        // An immutable blob with the same object name and mode needs no second copy from Git.
        let old = previous.filter(|v| v.entries.get(path) == Some(&stamp));
        let object = |side: &str, hash| match old.and_then(|v| v.files.get(side)) {
            Some(text) => Ok(text.clone()),
            None => content(blob(source, hash)?),
        };
        let saved = || match source.read(path, LIMITS.each, &|| ()) {
            Found::Bytes(bytes) if identity(&full) == file => content(bytes),
            Found::Gone => Err("removido"),
            Found::Out(Gap::Size) => Err("arquivo grande demais"),
            Found::Out(Gap::Link) => Err("link ou junção"),
            _ => Err(UNREAD),
        };
        let (left, right) = match self.kind {
            Kind::Staged => match changed.as_slice() {
                [mode, _, base, index, "M"] if regular(mode) && *index == oid => {
                    (Some(object(&before, base)?), object(&after, oid)?)
                }
                [.., index, "A"] if *index == oid => (None, object(&after, oid)?),
                _ => return Err("sem alteração preparada"),
            },
            Kind::Local if oid.is_empty() => {
                let right = saved()?;
                if listing.renamed(&right) {
                    return Err("renomeado");
                }
                (None, right)
            }
            Kind::Local => {
                let left = object(&before, oid)?;
                let right = saved()?;
                if left == right {
                    return Err("sem alteração local");
                }
                // Usual on Windows, where the checkout itself converts it.
                if left.replace("\r\n", "\n") == right.replace("\r\n", "\n") {
                    return Err("sem alteração local além do fim de linha");
                }
                (Some(left), right)
            }
        };
        if let Some(left) = left {
            self.files.insert(before, left);
        }
        self.files.insert(after, right);
        Ok(())
    }
}
