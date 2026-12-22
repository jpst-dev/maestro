use super::*;

struct Fixture {
    base: PathBuf,
    repo: PathBuf,
    plan: Plan,
}
impl Fixture {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("maestro-review-{}", new_id().unwrap()));
        fs::create_dir(&base).unwrap();
        let repo = base.join("author");
        let run = |dir: &Path, args: &[&str]| {
            let out = crate::hidden_command("git")
                .current_dir(dir)
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{:?}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        run(&base, &["init", "--template=", "-b", "author", "author"]);
        fs::write(repo.join("example.txt"), "reviewed").unwrap();
        fs::write(repo.join(".gitignore"), "*.local").unwrap();
        run(&repo, &["add", "."]);
        run(
            &repo,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgSign=false",
                "-c",
                "core.hooksPath=absent",
                "commit",
                "-m",
                "fixture",
            ],
        );
        let sha = run(&repo, &["rev-parse", "HEAD"]);
        fs::write(repo.join("example.txt"), "author edits").unwrap();
        run(&repo, &["config", "core.hooksPath", "."]);
        fs::write(repo.join("post-checkout"), "#!/bin/sh\nexit 1\n").unwrap();
        run(&repo, &["remote", "add", "origin", "https://example.invalid/test"]);
        let target = Target {
            id: "mr-7".into(),
            revision: "v".into(),
            version_id: 3,
            sha,
            project: "test".into(),
            author_id: 11,
            author: "ana".into(),
            objects: objects(&repo).unwrap(),
            repo: repo.clone(),
        };
        let plan = Plan::prepare(&base, target).unwrap();
        Self { base, repo, plan }
    }
    fn open(&self) -> Reader {
        self.plan.start(|| Ok(self.plan.target.clone())).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.base).unwrap();
    }
}
#[test]
fn detached_at_verified_commit() {
    let f = Fixture::new();
    let reader = f.open();
    assert_eq!(reader.read("example.txt").unwrap().0, "reviewed");
    assert!(reader.read("../author/example.txt").is_err());
    assert!(reader.read(".git").is_err());
    assert_eq!(
        git(&reader.view(), &["rev-parse", "HEAD"]).unwrap().trim(),
        f.plan.target.sha
    );
    assert_eq!(
        git(&reader.view(), &["rev-parse", "--abbrev-ref", "HEAD"])
            .unwrap()
            .trim(),
        "HEAD"
    );
}
#[test]
fn isolated_author_worktree_no_recipe_or_push() {
    let f = Fixture::new();
    let before = git(&f.repo, &["worktree", "list"]).unwrap();
    let reader = f.open();
    assert_eq!(git(&reader.view(), &["remote"]).unwrap(), "");
    assert!(!reader.view().join("example.txt").exists());
    assert_eq!(git(&f.repo, &["worktree", "list"]).unwrap(), before);
    assert_eq!(fs::read_to_string(f.repo.join("example.txt")).unwrap(), "author edits");
}
#[test]
fn sha_changed_after_preview_and_account_revoked() {
    let f = Fixture::new();
    for field in 0..4 {
        let mut other = f.plan.target.clone();
        match field {
            0 => other.sha = "f".repeat(40),
            1 => other.id = "another".into(),
            2 => other.author_id += 1,
            _ => other.version_id += 1,
        }
        assert!(f.plan.start(|| Ok(other.clone())).is_err());
    }
    assert!(f.plan.start(|| Err("denied".into())).is_err());
    assert!(!f.plan.dir.exists());
}
#[test]
fn unsupported_permissions() {
    let f = Fixture::new();
    fs::write(f.plan.target.objects.join("info/alternates"), "foreign").unwrap();
    assert!(f.plan.start(|| Ok(f.plan.target.clone())).is_err());
    assert!(!f.plan.dir.exists());
}
#[test]
fn dirty_cleanup_cancelled() {
    let f = Fixture::new();
    let reader = f.open();
    let ticket = reader.cleanup().unwrap();
    let file = reader.view().join("keep.local");
    fs::write(&file, "must stay").unwrap();
    assert!(ticket.remove().is_err());
    assert!(matches!(reader.cleanup(),Err(reason) if reason=="investigation_extra"));
    assert!(reader.read("example.txt").is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), "must stay");
}
#[test]
fn restart_requires_fresh_checks_and_cleanup_only_owns_one_folder() {
    let f = Fixture::new();
    let reader = f.open();
    let plan = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_eq!(plan.dir, f.plan.dir);
    assert!(plan.start(|| Err("not_requested".into())).is_err());
    assert!(plan.start(|| Ok(plan.target.clone())).is_err());
    drop(reader);
    let resumed = plan.start(|| Ok(plan.target.clone())).unwrap();
    assert_eq!(resumed.read("example.txt").unwrap().0, "reviewed");
    let cancelled = resumed.cleanup().unwrap();
    drop(cancelled);
    assert!(resumed.view().exists());
    resumed.cleanup().unwrap().remove().unwrap();
    assert!(!resumed.view().exists());
    assert!(f.repo.join("example.txt").exists());
}
#[cfg(unix)]
#[test]
fn redirected_root_never_follows_moved_environment() {
    let f = Fixture::new();
    let reader = f.open();
    let ticket = reader.cleanup().unwrap();
    let saved = f.base.join("moved");
    fs::rename(&f.plan.dir, &saved).unwrap();
    std::os::unix::fs::symlink(&saved, &f.plan.dir).unwrap();
    assert!(ticket.remove().is_err());
    assert!(saved.join("view/.git").is_file());
}
#[test]
fn folder_swapped_after_preview() {
    let f = Fixture::new();
    let reader = f.open();
    let ticket = reader.cleanup().unwrap();
    fs::rename(reader.view(), f.base.join("saved")).unwrap();
    fs::create_dir(reader.view()).unwrap();
    fs::write(reader.view().join("foreign"), "keep").unwrap();
    assert!(ticket.remove().is_err());
    assert!(reader.view().join("foreign").exists());
}
#[test]
fn one_use_expiry_and_cancel() {
    let mut grants = Grants::default();
    let page = grants.page("main");
    let id = grants
        .issue(&page, Grant::Preview(Fixture::new().plan.clone()))
        .unwrap();
    assert!(grants.take(&page, &id).is_ok());
    assert!(grants.take(&page, &id).is_err());
    let id = grants
        .issue(&page, Grant::Preview(Fixture::new().plan.clone()))
        .unwrap();
    grants.active.get_mut(&id).unwrap().0 -= Duration::from_secs(301);
    assert!(grants.take(&page, &id).is_err());
}
#[test]
fn missing_commit_creates_no_environment() {
    let f = Fixture::new();
    let mut t = f.plan.target.clone();
    t.sha = "a".repeat(40);
    assert!(Plan::prepare(&f.base, t).is_err());
    assert!(!f.plan.dir.exists());
}
#[test]
fn modified_metadata_blocks_cleanup_and_resume() {
    let f = Fixture::new();
    let reader = f.open();
    let ticket = reader.cleanup().unwrap();
    let stale = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    let file = f.plan.dir.join("repo/config");
    fs::write(&file, "[remote \"unsafe\"]\nurl = file:///foreign\n").unwrap();
    drop(reader);
    assert!(ticket.remove().is_err());
    assert!(stale.start(|| Ok(stale.target.clone())).is_err());
    let fresh = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_ne!(fresh.dir, f.plan.dir);
    assert!(!fresh.dir.exists());
    assert!(fresh.prior.is_none());
    assert!(fresh.start(|| Err("denied".into())).is_err());
    fresh
        .start(|| Ok(fresh.target.clone()))
        .unwrap()
        .cleanup()
        .unwrap()
        .remove()
        .unwrap();
    assert!(fs::read_to_string(file).unwrap().contains("foreign"));
}
#[test]
fn revoked_during_creation_releases_no_reader() {
    let f = Fixture::new();
    let count = std::cell::Cell::new(0);
    let result = f.plan.start(|| {
        count.set(count.get() + 1);
        if count.get() == 1 {
            Ok(f.plan.target.clone())
        } else {
            Err("denied".into())
        }
    });
    assert!(matches!(result,Err(e) if e=="denied"));
    assert!(checked_seal(&f.plan.dir).is_ok());
}
#[test]
fn never_reuse_occupied_destination() {
    let f = Fixture::new();
    fs::create_dir(&f.plan.dir).unwrap();
    assert!(f.plan.start(|| Ok(f.plan.target.clone())).is_err());
}

