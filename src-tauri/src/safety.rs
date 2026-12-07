//! O que se perde ao remover uma worktree. Mesma ideia do Orca (alterações
//! sem commit e arquivos ignorados que só existem nela), mais commits que
//! ainda não foram para o servidor e commits soltos (HEAD destacado), que o
//! `git worktree remove` deixaria sem nenhuma branch apontando.

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use serde::Serialize;

const MAX_LISTED: usize = 200;
const MAX_ENTRIES: usize = 2000;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(8);

/// Pastas e arquivos que um checkout novo regenera (build, pacotes, cache):
/// não contam como perda. Lista do Orca mais as do .NET.
const REGENERABLE_DIRS: &[&str] = &[
    "node_modules", "bower_components", ".pnpm-store", ".yarn", "dist", "build", "out", ".next", ".nuxt",
    ".svelte-kit", ".angular", ".expo", ".output", ".vite", ".turbo", ".parcel-cache", ".cache", "target",
    ".gradle", ".dart_tool", "Pods", "vendor", "_build", ".terraform", "DerivedData", ".build", ".venv", "venv",
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "coverage", ".nyc_output",
    // .NET / Visual Studio
    "bin", "obj", "packages", ".vs", "TestResults",
];
const DISPOSABLE_FILES: &[&str] = &[".DS_Store", "Thumbs.db", "desktop.ini", ".eslintcache"];
const DISPOSABLE_EXT: &[&str] = &["pyc", "pyo", "tsbuildinfo", "log", "cache", "user", "suo"];

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        // Não disputa o lock do índice com o Claude trabalhando na pasta.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Change {
    /// Duas letras do `git status` (`M `, `??`, `UU`…).
    pub status: String,
    pub path: String,
}

#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Unpushed {
    pub count: usize,
    /// Branch remota que a local acompanha; `None` se nunca foi enviada.
    pub upstream: Option<String>,
    /// Até 5 commits, `abc1234 assunto`.
    pub commits: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Safety {
    pub change_count: usize,
    pub changes: Vec<Change>,
    /// Commits que não estão em nenhum remoto. `None` sem remoto configurado.
    pub unpushed: Option<Unpushed>,
    /// HEAD destacado com commits fora de qualquer branch: somem ao remover.
    pub orphan_commits: usize,
    /// Arquivos ignorados (ex.: `.env`) sem cópia igual no checkout principal.
    pub local_files: Vec<String>,
    /// `false` se o tempo ou o tamanho cortaram a conferência dos arquivos.
    pub local_files_complete: bool,
    /// Algo não pôde ser conferido (o diálogo avisa em vez de dizer "seguro").
    pub errors: Vec<String>,
}

/// Lê `git status --porcelain -z` (renomeações trazem o nome antigo depois).
pub fn parse_status(z: &str) -> Vec<Change> {
    let mut list = Vec::new();
    let mut it = z.split('\0').filter(|s| !s.is_empty());
    while let Some(entry) = it.next() {
        if entry.len() < 4 {
            continue;
        }
        let status = entry[..2].to_string();
        if status.contains('R') || status.contains('C') {
            it.next();
        }
        list.push(Change { status, path: entry[3..].to_string() });
    }
    list
}

pub fn is_regenerable(rel: &str) -> bool {
    let is_dir = rel.ends_with('/');
    let mut segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    let name = segs.pop().unwrap_or("");
    let dir_hit = |s: &str| REGENERABLE_DIRS.iter().any(|d| d.eq_ignore_ascii_case(s));
    segs.iter().any(|s| dir_hit(s)) || if is_dir { dir_hit(name) } else { disposable(name) }
}

fn disposable(name: &str) -> bool {
    DISPOSABLE_FILES.iter().any(|f| f.eq_ignore_ascii_case(name))
        || name.rsplit_once('.').is_some_and(|(_, ext)| DISPOSABLE_EXT.iter().any(|e| e.eq_ignore_ascii_case(ext)))
}

/// Veredito de um caminho: `Some(true)` salvo (link, ou igual no principal),
/// `Some(false)` se perde, `None` não deu para conferir.
struct Budget {
    entries: usize,
    bytes: u64,
    until: Instant,
}

impl Budget {
    fn spend(&mut self) -> bool {
        if self.entries == 0 || Instant::now() > self.until {
            return false;
        }
        self.entries -= 1;
        true
    }
}

