use super::*;

// Only Git metadata produced by our empty template is eligible for removal.
// Never follow links, use status (which ignores files), prune or recursively delete.
const FILES: &[&str] = &[
    "repo/config",
    "repo/HEAD",
    "repo/objects/info/alternates",
    "repo/worktrees/view/commondir",
    "repo/worktrees/view/gitdir",
    "repo/worktrees/view/HEAD",
    "view/.git",
];
const DIRS: &[&str] = &[
    "repo",
    "view",
    "repo/objects",
    "repo/refs",
    "repo/worktrees",
    "repo/objects/info",
    "repo/objects/pack",
    "repo/refs/heads",
    "repo/refs/tags",
    "repo/worktrees/view",
    "repo/worktrees/view/refs",
];

// Only a prefix of this exact order can be missing after a confirmed removal.
// The manifest stores hashes, never Git config, paths from the tree or MR data.
const ORDER: &[&str] = &[
    "view/.git",
    "view",
    "repo/config",
    "repo/HEAD",
    "repo/objects/info/alternates",
    "repo/worktrees/view/commondir",
    "repo/worktrees/view/gitdir",
    "repo/worktrees/view/HEAD",
    "repo/worktrees/view/refs",
    "repo/worktrees/view",
    "repo/worktrees",
    "repo/refs/heads",
    "repo/refs/tags",
    "repo/refs",
    "repo/objects/info",
    "repo/objects/pack",
    "repo/objects",
    "repo",
    "",
];
type Entries = BTreeMap<&'static str, String>;

fn in_use(e: &std::io::Error) -> bool {
    e.kind() == std::io::ErrorKind::ResourceBusy || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33)))
}
pub(super) fn read_error(e: std::io::Error) -> &'static str {
    if in_use(&e) { "investigation_in_use" } else { DIRTY }
}

pub(super) fn exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(read_error(e).into()),
    }
}
pub(super) fn record(path: &Path, data: &str) -> Result<()> {
    let mut file = private_file(path, true).map_err(|_| DIRTY)?;
    file.write_all(data.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| DIRTY.into())
}
fn contents(path: &Path) -> Result<String> {
    if plain(path, false)?.len() > 16384 {
        return Err(DIRTY.into());
    }
    fs::read_to_string(path).map_err(|e| read_error(e).into())
}

fn entries(dir: &Path) -> Result<Entries> {
    let mut entries = Entries::new();
    plain(dir.parent().ok_or(DIRTY)?, true)?;
    for name in std::iter::once("").chain(DIRS.iter().copied()) {
        let folder = if name.is_empty() {
            dir.to_owned()
        } else {
            dir.join(name)
        };
        if !exists(&folder)? {
            continue;
        }
        let m = plain(&folder, true)?;
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            format!("{}-{}", m.dev(), m.ino())
        };
        #[cfg(not(unix))]
        let identity = format!("{:?}", m.created().map_err(|_| DIRTY)?);
        entries.insert(name, identity);
        for entry in fs::read_dir(folder).map_err(read_error)? {
            let path = entry.map_err(read_error)?.path();
            let rel = path.strip_prefix(dir).map_err(|_| DIRTY)?;
            if !DIRS.iter().chain(FILES).any(|known| rel == Path::new(known)) {
                return Err(if name == "view" { "investigation_extra" } else { DIRTY }.into());
            }
        }
    }

    for name in FILES {
        let path = dir.join(name);
        if exists(&path)? {
            entries.insert(name, contents(&path)?);
        }
    }
    Ok(entries)
}
fn digest(dir: &Path, entries: &Entries) -> Result<String> {
    Ok(fingerprint(&serde_json::to_string(&(dir, entries)).map_err(|_| DIRTY)?))
}
pub(super) fn inventory(dir: &Path) -> Result<String> {
    let entries = entries(dir)?;
    if entries.len() != ORDER.len() {
        return Err(DIRTY.into());
    }
    digest(dir, &entries)
}
pub(super) fn checked_seal(dir: &Path) -> Result<String> {
    if exists(&dir.with_extension("removing"))? || exists(&dir.with_extension("creating"))? {
        return Err(DIRTY.into());
    }
    let seal = inventory(dir)?;
    if contents(&dir.with_extension("seal"))? != seal {
        return Err(DIRTY.into());
    }
    Ok(seal)
}

pub(super) fn lock(dir: &Path) -> Result<fs::File> {
    plain(dir.parent().ok_or(DIRTY)?, true)?;
    let path = dir.with_extension("lock");
    if exists(&path)? {
        plain(&path, false)?;
    }
    let lease = private_file(&path, false).map_err(|_| DIRTY)?;
    wait_lock(lease)
}
pub(super) fn check_idle(dir: &Path) -> Result<Option<fs::File>> {
    let path = dir.with_extension("lock");
    if exists(&path)? {
        plain(&path, false)?;
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|_| DIRTY)?;
        return wait_lock(file).map(Some);
    }
    Ok(None)
}
fn wait_lock(lease: fs::File) -> Result<fs::File> {
    let start = Instant::now();
    loop {
        match lease.try_lock() {
            Ok(()) => return Ok(lease),
            Err(fs::TryLockError::WouldBlock) if start.elapsed() < Duration::from_secs(2) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            Err(fs::TryLockError::WouldBlock) => return Err("investigation_busy".into()),
            Err(fs::TryLockError::Error(_)) => return Err(DIRTY.into()),
        }
    }
}

