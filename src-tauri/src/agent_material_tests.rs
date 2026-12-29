//! Fictional repositories in the temporary folder.
use super::*;
use std::{cell::Cell, fs, process::Stdio};

pub(crate) struct Project {
    pub root: PathBuf,
    pub base: PathBuf,
}
impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.root.parent().unwrap());
    }
}
impl Project {
    pub fn new(name: &str) -> Self {
        let root = crate::git::tests::temp_repo(&format!("material-{name}"));
        let base = root.parent().unwrap().join("copies");
        Self { root, base }
    }
    pub fn git(&self, args: &[&str]) -> Vec<u8> {
        let out = crate::hidden_command("git")
            .args(args)
            .current_dir(&self.root)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        out.stdout
    }
    pub fn write(&self, path: &str, bytes: impl AsRef<[u8]>) {
        let path = self.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    pub fn survey(&self) -> Result<Survey, Cause> {
        Survey::new(&self.root, LIMITS, &|| true)
    }
    pub fn copy(&self) -> Material {
        self.survey().unwrap().copy(&self.base, "run-1", &|| true).unwrap()
    }
    fn left(&self) -> usize {
        fs::read_dir(&self.base).map_or(0, Iterator::count)
    }
}
fn files(material: &Material) -> Vec<&str> {
    material.files().collect()
}
fn gap(material: &Material, gap: Gap) -> Vec<&str> {
    material
        .gaps
        .get(&gap)
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect()
}
#[cfg(windows)]
pub(crate) fn junction(link: &Path, to: &Path) {
    let made = crate::hidden_command("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(link)
        .arg(to)
        .stdout(Stdio::null())
        .status();
    assert!(made.unwrap().success());
}

#[test]
fn copies_what_is_on_disk_tracked_or_new_but_not_ignored() {
    let p = Project::new("disk");
    p.write("src/desconto ação.js", "antes\n");
    p.write("gone.js", "x\n");
    p.write(".gitignore", "build/\n");
    p.git(&["add", "."]);
    p.write("src/desconto ação.js", "edição sem commit\r\n");
    p.write("new.js", "novo\n");
    p.write("build/out.js", "gerado\n");
    p.write("notes.mine", "ignorado para a pessoa\n");
    fs::remove_file(p.root.join("gone.js")).unwrap();
    // The global ignore file of the person is this same setting.
    let global = p.root.parent().unwrap().join("global-ignore");
    fs::write(&global, "*.mine\n").unwrap();
    p.git(&["config", "core.excludesFile", global.to_str().unwrap()]);
    let m = p.copy();
    assert_eq!(files(&m), [".gitignore", "new.js", "src/desconto ação.js"]);
    assert_eq!(
        fs::read(m.dir().join("src/desconto ação.js")).unwrap(),
        "edição sem commit\r\n".as_bytes()
    );
    assert_eq!(m.read("new.js").unwrap(), "novo\n".as_bytes());
    assert_eq!(m.read("build/out.js"), None);
    assert!(m.gaps.is_empty(), "{:?}", m.gaps);
}

#[test]
fn names_of_secrets_stay_out_even_when_tracked() {
    let p = Project::new("secrets");
    let secrets = [
        ".env",
        ".env.local",
        "api/PROD.ENV",
        "cert.pem",
        "a.key",
        "b.pfx",
        "id_rsa",
        "id_rsa.pub",
        "id_ed25519",
        ".npmrc",
        ".env.d/token.txt",
    ];
    for name in secrets
        .iter()
        .chain(&["keyboard.js", "environment.ts", "monkey.keys.md"])
    {
        p.write(name, "MARCA\n");
    }
    p.git(&["add", "-f", "."]);
    let m = p.copy();
    assert_eq!(files(&m), ["environment.ts", "keyboard.js", "monkey.keys.md"]);
    let mut all = secrets.to_vec();
    all.sort_unstable();
    assert_eq!(gap(&m, Gap::Secret), all);
}

#[test]
fn submodules_links_binaries_and_big_files_stay_out_with_a_notice() {
    let p = Project::new("kinds");
    p.write("ok.js", "ok\n");
    p.write("logo.png", b"\x89PNG\0\x01");
    p.write("big.txt", vec![b'a'; LIMITS.each as usize + 1]);
    p.write("limit.txt", vec![b'a'; LIMITS.each as usize]);
    p.git(&["add", "."]);
    let head = String::from_utf8(p.git(&["rev-parse", "HEAD"])).unwrap();
    let blob = String::from_utf8(p.git(&["hash-object", "-w", "ok.js"])).unwrap();
    p.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{},vendor/lib", head.trim()),
    ]);
    p.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("120000,{},shortcut", blob.trim()),
    ]);
    p.write("vendor/lib/inner.js", "de outro repositório\n");
    // Without symbolic links, Git leaves the target of the link as an ordinary file.
    p.write("shortcut", "../outside");
    let nested = p.root.join("nested");
    fs::create_dir_all(&nested).unwrap();
    assert!(
        crate::hidden_command("git")
            .args(["init", "-q"])
            .current_dir(&nested)
            .status()
            .unwrap()
            .success()
    );
    p.write("nested/file.js", "x\n");
    let m = p.copy();
    assert_eq!(files(&m), ["limit.txt", "ok.js"]);
    assert_eq!(gap(&m, Gap::Submodule), ["nested", "vendor/lib"]);
    assert_eq!(gap(&m, Gap::Link), ["shortcut"]);
    assert_eq!(gap(&m, Gap::Binary), ["logo.png"]);
    assert_eq!(gap(&m, Gap::Size), ["big.txt"]);
}

#[cfg(windows)]
#[test]
fn a_junction_is_never_followed() {
    let p = Project::new("junction");
    let outside = p.root.parent().unwrap().join("outside");
    fs::create_dir_all(outside.join("deep")).unwrap();
    fs::write(outside.join("deep/private.txt"), "MARCA-FORA\n").unwrap();
    p.write("ok.js", "ok\n");
    junction(&p.root.join("linked"), &outside);
    p.write("tracked/deep/private.txt", "dentro\n");
    p.git(&["add", "ok.js", "tracked"]);
    // A tracked folder replaced by a junction.
    fs::remove_dir_all(p.root.join("tracked")).unwrap();
    junction(&p.root.join("tracked"), &outside);
    let listed = String::from_utf8(p.git(&["ls-files", "--cached", "--others"])).unwrap();
    assert!(
        listed.contains("private.txt"),
        "Git sees nothing through the junction: {listed}"
    );
    let m = p.copy();
    assert_eq!(files(&m), ["ok.js"]);
    assert!(gap(&m, Gap::Link).contains(&"tracked"), "{:?}", m.gaps);
}

#[cfg(windows)]
#[test]
fn a_folder_that_becomes_a_junction_after_the_list_is_not_followed() {
    let p = Project::new("swapped");
    let outside = p.root.parent().unwrap().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("a.js"), "MARCA-FORA\n").unwrap();
    p.write("src/a.js", "dentro\n");
    let survey = p.survey().unwrap();
    fs::remove_dir_all(p.root.join("src")).unwrap();
    junction(&p.root.join("src"), &outside);
    let m = survey.copy(&p.base, "run-1", &|| true).unwrap();
    assert!(files(&m).is_empty());
    assert_eq!(gap(&m, Gap::Link), ["src"]);
}