fn object(repo: &Path, args: &[&str], input: &[u8]) -> String {
    let mut child = crate::hidden_command("git")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgSign=false",
        ])
        .args(args)
        .current_dir(repo)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap().trim().into()
}

fn mixed_tree(f: &Fixture, bad_name: bool) -> Plan {
    let blob = |bytes: &[u8]| object(&f.repo, &["hash-object", "-w", "--stdin"], bytes);
    let small = blob(&vec![65; 524288]);
    let big = blob(&vec![65; 524289]);
    let latin = blob(b"Aprova\xe7\xe3o");
    let binary = blob(b"\0\xff");
    let mut tree=format!("100644 blob {small}\tsmall\x00100644 blob {big}\tbig\x00100644 blob {latin}\tLatin.cs\x00100644 blob {binary}\tbin\x00120000 blob {latin}\tlink\x00160000 commit {}\tmodule\0",f.plan.target.sha).into_bytes();
    if bad_name {
        tree.extend(format!("100644 blob {latin}\tbad").as_bytes());
        tree.extend(b"\xff\0");
    }
    let tree = object(&f.repo, &["mktree", "-z"], &tree);
    let mut t = f.plan.target.clone();
    t.sha = object(&f.repo, &["commit-tree", &tree, "-m", "sample"], b"");
    Plan::prepare(&f.base, t).unwrap()
}
#[test]
fn invalid_name_does_not_hide_the_tree() {
    let f = Fixture::new();
    let p = mixed_tree(&f, true);
    let reader = p.start(|| Ok(p.target.clone())).unwrap();
    assert_eq!(reader.files.len(), 4);
    assert_eq!(reader.omitted, 3);
}
#[test]
fn legacy_encoding_and_binary_limits() {
    let f = Fixture::new();
    let p = mixed_tree(&f, false);
    let r = p.start(|| Ok(p.target.clone())).unwrap();
    assert_eq!(r.read("small").unwrap().0.len(), 524288);
    for name in ["link", "module", "big", "bin"] {
        assert!(r.read(name).is_err(), "{name}");
    }
    assert_eq!(r.read("Latin.cs").unwrap().0, "Aprovação");
}
#[test]
fn creation_interruption_allows_new_authorized_destination() {
    let f = Fixture::new();
    let sha = &f.plan.target.sha;
    let loose = f.plan.target.objects.join(&sha[..2]).join(&sha[2..]);
    let saved = f.base.join("held");
    fs::rename(&loose, &saved).unwrap();
    assert!(f.plan.start(|| Ok(f.plan.target.clone())).is_err());
    fs::rename(&saved, &loose).unwrap();
    let foreign = f.plan.dir.join("keep");
    fs::write(&foreign, "untouched").unwrap();
    let p = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_ne!(f.plan.dir, p.dir);
    assert!(p.start(|| Err("denied".into())).is_err());
    let next = p.start(|| Ok(p.target.clone())).unwrap();
    assert_eq!(next.read("example.txt").unwrap().0, "reviewed");
    assert_eq!(fs::read_to_string(foreign).unwrap(), "untouched");
}
#[test]
fn orphan_seal_never_reused_or_overwritten() {
    let f = Fixture::new();
    let marker = f.plan.dir.with_extension("seal");
    fs::write(&marker, "a".repeat(64)).unwrap();
    let p = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_ne!(p.dir, f.plan.dir);
    assert!(p.start(|| Ok(p.target.clone())).is_ok());
    assert_eq!(fs::read_to_string(marker).unwrap(), "a".repeat(64));
}
#[test]
fn cleanup_rejects_identical_replacement_directory() {
    let f = Fixture::new();
    let r = f.open();
    let c = r.cleanup().unwrap();
    let saved = f.base.join("saved");
    fs::rename(r.view(), &saved).unwrap();
    fs::create_dir(r.view()).unwrap();
    fs::copy(saved.join(".git"), r.view().join(".git")).unwrap();
    assert!(c.remove().is_err());
    assert!(r.view().join(".git").is_file());
}
#[test]
fn short_lock_contention_recovers() {
    let f = Fixture::new();
    let lease = lock(&f.plan.dir).unwrap();
    let owner = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(90));
        drop(lease)
    });
    let second = lock(&f.plan.dir);
    owner.join().unwrap();
    assert!(second.is_ok());
}

