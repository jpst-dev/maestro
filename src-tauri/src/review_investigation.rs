//! Review-only Git worktrees. No development session, working files, remotes or executable project input.
use crate::{
    automation_store::new_id, incoming::review_diff, review_scheduler::fingerprint, review_store::private_file,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

const UNSAFE: &str = "investigation_unsafe";
const DIRTY: &str = "investigation_dirty";
const MISSING: &str = "investigation_missing";
const FILE: &str = "investigation_file";
const LIMIT: usize = 512 * 1024;
type Result<T> = std::result::Result<T, String>;

// Never pass paths from the reviewed tree to the OS or to Git. Only fixed verbs and full object IDs.
pub(crate) fn git_command(dir: &Path, args: &[&str]) -> std::process::Command {
    let mut cmd = crate::hidden_command("git");
    cmd.env_clear();
    for key in ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"] {
        if let Some(v) = std::env::var_os(key) {
            cmd.env(key, v);
        }
    }
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    cmd.current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "--no-pager",
            "--no-lazy-fetch",
            "-c",
            "core.fsmonitor=false",
            "-c",
            &format!("core.hooksPath={null}"),
            "-c",
            "protocol.allow=never",
            "-c",
            "gc.auto=0",
        ])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    cmd
}

fn git_failure(stderr: &[u8]) -> &'static str {
    if stderr.starts_with(b"unknown option: --no-lazy-fetch") {
        "investigation_git"
    } else if stderr.starts_with(b"fatal: detected dubious ownership in repository") {
        "investigation_owner"
    } else {
        UNSAFE
    }
}

// The first command also probes --no-lazy-fetch. Never fall back to unguarded Git.
pub(crate) fn origin(path: &str) -> Result<String> {
    let mut cmd = git_command(Path::new(path), &["remote", "get-url", "origin"]);
    let mut child = cmd
        .env("LC_ALL", "C")
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| UNSAFE)?;
    let err = child.stderr.take().ok_or(UNSAFE)?;
    let (out, diagnostic) = std::thread::scope(|scope| {
        let diagnostic = scope.spawn(move || {
            let mut buf = Vec::new();
            let _ = err.take(4096).read_to_end(&mut buf);
            buf
        });
        (output(child, LIMIT), diagnostic.join().unwrap_or_default())
    });
    String::from_utf8(out.map_err(|_| git_failure(&diagnostic))?).map_err(|_| UNSAFE.into())
}

fn select_repo(paths: &[PathBuf], sha: &str, expected: Option<&Path>) -> Result<PathBuf> {
    if !hex(sha, 40) {
        return Err(UNSAFE.into());
    }
    let mut reason = if expected.is_some() {
        "investigation_source"
    } else {
        UNSAFE
    };
    for path in paths.iter().filter(|path| expected.is_none_or(|p| p == path.as_path())) {
        reason = UNSAFE;
        if let Ok(source) = objects(path) {
            if git(source.parent().ok_or(UNSAFE)?, &["cat-file", "-t", sha]).is_ok_and(|s| s.trim() == "commit") {
                return Ok(path.clone());
            }
            reason = MISSING;
        }
    }
    Err(reason.into())
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    String::from_utf8(git_bytes(dir, args)?).map_err(|_| FILE.into())
}

fn git_bytes(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let child = git_command(dir, args).spawn().map_err(|_| UNSAFE)?;
    let max = if args.first() == Some(&"ls-tree") {
        16 * 1024 * 1024
    } else {
        LIMIT
    };
    output(child, max)
}
fn output(mut child: std::process::Child, max: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(max as u64 + 1)
        .read_to_end(&mut bytes);
    if read.is_err() || bytes.len() > max {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|_| UNSAFE)?;
    if read.is_err() || bytes.len() > max || !status.success() {
        return Err(UNSAFE.into());
    }
    Ok(bytes)
}

fn plain(path: &Path, dir: bool) -> Result<fs::Metadata> {
    let m = path.symlink_metadata().map_err(cleanup::read_error)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err(DIRTY.into());
        }
    }
    if (dir && m.is_dir()) || (!dir && m.is_file()) {
        Ok(m)
    } else {
        Err(DIRTY.into())
    }
}