fn verdict(wt: &Path, main: &Path, budget: &mut Budget) -> Option<bool> {
    if !budget.spend() {
        return None;
    }
    let meta = std::fs::symlink_metadata(wt).ok()?;
    // Remover um link (symlink/junction) não apaga o destino.
    if meta.file_type().is_symlink() || crate::prepare::is_link(wt) {
        return Some(true);
    }
    if meta.is_dir() {
        for entry in std::fs::read_dir(wt).ok()? {
            let entry = entry.ok()?;
            let name = entry.file_name();
            let name_s = name.to_string_lossy();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if (is_dir && REGENERABLE_DIRS.iter().any(|d| d.eq_ignore_ascii_case(&name_s))) || (!is_dir && disposable(&name_s)) {
                continue;
            }
            match verdict(&entry.path(), &main.join(&name), budget) {
                Some(true) => {}
                other => return other,
            }
        }
        return Some(true);
    }
    let Ok(main_meta) = std::fs::metadata(main) else { return Some(false) };
    if !main_meta.is_file() || main_meta.len() != meta.len() {
        return Some(false);
    }
    if meta.len() > MAX_FILE_BYTES || meta.len() * 2 > budget.bytes {
        return None;
    }
    budget.bytes -= meta.len() * 2;
    Some(std::fs::read(wt).ok()? == std::fs::read(main).ok()?)
}

/// Arquivos ignorados pelo git que somem com a worktree e não têm cópia
/// igual no checkout principal (`.env`, configurações locais…).
pub fn local_files(worktree: &Path, main: &Path) -> (Vec<String>, bool) {
    let listing = match git(worktree, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory"]) {
        Ok(l) => l,
        Err(_) => return (vec![], false),
    };
    let mut budget = Budget { entries: MAX_ENTRIES, bytes: MAX_BYTES, until: Instant::now() + DEADLINE };
    let (mut at_risk, mut complete) = (Vec::new(), true);
    for rel in listing.split('\0').filter(|s| !s.is_empty() && !is_regenerable(s)) {
        let clean = rel.trim_end_matches('/');
        match verdict(&worktree.join(clean), &main.join(clean), &mut budget) {
            Some(true) => {}
            Some(false) => at_risk.push(rel.to_string()),
            None => complete = false,
        }
        if at_risk.len() >= MAX_LISTED {
            complete = false;
            break;
        }
    }
    // `.env*` primeiro, depois os mais rasos.
    let rank = |p: &str| if p.rsplit('/').find(|s| !s.is_empty()).is_some_and(|n| n.starts_with(".env")) { 0 } else { 1 };
    at_risk.sort_by(|a, b| rank(a).cmp(&rank(b)).then(a.matches('/').count().cmp(&b.matches('/').count())).then(a.cmp(b)));
    (at_risk, complete)
}

fn count(s: &str) -> usize {
    s.trim().parse().unwrap_or(0)
}