#[cfg(windows)]
#[test]
fn open_directory_interrupts_cleanup_without_losing_proof() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new();
    let r = f.open();
    let c = r.cleanup().unwrap();
    let handle = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .custom_flags(0x02000000)
        .open(r.view())
        .unwrap();
    assert_eq!(c.remove().unwrap_err(), "investigation_in_use");
    drop(r);
    drop(handle);
    assert!(f.plan.dir.join("repo/config").exists());
    assert!(f.plan.dir.with_extension("removing").exists());
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "removing");
    let ticket = Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap()).unwrap();
    assert!(ticket.interrupted);
    ticket.remove().unwrap();
    assert!(list_local(&f.base).unwrap().is_empty());
    assert_eq!(fs::read_to_string(f.repo.join("example.txt")).unwrap(), "author edits");
}
#[test]
fn partial_clone_never_contacts_remote_or_runs_hooks() {
    let f = Fixture::new();
    let blob = git(&f.repo, &["rev-parse", "HEAD:example.txt"]).unwrap();
    let blob = blob.trim();
    let hooks = f.repo.join("post-checkout");
    fs::write(&hooks, "#!/bin/sh\ntouch hook-ran\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hooks, fs::Permissions::from_mode(0o755)).unwrap();
    }
    git(&f.repo, &["config", "remote.origin.promisor", "true"]).unwrap();
    git(
        &f.repo,
        &["config", "remote.origin.url", "file:///nonexistent-maestro-test"],
    )
    .unwrap();
    fs::remove_file(f.plan.target.objects.join(&blob[..2]).join(&blob[2..])).unwrap();
    let config = fs::read(f.repo.join(".git/config")).unwrap();
    let r = f.open();
    assert!(r.read("example.txt").is_err());
    assert_eq!(fs::read(f.repo.join(".git/config")).unwrap(), config);
    assert!(!f.repo.join("hook-ran").exists());
    assert!(!r.view().join("hook-ran").exists());
}