fn objects(repo: &Path) -> Result<PathBuf> {
    let common = git(repo, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    let path = Path::new(common.trim_end()).join("objects");
    check_objects(&path)?;
    Ok(path)
}
fn check_objects(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || path.to_str().is_none_or(|s| {
            s.contains(['\r', '\n'])
                || s.starts_with("//")
                || (s.starts_with('\\') && cfg!(windows))
                || (!cfg!(windows) && s.contains('\\'))
        })
        || plain(path, true).is_err()
        || path.join("info/alternates").try_exists().unwrap_or(true)
    {
        return Err(UNSAFE.into());
    }
    Ok(())
}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

#[derive(Clone, PartialEq, Serialize)]
struct Target {
    id: String,
    revision: String,
    version_id: u64,
    sha: String,
    project: String,
    author_id: u64,
    author: String,
    objects: PathBuf,
    #[serde(skip)] // keep existing environment keys compatible
    repo: PathBuf,
}
impl Target {
    fn verify(
        id: &str,
        revision: &str,
        diff: review_diff::Diff,
        project: String,
        paths: &[PathBuf],
        expected: Option<&Self>,
    ) -> Result<Self> {
        let (author_id, author) = diff.author.ok_or("denied")?;
        let version: Value = serde_json::from_str(revision).map_err(|_| "changed")?;
        let sha = version["headSha"].as_str().filter(|s| hex(s, 40)).ok_or("changed")?;
        // A local failure must not mask a superseded review.
        if expected.is_some_and(|t| {
            t.id != id
                || t.revision != revision
                || t.project != project
                || t.version_id != diff.version_id
                || t.sha != sha
                || t.author_id != author_id
                || t.author != author
        }) {
            return Err("changed".into());
        }
        let repo = select_repo(paths, sha, expected.map(|t| t.repo.as_path()))?;
        Ok(Self {
            id: id.into(),
            revision: revision.into(),
            version_id: diff.version_id,
            sha: sha.into(),
            project,
            author_id,
            author,
            objects: objects(&repo)?,
            repo,
        })
    }
    fn key(&self) -> Result<String> {
        Ok(fingerprint(&serde_json::to_string(self).map_err(|_| UNSAFE)?))
    }
    fn confirm(&self, mut fresh: Self) -> Result<()> {
        let moved = self.repo != fresh.repo || self.objects != fresh.objects;
        fresh.repo.clone_from(&self.repo);
        fresh.objects.clone_from(&self.objects);
        if *self != fresh {
            return Err("changed".into());
        }
        if moved {
            return Err("investigation_source".into());
        }
        Ok(())
    }
    fn refresh(&self, app: &tauri::AppHandle) -> Result<Self> {
        let (diff, project, paths) =
            review_diff::investigation_target(app, &self.id, &self.revision, Some((&self.repo, &self.project)))?;
        Self::verify(&self.id, &self.revision, diff, project, &paths, Some(self))
    }
}

#[derive(Clone)]
struct Plan {
    dir: PathBuf,
    target: Target,
    prior: Option<String>,
}
fn verify_head(view: &Path, sha: &str) -> Result<()> {
    if git(view, &["rev-parse", "--verify", "HEAD"])?.trim() != sha
        || git(view, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim() != "HEAD"
        || !git(view, &["remote"])?.is_empty()
    {
        return Err(UNSAFE.into());
    }
    Ok(())
}

impl Plan {
    fn prepare(root: &Path, target: Target) -> Result<Self> {
        plain(root, true)?;
        check_objects(&target.objects)?;
        if !hex(&target.sha, 40)
            || git(target.objects.parent().ok_or(UNSAFE)?, &["cat-file", "-t", &target.sha])
                .as_deref()
                .map(str::trim)
                != Ok("commit")
        {
            return Err(MISSING.into());
        }
        let key = target.key()?;
        let mut dir = root.join(&key);
        // Never adopt altered or incomplete data. A different slot requires a fresh preview.
        for attempt in 1u64.. {
            match cleanup::slot(&dir)? {
                Slot::Vacant => {
                    return Ok(Self {
                        dir,
                        target,
                        prior: None,
                    });
                }
                Slot::Ready(seal) => {
                    return Ok(Self {
                        dir,
                        target,
                        prior: Some(seal),
                    });
                }
                Slot::Removing | Slot::Unverified => cleanup::confirm_alternate(&dir)?,
            }
            dir = root.join(fingerprint(&format!("{key}/{attempt}")));
        }
        Err(DIRTY.into())
    }
    fn start(&self, verify: impl Fn() -> Result<Target>) -> Result<Reader> {
        self.target.confirm(verify()?)?;
        let t = &self.target;
        check_objects(&t.objects)?;
        let root = self.dir.parent().ok_or(UNSAFE)?;
        plain(root, true)?;
        let view = self.dir.join("view");
        let marker = self.dir.with_extension("seal");
        let lease = lock(&self.dir)?;
        if let Some(expected) = &self.prior {
            if cleanup::vacant(&self.dir)? {
                return Err("expired".into());
            }
            if checked_seal(&self.dir)? != *expected {
                return Err(DIRTY.into());
            }
        } else {
            let creating = self.dir.with_extension("creating");
            if !cleanup::vacant(&self.dir)? {
                if checked_seal(&self.dir).is_ok() && verify_head(&view, &t.sha).is_ok() {
                    return Err("expired".into());
                }
                return Err(DIRTY.into());
            }
            let attempt = new_id()?;
            record(&creating, &attempt)?;
            fs::create_dir(&self.dir).map_err(|_| DIRTY)?;
            git(&self.dir, &["init", "--bare", "--template=", "repo"])?;
            let repo = self.dir.join("repo");
            let source = t.objects.to_str().ok_or(UNSAFE)?.replace('\\', "/");
            private_file(&repo.join("objects/info/alternates"), true)
                .and_then(|mut f| writeln!(f, "{source}"))
                .map_err(|_| UNSAFE)?;
            if git(&repo, &["cat-file", "-t", &t.sha]).as_deref().map(str::trim) != Ok("commit") {
                return Err(MISSING.into());
            }
            git(
                &repo,
                &["worktree", "add", "--no-checkout", "--detach", "../view", &t.sha],
            )?;
            let seal = inventory(&self.dir)?;
            record(&marker, &seal)?;
            if plain(&creating, false)?.len() != 32 || fs::read_to_string(&creating).map_err(|_| DIRTY)? != attempt {
                return Err(DIRTY.into());
            }
            fs::remove_file(creating).map_err(|_| DIRTY)?;
        }
        verify_head(&view, &t.sha)?;
        let mut files = BTreeMap::new();
        let mut omitted = 0;
        let tree = git_bytes(&view, &["ls-tree", "-rz", "HEAD"])?;
        if !tree.is_empty() && !tree.ends_with(&[0]) {
            return Err(UNSAFE.into());
        }
        for row in tree.split_inclusive(|b| *b == 0) {
            let tab = row.iter().position(|&b| b == b'\t').ok_or(UNSAFE)?;
            let meta = std::str::from_utf8(&row[..tab]).map_err(|_| UNSAFE)?;
            let Ok(path) = std::str::from_utf8(&row[tab + 1..row.len() - 1]) else {
                omitted += 1;
                continue;
            };
            let mut parts = meta.split_whitespace();
            if !matches!(parts.next(), Some("100644" | "100755"))
                || parts.next() != Some("blob")
                || path.is_empty()
                || path.chars().any(char::is_control)
            {
                omitted += 1;
                continue;
            }
            let oid = parts.next().filter(|s| hex(s, 40)).ok_or(UNSAFE)?;
            if parts.next().is_some() || files.insert(path.to_owned(), oid.to_owned()).is_some() {
                return Err(UNSAFE.into());
            }
        }
        if files.is_empty() {
            return Err(MISSING.into());
        }
        let seal = checked_seal(&self.dir)?;
        self.target.confirm(verify()?)?;
        Ok(Reader {
            dir: self.dir.clone(),
            target: t.clone(),
            files,
            omitted,
            seal,
            lease,
        })
    }
}

struct Reader {
    dir: PathBuf,
    target: Target,
    files: BTreeMap<String, String>,
    omitted: usize,
    seal: String,
    lease: fs::File,
}
impl Reader {
    fn view(&self) -> PathBuf {
        self.dir.join("view")
    }
    fn read(&self, path: &str) -> Result<(String, crate::files::Encoding)> {
        let oid = self.files.get(path).ok_or(FILE)?;
        if checked_seal(&self.dir)? != self.seal {
            return Err(DIRTY.into());
        }
        check_objects(&self.target.objects)?;
        let bytes = git_bytes(&self.view(), &["cat-file", "blob", oid]).map_err(|_| FILE)?;
        if bytes.iter().any(|&b| b < 9 || (14..32).contains(&b)) {
            return Err(FILE.into());
        }
        Ok(crate::files::decode(&bytes))
    }
    fn cleanup(&self) -> Result<Cleanup> {
        if checked_seal(&self.dir)? != self.seal {
            return Err(DIRTY.into());
        }
        Cleanup::inspect(self.dir.clone(), self.lease.try_clone().map_err(|_| DIRTY)?)
    }
}

mod cleanup;
use cleanup::{Cleanup, Slot, checked_seal, exists, inventory, lock, record};

// A persisted seal proves only local ownership. Only these ephemeral capabilities can open/read/remove.
enum Grant {
    Preview(Plan),
    Read(std::sync::Arc<Reader>),
    Remove(Cleanup),
}
#[derive(Clone, PartialEq)]
struct Page {
    label: String,
    epoch: u64,
}
#[derive(Default)]
struct Grants {
    active: HashMap<String, (Instant, Grant, Page)>,
    epochs: HashMap<String, u64>,
}
impl Grants {
    fn page(&self, label: &str) -> Page {
        Page {
            label: label.into(),
            epoch: self.epochs.get(label).copied().unwrap_or_default(),
        }
    }
    fn invalidate(&mut self, label: &str) {
        *self.epochs.entry(label.into()).or_default() += 1;
        self.active.retain(|_, (_, _, page)| page.label != label);
    }
    fn check(&self, page: &Page) -> Result<()> {
        if self.page(&page.label) != *page {
            return Err("expired".into());
        }
        Ok(())
    }
    fn expire(&mut self) {
        self.active.retain(|_, (when, g, _)| {
            when.elapsed() < Duration::from_secs(if matches!(g, Grant::Read(_)) { 1800 } else { 300 })
        });
    }
    fn issue(&mut self, page: &Page, g: Grant) -> Result<String> {
        self.check(page)?;
        self.expire();
        if self.active.len() >= 32 {
            return Err("investigation_busy".into());
        }
        let id = new_id()?;
        self.active.insert(id.clone(), (Instant::now(), g, page.clone()));
        Ok(id)
    }
    fn take(&mut self, page: &Page, id: &str) -> Result<Grant> {
        self.expire();
        if self.active.get(id).is_some_and(|(_, _, owner)| owner == page) {
            return self.active.remove(id).map(|(_, g, _)| g).ok_or("expired".into());
        }
        Err("expired".into())
    }
    fn finish_read(&mut self, page: &Page, id: &str, result: Result<Value>) -> Result<Value> {
        self.check(page)?;
        // Discard suppresses content, but the same page still needs to know
        // when its underlying diff needs to be hidden or revalidated.
        if !matches!(&result, Err(e) if matches!(e.as_str(),
            "denied" | "not_requested" | "changed" | review_diff::ACCOUNT_CHANGED |
            crate::automation_store::UNVERIFIED | review_diff::UNCONFIRMED | review_diff::METADATA_UNCONFIRMED))
        {
            self.reader(page, id)?;
        }
        if matches!(&result,Err(e) if !matches!(e.as_str(),FILE|"limited"|"investigation_temporary")) {
            let _ = self.take(page, id);
        }
        result
    }
    fn reader(&mut self, page: &Page, id: &str) -> Result<std::sync::Arc<Reader>> {
        self.expire();
        match self.active.get(id) {
            Some((_, Grant::Read(r), owner)) if page == owner => Ok(r.clone()),
            _ => Err("expired".into()),
        }
    }
}
pub(crate) fn invalidate_page(label: &str) {
    if let Ok(mut g) = grants() {
        g.invalidate(label);
    }
}
fn grants() -> Result<std::sync::MutexGuard<'static, Grants>> {
    static GRANTS: LazyLock<Mutex<Grants>> = LazyLock::new(Mutex::default);
    GRANTS.lock().map_err(|_| UNSAFE.into())
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| UNSAFE)?
        .join("review-worktrees");
    if !dir.try_exists().map_err(|_| UNSAFE)? {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(&dir).map_err(|_| UNSAFE)?;
    }
    plain(&dir, true)?;
    Ok(dir)
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| UNSAFE)?
}
#[tauri::command]
pub async fn prepare_investigation(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    id: String,
    revision: String,
) -> Result<Value> {
    let page = grants()?.page(window.label());
    blocking(move || {
        let (diff,project,paths) = review_diff::investigation_target(&app,&id,&revision,None)?;
        let plan = match Target::verify(&id,&revision,diff,project,&paths,None).and_then(|t| Plan::prepare(&root(&app)?,t)) {
            // Keep the local path out of the command error log. No capability is issued.
            Err(e) if e==MISSING && paths.len()==1 => return Ok(json!({"missingSource":paths[0]})),
            result => result?,
        };
        let recovered = plan.dir.file_name() != Some(std::ffi::OsStr::new(&plan.target.key()?));
        let mut preview = json!({
            "id":id, "revision":revision, "versionId":plan.target.version_id, "authorId":plan.target.author_id,
            "author":plan.target.author, "sha":plan.target.sha, "project":plan.target.project, "source":plan.target.repo,
            "path":plan.dir.join("view"), "resume":plan.prior.is_some(), "recovered":recovered
        });
        preview["previewId"] = json!(grants()?.issue(&page, Grant::Preview(plan))?);
        Ok(preview)
    }).await
}
#[tauri::command]
pub async fn start_investigation(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    preview_id: String,
) -> Result<Value> {
    let page = grants()?.page(window.label());
    let Grant::Preview(plan) = grants()?.take(&page, &preview_id)? else {
        return Err("expired".into());
    };
    blocking(move || {
        let reader = plan.start(|| {
            let fresh = plan.target.refresh(&app)?;
            grants()?.check(&page)?;
            Ok(fresh)
        })?;
        let omitted = reader.omitted;
        let files = reader.files.keys().cloned().collect::<Vec<_>>();
        let id = grants()?.issue(&page, Grant::Read(std::sync::Arc::new(reader)))?;
        Ok(json!({"investigationId":id,"files":files,"omitted":omitted}))
    })
    .await
}

