//! Consultas ao git do projeto e gerenciamento de worktrees.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Retorna a branch atual da pasta, ou `None` se não for um repositório git.
#[tauri::command]
pub fn git_branch(path: String) -> Option<String> {
    git(Path::new(&path), &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|b| !b.is_empty())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    /// `true` para a pasta principal do repositório.
    pub main: bool,
}

/// Lê a saída de `git worktree list --porcelain`.
pub fn parse_worktrees(porcelain: &str) -> Vec<Worktree> {
    let mut list = Vec::new();
    for block in porcelain.split("\n\n").filter(|b| !b.trim().is_empty()) {
        let mut path = None;
        let mut branch = None;
        let mut bare = false;
        for line in block.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = Some(p.to_string());
            } else if let Some(b) = line.strip_prefix("branch ") {
                branch = Some(b.trim_start_matches("refs/heads/").to_string());
            } else if line == "bare" {
                bare = true;
            }
        }
        if let (Some(path), false) = (path, bare) {
            let main = list.is_empty();
            list.push(Worktree { path, branch, main });
        }
    }
    list
}

#[tauri::command]
pub fn worktree_list(repo: String) -> Result<Vec<Worktree>, String> {
    Ok(parse_worktrees(&git(Path::new(&repo), &["worktree", "list", "--porcelain"])?))
}

/// Pasta onde ficam as worktrees de um repositório: ao lado dele, em
/// `<repo>.worktrees/`, para não sujar o próprio repositório.
fn worktrees_dir(repo: &Path) -> PathBuf {
    let name = repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    repo.with_file_name(format!("{name}.worktrees"))
}

/// Branches locais e remotas do repositório, para o campo "Criar a partir de".
#[tauri::command]
pub fn git_branches(repo: String) -> Result<Vec<String>, String> {
    let out = git(Path::new(&repo), &["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"])?;
    let remotes = git(Path::new(&repo), &["remote"]).unwrap_or_default();
    let remotes: Vec<&str> = remotes.lines().collect();
    Ok(out
        .lines()
        .map(str::trim)
        // `origin/HEAD` aparece como `origin` sozinho.
        .filter(|b| !b.is_empty() && !b.ends_with("/HEAD") && !remotes.contains(b))
        .map(String::from)
        .collect())
}

/// Nome local de uma branch remota (`origin/feature/x` -> `feature/x`).
pub fn local_branch_name(branch: &str, remotes: &[&str]) -> String {
    remotes
        .iter()
        .find_map(|r| branch.strip_prefix(&format!("{r}/")))
        .unwrap_or(branch)
        .to_string()
}

/// Cria uma worktree em `<repo>.worktrees/<name>`.
///
/// - Sem `existing`: cria a branch `branch` (ou `name`) a partir da atual.
///   Se o nome já existir, tenta `-2`, `-3`… na pasta e na branch.
/// - Com `existing`: abre a branch que já existe (local ou remota; uma
///   remota ganha uma branch local de mesmo nome que a acompanha).
#[tauri::command]
pub fn worktree_create(repo: String, name: String, branch: Option<String>, existing: Option<bool>) -> Result<Worktree, String> {
    let repo = Path::new(&repo);
    let root = PathBuf::from(git(repo, &["rev-parse", "--show-toplevel"])?);
    let dir = worktrees_dir(&root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let branch = branch.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| name.clone());
    let existing_branch = existing.unwrap_or(false).then(|| {
        let remotes = git(&root, &["remote"]).unwrap_or_default();
        local_branch_name(&branch, &remotes.lines().collect::<Vec<_>>())
    });
    for n in 1..100 {
        let suffix = |s: &str| if n == 1 { s.to_string() } else { format!("{s}-{n}") };
        let path = dir.join(suffix(&name));
        if path.exists() {
            continue;
        }
        let path_str = path.to_string_lossy().into_owned();
        if let Some(b) = &existing_branch {
            // `git worktree add <pasta> <branch>` cria a local a partir da remota se precisar.
            git(&root, &["worktree", "add", &path_str, b])?;
            return Ok(Worktree { path: path_str, branch: Some(b.clone()), main: false });
        }
        let candidate = suffix(&branch);
        if git(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{candidate}")]).is_ok() {
            continue;
        }
        git(&root, &["worktree", "add", "-b", &candidate, &path_str])?;
        return Ok(Worktree { path: path_str, branch: Some(candidate), main: false });
    }
    Err("Não encontrei um nome livre para a worktree".into())
}