#[test]
fn long_paths_are_copied() {
    let p = Project::new("long");
    let deep = format!("{}/fim.js", ["pasta-com-nome-comprido"; 12].join("/"));
    let mut path = p.root.canonicalize().unwrap();
    path.extend(deep.split('/'));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "fundo\n").unwrap();
    let m = p.copy();
    assert_eq!(files(&m), [deep.as_str()]);
    assert_eq!(m.read(&deep).unwrap(), b"fundo\n");
}

#[test]
fn a_project_over_the_limits_is_refused_by_the_survey() {
    let p = Project::new("limits");
    p.write("a.txt", "12345");
    p.write("b.txt", "12345");
    p.write(".env", "12345");
    let survey = |files, bytes| {
        Survey::new(
            &p.root,
            Limits {
                files,
                bytes,
                each: 100,
            },
            &|| true,
        )
        .map(|_| ())
    };
    assert_eq!(survey(2, 10), Ok(()));
    assert_eq!(survey(1, 10), Err(Cause::Large));
    assert_eq!(survey(2, 9), Err(Cause::Large));
    // It grew after the survey.
    let grown = Survey::new(
        &p.root,
        Limits {
            files: 2,
            bytes: 10,
            each: 100,
        },
        &|| true,
    )
    .unwrap();
    p.write("b.txt", "123456");
    assert_eq!(grown.copy(&p.base, "run-1", &|| true).err(), Some(Cause::Large));
    assert_eq!(p.left(), 0);
}

#[test]
fn a_folder_that_git_can_not_list_is_refused() {
    let p = Project::new("not-git");
    fs::remove_dir_all(p.root.join(".git")).unwrap();
    assert_eq!(p.survey().err(), Some(Cause::Material));
    assert_eq!(
        Survey::new(&p.root.join("missing"), LIMITS, &|| true).err(),
        Some(Cause::Folder)
    );
}

#[test]
fn restoring_the_original_folder_cannot_hide_a_swap_between_files() {
    let p = Project::new("temporary-swap");
    for name in ["a.js", "b.js"] {
        p.write(name, "authorized");
    }
    let survey = p.survey().unwrap();
    let old = p.root.with_file_name("old");
    let calls = Cell::new(0);
    let copied = survey.copy(&p.base, "run-1", &|| {
        calls.set(calls.get() + 1);
        if calls.get() == 1 && fs::rename(&p.root, &old).is_ok() {
            p.write("a.js", "other folder");
        } else if calls.get() == 2 && old.exists() {
            fs::rename(&p.root, p.root.with_file_name("other")).unwrap();
            fs::rename(&old, &p.root).unwrap();
        }
        true
    });
    match copied {
        Ok(copy) => assert_eq!(copy.read("a.js").unwrap(), b"authorized"),
        Err(reason) => assert_eq!(reason, Cause::Moved),
    }
}

#[test]
fn another_folder_in_the_same_place_interrupts_the_copy() {
    for before in [true, false] {
        let p = Project::new(if before { "moved-before" } else { "moved-during" });
        for name in ["a.js", "b.js", "c.js"] {
            p.write(name, "x\n");
        }
        let survey = p.survey().unwrap();
        let swap = || {
            fs::rename(&p.root, p.root.with_file_name("old")).unwrap();
            for name in ["a.js", "b.js", "c.js"] {
                p.write(name, "outra pasta\n");
            }
        };
        let calls = Cell::new(0);
        if before {
            swap();
        }
        let copied = survey.copy(&p.base, "run-1", &|| {
            calls.set(calls.get() + 1);
            if !before && calls.get() == 2 {
                #[cfg(windows)]
                assert!(fs::rename(&p.root, p.root.with_file_name("old")).is_err());
                #[cfg(not(windows))]
                swap();
            }
            true
        });
        if cfg!(windows) && !before {
            assert_eq!(copied.unwrap().read("b.js").unwrap(), b"x\n");
        } else {
            assert_eq!(copied.err(), Some(Cause::Moved), "before={before}");
        }
        assert!(!before || calls.get() == 0, "it copied from another folder");
        assert_eq!(p.left(), 0);
    }
}

#[test]
fn a_cancelled_copy_stops_and_leaves_nothing() {
    let p = Project::new("cancelled");
    for n in 0..20 {
        p.write(&format!("{n}.js"), "x\n");
    }
    let calls = Cell::new(0);
    let copied = p.survey().unwrap().copy(&p.base, "run-1", &|| {
        calls.set(calls.get() + 1);
        calls.get() < 4
    });
    assert_eq!(copied.err(), Some(Cause::Stopped));
    assert_eq!(calls.get(), 4, "it kept copying");
    assert_eq!(p.left(), 0);
}

#[test]
fn the_project_stays_exactly_as_it_was() {
    let p = Project::new("intact");
    p.write("a.js", "um\n");
    p.write("b.js", "dois\n");
    p.git(&["add", "."]);
    p.write("a.js", "três\n");
    p.write("c.js", "novo\n");
    fn snapshot(dir: &Path, all: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                all.insert(path.clone(), vec![]);
                snapshot(&path, all);
            } else {
                all.insert(path.clone(), fs::read(&path).unwrap());
            }
        }
    }
    // Everything, with the index and the objects of Git.
    let state = || {
        let mut all = BTreeMap::new();
        snapshot(&p.root, &mut all);
        all
    };
    let before = state();
    let m = p.copy();
    assert_eq!(files(&m).len(), 3);
    drop(m);
    assert!(state() == before, "the project changed");
}

#[test]
fn notices_what_changed_after_the_copy() {
    let p = Project::new("changed");
    for name in ["same.js", "edited.js", "removed.js"] {
        p.write(name, "x\n");
    }
    let m = p.copy();
    p.write("edited.js", "y\n");
    fs::remove_file(p.root.join("removed.js")).unwrap();
    assert_eq!(
        ["same.js", "edited.js", "removed.js"].map(|f| m.changed(f)),
        [false, true, true]
    );
    assert!(!m.moved());
    fs::rename(&p.root, p.root.with_file_name("old")).unwrap();
    fs::create_dir_all(&p.root).unwrap();
    assert!(m.moved());
}