pub(super) struct Cleanup {
    pub(super) dir: PathBuf,
    states: Vec<String>,
    step: usize,
    pub(super) interrupted: bool,
    _lease: fs::File,
}
fn journal(dir: &Path, states: &[String]) -> Result<String> {
    let body = serde_json::to_string(states).map_err(|_| DIRTY)?;
    let key = serde_json::to_string(&(dir, &body)).map_err(|_| DIRTY)?;
    Ok(format!("v1 {}\n{body}", fingerprint(&key)))
}
pub(super) fn read_journal(dir: &Path) -> Result<Vec<String>> {
    let marker = dir.with_extension("removing");
    let raw = contents(&marker)?;
    let (_, body) = raw.split_once('\n').ok_or(DIRTY)?;
    let data: Vec<String> = serde_json::from_str(body).map_err(|_| DIRTY)?;
    if data.len() != ORDER.len() + 1 || !data.iter().all(|s| hex(s, 64)) || journal(dir, &data)? != raw {
        return Err(DIRTY.into());
    }
    Ok(data)
}
fn progress(dir: &Path, states: &[String]) -> Result<usize> {
    if exists(&dir.with_extension("creating"))? {
        return Err(DIRTY.into());
    }
    let items = entries(dir)?;
    let step = ORDER.len().checked_sub(items.len()).ok_or(DIRTY)?;
    if digest(dir, &items)? != states[step] {
        return Err(DIRTY.into());
    }
    let seal = dir.with_extension("seal");
    if step == ORDER.len() && !exists(&seal)? {
        return Ok(step + 1);
    }
    if contents(&seal)? != states[0] {
        return Err(DIRTY.into());
    }
    Ok(step)
}

pub(super) fn vacant(dir: &Path) -> Result<bool> {
    Ok(!exists(dir)?
        && !exists(&dir.with_extension("seal"))?
        && !exists(&dir.with_extension("removing"))?
        && !exists(&dir.with_extension("creating"))?)
}

pub(super) enum Slot {
    Vacant,
    Ready(String),
    Removing,
    Unverified,
}

pub(super) fn slot(dir: &Path) -> Result<Slot> {
    if vacant(dir)? {
        return Ok(Slot::Vacant);
    }
    let state = if exists(&dir.with_extension("removing"))? {
        read_journal(dir)
            .and_then(|states| progress(dir, &states))
            .map(|_| Slot::Removing)
    } else {
        checked_seal(dir).map(Slot::Ready)
    };
    match state {
        Err(e) if e == DIRTY || e == "investigation_extra" => Ok(Slot::Unverified),
        other => other,
    }
}

// Only skip a destination if it still needs preservation after obtaining its lease.
pub(super) fn confirm_alternate(dir: &Path) -> Result<()> {
    let _idle = check_idle(dir)?;
    match slot(dir)? {
        Slot::Unverified => Ok(()),
        Slot::Removing => Err("investigation_removing".into()),
        _ => Err("investigation_busy".into()),
    }
}

fn removal_error(e: std::io::Error) -> &'static str {
    use std::io::ErrorKind;
    if in_use(&e) {
        "investigation_in_use"
    } else if matches!(
        e.kind(),
        ErrorKind::DirectoryNotEmpty | ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::IsADirectory
    ) {
        DIRTY
    } else {
        "investigation_cleanup_failed"
    }
}
impl Cleanup {
    pub(super) fn inspect(dir: PathBuf, lease: fs::File) -> Result<Self> {
        let marker = dir.with_extension("removing");
        let interrupted = exists(&marker)?;
        let states = if interrupted {
            read_journal(&dir)?
        } else {
            let seal = checked_seal(&dir)?;
            let mut items = entries(&dir)?;
            if digest(&dir, &items)? != seal {
                return Err(DIRTY.into());
            }
            let mut states = vec![seal];
            for name in ORDER {
                items.remove(name).ok_or(DIRTY)?;
                states.push(digest(&dir, &items)?);
            }
            states
        };
        let mut ticket = Self {
            dir,
            states,
            step: 0,
            interrupted,
            _lease: lease,
        };
        ticket.step = progress(&ticket.dir, &ticket.states)?;
        Ok(ticket)
    }
    // Recheck the exact previewed state, including the journal, before each unlink.
    pub(super) fn remove(mut self) -> Result<()> {
        while !self.advance()? {}
        Ok(())
    }
    pub(super) fn advance(&mut self) -> Result<bool> {
        let marker = self.dir.with_extension("removing");
        let expected = journal(&self.dir, &self.states)?;
        if progress(&self.dir, &self.states)? != self.step {
            return Err(DIRTY.into());
        }
        if !self.interrupted {
            if self.step != 0 {
                return Err(DIRTY.into());
            }
            record(&marker, &expected)?;
            self.interrupted = true;
        }
        if contents(&marker)? != expected {
            return Err(DIRTY.into());
        }
        if let Some(&name) = ORDER.get(self.step) {
            if FILES.contains(&name) {
                fs::remove_file(self.dir.join(name))
            } else if name.is_empty() {
                fs::remove_dir(&self.dir)
            } else {
                fs::remove_dir(self.dir.join(name))
            }
        } else if self.step == ORDER.len() {
            fs::remove_file(self.dir.with_extension("seal"))
        } else {
            fs::remove_file(marker).map_err(removal_error)?;
            return Ok(true);
        }
        .map_err(removal_error)?;
        self.step += 1;
        Ok(false)
    }
}

#[test]
fn unknown_io_failures_are_not_proof_of_content_changes_or_contention() {
    use std::io::ErrorKind;
    assert_eq!(
        removal_error(ErrorKind::PermissionDenied.into()),
        "investigation_cleanup_failed"
    );
    assert_eq!(removal_error(ErrorKind::DirectoryNotEmpty.into()), DIRTY);
    assert_eq!(removal_error(ErrorKind::ResourceBusy.into()), "investigation_in_use");
}