/// `true` se a worktree tem alterações não commitadas.
#[tauri::command]
pub fn worktree_is_dirty(path: String) -> Result<bool, String> {
    Ok(!git(Path::new(&path), &["status", "--porcelain"])?.is_empty())
}

/// Remove a worktree. Com `force`, descarta alterações não commitadas.
/// A branch é mantida, para não perder commits.
#[tauri::command]
pub fn worktree_remove(repo: String, path: String, force: bool) -> Result<(), String> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&path);
    git(Path::new(&repo), &args).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_repo(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("cw-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let repo = base.join("meu-repo");
        std::fs::create_dir_all(&repo).unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"],
        ] {
            git(&repo, &args).unwrap();
        }
        repo
    }

    #[test]
    fn le_lista_de_worktrees() {
        let txt = "worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /r.worktrees/x\nHEAD def\nbranch refs/heads/x\n\nworktree /r.worktrees/y\nHEAD 123\ndetached\n";
        let list = parse_worktrees(txt);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0], Worktree { path: "/r".into(), branch: Some("main".into()), main: true });
        assert_eq!(list[1].branch.as_deref(), Some("x"));
        assert_eq!(list[2].branch, None);
    }

    #[test]
    fn cria_lista_e_remove_worktree() {
        let repo = temp_repo("ciclo");
        let repo_s = repo.to_string_lossy().into_owned();

        let wt = worktree_create(repo_s.clone(), "corrigir-login".into(), None, None).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("corrigir-login"));
        // Compara por componentes: no Windows o git devolve `C:/...` e o
        // resto do caminho vem com `\`.
        assert!(Path::new(&wt.path).ends_with(Path::new("meu-repo.worktrees").join("corrigir-login")), "{}", wt.path);
        assert_eq!(git_branch(wt.path.clone()).as_deref(), Some("corrigir-login"));

        // Mesmo nome de novo: ganha sufixo.
        let wt2 = worktree_create(repo_s.clone(), "corrigir-login".into(), None, None).unwrap();
        assert_eq!(wt2.branch.as_deref(), Some("corrigir-login-2"));

        assert_eq!(worktree_list(repo_s.clone()).unwrap().len(), 3);

        // Com alteração pendente, só remove com force.
        std::fs::write(Path::new(&wt.path).join("novo.txt"), "x").unwrap();
        assert!(worktree_is_dirty(wt.path.clone()).unwrap());
        assert!(worktree_remove(repo_s.clone(), wt.path.clone(), false).is_err());
        worktree_remove(repo_s.clone(), wt.path.clone(), true).unwrap();
        assert!(!Path::new(&wt.path).exists());

        // A branch continua existindo.
        assert!(git(&repo, &["rev-parse", "--verify", "corrigir-login"]).is_ok());
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn worktree_com_branch_da_empresa_e_branch_existente() {
        let repo = temp_repo("branches");
        let repo_s = repo.to_string_lossy().into_owned();

        // Branch com barra (padrão feature/CHAVE-desc) e pasta com nome simples.
        let wt = worktree_create(repo_s.clone(), "PF-123-login".into(), Some("feature/PF-123-login".into()), None).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feature/PF-123-login"));
        assert!(Path::new(&wt.path).ends_with(Path::new("meu-repo.worktrees").join("PF-123-login")), "{}", wt.path);
        worktree_remove(repo_s.clone(), wt.path.clone(), true).unwrap();

        // Abrir a branch que já existe, sem criar outra.
        let wt = worktree_create(repo_s.clone(), "PF-123-login".into(), Some("feature/PF-123-login".into()), Some(true)).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feature/PF-123-login"));
        assert_eq!(git_branch(wt.path.clone()).as_deref(), Some("feature/PF-123-login"));

        let branches = git_branches(repo_s.clone()).unwrap();
        assert!(branches.contains(&"main".to_string()) && branches.contains(&"feature/PF-123-login".to_string()), "{branches:?}");
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn nome_local_de_branch_remota() {
        assert_eq!(local_branch_name("origin/feature/x", &["origin"]), "feature/x");
        assert_eq!(local_branch_name("feature/x", &["origin"]), "feature/x");
    }
}