/// Confere o que se perde ao remover a worktree `path` (repo principal `main`).
#[tauri::command(async)]
pub fn worktree_safety(main: String, path: String) -> Safety {
    let (main, wt) = (Path::new(&main), Path::new(&path));
    let mut s = Safety { local_files_complete: true, ..Default::default() };

    match git(wt, &["status", "--porcelain=v1", "-z"]) {
        Ok(z) => {
            let all = parse_status(&z);
            s.change_count = all.len();
            s.changes = all.into_iter().take(MAX_LISTED).collect();
        }
        Err(e) => s.errors.push(format!("Não deu para ler as alterações: {e}")),
    }

    let detached = git(wt, &["symbolic-ref", "-q", "HEAD"]).is_err();
    if detached {
        s.orphan_commits = git(wt, &["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes"]).map(|c| count(&c)).unwrap_or(0);
    } else if !git(wt, &["remote"]).unwrap_or_default().trim().is_empty() {
        let upstream = git(wt, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok().map(|u| u.trim().to_string());
        // Com upstream: o que falta enviar para ele. Sem: o que não está em
        // nenhum remoto (a branch nunca foi enviada).
        let rev = |extra: &[&str]| -> Result<String, String> {
            let mut args = extra.to_vec();
            args.push("HEAD");
            args.push("--not");
            args.push(upstream.as_deref().unwrap_or("--remotes"));
            git(wt, &args)
        };
        match rev(&["rev-list", "--count"]) {
            Ok(c) if count(&c) > 0 => {
                let commits = rev(&["log", "--format=%h %s", "-5"]).unwrap_or_default().lines().map(String::from).collect();
                s.unpushed = Some(Unpushed { count: count(&c), upstream, commits });
            }
            Ok(_) => s.unpushed = Some(Unpushed { upstream, ..Default::default() }),
            Err(e) => s.errors.push(format!("Não deu para comparar com o remoto: {e}")),
        }
    }

    let (files, complete) = local_files(wt, main);
    s.local_files = files;
    s.local_files_complete = complete;
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn run(dir: &Path, args: &[&str]) {
        let mut full = vec!["-c", "user.name=t", "-c", "user.email=t@t"];
        full.extend(args);
        git(dir, &full).unwrap();
    }

    fn setup(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("cw-safety-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (remote, main, wt) = (base.join("remoto.git"), base.join("main"), base.join("wt"));
        std::fs::create_dir_all(&main).unwrap();
        run(&base, &["init", "-q", "--bare", "-b", "main", "remoto.git"]);
        run(&main, &["init", "-q", "-b", "main"]);
        std::fs::write(main.join(".gitignore"), ".env\nnode_modules/\ngerado/\n").unwrap();
        run(&main, &["add", "."]);
        run(&main, &["commit", "-q", "-m", "init"]);
        run(&main, &["remote", "add", "origin", &remote.to_string_lossy()]);
        run(&main, &["push", "-q", "-u", "origin", "main"]);
        run(&main, &["worktree", "add", "-q", "-b", "tarefa", &wt.to_string_lossy()]);
        (base, main, wt)
    }

    #[test]
    fn le_status_z() {
        let list = parse_status(" M a.txt\0R  novo.txt\0velho.txt\0?? pasta/\0");
        assert_eq!(list.len(), 3);
        assert_eq!(list[1], Change { status: "R ".into(), path: "novo.txt".into() });
        assert_eq!(list[2].path, "pasta/");
    }

    #[test]
    fn regeneraveis() {
        assert!(is_regenerable("node_modules/"));
        assert!(is_regenerable("dotNET/Web/bin/"));
        assert!(is_regenerable("x/app.log"));
        assert!(!is_regenerable(".env"));
        assert!(!is_regenerable("gerado/"));
    }

    #[test]
    fn worktree_limpa_e_enviada_e_segura() {
        let (base, main, wt) = setup("limpa");
        run(&wt, &["push", "-q", "-u", "origin", "tarefa"]);
        let s = worktree_safety(main.to_string_lossy().into(), wt.to_string_lossy().into());
        assert_eq!(s.change_count, 0);
        assert_eq!(s.unpushed.as_ref().map(|u| u.count), Some(0));
        assert!(s.local_files.is_empty() && s.local_files_complete && s.errors.is_empty(), "{s:?}");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn acha_o_que_se_perde() {
        let (base, main, wt) = setup("riscos");
        // Commit nunca enviado (branch sem upstream).
        std::fs::write(wt.join("a.txt"), "1").unwrap();
        run(&wt, &["add", "a.txt"]);
        run(&wt, &["commit", "-q", "-m", "primeiro"]);
        // Alteração sem commit.
        std::fs::write(wt.join("b.txt"), "2").unwrap();
        // Ignorados: .env só aqui (perde), gerado/ igual ao principal (salvo),
        // node_modules (regenerável).
        std::fs::write(wt.join(".env"), "SEGREDO=1").unwrap();
        for dir in [&main, &wt] {
            std::fs::create_dir_all(dir.join("gerado")).unwrap();
            std::fs::write(dir.join("gerado/x.cs"), "igual").unwrap();
        }
        std::fs::create_dir_all(wt.join("node_modules/p")).unwrap();
        std::fs::write(wt.join("node_modules/p/i.js"), "x").unwrap();

        let s = worktree_safety(main.to_string_lossy().into(), wt.to_string_lossy().into());
        assert_eq!(s.change_count, 1);
        assert_eq!(s.changes[0].path, "b.txt");
        let u = s.unpushed.as_ref().unwrap();
        assert_eq!((u.count, u.upstream.as_deref()), (1, None));
        assert!(u.commits[0].ends_with("primeiro"));
        assert_eq!(s.local_files, [".env"]);

        // gerado/ diferente do principal passa a contar.
        std::fs::write(wt.join("gerado/x.cs"), "mudou").unwrap();
        let s = worktree_safety(main.to_string_lossy().into(), wt.to_string_lossy().into());
        assert_eq!(s.local_files, [".env", "gerado/"]);

        // Com upstream: conta só o que falta enviar.
        run(&wt, &["push", "-q", "-u", "origin", "tarefa"]);
        run(&wt, &["commit", "-q", "--allow-empty", "-m", "segundo"]);
        let s = worktree_safety(main.to_string_lossy().into(), wt.to_string_lossy().into());
        let u = s.unpushed.unwrap();
        assert_eq!((u.count, u.upstream.as_deref()), (1, Some("origin/tarefa")));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn commits_soltos_em_head_destacado() {
        let (base, main, wt) = setup("solto");
        run(&wt, &["checkout", "-q", "--detach"]);
        run(&wt, &["commit", "-q", "--allow-empty", "-m", "solto"]);
        let s = worktree_safety(main.to_string_lossy().into(), wt.to_string_lossy().into());
        assert_eq!(s.orphan_commits, 1);
        let _ = std::fs::remove_dir_all(base);
    }
}
