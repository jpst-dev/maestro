//! Consultas ao git do projeto e gerenciamento de worktrees.

use std::path::{Path, PathBuf};

use serde::Serialize;

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    // Nunca pede credencial (terminal ou janela): sem acesso, o comando falha na hora.
    let out = crate::hidden_command("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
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

/// Endereço aceito para clonar: https ou ssh, nunca algo que o git leria
/// como opção (`-...`) ou como caminho/protocolo local (`file://`, `ext::`).
pub fn valid_clone_url(url: &str) -> bool {
    let url = url.trim();
    !url.chars().any(char::is_whitespace)
        && (url.starts_with("https://") || url.starts_with("ssh://") || (url.starts_with("git@") && url.contains(':')))
}

/// Clona `url` em `dest` (que não pode existir; a pasta de cima, sim).
/// Sem pedir senha no terminal: usa as credenciais já salvas do git.
#[tauri::command]
pub async fn git_clone(url: String, dest: String) -> Result<String, String> {
    if !valid_clone_url(&url) {
        return Err(format!("Endereço não aceito para clonar: {url} (use https:// ou ssh)"));
    }
    let dest_path = PathBuf::from(&dest);
    if dest_path.exists() {
        return Err(format!("A pasta {dest} já existe"));
    }
    let parent = dest_path.parent().filter(|p| p.is_dir()).ok_or(format!("A pasta de cima de {dest} não existe"))?.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let out = crate::hidden_command("git")
            .args(["clone", "--", url.trim(), &dest])
            .current_dir(parent)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
        if out.status.success() {
            Ok(dest)
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    /// `true` para a pasta principal do repositório.
    pub main: bool,
    /// Pasta da tarefa (`{raiz}` da receita), quando criada por modelo.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    /// Aviso para as notas do preparo (ex.: não deu para atualizar o remoto).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    /// Resolved starting branch, only for a freshly created branch.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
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
            list.push(Worktree { path, branch, main, root: None, warning: None, base: None });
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
///
/// Com `path_template` (ex.: `C:/wt/{tarefa}/{repo}`), a pasta segue o
/// modelo; `task` preenche `{tarefa}` (padrão: `name`).
#[tauri::command]
pub fn worktree_create(
    repo: String,
    name: String,
    branch: Option<String>,
    existing: Option<bool>,
    path_template: Option<String>,
    task: Option<String>,
    base: Option<String>,
) -> Result<Worktree, String> {
    let repo = Path::new(&repo);
    let root = PathBuf::from(git(repo, &["rev-parse", "--show-toplevel"])?);
    let dir = worktrees_dir(&root);
    let template = path_template.filter(|t| !t.trim().is_empty());
    let task = task.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| name.clone());
    let repo_name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let place = |n: u32| -> (PathBuf, Option<PathBuf>) {
        match &template {
            Some(t) => {
                let (p, r) = crate::prepare::resolve_path(t, &task, &repo_name, home.as_deref(), n);
                (p, Some(r))
            }
            None => (dir.join(if n == 1 { name.clone() } else { format!("{name}-{n}") }), None),
        }
    };
    let branch = branch.filter(|b| !b.trim().is_empty()).unwrap_or_else(|| name.clone());
    let existing_branch = existing.unwrap_or(false).then(|| {
        let remotes = git(&root, &["remote"]).unwrap_or_default();
        local_branch_name(&branch, &remotes.lines().collect::<Vec<_>>())
    });
    // Branch nova nasce da informada ou da branch padrão do remoto (atualizada);
    // sem rede ou sem remoto, do HEAD da pasta principal, como antes.
    let mut warning = None;
    let start = if existing_branch.is_none() {
        let has_origin = git(&root, &["remote"]).unwrap_or_default().lines().any(|r| r == "origin");
        if has_origin && git(&root, &["fetch", "-q", "origin"]).is_err() {
            warning = Some("Não deu para atualizar o remoto (git fetch): a branch nasceu do que já estava baixado e pode estar desatualizada.".to_string());
        }
        base.filter(|b| !b.trim().is_empty())
            .map(|b| {
                // Local atrás da remota, ou ausente: usa a remota, que o fetch acabou de atualizar.
                let remote = format!("origin/{b}");
                let has = |r: &str| git(&root, &["rev-parse", "--verify", "--quiet", r]).is_ok();
                let behind = !has(&format!("refs/heads/{b}")) || git(&root, &["merge-base", "--is-ancestor", &b, &remote]).is_ok();
                if has(&format!("refs/remotes/{remote}")) && behind { remote } else { b }
            })
            .or_else(|| git(&root, &["rev-parse", "--verify", "--quiet", "origin/HEAD"]).ok().map(|_| "origin/HEAD".to_string()))
    } else {
        None
    };
    for n in 1..100 {
        let suffix = |s: &str| if n == 1 { s.to_string() } else { format!("{s}-{n}") };
        let (path, task_root) = place(n);
        if path.exists() {
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Não foi possível criar {}: {e}", parent.display()))?;
        }
        let path_str = path.to_string_lossy().into_owned();
        let root_str = task_root.map(|r| r.to_string_lossy().into_owned());
        // Caminhos longos no Windows (repos grandes como o meweb).
        let longpaths: &[&str] = if cfg!(windows) { &["-c", "core.longpaths=true"] } else { &[] };
        if let Some(b) = &existing_branch {
            // `git worktree add <pasta> <branch>` cria a local a partir da remota se precisar.
            git(&root, &[longpaths, &["worktree", "add", &path_str, b]].concat())?;
            return Ok(Worktree { path: path_str, branch: Some(b.clone()), main: false, root: root_str, warning: None, base: None });
        }
        let candidate = suffix(&branch);
        if git(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{candidate}")]).is_ok() {
            continue;
        }
        let from: Vec<&str> = start.iter().map(String::as_str).collect();
        git(&root, &[longpaths, &["worktree", "add", "--no-track", "-b", &candidate, &path_str], &from].concat())?;
        let base = git(&root, &["rev-parse", "--symbolic-full-name", "--verify", "--end-of-options", start.as_deref().unwrap_or("HEAD")])
            .ok().and_then(|reference| {
                let name = reference.strip_prefix("refs/remotes/origin/").or_else(|| reference.strip_prefix("refs/heads/"))?;
                let initial = git(Path::new(&path_str), &["rev-parse", "HEAD"]).ok()?;
                (git(&root, &["rev-parse", "--verify", &reference]).ok()? == initial).then(|| name.to_owned())
            });
        return Ok(Worktree { path: path_str, branch: Some(candidate), main: false, root: root_str, warning, base });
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
///
/// Antes, desfaz os links da receita (`links`), para o git não seguir uma
/// junction e apagar o conteúdo do checkout principal. Depois, apaga a
/// pasta da tarefa (`root`) se tiver ficado vazia.
pub(crate) fn remove_checkout(repo: String, path: String, force: bool, links: Option<Vec<String>>, root: Option<String>) -> Result<(), String> {
    crate::prepare::remove_links(Path::new(&path), &links.unwrap_or_default());
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(&path);
    if let Err(e) = git(Path::new(&repo), &args) {
        // No Windows, um processo que acabou de ser encerrado pode ainda segurar
        // a pasta. O git já tirou a worktree do registro e apagou o que pôde:
        // falta só a pasta, que tentamos apagar por alguns segundos.
        if !e.contains("failed to delete") {
            return Err(e);
        }
        remove_dir_retrying(Path::new(&path)).map_err(|_| format!(
            "O Git pode ter removido parte da worktree. Confira a pasta {path} e salve os arquivos restantes antes de limpar manualmente.\n{e}"
        ))?;
    }
    if let Some(root) = root {
        // Só apaga pastas vazias, subindo de dentro da worktree até a raiz.
        let root = PathBuf::from(root);
        let mut dir = Path::new(&path).parent().map(Path::to_path_buf);
        while let Some(d) = dir {
            if !d.starts_with(&root) || std::fs::remove_dir(&d).is_err() {
                break;
            }
            if d == root {
                break;
            }
            dir = d.parent().map(Path::to_path_buf);
        }
    }
    Ok(())
}

/// Só a pasta vazia pode sobrar. Nunca apagar arquivos que surgiram após o Git.
fn remove_dir_retrying(dir: &Path) -> std::io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::remove_dir(dir) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::DirectoryNotEmpty => return Err(e),
            Err(_) if tries < 10 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            r => return r,
        }
    }
}

/// Situação da branch local de uma sessão cujo PR/MR já entrou.
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BranchCheck {
    /// A branch ainda existe no repositório local.
    pub exists: bool,
    /// Commits da branch que não entraram no PR (depois do último commit dele)
    /// e não estão em nenhum remoto: se perderiam ao apagá-la.
    pub extra: usize,
    /// Até 5 desses commits, `abc1234 assunto`.
    pub commits: Vec<String>,
}

/// Compara a branch local com o último commit do PR (`head`). Com o commit do
/// PR no repositório, o que veio depois dele e não foi enviado conta como
/// fora do PR (merge por squash não deixa os commits na main). Sem ele, conta
/// o que não está em nenhum remoto.
fn branch_outside(repo: &Path, branch: &str, head: &str) -> Result<BranchCheck, String> {
    let r = format!("refs/heads/{branch}");
    if git(repo, &["rev-parse", "--verify", "--quiet", &r]).is_err() {
        return Ok(BranchCheck::default());
    }
    let head_ok = !head.is_empty() && !head.starts_with('-') && git(repo, &["cat-file", "-e", &format!("{head}^{{commit}}")]).is_ok();
    let mut not: Vec<&str> = vec!["--not", "--remotes"];
    if head_ok {
        not.push(head);
    }
    let count: usize = git(repo, &[&["rev-list", "--count", &r][..], &not].concat())?.parse().unwrap_or(0);
    let commits = if count > 0 {
        git(repo, &[&["log", "--format=%h %s", "-5", &r][..], &not].concat())?.lines().map(String::from).collect()
    } else {
        vec![]
    };
    Ok(BranchCheck { exists: true, extra: count, commits })
}

/// Confere se a branch local pode ser apagada depois do merge do PR.
#[tauri::command(async)]
pub fn branch_check(repo: String, branch: String, head: String) -> Result<BranchCheck, String> {
    branch_outside(Path::new(&repo), &branch, &head)
}

/// Apaga a branch local de um PR já mergeado, só se nada nela ficar de fora
/// (confere de novo na hora). `false` se ela já não existia.
#[tauri::command(async)]
pub fn branch_delete_merged(repo: String, branch: String, head: String) -> Result<bool, String> {
    let repo = Path::new(&repo);
    let check = branch_outside(repo, &branch, &head)?;
    if !check.exists {
        return Ok(false);
    }
    if check.extra > 0 {
        return Err(format!("A branch {branch} tem {} commit(s) fora do PR; ela foi mantida.", check.extra));
    }
    // -D: com squash ou rebase o git não vê a branch como mergeada, mas tudo nela está no PR.
    git(repo, &["branch", "-D", "--", &branch])?;
    Ok(true)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn so_clona_https_e_ssh() {
        assert!(valid_clone_url("https://gitlab.miisy.me/meweb/meweb-preferences-api.git"));
        assert!(valid_clone_url("git@gitlab.miisy.me:meweb/meweb.git"));
        assert!(valid_clone_url("ssh://git@host/x.git"));
        for bad in ["--upload-pack=calc", "file:///C:/x", "ext::sh -c x", "C:\\repo", "https://x y", "git@semdoispontos"] {
            assert!(!valid_clone_url(bad), "{bad}");
        }
    }

    pub(crate) fn temp_repo(name: &str) -> PathBuf {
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
        assert_eq!(list[0], Worktree { path: "/r".into(), branch: Some("main".into()), main: true, root: None, warning: None, base: None });
        assert_eq!(list[1].branch.as_deref(), Some("x"));
        assert_eq!(list[2].branch, None);
    }

    #[test]
    #[cfg(windows)]
    fn locked_file_survives_partial_cleanup_with_instructions() {
        use std::os::windows::fs::OpenOptionsExt;
        let repo = temp_repo("locked-file");
        let main = repo.to_string_lossy().into_owned();
        let wt = worktree_create(main.clone(), "locked".into(), None, None, None, None, None).unwrap();
        let file = Path::new(&wt.path).join("keep.txt");
        std::fs::write(&file, "synthetic").unwrap();
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let result = remove_checkout(main, wt.path, true, None, None);
        drop(lock);
        let content = std::fs::read_to_string(&file);
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
        assert_eq!(content.unwrap(), "synthetic");
        let err = result.unwrap_err();
        assert!(err.contains("Confira a pasta"), "{err}");
    }

    #[test]
    fn residual_cleanup_preserves_new_files() {
        let repo = temp_repo("residual");
        let directory = repo.join("recreated");
        std::fs::create_dir(&directory).unwrap();
        let file = directory.join("new.txt");
        std::fs::write(&file, "keep").unwrap();
        assert!(remove_dir_retrying(&directory).is_err() && file.is_file());
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[test]
    fn unconfirmed_process_preserves_the_checkout_even_with_force() {
        let repo = temp_repo("unconfirmed");
        let main = repo.to_string_lossy().into_owned();
        let wt = worktree_create(main.clone(), "busy".into(), None, None, None, None, None).unwrap();
        let sentinel = Path::new(&wt.path).join("keep.txt");
        std::fs::write(&sentinel, "sample").unwrap();
        let result = crate::worktree_close::remove("sample", &Default::default(), "missing", &main, &wt.path, ||
            remove_checkout(main.clone(), wt.path.clone(), true, None, None));
        assert!(result.is_err() && sentinel.is_file());
        std::fs::remove_dir_all(repo.parent().unwrap()).unwrap();
    }

    #[test]
    fn cria_lista_e_remove_worktree() {
        let repo = temp_repo("ciclo");
        let repo_s = repo.to_string_lossy().into_owned();

        let wt = worktree_create(repo_s.clone(), "corrigir-login".into(), None, None, None, None, None).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("corrigir-login"));
        // Compara por componentes: no Windows o git devolve `C:/...` e o
        // resto do caminho vem com `\`.
        assert!(Path::new(&wt.path).ends_with(Path::new("meu-repo.worktrees").join("corrigir-login")), "{}", wt.path);
        assert_eq!(git_branch(wt.path.clone()).as_deref(), Some("corrigir-login"));

        // Mesmo nome de novo: ganha sufixo.
        let wt2 = worktree_create(repo_s.clone(), "corrigir-login".into(), None, None, None, None, None).unwrap();
        assert_eq!(wt2.branch.as_deref(), Some("corrigir-login-2"));

        assert_eq!(worktree_list(repo_s.clone()).unwrap().len(), 3);

        // Com alteração pendente, só remove com force.
        std::fs::write(Path::new(&wt.path).join("novo.txt"), "x").unwrap();
        assert!(worktree_is_dirty(wt.path.clone()).unwrap());
        assert!(remove_checkout(repo_s.clone(), wt.path.clone(), false, None, None).is_err());
        remove_checkout(repo_s.clone(), wt.path.clone(), true, None, None).unwrap();
        assert!(!Path::new(&wt.path).exists());

        // A branch continua existindo.
        assert!(git(&repo, &["rev-parse", "--verify", "corrigir-login"]).is_ok());
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn remove_worktree_ainda_em_uso_por_um_processo_que_esta_saindo() {
        let repo = temp_repo("em-uso");
        let repo_s = repo.to_string_lossy().into_owned();
        let wt = worktree_create(repo_s.clone(), "em-uso".into(), None, None, None, None, None).unwrap();
        // Processo com a worktree como diretório atual, que sai em ~2 s (como o
        // claude logo depois de ser encerrado).
        let mut busy = std::process::Command::new("ping").args(["-n", "3", "127.0.0.1"]).current_dir(&wt.path).stdout(std::process::Stdio::null()).spawn().unwrap();
        remove_checkout(repo_s.clone(), wt.path.clone(), false, None, None).unwrap();
        let _ = busy.wait();
        assert!(!Path::new(&wt.path).exists());
        assert_eq!(worktree_list(repo_s).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn worktree_com_branch_da_empresa_e_branch_existente() {
        let repo = temp_repo("branches");
        let repo_s = repo.to_string_lossy().into_owned();

        // Branch com barra (padrão feature/CHAVE-desc) e pasta com nome simples.
        let wt = worktree_create(repo_s.clone(), "PF-123-login".into(), Some("feature/PF-123-login".into()), None, None, None, None).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feature/PF-123-login"));
        assert!(Path::new(&wt.path).ends_with(Path::new("meu-repo.worktrees").join("PF-123-login")), "{}", wt.path);
        remove_checkout(repo_s.clone(), wt.path.clone(), true, None, None).unwrap();

        // Abrir a branch que já existe, sem criar outra.
        let wt = worktree_create(repo_s.clone(), "PF-123-login".into(), Some("feature/PF-123-login".into()), Some(true), None, None, None).unwrap();
        assert_eq!(wt.branch.as_deref(), Some("feature/PF-123-login"));
        assert_eq!(git_branch(wt.path.clone()).as_deref(), Some("feature/PF-123-login"));

        let branches = git_branches(repo_s.clone()).unwrap();
        assert!(branches.contains(&"main".to_string()) && branches.contains(&"feature/PF-123-login".to_string()), "{branches:?}");
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn branch_nova_nasce_da_branch_padrao_do_remoto() {
        let origin = temp_repo("origem");
        let base = origin.parent().unwrap().join("clone");
        git(origin.parent().unwrap(), &["clone", "-q", &origin.to_string_lossy(), &base.to_string_lossy()]).unwrap();
        // O clone muda para uma feature com um commit a mais.
        git(&base, &["switch", "-q", "-c", "feature/outra"]).unwrap();
        git(&base, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "f"]).unwrap();
        let wt = worktree_create(base.to_string_lossy().into(), "PI-9".into(), Some("feature/PI-9".into()), None, None, None, None).unwrap();
        let head = git(Path::new(&wt.path), &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(head, git(&base, &["rev-parse", "origin/HEAD"]).unwrap());
        assert_eq!(serde_json::to_value(&wt).unwrap()["base"], "main");
        let explicit = worktree_create(base.to_string_lossy().into(), "PI-13".into(), None, None, None, None, Some("origin/main".into())).unwrap();
        assert_eq!(serde_json::to_value(explicit).unwrap()["base"], "main");
        // Sem upstream: nascer da main do remoto não faz a branch acompanhar a main.
        assert!(git(Path::new(&wt.path), &["rev-parse", "--abbrev-ref", "@{u}"]).is_err());

        // Base empilhada: a branch de uma tarefa irmã.
        let wt = worktree_create(base.to_string_lossy().into(), "PI-10".into(), Some("feature/PI-10".into()), None, None, None, Some("feature/outra".into())).unwrap();
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]).unwrap(), git(&base, &["rev-parse", "feature/outra"]).unwrap());

        assert_eq!(serde_json::to_value(&wt).unwrap()["base"], "feature/outra");
        // Base informada com a local atrás da remota: nasce da remota, atualizada.
        git(&origin, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "novo"]).unwrap();
        let wt = worktree_create(base.to_string_lossy().into(), "PI-11".into(), Some("feature/PI-11".into()), None, None, None, Some("main".into())).unwrap();
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]).unwrap(), git(&origin, &["rev-parse", "main"]).unwrap());

        // Base que só existe no remoto (tarefa irmã de outra máquina).
        git(&origin, &["branch", "feature/remota"]).unwrap();
        let wt = worktree_create(base.to_string_lossy().into(), "PI-12".into(), Some("feature/PI-12".into()), None, None, None, Some("feature/remota".into())).unwrap();
        assert_eq!(git(Path::new(&wt.path), &["rev-parse", "HEAD"]).unwrap(), git(&origin, &["rev-parse", "feature/remota"]).unwrap());
        let _ = std::fs::remove_dir_all(origin.parent().unwrap());
    }

    #[test]
    fn avisa_quando_nao_consegue_atualizar_o_remoto() {
        let repo = temp_repo("sem-rede");
        let r = repo.to_string_lossy().into_owned();
        // Sem remoto não há o que atualizar: nada a avisar.
        let wt = worktree_create(r.clone(), "PI-1".into(), Some("feature/PI-1".into()), None, None, None, None).unwrap();
        assert!(wt.warning.is_none());
        let nowhere = repo.parent().unwrap().join("nao-existe").to_string_lossy().into_owned();
        git(&repo, &["remote", "add", "origin", &nowhere]).unwrap();
        let wt = worktree_create(r, "PI-2".into(), Some("feature/PI-2".into()), None, None, None, None).unwrap();
        assert!(wt.warning.unwrap().contains("remoto"));
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn nome_local_de_branch_remota() {
        assert_eq!(local_branch_name("origin/feature/x", &["origin"]), "feature/x");
        assert_eq!(local_branch_name("feature/x", &["origin"]), "feature/x");
    }

    #[test]
    fn worktree_por_modelo_de_pasta_com_junction_segura() {
        let repo = temp_repo("modelo");
        let repo_s = repo.to_string_lossy().into_owned();
        let base = repo.parent().unwrap().join("wt");
        let template = format!("{}/{{tarefa}}/s/{{repo}}", base.to_string_lossy());

        // Pasta do checkout principal que vai ser ligada (fora do git).
        std::fs::create_dir_all(repo.join("packages/lib")).unwrap();
        std::fs::write(repo.join("packages/lib/x.dll"), "pacote").unwrap();

        let wt = worktree_create(repo_s.clone(), "login".into(), Some("feature/PF-9-login".into()), None, Some(template.clone()), Some("PF-9".into()), None).unwrap();
        assert!(Path::new(&wt.path).ends_with(Path::new("PF-9").join("s").join("meu-repo")), "{}", wt.path);
        assert!(Path::new(wt.root.as_deref().unwrap()).ends_with("PF-9"));

        // Mesma tarefa de novo: PF-9-2.
        let wt2 = worktree_create(repo_s.clone(), "login".into(), Some("feature/PF-9-login".into()), None, Some(template), Some("PF-9".into()), None).unwrap();
        assert!(Path::new(&wt2.path).ends_with(Path::new("PF-9-2").join("s").join("meu-repo")), "{}", wt2.path);

        let recipe = crate::prepare::Recipe { link: vec!["packages".into()], ..Default::default() };
        let problems = crate::prepare::apply(&repo, Path::new(&wt.path), &recipe, |_| {});
        assert!(problems.is_empty(), "{problems:?}");
        assert!(crate::prepare::is_link(&Path::new(&wt.path).join("packages")));

        remove_checkout(repo_s.clone(), wt.path.clone(), true, Some(vec!["packages".into()]), wt.root.clone()).unwrap();
        assert!(repo.join("packages/lib/x.dll").exists(), "o checkout principal não pode perder nada");
        assert!(!Path::new(wt.root.as_deref().unwrap()).exists(), "pasta da tarefa vazia é apagada");
        let _ = std::fs::remove_dir_all(repo.parent().unwrap());
    }

    #[test]
    fn apaga_branch_so_sem_nada_fora_do_pr() {
        let base = std::env::temp_dir().join(format!("cw-test-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let c = |dir: &Path, args: &[&str]| git(dir, &[&["-c", "user.name=t", "-c", "user.email=t@t"][..], args].concat()).unwrap();
        c(&base, &["init", "-q", "--bare", "-b", "main", "remoto.git"]);
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        c(&repo, &["init", "-q", "-b", "main"]);
        c(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
        c(&repo, &["remote", "add", "origin", &base.join("remoto.git").to_string_lossy()]);
        c(&repo, &["push", "-q", "-u", "origin", "main"]);
        c(&repo, &["checkout", "-q", "-b", "tarefa"]);
        c(&repo, &["commit", "-q", "--allow-empty", "-m", "do PR"]);
        c(&repo, &["push", "-q", "-u", "origin", "tarefa"]);
        let head = c(&repo, &["rev-parse", "HEAD"]);
        // Merge por squash e a branch remota apagada: o commit do PR só existe aqui.
        c(&repo, &["push", "-q", "origin", "--delete", "tarefa"]);
        c(&repo, &["fetch", "-q", "--prune"]);
        c(&repo, &["commit", "-q", "--allow-empty", "-m", "depois do PR"]);
        c(&repo, &["checkout", "-q", "main"]);
        let (r, b) = (repo.to_string_lossy().to_string(), "tarefa".to_string());

        let check = branch_check(r.clone(), b.clone(), head.clone()).unwrap();
        assert_eq!((check.exists, check.extra), (true, 1));
        assert!(check.commits[0].ends_with("depois do PR"));
        assert!(branch_delete_merged(r.clone(), b.clone(), head.clone()).is_err());
        // Sem o commit do PR conhecido, conta tudo que não está em remoto.
        assert_eq!(branch_check(r.clone(), b.clone(), "0".repeat(40)).unwrap().extra, 2);

        c(&repo, &["branch", "-q", "-f", "tarefa", &head]);
        assert_eq!(branch_check(r.clone(), b.clone(), head.clone()).unwrap().extra, 0);
        assert!(branch_delete_merged(r.clone(), b.clone(), head.clone()).unwrap());
        assert!(!branch_check(r.clone(), b.clone(), head.clone()).unwrap().exists);
        assert!(!branch_delete_merged(r, b, head).unwrap());
        let _ = std::fs::remove_dir_all(base);
    }

}