#[test]
fn every_cleanup_boundary_needs_a_new_ticket() {
    let f = Fixture::new();
    let r = f.open();
    let mut c = r.cleanup().unwrap();
    drop(r);
    let mut steps = 0;
    while !c.advance().unwrap() {
        drop(c);
        steps += 1;
        assert!(Plan::prepare(&f.base, f.plan.target.clone()).is_err());
        c = Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap()).unwrap();
        assert!(c.interrupted);
    }
    assert_eq!(steps, 20);
    assert!(!f.plan.dir.exists());
    assert!(Plan::prepare(&f.base, f.plan.target.clone()).is_ok());
}
#[test]
fn partial_cleanup_rejects_changes_and_corrupt_journal() {
    let f = Fixture::new();
    let r = f.open();
    let mut c = r.cleanup().unwrap();
    drop(r);
    assert!(!c.advance().unwrap());
    drop(c);
    let inspect = || Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap());
    let extra = f.plan.dir.join("view/keep");
    fs::write(&extra, "keep").unwrap();
    assert!(inspect().is_err());
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "unverified");
    assert_ne!(Plan::prepare(&f.base, f.plan.target.clone()).unwrap().dir, f.plan.dir);
    assert!(extra.exists());
    fs::remove_file(extra).unwrap();
    let config = f.plan.dir.join("repo/config");
    let before = fs::read(&config).unwrap();
    fs::write(&config, "edited").unwrap();
    assert!(inspect().is_err());
    fs::write(&config, before).unwrap();
    for (suffix, index) in [("removing", 3), ("seal", 0)] {
        let path = f.plan.dir.with_extension(suffix);
        let raw = fs::read(&path).unwrap();
        let mut changed = raw.clone();
        changed[index] = if changed[index] == b'a' { b'b' } else { b'a' };
        fs::write(&path, changed).unwrap();
        assert!(inspect().is_err(), "{suffix}");
        fs::write(path, raw).unwrap();
    }
    let creating = f.plan.dir.with_extension("creating");
    fs::write(&creating, "c".repeat(32)).unwrap();
    assert!(inspect().is_err());
    fs::remove_file(creating).unwrap();
    let ticket = inspect().unwrap();
    fs::write(f.plan.dir.with_extension("removing"), "unknown").unwrap();
    assert!(ticket.remove().is_err());
    assert!(inspect().is_err());
    assert!(config.exists());
}