#[test]
fn the_copy_goes_away_with_its_owner_and_verified_leftovers_at_the_next_opening() {
    let p = Project::new("leftovers");
    p.write("a.js", "x\n");
    let live = p.copy();
    let name = format!("{}-1-check", crate::mcp_identity::random_id().unwrap());
    let mut abandoned = Home::new(&p.base, &name).unwrap();
    fs::write(abandoned.path.join("fiction"), "data").unwrap();
    sweep(&p.base);
    assert!(abandoned.path.is_dir(), "a live lock must prevent cleanup");
    drop(abandoned.lock.take());
    // What a crash leaves: the folder, without anybody holding its lock.
    let stale = p.base.join(format!("{}-1", crate::mcp_identity::random_id().unwrap()));
    fs::create_dir_all(stale.join("project")).unwrap();
    fs::write(stale.join("project/a.js"), "x").unwrap();
    fs::write(stale.with_extension("lock"), "").unwrap();
    // Not one of ours.
    fs::create_dir_all(p.base.join("not ours")).unwrap();
    fs::write(p.base.join("other.txt"), "x").unwrap();
    sweep(&p.base);
    assert!(!abandoned.path.exists());
    assert!(!abandoned.path.with_extension("lock").exists());
    assert!(Home::new(&p.base, stale.file_name().unwrap().to_str().unwrap()).is_err());
    assert!(p.base.join("other.txt").exists() && p.base.join("not ours").exists());
    assert_eq!(live.read("a.js").unwrap(), b"x\n", "a copy in use was deleted");
    let dir = live.dir();
    assert!(dir.starts_with(&p.base) && dir.exists());
    drop(live);
    assert!(!dir.exists());
    assert!(stale.join("project/a.js").exists());
    assert!(stale.with_extension("lock").exists());
    assert_eq!(p.left(), 4);
}

#[test]
fn a_name_never_leaves_the_folder_of_the_copies() {
    let p = Project::new("names");
    p.write("a.js", "x\n");
    for name in ["", "..", "a/b", "a\\b", "C:x"] {
        assert_eq!(
            p.survey().unwrap().copy(&p.base, name, &|| true).err(),
            Some(Cause::Material),
            "{name}"
        );
    }
    let first = p.copy();
    assert_eq!(
        p.survey().unwrap().copy(&p.base, "run-1", &|| true).err(),
        Some(Cause::Material)
    );
    assert_eq!(first.read("a.js").unwrap(), b"x\n");
}

#[test]
fn a_file_that_changes_while_it_is_read_is_read_again_or_left_out() {
    let p = Project::new("changing");
    p.write("a.js", "antes\n");
    let source = p.survey().unwrap().source;
    let changes = Cell::new(0);
    // Every change has another size: two writes may have the same time.
    let read = |times: usize| {
        let until = changes.get() + times;
        source.read("a.js", 100, &|| {
            if changes.get() < until {
                changes.set(changes.get() + 1);
                p.write("a.js", "x".repeat(10 + changes.get()));
            }
        })
    };
    assert!(matches!(read(1), Found::Bytes(b) if b == b"xxxxxxxxxxx"));
    assert!(matches!(read(9), Found::Out(Gap::Changing)));
}

#[test]
fn a_tracked_name_that_leaves_the_project_is_refused() {
    let p = Project::new("escape");
    fs::write(p.root.with_file_name("fora.txt"), "MARCA-FORA\n").unwrap();
    p.write("ok.js", "ok\n");
    p.git(&["add", "."]);
    let blob = String::from_utf8(p.git(&["hash-object", "-w", "ok.js"])).unwrap();
    let entry = format!("100644,{},src_.._.._fora.txt", blob.trim());
    p.git(&["update-index", "--add", "--cacheinfo", &entry]);
    // Git refuses to add such a name, but lists one that is already in the index.
    let index = p.root.join(".git/index");
    let mut bytes = fs::read(&index).unwrap();
    let at = bytes
        .windows(18)
        .position(|part| part == b"src_.._.._fora.txt")
        .unwrap();
    bytes[at..at + 18].copy_from_slice(b"src\\..\\..\\fora.txt");
    // Without a checksum, which Git accepts.
    let end = bytes.len() - 20;
    bytes[end..].fill(0);
    fs::write(&index, bytes).unwrap();
    let m = p.copy();
    assert_eq!(files(&m), ["ok.js"]);
    assert_eq!(gap(&m, Gap::Unreadable), ["src\\..\\..\\fora.txt"]);
}

#[test]
fn a_program_set_in_the_repository_does_not_run() {
    let p = Project::new("monitor");
    p.write("a.js", "x\n");
    p.git(&["add", "."]);
    fs::write(p.root.join(".git/monitor.sh"), "#!/bin/sh\necho ran > .git/ran\n").unwrap();
    p.git(&["config", "core.fsmonitor", "sh .git/monitor.sh"]);
    let ran = p.root.join(".git/ran");
    p.git(&["status"]);
    assert!(ran.exists(), "the monitor does not work, so this proves nothing");
    fs::remove_file(&ran).unwrap();
    assert_eq!(files(&p.copy()), ["a.js"]);
    assert!(!ran.exists());
}

#[cfg(windows)]
#[test]
fn what_is_behind_a_junction_does_not_count_for_the_limits() {
    let p = Project::new("junction-limits");
    let outside = p.root.with_file_name("outside");
    fs::create_dir_all(&outside).unwrap();
    for n in 0..5 {
        fs::write(outside.join(format!("{n}.js")), "x\n").unwrap();
    }
    p.write("ok.js", "ok\n");
    junction(&p.root.join("linked"), &outside);
    assert!(Survey::new(&p.root, Limits { files: 1, ..LIMITS }, &|| true).is_ok());
}

#[cfg(windows)]
#[test]
fn copies_are_neither_made_nor_deleted_through_a_junction() {
    let p = Project::new("junction-base");
    p.write("a.js", "x\n");
    let outside = p.root.with_file_name("outside");
    fs::create_dir_all(outside.join("run-0")).unwrap();
    fs::write(outside.join("run-0/dela.txt"), "x").unwrap();
    // The folder of the copies itself.
    junction(&p.base, &outside);
    sweep(&p.base);
    assert!(outside.join("run-0/dela.txt").exists());
    assert_eq!(
        p.survey().unwrap().copy(&p.base, "run-1", &|| true).err(),
        Some(Cause::Material)
    );
    fs::remove_dir(&p.base).unwrap();
    // Something inside it.
    fs::create_dir_all(&p.base).unwrap();
    junction(&p.base.join("run-0"), &outside);
    sweep(&p.base);
    assert!(Home::new(&p.base, "run-0").is_err());
    assert!(p.base.join("run-0").exists() && outside.join("run-0/dela.txt").exists());
}

#[cfg(unix)]
#[test]
fn a_link_to_a_file_is_not_followed() {
    let p = Project::new("symlink");
    let outside = p.root.with_file_name("fora.txt");
    fs::write(&outside, "MARCA-FORA\n").unwrap();
    std::os::unix::fs::symlink(&outside, p.root.join("a.js")).unwrap();
    p.write("ok.js", "ok\n");
    let m = p.copy();
    assert_eq!(files(&m), ["ok.js"]);
    assert_eq!(gap(&m, Gap::Link), ["a.js"]);
}

#[cfg(unix)]
pub(crate) fn junction(link: &Path, to: &Path) {
    std::os::unix::fs::symlink(to, link).unwrap();
}

#[test]
fn a_folder_that_becomes_a_link_in_the_middle_of_the_copy_is_not_followed() {
    let p = Project::new("swapped-middle");
    let outside = p.root.with_file_name("outside");
    fs::create_dir_all(&outside).unwrap();
    for name in ["a.js", "b.js"] {
        p.write(&format!("src/{name}"), "dentro\n");
        fs::write(outside.join(name), "MARCA-FORA\n").unwrap();
    }
    let calls = Cell::new(0);
    let m = p.survey().unwrap().copy(&p.base, "run-1", &|| {
        calls.set(calls.get() + 1);
        if calls.get() == 2 {
            fs::remove_dir_all(p.root.join("src")).unwrap();
            junction(&p.root.join("src"), &outside);
        }
        true
    });
    // Git on Unix no longer lists the copied file under the new symlink.
    #[cfg(unix)]
    assert_eq!(m.err(), Some(Cause::Material));
    #[cfg(windows)]
    {
        let m = m.unwrap();
        assert_eq!(files(&m), ["src/a.js"]);
        assert_eq!(gap(&m, Gap::Link), ["src"]);
    }
}