fn read_checked(reader: &Reader, path: &str, verify: impl FnOnce() -> Result<Target>) -> Result<Value> {
    let text = reader.read(path);
    reader.target.confirm(verify()?)?;
    if checked_seal(&reader.dir)? != reader.seal {
        return Err(DIRTY.into());
    }
    let (text, encoding) = text?;
    Ok(json!({"text":text,"legacy":encoding==crate::files::Encoding::Windows1252}))
}
#[tauri::command]
pub async fn read_investigation(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    investigation_id: String,
    path: String,
) -> Result<Value> {
    let page = grants()?.page(window.label());
    let reader = grants()?.reader(&page, &investigation_id)?;
    blocking(move || {
        let result = read_checked(&reader, &path, || reader.target.refresh(&app));
        grants()?.finish_read(&page, &investigation_id, result)
    })
    .await
}
#[tauri::command]
pub fn discard_investigation(window: tauri::WebviewWindow, token: String) {
    if let Ok(mut g) = grants() {
        let page = g.page(window.label());
        let _ = g.take(&page, &token);
    }
}

// Offline recovery never returns an MR, account, file list or read capability.
fn local_path(dir: &Path, ready: bool) -> Result<Option<PathBuf>> {
    if ready {
        return Ok(Some(dir.join("view")));
    }
    for path in [
        dir.to_owned(),
        dir.with_extension("removing"),
        dir.with_extension("creating"),
        dir.with_extension("seal"),
    ] {
        if exists(&path)? {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

fn list_local(base: &Path) -> Result<Vec<Value>> {
    let mut ids = std::collections::BTreeSet::new();
    for item in fs::read_dir(base).map_err(|_| DIRTY)? {
        let path = item.map_err(|_| DIRTY)?.path();
        if path
            .extension()
            .is_some_and(|ext| !matches!(ext.to_str(), Some("creating" | "removing" | "seal")))
        {
            continue;
        }
        if let Some(id) = path.file_stem().and_then(|s| s.to_str()).filter(|s| hex(s, 64)) {
            ids.insert(id.to_owned());
        }
    }
    let mut result = vec![];
    for id in ids {
        let dir = base.join(&id);
        let state = match cleanup::slot(&dir) {
            Ok(Slot::Vacant) => continue,
            Ok(Slot::Ready(_)) => "ready",
            Ok(Slot::Removing) => "removing",
            Ok(Slot::Unverified) => "unverified",
            Err(e) if e == "investigation_in_use" => "in_use",
            Err(e) => return Err(e),
        };
        let created = dir
            .symlink_metadata()
            .ok()
            .and_then(|m| m.created().or_else(|_| m.modified()).ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64);
        let valid = state == "ready";
        let sha = if valid {
            fs::read_to_string(dir.join("repo/worktrees/view/HEAD"))
                .ok()
                .filter(|s| hex(s.trim(), 40))
                .map(|s| s.trim()[..8].to_owned())
        } else {
            None
        };
        let Some(path) = local_path(&dir, valid)? else { continue };
        result.push(json!({"investigationId":id,"path":path,"created":created,"sha":sha,"state":state}));
    }
    Ok(result)
}
#[tauri::command]
pub async fn local_investigations(app: tauri::AppHandle) -> Result<Vec<Value>> {
    blocking(move || {
        let base = app
            .path()
            .app_local_data_dir()
            .map_err(|_| UNSAFE)?
            .join("review-worktrees");
        if !exists(&base)? {
            return Ok(Vec::new());
        }
        plain(&base, true)?;
        list_local(&base)
    })
    .await
}
#[tauri::command]
pub async fn request_cleanup(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    investigation_id: String,
) -> Result<Value> {
    let page = grants()?.page(window.label());
    // Never wait for the disk lock while holding the global capability mutex.
    blocking(move || {
        let ticket = if hex(&investigation_id, 64) {
            grants()?.expire();
            let dir = root(&app)?.join(&investigation_id);
            let lease = lock(&dir)?;
            Cleanup::inspect(dir, lease)?
        } else {
            let reader = grants()?.reader(&page, &investigation_id)?;
            reader.cleanup()?
        };
        let path = local_path(&ticket.dir, !ticket.interrupted)?.ok_or(DIRTY)?;
        let environment_id = ticket
            .dir
            .file_name()
            .and_then(|v| v.to_str())
            .filter(|s| hex(s, 64))
            .ok_or(DIRTY)?
            .to_owned();
        let interrupted = ticket.interrupted;
        let mut g = grants()?;
        if !hex(&investigation_id, 64) {
            g.reader(&page, &investigation_id)?;
        }
        let token = g.issue(&page, Grant::Remove(ticket))?;
        Ok(json!({"path":path,"token":token,"interrupted":interrupted,"environmentId":environment_id}))
    })
    .await
}
#[tauri::command]
pub async fn confirm_cleanup(window: tauri::WebviewWindow, token: String) -> Result<()> {
    let page = grants()?.page(window.label());
    let Grant::Remove(ticket) = grants()?.take(&page, &token)? else {
        return Err("expired".into());
    };
    blocking(move || {
        grants()?.check(&page)?;
        ticket.remove()
    })
    .await
}

#[cfg(test)]
mod tests;