#[test]
fn hardened_process_disables_external_effects() {
    let cmd = git_command(Path::new("."), &["--version"]);
    let env = cmd.get_envs().collect::<HashMap<_, _>>();
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    for (key, value) in [
        ("GIT_CONFIG_GLOBAL", null),
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_ATTR_NOSYSTEM", "1"),
        ("GIT_ALLOW_PROTOCOL", ""),
        ("GIT_NO_LAZY_FETCH", "1"),
        ("GIT_NO_REPLACE_OBJECTS", "1"),
        ("GIT_OPTIONAL_LOCKS", "0"),
        ("GIT_TERMINAL_PROMPT", "0"),
    ] {
        assert_eq!(env[std::ffi::OsStr::new(key)], Some(std::ffi::OsStr::new(value)));
    }
    for arg in [
        "--no-lazy-fetch",
        "protocol.allow=never",
        "core.fsmonitor=false",
        &format!("core.hooksPath={null}"),
    ] {
        assert!(cmd.get_args().any(|a| a == arg), "{arg}");
    }
}
#[test]
fn remote_even_in_a_matching_inventory_prevents_reading() {
    let f = Fixture::new();
    drop(f.open());
    let dir = &f.plan.dir;
    git(
        &dir.join("view"),
        &["remote", "add", "unexpected", "https://example.invalid"],
    )
    .unwrap();
    fs::write(dir.with_extension("seal"), inventory(dir).unwrap()).unwrap();
    let p = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert!(p.start(|| Ok(p.target.clone())).is_err());
}

#[test]
fn same_remote_second_copy_contains_commit_and_stays_pinned() {
    let f = Fixture::new();
    let another = f.base.join("another");
    git(&f.base, &["init", "--template=", "another"]).unwrap();
    git(&another, &["remote", "add", "origin", "https://example.invalid/test"]).unwrap();
    let paths = vec![another.clone(), f.repo.clone()];
    let sha = &f.plan.target.sha;
    assert_eq!(select_repo(&paths, sha, None).unwrap(), f.repo);
    assert!(select_repo(&paths, sha, Some(&another)).is_err());
    assert_eq!(
        select_repo(&[another], sha, Some(&f.repo)).unwrap_err(),
        "investigation_source"
    );
}
#[test]
fn reload_revokes_only_its_page_and_rejects_late_responses() {
    let f = Fixture::new();
    let mut g = Grants::default();
    let a = g.page("main");
    let b = g.page("other");
    let id = g.issue(&a, Grant::Read(std::sync::Arc::new(f.open()))).unwrap();
    let other = g.issue(&b, Grant::Preview(f.plan.clone())).unwrap();
    assert!(g.reader(&b, &id).is_err());
    assert!(g.take(&a, &other).is_err());
    g.invalidate("main");
    let fresh = g.page("main");
    assert!(g.reader(&fresh, &id).is_err());
    assert!(g.issue(&a, Grant::Preview(f.plan.clone())).is_err());
    assert!(g.take(&b, &other).is_ok());
    assert!(lock(&f.plan.dir).is_ok());
    assert!(f.plan.dir.join("view").exists());
}
#[test]
fn git_diagnostics_distinguish_unsupported_owner_and_unknown() {
    assert_eq!(
        git_failure(b"unknown option: --no-lazy-fetch\nusage: git"),
        "investigation_git"
    );
    assert_eq!(
        git_failure(b"fatal: detected dubious ownership in repository at 'x'"),
        "investigation_owner"
    );
    assert_eq!(git_failure(b"other failure"), UNSAFE);
}

#[test]
fn late_access_or_source_change_never_returns_text() {
    let f = Fixture::new();
    let reader = f.open();
    let read = |target| read_checked(&reader, "example.txt", || target);
    for code in [
        "denied",
        "investigation_metadata_unconfirmed",
        "credential_unconfirmed",
        "account_changed",
    ] {
        assert_eq!(read(Err(code.into())).unwrap_err(), code);
        assert!(matches!(f.plan.start(||Err(code.into())),Err(e) if e==code));
    }
    let mut changed = reader.target.clone();
    changed.repo = f.base.clone();
    assert_eq!(read(Ok(changed)).unwrap_err(), "investigation_source");
    let mut moved = reader.target.clone();
    moved.objects = f.base.clone();
    assert_eq!(read(Ok(moved.clone())).unwrap_err(), "investigation_source");
    assert!(matches!(f.plan.start(|| Ok(moved.clone())),Err(e) if e=="investigation_source"));
    moved.version_id += 1;
    assert_eq!(read(Ok(moved)).unwrap_err(), "changed");
    assert_eq!(read(Ok(reader.target.clone())).unwrap()["text"], "reviewed");
    let late = read_checked(&reader, "example.txt", || {
        fs::write(reader.view().join("keep.local"), "keep").unwrap();
        Ok(reader.target.clone())
    });
    assert_eq!(late.unwrap_err(), "investigation_extra");
}
#[test]
fn local_listing_omits_locks_and_does_not_disclose_unverified_sha() {
    let f = Fixture::new();
    let r = f.open();
    let rows = list_local(&f.base).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["sha"], &f.plan.target.sha[..8]);
    assert!(rows[0].get("author").is_none());
    fs::write(r.view().join("keep"), "x").unwrap();
    let rows = list_local(&f.base).unwrap();
    assert_eq!(rows[0]["state"], "unverified");
    assert!(rows[0]["sha"].is_null());
}