#[cfg(unix)]
#[test]
fn a_link_restored_to_the_real_folder_during_read_cannot_supply_bytes() {
    let p = Project::new("restored-folder");
    p.write("src/a.js", "inside\n");
    let source = Source::open(&p.root).unwrap();
    let src = p.root.join("src");
    let saved = p.root.with_file_name("saved");
    let outside = p.root.with_file_name("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("a.js"), "outside\n").unwrap();
    fs::rename(&src, &saved).unwrap();
    junction(&src, &outside);

    let read = source.read("src/a.js", 100, &|| {
        fs::remove_file(&src).unwrap();
        fs::rename(&saved, &src).unwrap();
    });
    assert!(matches!(read, Found::Out(Gap::Link)));
    // With the link rejected at open time, the hook after the read must never run.
    assert!(src.is_symlink());
}

/// The path is already the real folder again when it is checked after the reading.
#[cfg(windows)]
#[test]
fn a_junction_restored_to_the_real_folder_during_read_cannot_supply_bytes() {
    let p = Project::new("restored-folder");
    p.write("src/a.js", "inside\n");
    let source = Source::open(&p.root).unwrap();
    let src = p.root.join("src");
    let saved = p.root.with_file_name("saved");
    let outside = p.root.with_file_name("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("a.js"), "outside\n").unwrap();
    fs::rename(&src, &saved).unwrap();
    junction(&src, &outside);

    let read = source.read("src/a.js", 100, &|| {
        fs::remove_dir(&src).unwrap();
        fs::rename(&saved, &src).unwrap();
    });
    assert!(matches!(read, Found::Out(Gap::Link)));
    // With the junction rejected before the file is opened, the hook after the read must never run.
    assert!(crate::prepare::is_link(&src));
}

#[cfg(windows)]
#[test]
fn reading_holds_every_folder_on_the_way_and_then_lets_go() {
    let p = Project::new("held-folders");
    p.write("src/deep/a.js", "text");
    let source = Source::open(&p.root).unwrap();
    let src = p.root.join("src");
    // Without a separator that mklink would take for an option.
    let deep = src.join("deep");
    let read = source.read("src/deep/a.js", 100, &|| {
        for dir in [&src, &deep] {
            // A sharing violation. An open file alone would only deny the access.
            let refused = fs::rename(dir, dir.with_file_name("moved")).unwrap_err();
            assert_eq!(refused.raw_os_error(), Some(32), "{}", dir.display());
        }
    });
    assert!(matches!(read, Found::Bytes(bytes) if bytes == b"text"));
    let moved = src.with_file_name("moved");
    fs::rename(&src, &moved).unwrap();
    assert!(matches!(source.read("src/deep/a.js", 100, &|| ()), Found::Gone));
    fs::rename(&moved, &src).unwrap();
    fs::rename(&deep, src.join("moved")).unwrap();
    assert!(matches!(source.read("src/deep/a.js", 100, &|| ()), Found::Gone));
    junction(&deep, &src.join("moved"));
    assert!(matches!(source.read("src/deep/a.js", 100, &|| ()), Found::Out(Gap::Link)));
}

#[cfg(unix)]
#[test]
fn a_source_rejects_a_different_root_at_the_same_path() {
    let p = Project::new("new-root");
    p.write("src/a.js", "inside\n");
    let source = Source::open(&p.root).unwrap();
    fs::rename(&p.root, p.root.with_file_name("original")).unwrap();
    p.write("src/a.js", "replacement\n");
    assert!(matches!(source.read("src/a.js", 100, &|| ()), Found::Out(_)));
}

#[cfg(unix)]
#[test]
fn reading_relative_to_the_source_distinguishes_missing_links_size_and_regular_files() {
    let p = Project::new("relative-files");
    p.write("src/a.js", "text");
    let source = Source::open(&p.root).unwrap();
    junction(&p.root.join("src/link"), &p.root.join("src/a.js"));
    let read = |path, limit| source.read(path, limit, &|| ());
    assert!(matches!(read("missing/a.js", 4), Found::Gone));
    assert!(matches!(read("src/missing", 4), Found::Gone));
    assert!(matches!(read("src/link", 4), Found::Out(Gap::Link)));
    assert!(matches!(read("src", 4), Found::Out(Gap::Link)));
    assert!(matches!(read("src/a.js", 3), Found::Out(Gap::Size)));
    assert!(matches!(read("src/a.js", 4), Found::Bytes(bytes) if bytes == b"text"));
}

/// Windows does not rename a folder with an open file.
#[cfg(unix)]
#[test]
fn a_folder_that_becomes_a_link_while_a_file_is_read_is_noticed() {
    let p = Project::new("swapped-reading");
    let outside = p.root.with_file_name("outside");
    fs::create_dir_all(&outside).unwrap();
    p.write("src/a.js", "dentro\n");
    let source = p.survey().unwrap().source;
    let read = source.read("src/a.js", 100, &|| {
        if !crate::prepare::is_link(&p.root.join("src")) {
            fs::rename(p.root.join("src"), p.root.with_file_name("old")).unwrap();
            junction(&p.root.join("src"), &outside);
        }
    });
    assert!(matches!(read, Found::Out(Gap::Link)));
}

#[test]
fn more_names_of_secrets_stay_out_and_ordinary_code_does_not() {
    let p = Project::new("more-secrets");
    let mut secrets = vec![
        "credentials.json",
        "secrets.json",
        "Secrets.JSON",
        ".aws/config",
        "home/.aws/credentials",
        ".pgpass",
        "AuthKey.p8",
        "prod.env.local",
        "app.env.json",
        "app.env.toml",
        "app.env.yaml",
        "app.env.yml",
        ".env.sh",
        "credentials.json.bak",
        "secrets.json.old",
        "cert.pem.bak",
        ".npmrc.old",
        "a.key.old.bak",
    ];
    // Git for Windows sees the two spellings as one file.
    if cfg!(windows) {
        secrets.retain(|name| *name != "Secrets.JSON");
    }
    let mut ordinary = vec![
        "aws/client.js",
        "Config.Env.swift",
        "config.env.h",
        "config/prod.env.js",
        "load.env.sh",
        "src/app.env.cpp",
        "x.env.sql",
        "credentials.ts",
        "docs/.awsome.md",
        "notes.old",
        "secrets.json.ts",
        "src/vite.env.d.ts",
        "user-secrets.json.md",
    ];
    for name in secrets.iter().chain(&ordinary) {
        p.write(name, "MARCA\n");
    }
    p.git(&["add", "-f", "."]);
    let m = p.copy();
    ordinary.sort_unstable();
    secrets.sort_unstable();
    assert_eq!(files(&m), ordinary);
    assert_eq!(gap(&m, Gap::Secret), secrets);
}

#[test]
fn a_project_with_nothing_to_copy_is_refused_by_the_survey() {
    let p = Project::new("nothing");
    assert_eq!(p.survey().err(), Some(Cause::Material), "empty");
    p.write(".env", "x\n");
    p.write("big.txt", vec![b'a'; LIMITS.each as usize + 1]);
    assert_eq!(p.survey().err(), Some(Cause::Material), "nothing that can be copied");
    p.write("a.js", "x\n");
    assert!(p.survey().is_ok());
}

#[test]
fn listing_a_partial_clone_never_reaches_its_origin() {
    let p = Project::new("partial");
    p.write("in/a.js", "x\n");
    p.write("out/.gitignore", "*.gen\n");
    p.write("out/deep/b.js", "x\n");
    p.git(&["add", "."]);
    p.git(&[
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "-m",
        "two folders",
    ]);
    p.git(&["config", "uploadpack.allowFilter", "true"]);
    p.git(&["config", "uploadpack.allowAnySHA1InWant", "true"]);
    let url = format!(
        "file:///{}",
        p.root.to_str().unwrap().replace('\\', "/").trim_start_matches('/')
    );
    let clone = |name: &str| {
        let root = p.root.with_file_name(name);
        p.git(&[
            "clone",
            "-q",
            "--no-checkout",
            "--filter=blob:none",
            &url,
            root.to_str().unwrap(),
        ]);
        let clone = Project {
            base: root.with_file_name("copies"),
            root,
        };
        clone.git(&["sparse-checkout", "set", "--cone", "in"]);
        clone.git(&["checkout", "-q"]);
        // Git reads the ignore file that is not on the disk from the objects.
        clone.write("out/generated.gen", "x\n");
        clone.write("out/new.js", "x\n");
        std::mem::ManuallyDrop::new(clone)
    };
    let objects = |root: &Path| {
        fn count(dir: &Path) -> usize {
            let entries = fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().path());
            entries.map(|path| if path.is_dir() { count(&path) } else { 1 }).sum()
        }
        count(&root.join(".git/objects"))
    };
    let free = clone("free");
    let before = objects(&free.root);
    free.git(&["ls-files", "--others", "--exclude-standard"]);
    assert!(
        objects(&free.root) > before,
        "Git did not fetch, so this proves nothing"
    );
    let guarded = clone("guarded");
    let before = objects(&guarded.root);
    let m = guarded.copy();
    assert_eq!(objects(&guarded.root), before, "it went to the origin");
    // What may be ignored is not copied.
    assert_eq!(files(&m), ["in/a.js"]);
    assert_eq!(gap(&m, Gap::Unreadable), ["out/generated.gen", "out/new.js"]);
}

/// Writes the file after some seconds, from the child of a child, unless it is ended.
fn slow(mark: &Path) -> std::process::Command {
    let mark = mark.file_name().unwrap().to_str().unwrap();
    let mut cmd = if cfg!(windows) {
        let mut cmd = crate::hidden_command("cmd");
        let wait = format!("ping -n 4 127.0.0.1 >nul & echo x>{mark}");
        cmd.args(["/d", "/c", "cmd", "/d", "/c", &wait]);
        cmd
    } else {
        let mut cmd = crate::hidden_command("sh");
        cmd.args(["-c", &format!("sleep 3; echo x > {mark}")]);
        cmd
    };
    cmd.current_dir(std::env::temp_dir());
    cmd
}

#[test]
fn a_git_that_does_not_answer_is_ended_by_the_deadline_or_a_cancellation() {
    let marks = ["deadline", "cancelled"].map(|name| {
        let mark = std::env::temp_dir().join(format!("maestro-slow-{name}-{}", std::process::id()));
        let _ = fs::remove_file(&mark);
        let since = std::time::Instant::now();
        let soon = Duration::from_millis(300);
        let (alive, patience): (&dyn Fn() -> bool, _) = match name {
            "deadline" => (&|| true, soon),
            _ => (&|| since.elapsed() < soon, Duration::from_secs(60)),
        };
        let expected = if name == "deadline" {
            Cause::Material
        } else {
            Cause::Stopped
        };
        assert_eq!(output(slow(&mark), alive, patience), Err(expected));
        assert!(
            since.elapsed() < Duration::from_millis(2500),
            "{name}: {:?}",
            since.elapsed()
        );
        mark
    });
    std::thread::sleep(Duration::from_secs(5));
    for mark in marks {
        let left = mark.exists();
        let _ = fs::remove_file(&mark);
        assert!(!left, "it kept working: {}", mark.display());
    }
}

#[test]
fn the_output_of_git_only_counts_when_it_succeeds() {
    let p = Project::new("output");
    let git = |args: &[&str]| {
        let mut cmd = crate::hidden_command("git");
        cmd.args(args).current_dir(&p.root);
        output(cmd, &|| true, Duration::from_secs(30))
    };
    assert_eq!(git(&["rev-parse", "--is-inside-work-tree"]), Ok(b"true\n".to_vec()));
    assert_eq!(git(&["rev-parse", "HEAD", "missing"]), Err(Cause::Material));
}

#[test]
fn a_cancelled_survey_stops() {
    let p = Project::new("survey-cancelled");
    // Many more files than the times it asks while Git works.
    for n in 0..400 {
        p.write(&format!("{n}.js"), "x\n");
    }
    assert_eq!(Survey::new(&p.root, LIMITS, &|| false).err(), Some(Cause::Stopped));
    let calls = Cell::new(0);
    let all = Survey::new(&p.root, LIMITS, &|| {
        calls.set(calls.get() + 1);
        true
    });
    assert!(all.is_ok() && calls.get() >= 400, "asked {} times", calls.get());
}

#[test]
fn opening_a_copy_never_claims_an_unrecognized_folder() {
    let p = Project::new("unowned");
    let orphan = format!("{}-1", "a".repeat(43));
    for name in ["archive", &orphan] {
        fs::create_dir_all(p.base.join(name)).unwrap();
        fs::write(p.base.join(name).join("keep"), "unrelated").unwrap();
    }
    fs::write(p.base.join("archive.lock"), "").unwrap();
    sweep(&p.base);
    for name in ["archive", &orphan] {
        assert!(Home::new(&p.base, name).is_err());
        assert!(p.base.join(name).join("keep").is_file(), "{name}");
    }
    assert!(!p.base.join(orphan).with_extension("lock").exists());
}

#[test]
fn dropping_a_copy_leaves_a_replacement_folder_intact() {
    let p = Project::new("replacement");
    let home = Home::new(&p.base, "run-1").unwrap();
    let path = home.path.clone();
    fs::rename(&path, p.base.join("moved")).unwrap();
    fs::create_dir(&path).unwrap();
    fs::write(path.join("keep"), "unrelated").unwrap();
    drop(home);
    assert!(path.join("keep").is_file());
}

#[test]
fn a_stale_lock_cannot_authorize_cleaning_a_replacement_folder() {
    let p = Project::new("stale-lock");
    let name = format!("{}-1", crate::mcp_identity::random_id().unwrap());
    let mut home = Home::new(&p.base, &name).unwrap();
    drop(home.lock.take());
    fs::rename(&home.path, p.base.join("old")).unwrap();
    fs::create_dir(&home.path).unwrap();
    fs::write(home.path.join("keep"), "other").unwrap();
    drop(home);
    sweep(&p.base);
    assert!(Home::new(&p.base, &name).is_err());
    assert!(p.base.join(name).join("keep").exists());
}

#[test]
fn cleanup_preserves_a_corrupted_marker_and_the_folder() {
    let p = Project::new("corrupt-lock");
    let name = format!("{}-1", crate::mcp_identity::random_id().unwrap());
    let mut home = Home::new(&p.base, &name).unwrap();
    drop(home.lock.take());
    let marker = home.path.with_extension("lock");
    fs::write(&marker, "damaged").unwrap();
    sweep(&p.base);
    assert!(home.path.is_dir());
    assert_eq!(fs::read_to_string(marker).unwrap(), "damaged");
}

#[test]
fn a_session_inside_an_agent_folder_must_not_copy_its_contents() {
    let p = Project::new("private-root");
    for name in [".codex", ".claude/local"] {
        p.write(&format!("{name}/history.jsonl"), "fiction");
        assert_eq!(
            Survey::new(&p.root.join(name), LIMITS, &|| true).err(),
            Some(Cause::Material)
        );
    }
}

#[test]
fn local_agent_accounts_and_history_stay_out_of_the_copy() {
    let p = Project::new("private-agents");
    p.write("main.rs", "source");
    for file in [
        ".codex/auth.json",
        ".codex/history.jsonl",
        ".claude/.credentials.json",
        "src/.Claude/history.jsonl",
    ] {
        p.write(file, "fiction");
    }
    assert_eq!(files(&p.copy()), ["main.rs"]);
}

#[test]
fn a_file_ignored_since_the_survey_is_not_released_to_the_agent() {
    let p = Project::new("ignore-changed");
    p.write("local.txt", "public");
    let survey = p.survey().unwrap();
    p.write(".gitignore", "local.txt\n");
    p.write("local.txt", "now private");
    let result = survey.copy(&p.base, "run-1", &|| true);
    assert_eq!(result.err(), Some(Cause::Material));
    assert_eq!(p.left(), 0);
}

#[test]
fn versioned_staged_copy_never_uses_the_saved_file() {
    let p = Project::new("staged-version");
    p.git(&["config", "core.autocrlf", "false"]);
    let path = "src/fatura ação.ts";
    p.write(path, "export const total = 30;\r\n");
    p.git(&["add", "."]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    p.write(path, "export const total = 36;\r\n");
    p.git(&["add", "."]);
    p.write(path, "export const total = 42;\r\n");
    p.write("other.ts", "outside the review");
    let state = || {
        (
            fs::read(p.root.join(".git/index")).unwrap(),
            p.git(&["show-ref"]),
            fs::read(p.root.join(path)).unwrap(),
        )
    };
    let before = state();
    let terms = review_terms(&p, path, Kind::Staged);
    let version = terms.review.as_ref().unwrap();
    let preview = serde_json::to_string(&**version).unwrap();
    assert!(preview.contains("total = 36") && !preview.contains("total = 42"));
    let copy = Survey::authorized(&terms, &|| true)
        .unwrap()
        .copy(&p.base, "run-1", &|| true)
        .unwrap();
    assert_eq!(
        copy.read(&format!("after/{path}")),
        Some(b"export const total = 36;\r\n".to_vec())
    );
    assert_eq!(
        copy.read(&format!("before/{path}")),
        Some(b"export const total = 30;\r\n".to_vec())
    );
    assert_eq!(files(&copy).len(), 2);
    assert_eq!(state(), before);
}

use super::review::{Kind, Review};
use crate::agent_requests::Terms;

pub(crate) fn review_terms(p: &Project, paths: &str, kind: Kind) -> Terms {
    let mut terms = crate::agent_requests::tests::terms("review");
    terms.root = p.root.to_string_lossy().into_owned();
    terms.task = Source::open(&p.root).unwrap().task(&terms.project);
    terms.material = paths.into();
    terms.review = Some(Review::read(&terms, kind).unwrap().into());
    terms
}

#[test]
fn versioned_local_and_new_files_keep_their_own_bytes() {
    let p = Project::new("versions");
    p.git(&["config", "core.autocrlf", "false"]);
    p.write("x.ts", "index text\n");
    p.git(&["add", "x.ts"]);
    p.write("x.ts", "saved text\r\n");
    p.write("y.ts", "new text\n");
    let index = review_terms(&p, "x.ts", Kind::Staged);
    let local = review_terms(&p, "x.ts", Kind::Local);
    let new = review_terms(&p, "y.ts", Kind::Local);
    let contents = |terms: &Terms| terms.review.as_ref().unwrap().files.clone();
    assert_eq!(contents(&index).len(), 1);
    assert_eq!(contents(&index)["after/x.ts"], "index text\n");
    assert_eq!(contents(&local)["before/x.ts"], "index text\n");
    assert_eq!(contents(&local)["after/x.ts"], "saved text\r\n");
    assert_eq!(contents(&new)["after/y.ts"], "new text\n");
    p.write("x.ts", "saved text\n");
    assert_eq!(index.review.as_ref().unwrap().matches(&index), Some(true));
    assert_eq!(local.review.as_ref().unwrap().matches(&local), Some(false));
    p.git(&["add", "x.ts"]);
    assert_eq!(index.review.as_ref().unwrap().matches(&index), Some(false));
    assert_eq!(new.review.as_ref().unwrap().matches(&new), Some(true));
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "next"]);
    assert_eq!(new.review.as_ref().unwrap().matches(&new), Some(false));
}