#[test]
fn inherited_git_configuration_is_not_visible() {
    const FLAG: &str = "MAESTRO_ENV_TEST_CHILD";
    if std::env::var_os(FLAG).is_some() {
        let dir = std::env::temp_dir();
        let args = ["config", "--get", "maestro.sentinel"];
        let control = crate::hidden_command("git")
            .args(args)
            .current_dir(&dir)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8(control.stdout).unwrap().trim(), "inherited");
        assert!(git(&dir, &args).is_err());
        return;
    }
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("inherited_git_configuration_is_not_visible")
        .arg("--test-threads=1")
        .env(FLAG, "1")
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "maestro.sentinel")
        .env("GIT_CONFIG_VALUE_0", "inherited")
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stdout));
}
#[test]
fn preview_of_an_orphan_is_read_only() {
    let f = Fixture::new();
    fs::create_dir(&f.plan.dir).unwrap();
    let next = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_ne!(next.dir, f.plan.dir);
    assert!(!f.plan.dir.with_extension("lock").exists());
}
#[test]
fn torn_journal_does_not_authorize_deletion_or_block_a_fresh_attempt() {
    let f = Fixture::new();
    let r = f.open();
    drop(r);
    fs::write(f.plan.dir.with_extension("removing"), "v1 incomplete").unwrap();
    let next = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert_ne!(next.dir, f.plan.dir);
    assert!(Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap()).is_err());
    assert!(f.plan.dir.join("view/.git").exists());
}

#[test]
fn seal_alone_cannot_complete_an_interrupted_creation() {
    let f = Fixture::new();
    drop(f.open());
    let marker = f.plan.dir.with_extension("creating");
    fs::write(&marker, "c".repeat(32)).unwrap();
    let row = &list_local(&f.base).unwrap()[0];
    assert_eq!(row["state"], "unverified");
    assert!(row["sha"].is_null());
    assert!(Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap()).is_err());
    assert_ne!(Plan::prepare(&f.base, f.plan.target.clone()).unwrap().dir, f.plan.dir);
    assert!(marker.exists());
}

#[test]
fn concurrent_preview_expires_only_for_an_intact_environment() {
    let f = Fixture::new();
    let other = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    drop(f.open());
    let start = || other.start(|| Ok(other.target.clone()));
    assert!(matches!(start(),Err(e) if e=="expired"));
    assert!(Plan::prepare(&f.base, other.target.clone()).unwrap().prior.is_some());
    fs::write(other.dir.join("view/keep"), "preserve").unwrap();
    assert!(matches!(start(),Err(e) if e!="expired"));
}
#[test]
fn creating_marker_points_at_existing_residue_and_respects_lease() {
    let f = Fixture::new();
    let lease = lock(&f.plan.dir).unwrap();
    let marker = f.plan.dir.with_extension("creating");
    fs::write(&marker, "c".repeat(32)).unwrap();
    let prepare = || Plan::prepare(&f.base, f.plan.target.clone());
    assert!(matches!(prepare(),Err(e) if e=="investigation_busy"));
    drop(lease);
    assert_ne!(prepare().unwrap().dir, f.plan.dir);
    let rows = list_local(&f.base).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["state"], "unverified");
    assert_eq!(rows[0]["path"], json!(marker));
}
#[test]
fn reader_expires_after_thirty_minutes_without_renewal() {
    let f = Fixture::new();
    let mut g = Grants::default();
    let page = g.page("main");
    let id = g.issue(&page, Grant::Read(std::sync::Arc::new(f.open()))).unwrap();
    g.active.get_mut(&id).unwrap().0 -= Duration::from_secs(1799);
    assert!(g.reader(&page, &id).is_ok());
    g.active.get_mut(&id).unwrap().0 -= Duration::from_secs(1);
    assert!(g.reader(&page, &id).is_err());
    assert!(lock(&f.plan.dir).is_ok());
}
#[test]
fn synthetic_hook_runs_only_in_the_unprotected_control() {
    let f = Fixture::new();
    let hook = f.repo.join("post-checkout");
    let signal = f.repo.join("hook-ran");
    fs::write(&hook, "#!/bin/sh\nprintf synthetic > hook-ran\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    git(
        &f.repo,
        &["config", "core.hooksPath", &f.repo.to_string_lossy().replace('\\', "/")],
    )
    .unwrap();
    let args = ["hook", "run", "post-checkout"];
    assert!(
        crate::hidden_command("git")
            .current_dir(&f.repo)
            .args(args)
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(fs::read_to_string(&signal).unwrap(), "synthetic");
    fs::remove_file(&signal).unwrap();
    let config = fs::read(f.repo.join(".git/config")).unwrap();
    assert!(git(&f.repo, &args).is_err());
    let plan = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    let r = plan.start(|| Ok(plan.target.clone())).unwrap();
    assert_eq!(r.read("example.txt").unwrap().0, "reviewed");
    r.cleanup().unwrap().remove().unwrap();
    assert!(!signal.exists());
    assert_eq!(fs::read(f.repo.join(".git/config")).unwrap(), config);
}

#[test]
fn head_validation_rejects_another_commit_and_a_branch_at_the_right_commit() {
    let f = Fixture::new();
    let r = f.open();
    let view = r.view();
    let sha = &f.plan.target.sha;
    let other = object(&f.repo, &["commit-tree", "HEAD^{tree}", "-m", "different"], b"");
    assert_ne!(sha, &other);
    assert!(verify_head(&view, sha).is_ok());
    assert!(verify_head(&view, &other).is_err());
    git(&view, &["update-ref", "refs/heads/local", sha]).unwrap();
    git(&view, &["symbolic-ref", "HEAD", "refs/heads/local"]).unwrap();
    assert_eq!(git(&view, &["rev-parse", "HEAD"]).unwrap().trim(), sha);
    assert!(verify_head(&view, sha).is_err());
}

#[test]
fn completed_process_cannot_bypass_output_limit() {
    let mut child = git_command(&std::env::temp_dir(), &["--version"]).spawn().unwrap();
    assert!(child.wait().unwrap().success());
    assert!(output(child, 1).is_err());
}

#[test]
fn discarded_reader_forwards_only_access_loss_to_the_same_page() {
    let f = Fixture::new();
    let mut g = Grants::default();
    let page = g.page("main");
    let id = g.issue(&page, Grant::Read(std::sync::Arc::new(f.open()))).unwrap();
    drop(g.take(&page, &id).unwrap());
    assert_eq!(g.finish_read(&page, &id, Ok(json!("private"))).unwrap_err(), "expired");
    for code in [
        "denied",
        "not_requested",
        "changed",
        "investigation_unconfirmed",
        "investigation_metadata_unconfirmed",
        "credential_unconfirmed",
        "account_changed",
    ] {
        assert_eq!(g.finish_read(&page, &id, Err(code.into())).unwrap_err(), code);
    }
    g.invalidate("main");
    assert_eq!(g.finish_read(&page, &id, Err("denied".into())).unwrap_err(), "expired");
}

#[test]
fn identity_change_precedes_a_missing_commit() {
    let f = Fixture::new();
    let mut t = f.plan.target.clone();
    t.revision = json!({"headSha":t.sha}).to_string();
    let empty = f.base.join("empty");
    git(&f.base, &["init", "--bare", "--template=", "empty"]).unwrap();
    fs::write(
        f.repo.join(".git/commondir"),
        empty.to_str().unwrap().replace('\\', "/"),
    )
    .unwrap();
    let check = |author_id, author: &str, version_id| {
        let diff = review_diff::Diff {
            title: String::new(),
            author: Some((author_id, author.into())),
            version_id,
            files: vec![],
            omitted: vec![],
        };
        Target::verify(
            &t.id,
            &t.revision,
            diff,
            t.project.clone(),
            std::slice::from_ref(&t.repo),
            Some(&t),
        )
        .and_then(|fresh| t.confirm(fresh))
        .unwrap_err()
    };
    assert_eq!(check(t.author_id, &t.author, t.version_id), MISSING);
    assert_eq!(check(t.author_id + 1, &t.author, t.version_id), "changed");
    assert_eq!(check(t.author_id, "other", t.version_id), "changed");
    assert_eq!(check(t.author_id, &t.author, t.version_id + 1), "changed");
}

#[test]
fn stale_resume_expires_only_when_the_entire_destination_was_removed() {
    let f = Fixture::new();
    let r = f.open();
    let resume = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    let start = || resume.start(|| Ok(resume.target.clone())).err().unwrap();
    r.cleanup().unwrap().remove().unwrap();
    drop(r);
    assert_eq!(start(), "expired");
    assert!(!resume.dir.exists());
    for ext in ["creating", "seal", "removing"] {
        let path = resume.dir.with_extension(ext);
        fs::write(&path, "unknown").unwrap();
        assert_eq!(start(), DIRTY);
        fs::remove_file(path).unwrap();
    }
    let fresh = Plan::prepare(&f.base, f.plan.target.clone()).unwrap();
    assert!(fresh.prior.is_none());
    let current = fresh.start(|| Ok(fresh.target.clone())).unwrap();
    let mut stale = resume;
    stale.prior = Some("0".repeat(64));
    drop(current);
    assert!(matches!(stale.start(||Ok(stale.target.clone())),Err(e) if e==DIRTY));
}

#[cfg(windows)]
#[test]
fn read_lock_never_implies_damage_or_allows_an_alternate_slot() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new();
    let r = f.open();
    let ticket = r.cleanup().unwrap();
    drop(r);
    let config = f.plan.dir.join("repo/config");
    let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&config).unwrap();
    assert_eq!(ticket.remove().unwrap_err(), "investigation_in_use");
    assert!(f.plan.dir.join("view/.git").is_file());
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "in_use");
    assert!(matches!(Plan::prepare(&f.base,f.plan.target.clone()),Err(e) if e=="investigation_in_use"));
    drop(hold);
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "ready");
    let mut c = Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap()).unwrap();
    assert!(!c.advance().unwrap());
    drop(c);
    let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&config).unwrap();
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "in_use");
    assert!(matches!(Plan::prepare(&f.base,f.plan.target.clone()),Err(e) if e=="investigation_in_use"));
    drop(hold);
    assert_eq!(list_local(&f.base).unwrap()[0]["state"], "removing");
    Cleanup::inspect(f.plan.dir.clone(), lock(&f.plan.dir).unwrap())
        .unwrap()
        .remove()
        .unwrap();
}