#[test]
fn versioned_omits_renames_removals_conflicts_secrets_and_binary_files() {
    let p = Project::new("omissions");
    p.write("old", "rename this file\n");
    p.write("gone", "delete this file\n");
    p.write("conflict", "base\n");
    p.git(&["add", "."]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    p.git(&["mv", "old", "renamed"]);
    p.git(&["rm", "gone"]);
    p.write("binary", b"a\0b");
    p.write("key.pem", "private");
    p.git(&["add", "."]);
    let oid = String::from_utf8(p.git(&["rev-parse", ":conflict"])).unwrap();
    p.git(&["update-index", "--force-remove", "conflict"]);
    use std::io::Write;
    let mut git = crate::hidden_command("git")
        .args(["update-index", "--index-info"])
        .current_dir(&p.root)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(git.stdin.take().unwrap(), "100644 {} 2\tconflict", oid.trim()).unwrap();
    assert!(git.wait().unwrap().success());
    let terms = review_terms(&p, "old\nrenamed\ngone\nbinary\nkey.pem\nconflict", Kind::Staged);
    let review = terms.review.unwrap();
    assert!(review.files.is_empty());
    assert_eq!(review.omitted.len(), 6);
    for reason in ["renomeado", "removido", "binário", "sensível", "conflito"] {
        assert!(
            review.omitted.iter().any(|s| s.contains(reason)),
            "{reason}: {:?}",
            review.omitted
        );
    }
}

#[test]
fn versioned_disk_excludes_an_unstaged_rename_and_ignored_files() {
    let p = Project::new("disk-rename");
    p.write("old.ts", "const original = 30;\n");
    p.git(&["add", "old.ts"]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    fs::rename(p.root.join("old.ts"), p.root.join("renamed.ts")).unwrap();
    p.write(".gitignore", "ignored.ts\n");
    p.write("ignored.ts", "not for review");
    p.write("new.ts", "const added = 42;\n");
    let terms = review_terms(&p, "renamed.ts\nignored.ts\nnew.ts", Kind::Local);
    let review = terms.review.unwrap();
    assert_eq!(review.files.keys().collect::<Vec<_>>(), ["after/new.ts"]);
    assert!(review.omitted.join("").contains("renomeado"));
}

#[test]
fn versioned_uses_the_index_of_each_worktree_without_filters_or_remote_objects() {
    let p = Project::new("worktree-review");
    let path = "x.ts";
    p.write(path, "export const value = 30;\n");
    p.git(&["add", "."]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    let other = p.root.parent().unwrap().join("other");
    p.git(&["worktree", "add", "--detach", other.to_str().unwrap(), "HEAD"]);
    p.write(path, "export const value = 36;\n");
    p.git(&["add", "."]);
    fs::copy(p.root.join(path), other.join(path)).unwrap();
    p.git(&["-C", other.to_str().unwrap(), "add", path]);
    p.write(".gitattributes", "*.ts filter=demo diff=demo\n");
    for key in [
        "filter.demo.clean",
        "diff.demo.textconv",
        "diff.external",
        "core.fsmonitor",
    ] {
        p.git(&["config", key, "echo ran > unexpected"]);
    }
    let terms = review_terms(&p, path, Kind::Staged);
    let mut moved = terms.clone();
    moved.root = other.to_string_lossy().into_owned();
    moved.task = Source::open(&other).unwrap().task(&moved.project);
    assert_eq!(terms.review.as_ref().unwrap().matches(&moved), Some(false));
    assert_eq!(terms.review.as_ref().unwrap().matches(&terms), Some(true));
    assert!(!p.root.join("unexpected").exists());
    let git = crate::review_investigation::git_command(&p.root, &["cat-file", "-t", "HEAD"]);
    for (name, value) in [
        ("GIT_ALLOW_PROTOCOL", ""),
        ("GIT_NO_LAZY_FETCH", "1"),
        ("GIT_OPTIONAL_LOCKS", "0"),
    ] {
        assert!(git.get_envs().any(|(k, v)| k == name && v == Some(value.as_ref())));
    }
}

#[test]
fn versioned_takes_the_changed_and_the_new_files_together() {
    let p = Project::new("whole-commit");
    p.write("changed.ts", "const total = 30;\n");
    p.git(&["add", "."]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    p.write("changed.ts", "const total = 36;\n");
    p.write("staged.ts", "const added = 36;\n");
    p.git(&["add", "."]);
    p.write("changed.ts", "const total = 42;\n");
    p.write("untracked.ts", "const other = 42;\n");
    let cited = "changed.ts\nstaged.ts\nuntracked.ts";
    let names = |kind| {
        let review = review_terms(&p, cited, kind).review.unwrap();
        review.files.keys().cloned().collect::<Vec<_>>()
    };
    assert_eq!(
        names(Kind::Staged),
        ["after/changed.ts", "after/staged.ts", "before/changed.ts"]
    );
    assert_eq!(
        names(Kind::Local),
        ["after/changed.ts", "after/untracked.ts", "before/changed.ts"]
    );
}

#[test]
fn versioned_checkout_with_other_line_endings_is_no_local_change() {
    let p = Project::new("line-endings");
    p.git(&["config", "core.autocrlf", "false"]);
    p.write("same.ts", "const a = 1;\nconst b = 2;\n");
    p.write("real.ts", "const a = 1;\nconst b = 2;\n");
    p.git(&["add", "."]);
    p.git(&["config", "core.autocrlf", "true"]);
    p.write("same.ts", "const a = 1;\r\nconst b = 2;\r\n");
    p.write("real.ts", "const a = 1;\r\nconst b = 3;\r\n");
    let review = review_terms(&p, "same.ts\nreal.ts", Kind::Local).review.unwrap();
    assert_eq!(review.files.keys().collect::<Vec<_>>(), ["after/real.ts", "before/real.ts"]);
    assert_eq!(review.files["after/real.ts"], "const a = 1;\r\nconst b = 3;\r\n");
    assert!(review.omitted.join("").contains("fim de linha"), "{:?}", review.omitted);
}

#[test]
fn versioned_never_opens_a_private_folder_as_the_project() {
    let p = Project::new("private-root");
    p.write(".aws/config", "MARCA\n");
    p.git(&["add", "-f", "."]);
    let mut terms = crate::agent_requests::tests::terms("review");
    let root = p.root.join(".aws");
    terms.root = root.to_string_lossy().into_owned();
    terms.task = Source::open(&root).unwrap().task(&terms.project);
    terms.material = "config".into();
    // The open question already refuses it.
    assert!(Survey::authorized(&terms, &|| true).is_err());
    for kind in [Kind::Staged, Kind::Local] {
        assert!(Review::read(&terms, kind).is_err());
    }
}

#[test]
fn versioned_copy_of_a_file_that_is_still_there_is_new() {
    let p = Project::new("copy");
    p.write("original.ts", "export const total = 42;\n");
    p.git(&["add", "original.ts"]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    p.write("added.ts", "export const total = 42;\n");
    let omitted = || {
        let review = review_terms(&p, "added.ts", Kind::Local).review.unwrap();
        assert_eq!(review.files.contains_key("after/added.ts"), review.omitted.is_empty());
        review.omitted.join("")
    };
    assert_eq!(omitted(), "");
    // Out of the index, and still saved.
    p.git(&["rm", "-q", "--cached", "original.ts"]);
    assert_eq!(omitted(), "");
    fs::remove_file(p.root.join("original.ts")).unwrap();
    assert!(omitted().contains("renomeado"));
}

#[test]
fn versioned_known_change_counts_even_when_the_rest_cannot_be_read() {
    let p = Project::new("known-change");
    for path in ["a.ts", "b.ts"] {
        p.write(path, "export const total = 30;\n");
    }
    p.git(&["add", "."]);
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    for path in ["a.ts", "b.ts"] {
        p.write(path, "export const total = 36;\n");
    }
    p.git(&["add", "."]);
    let staged = review_terms(&p, "a.ts\nb.ts", Kind::Staged);
    let still = |terms: &Terms| terms.review.as_ref().unwrap().matches(terms);
    let index = p.root.join(".git/index");
    let bytes = fs::read(&index).unwrap();
    // The object is not there, but the index no longer names the same one.
    let missing = format!("100644,{},a.ts", "1".repeat(40));
    p.git(&["update-index", "--cacheinfo", &missing]);
    assert_eq!(still(&staged), Some(false));
    fs::write(&index, "not an index").unwrap();
    assert_eq!(still(&staged), None);
    fs::write(&index, &bytes).unwrap();
    assert_eq!(still(&staged), Some(true));
    p.git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "next"]);
    fs::write(&index, "not an index").unwrap();
    assert_eq!(still(&staged), Some(false));
    fs::write(&index, &bytes).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        p.write("a.ts", "export const total = 42;\n");
        p.write("b.ts", "export const total = 42;\n");
        let local = review_terms(&p, "a.ts\nb.ts", Kind::Local);
        let hold = |path| fs::OpenOptions::new().read(true).share_mode(0).open(p.root.join(path));
        let held = hold("b.ts").unwrap();
        assert_eq!(still(&local), None);
        // The index of the very file that is held.
        p.git(&["update-index", "--cacheinfo", &missing.replace("a.ts", "b.ts")]);
        assert_eq!(still(&local), Some(false));
        fs::write(&index, &bytes).unwrap();
        p.write("a.ts", "export const total = 56;\n");
        assert_eq!(still(&local), Some(false));
        p.write("a.ts", "export const total = 42;\n");
        drop(held);
        assert_eq!(still(&local), Some(true));
    }
}

#[test]
fn versioned_mark_tracks_large_index_and_packed_refs_without_reading_their_contents() {
    use std::io::Write;

    let p = Project::new("mark-metadata");
    p.write("x.ts", "export const total = 42;\n");
    let terms = review_terms(&p, "x.ts", Kind::Local);
    let mark = || terms.review.as_ref().unwrap().mark(&terms).unwrap();
    for name in ["index", "packed-refs"] {
        let mut file = fs::File::create(p.root.join(".git").join(name)).unwrap();
        file.write_all(b"metadata only\n").unwrap();
        let before = mark();
        assert!(!before.holds("metadata only"));
        file.set_len(LIMITS.each + 1).unwrap();
        assert!(before != mark(), "{name}");
    }
}

#[cfg(unix)]
#[test]
fn the_metadata_belongs_to_the_file_that_supplied_the_bytes() {
    use std::os::unix::fs::MetadataExt;

    let p = Project::new("read-metadata");
    p.write("src/a.js", "original");
    let source = Source::open(&p.root).unwrap();
    let path = p.root.join("src/a.js");
    let original = fs::metadata(&path).unwrap();
    let (bytes, meta) = source
        .inspect("src/a.js", Some(100), &|| {
            fs::rename(&path, p.root.join("src/old.js")).unwrap();
            p.write("src/a.js", "new");
        })
        .unwrap();
    assert_eq!(bytes, b"original");
    assert_eq!((meta.dev(), meta.ino()), (original.dev(), original.ino()));
    assert_eq!(meta.len(), original.len());
    assert_eq!(meta.modified().unwrap(), original.modified().unwrap());
}

#[test]
fn versioned_mark_tells_a_new_base_even_with_the_same_index() {
    let p = Project::new("mark");
    let who = ["-c", "user.name=t", "-c", "user.email=t@t"];
    p.write("x.ts", "export const total = 30;\n");
    p.git(&["add", "."]);
    p.git(&[&who[..], &["commit", "-qm", "base"]].concat());
    let linked = p.root.parent().unwrap().join("linked");
    p.git(&["worktree", "add", "-q", "-b", "side", linked.to_str().unwrap()]);
    fs::write(linked.join("x.ts"), "export const total = 36;\n").unwrap();
    p.git(&["-C", linked.to_str().unwrap(), "add", "."]);
    let mut terms = crate::agent_requests::tests::terms("review");
    terms.root = linked.to_string_lossy().into_owned();
    terms.task = Source::open(&linked).unwrap().task(&terms.project);
    terms.material = "x.ts".into();
    let review = Review::read(&terms, Kind::Staged).unwrap();
    let mark = || review.mark(&terms).unwrap();
    let before = mark();
    assert!(before == mark());
    let next = p.git(&[&who[..], &["commit-tree", "-p", "side", "-m", "next", "side^{tree}"]].concat());
    let next = String::from_utf8(next).unwrap();
    p.git(&["update-ref", "refs/heads/side", next.trim()]);
    assert!(before != mark());
    assert_eq!(review.matches(&terms), Some(false));
}

#[test]
fn versioned_mark_never_reads_through_a_link() {
    const OUT: &str = "export const total = 99; // MARCA-FORA\n";
    // What becomes a link to a folder beside the project.
    for swapped in ["project/src", "project", "project/.git"] {
        let p = Project::new("mark-link");
        p.write("src/price.ts", "export const total = 42;\n");
        let terms = review_terms(&p, "src/price.ts", Kind::Local);
        let review = terms.review.clone().unwrap();
        let before = review.mark(&terms).unwrap();
        let outside = p.root.with_file_name("outside");
        let base = p.root.parent().unwrap();
        for file in ["price.ts", "src/price.ts", "HEAD"] {
            let file = outside.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, OUT).unwrap();
        }
        let link = match swapped {
            "project" => p.root.clone(),
            other => p.root.join(other.trim_start_matches("project/")),
        };
        fs::rename(&link, base.join("saved")).unwrap();
        junction(&link, &outside);
        let after = review.mark(&terms);
        assert!(after != Some(before), "{swapped}");
        assert!(!after.is_some_and(|mark| mark.holds("MARCA-FORA")), "{swapped}");
        assert_ne!(review.matches(&terms), Some(true), "{swapped}");
    }
    // Git accepts only names under `refs`, and so does this.
    let p = Project::new("mark-head");
    p.write("x.ts", "export const total = 42;\n");
    let terms = review_terms(&p, "x.ts", Kind::Local);
    fs::write(p.root.with_file_name("outside.txt"), OUT).unwrap();
    p.write(".git/HEAD", "ref: ../../outside.txt\n");
    let mark = terms.review.as_ref().unwrap().mark(&terms);
    assert!(!mark.is_some_and(|mark| mark.holds("MARCA-FORA")));
}

/// The folder and a link to another one keep taking the place of each other during the look.
#[test]
fn versioned_mark_holds_the_folders_that_it_reads() {
    let p = Project::new("mark-race");
    p.write("src/price.ts", "export const total = 42;\n");
    let terms = review_terms(&p, "src/price.ts", Kind::Local);
    let review = terms.review.clone().unwrap();
    let beside = |name: &str| p.root.with_file_name(name);
    fs::create_dir(beside("outside")).unwrap();
    fs::write(beside("outside").join("price.ts"), "MARCA-FORA\n").unwrap();
    junction(&beside("link"), &beside("outside"));
    let over = std::sync::atomic::AtomicBool::new(false);
    let (src, saved, link) = (p.root.join("src"), beside("saved"), beside("link"));
    std::thread::scope(|scope| {
        let swaps = scope.spawn(|| {
            let mut swaps = 0;
            let go = |from: &Path, to: &Path| {
                while fs::rename(from, to).is_err() {
                    std::thread::yield_now();
                }
            };
            while !over.load(std::sync::atomic::Ordering::SeqCst) {
                go(&src, &saved);
                go(&link, &src);
                go(&src, &link);
                go(&saved, &src);
                swaps += 1;
            }
            swaps
        });
        let looks: Vec<_> = (0..300).map(|_| review.mark(&terms)).collect();
        over.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(swaps.join().unwrap() > 0);
        assert!(!looks.iter().flatten().any(|mark| mark.holds("MARCA-FORA")));
    });
    assert!(review.mark(&terms).is_some());
}