#[cfg(windows)]
#[test]
fn interrupted_cleanup_keeps_the_same_id_and_only_reports_an_existing_path() {
    use std::os::windows::fs::OpenOptionsExt;
    for last in [false, true] {
        let f = Fixture::new();
        let r = f.open();
        let original = list_local(&f.base).unwrap().pop().unwrap();
        let dir = &f.plan.dir;
        let mut c = r.cleanup().unwrap();
        drop(r);
        assert!(!c.advance().unwrap());
        let held = if last {
            dir.with_extension("removing")
        } else {
            dir.join("repo/refs/heads")
        };
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .custom_flags(0x02000000)
            .open(held)
            .unwrap();
        assert_eq!(c.remove().unwrap_err(), "investigation_in_use");
        let row = list_local(&f.base).unwrap().pop().unwrap();
        assert_eq!(original["investigationId"], row["investigationId"]);
        assert!(!dir.join("view").exists());
        assert_eq!(
            row["path"],
            if last {
                json!(dir.with_extension("removing"))
            } else {
                json!(dir)
            }
        );
        drop(handle);
        Cleanup::inspect(dir.clone(), lock(dir).unwrap())
            .unwrap()
            .remove()
            .unwrap();
    }
}

#[test]
fn destination_must_still_be_unverified_after_waiting_for_its_lock() {
    let f = Fixture::new();
    let dir = &f.plan.dir;
    let marker = dir.with_extension("creating");
    fs::write(&marker, "unfinished").unwrap();
    assert!(matches!(cleanup::slot(dir), Ok(Slot::Unverified)));
    fs::remove_file(marker).unwrap();
    assert_eq!(cleanup::confirm_alternate(dir).unwrap_err(), "investigation_busy");
    drop(f.open());
    assert_eq!(cleanup::confirm_alternate(dir).unwrap_err(), "investigation_busy");
}
