//! Entregar o trabalho da sessão sem sair do app: commit, push e abrir o PR
//! (GitHub) ou o MR (GitLab) da branch.
//!
//! O MR do GitLab nasce do próprio push (`git push -o merge_request.create`),
//! com a credencial do git da pessoa. Assim o token do app continua só de
//! leitura (`read_api`). No GitHub o PR é criado pela API com o token do
//! cofre; sem token ou sem permissão, o app abre a página de comparação já
//! preenchida no navegador.

use std::process::Command;

use serde::Serialize;
use serde_json::{json, Value};

use crate::{github, gitlab, review};

fn git(root: &str) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(root).env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Roda o git e devolve stdout + stderr juntos (o push escreve no stderr).
fn run(root: &str, args: &[&str]) -> Result<String, String> {
    let out = git(root).args(args).output().map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text)
    } else {
        let msg = text.trim();
        Err(if msg.is_empty() { format!("git {} falhou", args.first().unwrap_or(&"")) } else { msg.to_string() })
    }
}

/// O que a tela de entrega precisa saber do repositório.
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShipInfo {
    /// "github", "gitlab" ou None (remoto de outro lugar ou sem remoto).
    pub provider: Option<&'static str>,
    /// Branches do `origin` (sem o prefixo), para escolher o destino.
    pub branches: Vec<String>,
    /// Branch padrão do remoto (`origin/HEAD`).
    pub remote_default: Option<String>,
    /// Nome do repositório (último pedaço do remoto), para regras por repo.
    pub repo: Option<String>,
    /// Linhas adicionadas/removidas desde o último commit (sem os arquivos novos).
    pub added: u64,
    pub removed: u64,
    /// Assunto do último commit, para sugerir o título do PR.
    pub last_subject: Option<String>,
}

/// Soma `git diff --numstat` (binários contam zero).
pub fn sum_numstat(out: &str) -> (u64, u64) {
    out.lines().fold((0, 0), |(a, r), line| {
        let mut it = line.split('\t');
        let add = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
        let rem = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
        (a + add, r + rem)
    })
}

/// Branches de `git for-each-ref refs/remotes/origin`, sem `origin/` e sem `HEAD`.
pub fn remote_branches(out: &str) -> Vec<String> {
    let mut list: Vec<String> = out
        .lines()
        .map(str::trim)
        .filter_map(|l| l.strip_prefix("origin/"))
        .filter(|b| !b.is_empty() && *b != "HEAD")
        .map(String::from)
        .collect();
    list.sort();
    list.dedup();
    list
}

#[tauri::command]
pub async fn ship_info(root: String, github_url: String, gitlab_url: String) -> Result<ShipInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut info = ShipInfo::default();
        if let Some(remote) = review::origin(&root) {
            info.provider = review::provider_for(remote.trim(), &github_url, &gitlab_url).map(|(p, _)| p);
            info.repo = gitlab::parse_remote(remote.trim()).and_then(|(_, project)| project.rsplit('/').next().map(String::from));
        }
        if let Ok(out) = run(&root, &["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin"]) {
            info.branches = remote_branches(&out);
        }
        info.remote_default = run(&root, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
            .ok()
            .and_then(|s| s.trim().strip_prefix("origin/").map(String::from));
        if let Ok(out) = run(&root, &["diff", "HEAD", "--numstat"]) {
            (info.added, info.removed) = sum_numstat(&out);
        }
        info.last_subject = run(&root, &["log", "-1", "--format=%s"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Índice temporário com o que vai no commit, sem tocar no índice da pessoa, e
/// a árvore que o commit teria.
struct Staged {
    index: std::path::PathBuf,
    tree: String,
    /// Só os arquivos escolhidos, com os nomes antigos dos renomeados.
    paths: Option<Vec<String>>,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.index);
    }
}

fn git_with_index(root: &str, index: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let out = git(root).env("GIT_INDEX_FILE", index).args(args).output().map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(text)
    } else {
        Err(if text.trim().is_empty() { format!("git {} falhou", args.first().unwrap_or(&"")) } else { text.trim().to_string() })
    }
}

/// Caminho de um arquivo dentro do `.git` (certo também numa worktree).
fn git_path(root: &str, name: &str) -> Result<std::path::PathBuf, String> {
    let path = std::path::PathBuf::from(run(root, &["rev-parse", "--git-path", name])?.trim());
    Ok(if path.is_absolute() { path } else { std::path::Path::new(root).join(path) })
}

/// O git na raiz da pasta de trabalho: os caminhos do status partem dela, não da pasta da sessão.
fn git_top(root: &str) -> Result<Command, String> {
    let top = run(root, &["rev-parse", "--show-toplevel"])?;
    Ok(git(top.trim_end_matches(['\r', '\n'])))
}

/// Caminhos do commit na entrada do git, sem interpretar `*`, `[` ou `:` e sem
/// o limite de tamanho da linha de comando do Windows.
fn git_on_paths(root: &str, index: Option<&std::path::Path>, args: &[&str], paths: &[String]) -> Result<(), String> {
    let mut cmd = git_top(root)?;
    cmd.env("GIT_LITERAL_PATHSPECS", "1").args(args).args(["--pathspec-from-file=-", "--pathspec-file-nul"]);
    git_with_input(cmd, index, paths.join("\0").as_bytes())
}

/// Roda o git com `input` na entrada padrão.
fn git_with_input(mut cmd: Command, index: Option<&std::path::Path>, input: &[u8]) -> Result<(), String> {
    use std::io::Write;
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    let mut child = cmd
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    let sent = child.stdin.take().map(|mut stdin| stdin.write_all(input));
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    match sent {
        Some(Err(e)) => Err(format!("Não foi possível preparar o commit: {e}")),
        _ => Ok(()),
    }
}

/// Os arquivos escolhidos e, para os renomeados, também o nome antigo: sem ele
/// o commit ficaria com os dois.
fn with_renames(root: &str, paths: &[String]) -> Result<Vec<String>, String> {
    if git_path(root, "MERGE_HEAD")?.exists() {
        return Err("Há um merge em andamento. O commit precisa levar todos os arquivos.".into());
    }
    let status = crate::files::status_output(root)?;
    if !status.status.success() {
        return Err("Não foi possível conferir as alterações antes do commit.".into());
    }
    let mut list = paths.to_vec();
    list.extend(crate::files::rename_sources(&status.stdout).into_iter().filter(|(new, _)| paths.contains(new)).map(|(_, old)| old));
    Ok(list)
}

/// As entradas destes arquivos no índice, no formato que `update-index --index-info` lê.
fn index_entries(root: &str, index: &std::path::Path, paths: &[String]) -> Result<Vec<u8>, String> {
    let out = git_top(root)?
        .env("GIT_INDEX_FILE", index)
        .args(["ls-files", "--stage", "-z"])
        .output()
        .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let paths: std::collections::HashSet<&[u8]> = paths.iter().map(|p| p.as_bytes()).collect();
    // "<modo> <hash> <estágio>\t<caminho>\0"
    let picked = |entry: &&[u8]| {
        let Some(tab) = entry.iter().position(|b| *b == b'\t') else { return false };
        // Em conflito (estágios 1 a 3) não há um modo escolhido: vale o último commit.
        entry[..tab].ends_with(b" 0") && paths.contains(&entry[tab + 1..entry.len() - 1])
    };
    Ok(out.stdout.split_inclusive(|b| *b == 0).filter(picked).collect::<Vec<_>>().concat())
}

/// Nomes antigos dos arquivos do commit em que só mudou a caixa das letras (`a.txt` virou
/// `A.txt`), no formato que `update-index --index-info` lê para apagar. Num disco que não
/// diferencia a caixa, o nome antigo ainda "existe": o `add` o manteria ao lado do novo.
fn case_renames(root: &str, index: &std::path::Path, paths: &[String]) -> Result<Vec<(String, String)>, String> {
    let (gone, kept): (Vec<_>, Vec<_>) = staged_files(root, index)?.into_iter().partition(|f| f.id.starts_with("000000 "));
    if gone.is_empty() || kept.is_empty() {
        return Ok(Vec::new());
    }
    let kept: std::collections::HashMap<String, String> = kept.into_iter().map(|f| (f.path.to_lowercase(), f.path)).collect();
    let top = run(root, &["rev-parse", "--show-toplevel"])?;
    let real = |path: &str| std::path::Path::new(top.trim_end_matches(['\r', '\n'])).join(path).canonicalize().ok();
    Ok(gone
        .into_iter()
        .filter(|old| {
            kept.get(&old.path.to_lowercase()).is_some_and(|new| {
                (paths.contains(&old.path) || paths.contains(new)) && real(&old.path).is_some_and(|file| real(new) == Some(file))
            })
        })
        .map(|old| (format!("{}\t{}\0", old.id, old.path), old.path))
        .collect())
}

/// Prepara o commit num índice à parte. `paths`: só estes arquivos, a partir
/// do último commit; sem eles, tudo o que mudou.
fn stage(root: &str, paths: Option<&[String]>) -> Result<Staged, String> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let real = git_path(root, "index")?;
    // Um índice por chamada: marcar e desmarcar arquivos confere de novo antes de a anterior acabar.
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let index = git_path(root, &format!("maestro-index-{}-{n}", std::process::id()))?;
    let mut staged = Staged { index, tree: String::new(), paths: None };
    // Parte do índice atual (mais rápido e respeita o que já está preparado).
    if real.exists() {
        std::fs::copy(&real, &staged.index).map_err(|e| format!("Não deu para preparar o commit: {e}"))?;
    }
    match paths {
        None => {
            git_with_index(root, &staged.index, &["add", "-A"])?;
        }
        Some(paths) => {
            let mut paths = with_renames(root, paths)?;
            let head = run(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok();
            // Os nomes antigos saem antes de os novos entrarem, e ficam fora do `add`.
            let (removals, old): (Vec<_>, Vec<_>) = case_renames(root, &staged.index, &paths)?.into_iter().unzip();
            let entries = [removals.concat().into_bytes(), index_entries(root, &staged.index, &paths)?].concat();
            paths.retain(|p| !old.contains(p));
            git_with_index(root, &staged.index, if head { &["read-tree", "--reset", "HEAD"] } else { &["read-tree", "--empty"] })?;
            // O `add` troca o conteúdo pelo da pasta, mas com `core.fileMode=false` (o padrão no
            // Windows) tira do índice a permissão de execução. Sem isto, valeria a do último commit.
            let mut update = git_top(root)?;
            update.args(["update-index", "-z", "--index-info"]);
            git_with_input(update, Some(&staged.index), &entries)?;
            // Sem nenhum caminho, o `add -A` levaria a pasta inteira.
            if !paths.is_empty() {
                git_on_paths(root, Some(&staged.index), &["add", "-A"], &paths)?;
            }
            paths.extend(old);
            staged.paths = Some(paths);
        }
    }
    staged.tree = git_with_index(root, &staged.index, &["write-tree"])?.trim().to_string();
    Ok(staged)
}

/// Um arquivo do commit e o conteúdo dele no índice preparado (modo e hash do Git).
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct SnapshotFile {
    pub path: String,
    pub id: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct Snapshot {
    pub tree: String,
    pub files: Vec<SnapshotFile>,
}

/// O que muda em cada arquivo entre o último commit e o índice preparado.
/// Um renomeado aparece como o nome antigo apagado e o novo incluído.
fn staged_files(root: &str, index: &std::path::Path) -> Result<Vec<SnapshotFile>, String> {
    let out = git(root)
        .env("GIT_INDEX_FILE", index)
        .args(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-relative"])
        .output()
        .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.split('\0');
    let mut files = Vec::new();
    // ":<modo antigo> <modo novo> <hash antigo> <hash novo> <estado>" e, no campo seguinte, o caminho.
    while let (Some(meta), Some(path)) = (parts.next(), parts.next()) {
        let fields: Vec<&str> = meta.split(' ').collect();
        let [_, mode, _, hash, _] = fields[..] else {
            return Err("O Git devolveu uma lista que o app não entende.".into());
        };
        files.push(SnapshotFile { path: path.to_string(), id: format!("{mode} {hash}") });
    }
    Ok(files)
}

/// O conteúdo exato que o commit teria agora: o hash da árvore do Git e o de
/// cada arquivo. A tela guarda isso na conferência e o commit recusa se a
/// árvore mudar. O hash por arquivo compara leituras de seleções diferentes.
#[tauri::command]
pub async fn ship_snapshot(root: String, paths: Option<Vec<String>>) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let staged = stage(&root, paths.as_deref())?;
        Ok(Snapshot { tree: staged.tree.clone(), files: staged_files(&root, &staged.index)? })
    })
        .await
        .map_err(|e| e.to_string())?
}

/// Commita o que foi conferido (inclusive arquivos novos). Devolve o hash curto.
/// `expected`: a lista inteira que estava na tela. `paths`: só os arquivos
/// marcados (sem ele, todos). `tree`: o conteúdo de `ship_snapshot` para essa
/// escolha; sem ele, ou se mudou, não commita.
#[tauri::command]
pub async fn git_commit_all(root: String, message: String, expected: Vec<String>, tree: Option<String>, paths: Option<Vec<String>>) -> Result<String, String> {
    let tree = tree.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).ok_or(NOT_CHECKED)?;
    tauri::async_runtime::spawn_blocking(move || commit(&root, &message, &expected, &tree, paths.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

const NOT_CHECKED: &str = "A conferência dos arquivos não terminou. Espere um instante e tente de novo.";

fn commit(root: &str, message: &str, expected: &[String], tree: &str, paths: Option<&[String]>) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Escreva a mensagem do commit.".into());
    }
    if paths.is_some_and(|p| p.is_empty()) {
        return Err("Marque pelo menos um arquivo.".into());
    }
    // A pessoa conferiu uma lista de arquivos: se o conjunto mudou desde
    // então (o Claude criou ou apagou algo), não commita às cegas.
    check_files(&crate::files::status_output(root)?, expected)?;
    // Prepara num índice à parte: se o conteúdo mudou desde a conferência,
    // nada é commitado e o índice da pessoa fica como estava.
    let staged = stage(root, paths)?;
    if tree != staged.tree {
        return Err(FILES_CHANGED.into());
    }
    // Commita exatamente o que foi conferido, mesmo se algo mudar agora.
    git_with_index(root, &staged.index, &["commit", "-q", "-m", message.trim()])?;
    match &staged.paths {
        // Deu certo: o índice da pessoa passa a ser o do commit (igual a `add -A` + commit).
        None => {
            let _ = std::fs::copy(&staged.index, git_path(root, "index")?);
        }
        // Só os arquivos do commit saem do índice; o resto que ela preparou fica.
        Some(paths) => {
            let _ = git_on_paths(root, None, &["reset", "-q"], paths);
        }
    }
    Ok(run(root, &["rev-parse", "--short", "HEAD"])?.trim().to_string())
}

/// Começo do erro quando os arquivos mudaram depois da conferência (a tela relê a lista).
pub const FILES_CHANGED: &str = "Os arquivos mudaram desde que você conferiu. Confira de novo antes de commitar.";

fn check_files(status: &std::process::Output, expected: &[String]) -> Result<(), String> {
    if !status.status.success() {
        return Err("Não foi possível conferir as alterações antes do commit.".into());
    }
    let now = crate::files::parse_status(&status.stdout)?;
    let mut a: Vec<&str> = now.iter().map(|c| c.path.as_str()).collect();
    let mut b: Vec<&str> = expected.iter().map(String::as_str).collect();
    a.sort_unstable();
    b.sort_unstable();
    if a != b {
        return Err(FILES_CHANGED.into());
    }
    Ok(())
}

/// Envia a branch atual ao `origin` (cria a branch remota se precisar).
/// `commit`: o commit que acabou de ser feito; se o HEAD não for mais ele, não envia.
#[tauri::command]
pub async fn git_push(root: String, branch: String, commit: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || push(&root, &branch, &[], commit.as_deref()).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

/// Confere, logo antes de enviar, que a pasta está mesmo na branch que a tela
/// mostrou (e no commit esperado). Devolve o hash completo a enviar.
fn checked_head(root: &str, branch: &str, commit: Option<&str>) -> Result<String, String> {
    let current = run(root, &["symbolic-ref", "-q", "--short", "HEAD"]).map(|s| s.trim().to_string()).unwrap_or_default();
    if current.is_empty() {
        return Err(format!("A pasta está sem branch (HEAD destacado), então nada foi enviado para {branch}. Volte para a branch no terminal e tente de novo."));
    }
    if current != branch {
        return Err(format!("A pasta está na branch {current}, não em {branch}. Nada foi enviado. Feche e abra a entrega de novo para usar a branch certa."));
    }
    let head = run(root, &["rev-parse", "--verify", "HEAD^{commit}"])?.trim().to_string();
    if let Some(expected) = commit.map(str::trim).filter(|c| !c.is_empty()) {
        let expected = run(root, &["rev-parse", "--verify", &format!("{expected}^{{commit}}")]).map(|s| s.trim().to_string()).unwrap_or_default();
        if expected != head {
            return Err("A branch andou depois do commit (outro commit entrou). Nada foi enviado: confira antes de enviar.".into());
        }
    }
    Ok(head)
}

fn push(root: &str, branch: &str, options: &[String], commit: Option<&str>) -> Result<String, String> {
    if branch.trim().is_empty() || branch.starts_with('-') {
        return Err("Branch inválida.".into());
    }
    let head = checked_head(root, branch, commit)?;
    let mut args: Vec<String> = vec!["push".into(), "-u".into()];
    for o in options {
        args.push("-o".into());
        args.push(o.clone());
    }
    args.push("origin".into());
    // Envia o commit conferido, não o HEAD do momento do push.
    args.push(format!("{head}:refs/heads/{branch}"));
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run(root, &refs).map_err(|e| format!("O push falhou: {e}"))
}

/// Opções de push que fazem o GitLab abrir o MR. Opção de push não aceita
/// quebra de linha; na descrição ela vira `<br>` (o GitLab mostra igual).
pub fn gitlab_push_options(target: &str, title: &str, body: &str, draft: bool) -> Vec<String> {
    let clean = |s: &str| s.replace(['\r', '\n'], " ").trim().to_string();
    let mut list = vec!["merge_request.create".to_string(), format!("merge_request.target={}", clean(target))];
    if !title.trim().is_empty() {
        list.push(format!("merge_request.title={}", clean(title)));
    }
    let body = body.trim().replace("\r\n", "\n").replace('\n', "<br>");
    if !body.is_empty() {
        list.push(format!("merge_request.description={body}"));
    }
    if draft {
        list.push("merge_request.draft".into());
    }
    list
}

/// Link do MR na saída do push ("View merge request for x: https://…/-/merge_requests/12").
pub fn find_mr_url(output: &str) -> Option<String> {
    output
        .split_whitespace()
        .find(|w| w.starts_with("http") && w.contains("/merge_requests/") && w.rsplit('/').next().is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty()))
        .map(String::from)
}

/// Página "novo MR" do GitLab já preenchida (quando o push não criou).
pub fn gitlab_new_url(base_url: &str, project: &str, branch: &str, target: &str, title: &str) -> String {
    let e = gitlab::encode;
    format!(
        "{}/{project}/-/merge_requests/new?merge_request%5Bsource_branch%5D={}&merge_request%5Btarget_branch%5D={}&merge_request%5Btitle%5D={}",
        base_url.trim_end_matches('/'),
        e(branch),
        e(target),
        e(title)
    )
}

/// Página de comparação do GitHub, com o formulário do PR aberto e preenchido.
pub fn github_compare_url(base_url: &str, repo: &str, branch: &str, target: &str, title: &str, body: &str) -> String {
    let e = github::encode;
    let base = if gitlab::host_of(base_url) == "github.com" { "https://github.com".to_string() } else { base_url.trim_end_matches('/').to_string() };
    // Na URL, a branch vai com "/" mesmo (o GitHub entende).
    let path = |b: &str| b.split('/').map(e).collect::<Vec<_>>().join("/");
    let mut url = format!("{base}/{repo}/compare/{}...{}?expand=1&title={}", path(target), path(branch), e(title));
    if !body.trim().is_empty() {
        url.push_str(&format!("&body={}", e(body)));
    }
    url
}

/// Resultado de abrir o PR/MR.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    /// Link do PR/MR, ou da página para terminar de abrir no navegador.
    pub url: Option<String>,
    /// true: o PR/MR já existe; false: falta confirmar na página do link.
    pub created: bool,
    /// Por que não deu para criar direto (mostrado à pessoa).
    pub note: Option<String>,
}

/// Envia a branch e abre o PR/MR para `target`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn change_request_open(
    root: String,
    github_url: String,
    gitlab_url: String,
    branch: String,
    target: String,
    title: String,
    body: String,
    draft: bool,
    commit: Option<String>,
) -> Result<Opened, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if target.trim().is_empty() {
            return Err("Escolha a branch de destino.".into());
        }
        if target == branch {
            return Err("A branch de destino é a própria branch da sessão.".into());
        }
        let remote = review::origin(&root).ok_or("O repositório não tem remoto origin.")?;
        match review::provider_for(remote.trim(), &github_url, &gitlab_url) {
            Some(("gitlab", project)) => {
                let out = push(&root, &branch, &gitlab_push_options(&target, &title, &body, draft), commit.as_deref())?;
                Ok(match find_mr_url(&out) {
                    Some(url) => Opened { url: Some(url), created: true, note: None },
                    None => Opened {
                        url: Some(gitlab_new_url(&gitlab_url, &project, &branch, &target, &title)),
                        created: false,
                        note: Some("A branch foi enviada, mas o GitLab não abriu o MR pelo push (talvez já exista um). Confira na página.".into()),
                    },
                })
            }
            Some((_, repo)) => {
                push(&root, &branch, &[], commit.as_deref())?;
                let fallback = |note: String| Opened {
                    url: Some(github_compare_url(&github_url, &repo, &branch, &target, &title, &body)),
                    created: false,
                    note: Some(note),
                };
                let token = match github::stored_token(&github_url) {
                    Ok(t) => t,
                    Err(_) => return Ok(fallback("Sem token do GitHub no app: termine de abrir o PR na página.".into())),
                };
                let payload = json!({ "title": title.trim(), "head": branch, "base": target, "body": body.trim(), "draft": draft });
                match github::post(&github_url, &token, &format!("/repos/{repo}/pulls"), &payload) {
                    Ok((201, pr)) => Ok(Opened { url: pr["html_url"].as_str().map(String::from), created: true, note: None }),
                    Ok((422, err)) if already_exists(&err) => {
                        let pr = github::pull_request(&github_url, &token, &repo, &branch)?;
                        Ok(Opened { url: pr.map(|p| p.web_url), created: true, note: Some("Já existia um PR desta branch.".into()) })
                    }
                    Ok((code, err)) => Ok(fallback(format!(
                        "O GitHub não criou o PR ({code}{}). Termine na página.",
                        err["message"].as_str().map(|m| format!(": {m}")).unwrap_or_default()
                    ))),
                    Err(e) => Ok(fallback(format!("{e}. Termine de abrir o PR na página."))),
                }
            }
            None => Err("O remoto não é do GitHub nem do GitLab configurados em Conexões.".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn already_exists(err: &Value) -> bool {
    err["errors"]
        .as_array()
        .is_some_and(|l| l.iter().any(|e| e["message"].as_str().is_some_and(|m| m.contains("already exists"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soma_linhas_e_lista_branches() {
        assert_eq!(sum_numstat("3\t1\ta.rs\n-\t-\timg.png\n10\t0\tb.rs\n"), (13, 1));
        assert_eq!(remote_branches("origin/HEAD\norigin/master\norigin/develop\norigin\n"), vec!["develop", "master"]);
    }

    #[test]
    fn opcoes_de_push_do_gitlab() {
        let o = gitlab_push_options("master", "ME.PRO PI-1 - Ajusta\nfrete", "Card: x\nlinha 2", true);
        assert_eq!(
            o,
            vec![
                "merge_request.create",
                "merge_request.target=master",
                "merge_request.title=ME.PRO PI-1 - Ajusta frete",
                "merge_request.description=Card: x<br>linha 2",
                "merge_request.draft"
            ]
        );
        assert_eq!(gitlab_push_options("develop", "", " ", false), vec!["merge_request.create", "merge_request.target=develop"]);
    }

    #[test]
    fn acha_o_link_do_mr_na_saida_do_push() {
        let out = "remote: \nremote: View merge request for feature/PI-1:\nremote:   https://gitlab.miisy.me/meweb/meweb/-/merge_requests/41089\nremote: \nTo gitlab.miisy.me:meweb/meweb.git\n";
        assert_eq!(find_mr_url(out).as_deref(), Some("https://gitlab.miisy.me/meweb/meweb/-/merge_requests/41089"));
        // A sugestão de criar (sem número) não conta.
        assert_eq!(find_mr_url("remote: https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=x"), None);
    }

    #[test]
    fn links_de_fallback() {
        assert_eq!(
            gitlab_new_url("https://gitlab.com/", "g/r", "feature/PI-1", "master", "ME.PRO PI-1 - X"),
            "https://gitlab.com/g/r/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2FPI-1&merge_request%5Btarget_branch%5D=master&merge_request%5Btitle%5D=ME.PRO%20PI-1%20-%20X"
        );
        assert_eq!(
            github_compare_url("https://github.com", "a/b", "feature/x y", "main", "T", ""),
            "https://github.com/a/b/compare/main...feature/x%20y?expand=1&title=T"
        );
    }

    #[test]
    fn commit_push_e_mr_num_remoto_local() {
        let base = std::env::temp_dir().join(format!("cw-ship-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let origin = base.join("origin.git");
        let work = base.join("work");
        let o = origin.to_string_lossy().to_string();
        let w = work.to_string_lossy().to_string();
        run(base.to_str().unwrap(), &["init", "-q", "--bare", &o]).unwrap();
        run(base.to_str().unwrap(), &["clone", "-q", &o, &w]).unwrap();
        run(&w, &["config", "user.name", "t"]).unwrap();
        run(&w, &["config", "user.email", "t@t"]).unwrap();
        // A pasta fica na branch da sessão: o push confere isso antes de enviar.
        run(&w, &["checkout", "-q", "-b", "feature/PI-1"]).unwrap();
        std::fs::write(work.join("a.txt"), "1\n").unwrap();
        assert!(tauri::async_runtime::block_on(git_commit_all(w.clone(), " ".into(), vec![], Some("x".into()), None)).is_err());
        // Conferiu só a.txt, mas apareceu b.txt depois: não commita nada.
        std::fs::write(work.join("b.txt"), "x\n").unwrap();
        let snapshot = || tauri::async_runtime::block_on(ship_snapshot(w.clone(), None)).unwrap().tree;
        let first = |tree| tauri::async_runtime::block_on(git_commit_all(w.clone(), "primeiro".into(), vec!["a.txt".into()], tree, None));
        assert_eq!(first(Some(snapshot())).unwrap_err(), FILES_CHANGED);
        assert!(run(&w, &["rev-parse", "--verify", "HEAD"]).is_err());
        assert!(run(&w, &["diff", "--cached", "--name-only"]).unwrap().trim().is_empty());
        std::fs::remove_file(work.join("b.txt")).unwrap();
        // Sem a conferência do conteúdo (ainda pendente, ou falhou) não commita.
        assert_eq!(first(None).unwrap_err(), NOT_CHECKED);
        assert_eq!(first(Some(" ".into())).unwrap_err(), NOT_CHECKED);
        assert!(run(&w, &["rev-parse", "--verify", "HEAD"]).is_err());
        let sha = first(Some(snapshot())).unwrap();
        assert!(!sha.is_empty());
        tauri::async_runtime::block_on(git_push(w.clone(), "feature/PI-1".into(), Some(sha.clone()))).unwrap();
        assert!(run(&o, &["rev-parse", "--verify", "refs/heads/feature/PI-1"]).is_ok());
        std::fs::write(work.join("a.txt"), "1\n2\n3\n").unwrap();
        let info = tauri::async_runtime::block_on(ship_info(w.clone(), "https://github.com".into(), "https://gitlab.com".into())).unwrap();
        assert_eq!((info.added, info.removed, info.provider), (2, 0, None));
        assert_eq!(info.branches, vec!["feature/PI-1"]);
        assert_eq!(info.last_subject.as_deref(), Some("primeiro"));
        // Remoto que não é GitHub nem GitLab: avisa em vez de empurrar às cegas.
        let err = tauri::async_runtime::block_on(change_request_open(
            w.clone(),
            "https://github.com".into(),
            "https://gitlab.com".into(),
            "feature/PI-1".into(),
            "main".into(),
            "t".into(),
            "".into(),
            false,
            None,
        ))
        .unwrap_err();
        assert!(err.contains("nem do GitLab"));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Repositório descartável com um remoto local e um commit na branch `topic`.
    fn sandbox(name: &str) -> (String, String) {
        let base = std::env::temp_dir().join(format!("maestro-ship-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let remote = base.join("remote.git");
        let work = base.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let sh = |dir: &std::path::Path, args: &[&str]| {
            let ok = Command::new("git").current_dir(dir).args(args).output().unwrap();
            assert!(ok.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&ok.stderr));
        };
        sh(&base, &["init", "-q", "--bare", remote.to_str().unwrap()]);
        sh(&work, &["init", "-q", "-b", "topic"]);
        sh(&work, &["config", "user.email", "t@t"]);
        sh(&work, &["config", "user.name", "t"]);
        sh(&work, &["remote", "add", "origin", remote.to_str().unwrap()]);
        std::fs::write(work.join("a.txt"), "1").unwrap();
        sh(&work, &["add", "-A"]);
        sh(&work, &["commit", "-q", "-m", "um"]);
        (work.to_string_lossy().to_string(), remote.to_string_lossy().to_string())
    }

    #[test]
    fn snapshot_identifies_each_file_whatever_the_selection() {
        let (work, _) = sandbox("snapshot-files");
        let dir = std::path::Path::new(&work);
        let read = |paths: Option<&[&str]>| {
            let paths = paths.map(|p| p.iter().map(|s| s.to_string()).collect());
            tauri::async_runtime::block_on(ship_snapshot(work.clone(), paths)).unwrap()
        };
        let id = |s: &Snapshot, path: &str| s.files.iter().find(|f| f.path == path).map(|f| f.id.clone());
        std::fs::write(dir.join("a.txt"), "2").unwrap();
        std::fs::write(dir.join("é b.bin"), [0u8, 1]).unwrap();
        let all = read(None);
        assert_eq!(all.files.len(), 2);
        let only = read(Some(&["a.txt"]));
        assert_eq!(only.files.len(), 1);
        assert_ne!(only.tree, all.tree);
        assert_eq!(id(&only, "a.txt"), id(&all, "a.txt"));

        // Mesma contagem de linhas (ou nenhuma, no binário), outro conteúdo.
        std::fs::write(dir.join("a.txt"), "3").unwrap();
        std::fs::write(dir.join("é b.bin"), [0u8, 2]).unwrap();
        assert_ne!(id(&read(Some(&["a.txt"])), "a.txt"), id(&all, "a.txt"));
        let later = read(Some(&["é b.bin"]));
        assert!(id(&later, "é b.bin").is_some());
        assert_ne!(id(&later, "é b.bin"), id(&all, "é b.bin"));

        std::fs::remove_file(dir.join("a.txt")).unwrap();
        assert!(id(&read(None), "a.txt").unwrap().starts_with("000000 "));
        // Conferir não deixa nada preparado nem índices para trás.
        assert!(run(&work, &["diff", "--cached", "--name-only"]).unwrap().trim().is_empty());
        assert!(!std::fs::read_dir(dir.join(".git")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("maestro-index")));
    }

    /// Com `core.fileMode=false`, a permissão de execução só existe no índice da pessoa.
    #[test]
    fn partial_commit_keeps_the_staged_file_mode() {
        let (work, _) = sandbox("staged-mode");
        let dir = std::path::Path::new(&work);
        run(&work, &["config", "core.fileMode", "false"]).unwrap();
        for name in ["old é.sh", "drop.sh", "gone.sh"] {
            std::fs::write(dir.join(name), format!("conteúdo de {name}, longo o bastante para a troca de nome\n")).unwrap();
        }
        run(&work, &["add", "-A"]).unwrap();
        run(&work, &["update-index", "--chmod=+x", "old é.sh", "drop.sh", "gone.sh"]).unwrap();
        run(&work, &["commit", "-q", "-m", "base"]).unwrap();

        run(&work, &["mv", "old é.sh", "moved é.sh"]).unwrap();
        std::fs::write(dir.join("a.txt"), "2").unwrap();
        std::fs::write(dir.join("new.sh"), "staged").unwrap();
        std::fs::write(dir.join("out.sh"), "x").unwrap();
        run(&work, &["add", "new.sh", "out.sh"]).unwrap();
        run(&work, &["update-index", "--chmod=+x", "a.txt", "new.sh", "out.sh"]).unwrap();
        run(&work, &["update-index", "--chmod=-x", "drop.sh"]).unwrap();
        // O conteúdo do commit é o da pasta, não o que estava preparado.
        std::fs::write(dir.join("new.sh"), "folder").unwrap();
        std::fs::remove_file(dir.join("gone.sh")).unwrap();

        let all = tauri::async_runtime::block_on(ship_snapshot(work.clone(), None)).unwrap();
        let picked: Vec<String> = ["a.txt", "drop.sh", "gone.sh", "moved é.sh", "new.sh"].map(String::from).to_vec();
        let some = tauri::async_runtime::block_on(ship_snapshot(work.clone(), Some(picked.clone()))).unwrap();
        let without_out: Vec<_> = all.files.iter().filter(|f| f.path != "out.sh").cloned().collect();
        assert_eq!(some.files, without_out, "a seleção não muda modo nem conteúdo");

        let mut expected = picked.clone();
        expected.push("out.sh".into());
        commit(&work, "parcial", &expected, &some.tree, Some(&picked)).unwrap();
        let tree = run(&work, &["-c", "core.quotePath=false", "ls-tree", "HEAD"]).unwrap();
        let modes: Vec<_> = tree.lines().map(|l| (l.split('\t').nth(1).unwrap(), &l[..6])).collect();
        assert_eq!(modes, [("a.txt", "100755"), ("drop.sh", "100644"), ("moved é.sh", "100755"), ("new.sh", "100755")]);
        assert_eq!(run(&work, &["show", "HEAD:new.sh"]).unwrap(), "folder");
        // O arquivo de fora continua preparado como estava.
        assert_eq!(run(&work, &["status", "--porcelain"]).unwrap().trim(), "A  out.sh");
        assert!(run(&work, &["ls-files", "-s", "out.sh"]).unwrap().starts_with("100755 "));
    }

    /// No Windows e no macOS, `a.txt` ainda "existe" no disco depois de virar `A.txt`.
    #[test]
    fn partial_commit_of_a_case_only_rename_keeps_one_name() {
        let text = "linha um\nlinha dois\nlinha três\nlinha quatro\n";
        let edited = "linha um\nlinha dois\nlinha três\nlinha 4\n";
        let rewritten = "nada em comum com o texto de antes";
        // (nome, conteúdo novo, marcados, arquivos do commit, o que sobra no status)
        let mut cases = vec![
            ("pure", text, "Src/A.txt", vec!["Src/A.txt", "src/b.txt"], "R  src/b.txt -> Src/b.txt\n?? o.txt"),
            ("edited", edited, "Src/A.txt", vec!["Src/A.txt", "src/b.txt"], "R  src/b.txt -> Src/b.txt\n?? o.txt"),
            // Sem semelhança, o Git mostra um apagado e um novo, que podem ser marcados à parte.
            ("deleted", rewritten, "src/a.txt", vec!["src/b.txt"], "A  Src/A.txt\nR  src/b.txt -> Src/b.txt\n?? o.txt"),
        ];
        if cfg!(windows) {
            cases.push(("added", rewritten, "Src/A.txt", vec!["Src/A.txt", "src/b.txt"], "R  src/b.txt -> Src/b.txt\n?? o.txt"));
        }
        for (name, content, pick, files, left) in cases {
            let (work, _) = sandbox(&format!("case-{name}"));
            let dir = std::path::Path::new(&work);
            std::fs::create_dir(dir.join("src")).unwrap();
            std::fs::write(dir.join("src/a.txt"), text).unwrap();
            std::fs::write(dir.join("src/b.txt"), "outro arquivo da mesma pasta, que fica de fora\n").unwrap();
            run(&work, &["rm", "-q", "a.txt"]).unwrap();
            run(&work, &["add", "-A"]).unwrap();
            run(&work, &["commit", "-q", "-m", "base"]).unwrap();
            run(&work, &["mv", "src", "tmp"]).unwrap();
            run(&work, &["mv", "tmp", "Src"]).unwrap();
            run(&work, &["mv", "Src/a.txt", "Src/A.txt"]).unwrap();
            std::fs::write(dir.join("Src/A.txt"), content).unwrap();
            if content == rewritten {
                run(&work, &["add", "Src/A.txt"]).unwrap();
            }
            std::fs::write(dir.join("o.txt"), "o").unwrap();

            let status = crate::files::parse_status(&crate::files::status_output(&work).unwrap().stdout).unwrap();
            let expected: Vec<String> = status.into_iter().map(|c| c.path).collect();
            let picked = vec![pick.to_string()];
            let snapshot = tauri::async_runtime::block_on(ship_snapshot(work.clone(), Some(picked.clone()))).unwrap();
            commit(&work, "caixa", &expected, &snapshot.tree, Some(&picked)).unwrap();
            let tree = run(&work, &["ls-tree", "-r", "--name-only", "HEAD"]).unwrap();
            assert_eq!(tree.lines().collect::<Vec<_>>(), files, "{name}");
            if files.contains(&"Src/A.txt") {
                assert_eq!(run(&work, &["show", "HEAD:Src/A.txt"]).unwrap(), content, "{name}");
            }
            assert_eq!(run(&work, &["status", "--porcelain"]).unwrap().trim_end(), left, "{name}");
        }
    }

    #[test]
    fn status_keeps_both_renames_and_the_readded_file() {
        let (work, _) = sandbox("rename-twice");
        let dir = std::path::Path::new(&work);
        run(&work, &["config", "status.renames", "true"]).unwrap();
        run(&work, &["rm", "--cached", "a.txt"]).unwrap();
        std::fs::write(dir.join("a.txt"), "changed").unwrap();
        run(&work, &["add", "-N", "a.txt"]).unwrap();
        let read = || tauri::async_runtime::block_on(crate::files::git_changes(work.clone())).unwrap();
        assert_eq!(read(), vec![crate::files::Change { path: "a.txt".into(), status: "M".into() }]);

        run(&work, &["add", "a.txt"]).unwrap();
        run(&work, &["commit", "-q", "-m", "fixture"]).unwrap();
        run(&work, &["mv", "a.txt", "b.txt"]).unwrap();
        std::fs::rename(dir.join("b.txt"), dir.join("c.txt")).unwrap();
        run(&work, &["add", "-N", "c.txt"]).unwrap();
        let changes = read();
        let paths: Vec<_> = changes.iter().map(|c| (c.path.as_str(), c.status.as_str())).collect();
        assert_eq!(paths, [("b.txt", "R"), ("c.txt", "R")]);
    }

    #[test]
    fn status_warnings_do_not_change_the_reviewed_list() {
        let status = std::process::Output {
            status: Default::default(),
            stdout: b" M a.txt\0".to_vec(),
            stderr: b"warning: unable to access attributes\n".to_vec(),
        };
        assert_eq!(check_files(&status, &["a.txt".into()]), Ok(()));
        assert_eq!(check_files(&status, &["b.txt".into()]), Err(FILES_CHANGED.into()));
    }

    #[test]
    fn status_error_cannot_be_mistaken_for_a_clean_worktree() {
        let (work, _) = sandbox("status-error");
        let dir = std::path::Path::new(&work);
        std::fs::write(dir.join(".git/index"), "invalid").unwrap();
        assert!(tauri::async_runtime::block_on(crate::files::git_changes(work.clone())).is_err());
        let err = commit(&work, "must stop", &[], "x", None).unwrap_err();
        assert!(err.contains("antes do commit"), "{err}");
        assert_eq!(run(&work, &["rev-list", "--count", "HEAD"]).unwrap().trim(), "1");
    }

    #[test]
    fn status_reports_a_broken_index_through_worktree_subfolders_and_links() {
        let (work, _) = sandbox("linked-status");
        let base = std::path::Path::new(&work).parent().unwrap();
        let linked = base.join("linked");
        run(&work, &["worktree", "add", "-q", "--detach", linked.to_str().unwrap()]).unwrap();
        std::fs::create_dir(linked.join("sub")).unwrap();
        let recipe = crate::prepare::Recipe { link: vec!["sub".into()], ..Default::default() };
        assert!(crate::prepare::apply(&linked, base, &recipe, |_| {}).is_empty());

        let read = |path: &std::path::Path| tauri::async_runtime::block_on(crate::files::git_changes(path.to_str().unwrap().into()));
        let alias = base.join("sub");
        std::fs::write(linked.join("sub/new.txt"), "fixture").unwrap();
        assert_eq!(read(&alias).unwrap()[0].path, "sub/new.txt");
        std::fs::write(git_path(linked.to_str().unwrap(), "index").unwrap(), "invalid").unwrap();
        for path in [&linked, &linked.join("sub"), &alias] {
            assert!(read(path).is_err(), "{}", path.display());
        }
        crate::prepare::remove_links(base, &recipe.link);
    }

    #[test]
    fn status_rename_is_the_same_in_the_panel_and_commit_check() {
        let (work, _) = sandbox("rename");
        let dir = std::path::Path::new(&work);
        run(&work, &["config", "status.renames", "true"]).unwrap();
        run(&work, &["mv", "a.txt", "faço.cs"]).unwrap();
        run(&work, &["commit", "-q", "-m", "fixture"]).unwrap();
        std::fs::rename(dir.join("faço.cs"), dir.join("novo.cs")).unwrap();
        run(&work, &["add", "-N", "novo.cs"]).unwrap();
        let changes = tauri::async_runtime::block_on(crate::files::git_changes(work.clone())).unwrap();
        assert_eq!(changes, vec![crate::files::Change { path: "novo.cs".into(), status: "R".into() }]);

        let tree = stage(&work, None).unwrap().tree.clone();
        let err = commit(&work, "stale", &["faço.cs".into()], &tree, None).unwrap_err();
        assert_eq!(err, FILES_CHANGED);
        assert_eq!(run(&work, &["rev-list", "--count", "HEAD"]).unwrap().trim(), "2");
        commit(&work, "rename", &["novo.cs".into()], &tree, None).unwrap();
        assert_eq!(run(&work, &["rev-parse", "HEAD^{tree}"]).unwrap().trim(), tree);
    }

    #[test]
    fn push_confere_a_branch_real() {
        let (work, remote) = sandbox("branch");
        let head = run(&work, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        // Branch certa: envia o commit conferido.
        push(&work, "topic", &[], Some(&head[..7])).unwrap();
        assert_eq!(run(&remote, &["rev-parse", "refs/heads/topic"]).unwrap().trim(), head);
        // Outra branch na pasta: a tela ainda acha que é "topic".
        run(&work, &["checkout", "-q", "-b", "outra"]).unwrap();
        let err = push(&work, "topic", &[], None).unwrap_err();
        assert!(err.contains("está na branch outra"), "{err}");
        // HEAD destacado.
        run(&work, &["checkout", "-q", "--detach"]).unwrap();
        let err = push(&work, "topic", &[], None).unwrap_err();
        assert!(err.contains("HEAD destacado"), "{err}");
    }

    #[test]
    fn push_recusa_se_a_branch_andou_depois_do_commit() {
        let (work, remote) = sandbox("andou");
        let first = run(&work, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        std::fs::write(std::path::Path::new(&work).join("a.txt"), "2").unwrap();
        run(&work, &["commit", "-q", "-am", "dois"]).unwrap();
        let err = push(&work, "topic", &[], Some(&first)).unwrap_err();
        assert!(err.contains("andou depois do commit"), "{err}");
        assert!(run(&remote, &["rev-parse", "--verify", "-q", "refs/heads/topic"]).is_err(), "nada foi enviado");
    }

    #[test]
    fn commit_recusa_se_o_conteudo_mudou_e_preserva_o_indice() {
        let (work, _) = sandbox("conteudo");
        let file = std::path::Path::new(&work).join("sample.txt");
        // Parte preparada no índice e outra só na pasta (o "AM" da auditoria).
        std::fs::write(&file, "STAGED").unwrap();
        run(&work, &["add", "sample.txt"]).unwrap();
        std::fs::write(&file, "REVIEW A").unwrap();
        let seen = stage(&work, None).unwrap().tree.clone();
        // O Claude troca o conteúdo: mesmo caminho, mesmo estado, mesmo tamanho.
        std::fs::write(&file, "REVIEW B").unwrap();
        let err = commit(&work, "x", &["sample.txt".to_string()], &seen, None).unwrap_err();
        assert_eq!(err, FILES_CHANGED);
        assert_eq!(run(&work, &["show", ":sample.txt"]).unwrap(), "STAGED", "o índice da pessoa não muda");
        assert_eq!(run(&work, &["rev-list", "--count", "HEAD"]).unwrap().trim(), "1", "nada foi commitado");
        // Conferido de novo: commita exatamente o que foi visto.
        let seen = stage(&work, None).unwrap().tree.clone();
        commit(&work, "x", &["sample.txt".to_string()], &seen, None).unwrap();
        assert_eq!(run(&work, &["show", "HEAD:sample.txt"]).unwrap(), "REVIEW B");
        assert!(run(&work, &["status", "--porcelain"]).unwrap().trim().is_empty(), "índice e pasta iguais ao commit");
        let leftovers: Vec<_> = std::fs::read_dir(std::path::Path::new(&work).join(".git"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("maestro-index"))
            .collect();
        assert!(leftovers.is_empty(), "o índice temporário é apagado");
    }

    #[test]
    fn commit_so_dos_arquivos_marcados_preserva_o_resto() {
        let (work, _) = sandbox("parcial");
        let dir = std::path::Path::new(&work);
        run(&work, &["config", "status.renames", "true"]).unwrap();
        std::fs::create_dir(dir.join("sub")).unwrap();
        for (name, text) in [("sub/x.txt", "1"), ("fica.txt", "1"), ("some.txt", "1"), ("antigo.txt", "conteúdo longo o bastante para o git ver a troca de nome\n")] {
            std::fs::write(dir.join(name), text).unwrap();
        }
        run(&work, &["add", "-A"]).unwrap();
        run(&work, &["commit", "-q", "-m", "base"]).unwrap();

        std::fs::write(dir.join("a.txt"), "2").unwrap();
        std::fs::write(dir.join("fica.txt"), "2").unwrap();
        run(&work, &["add", "fica.txt"]).unwrap(); // preparado pela pessoa, mas desmarcado
        std::fs::remove_file(dir.join("some.txt")).unwrap();
        run(&work, &["mv", "antigo.txt", "novo.txt"]).unwrap();
        std::fs::write(dir.join("sub/[x].txt"), "novo").unwrap(); // lido como padrão, levaria junto o x.txt
        std::fs::write(dir.join("sub/x.txt"), "2").unwrap();

        let all: Vec<String> = tauri::async_runtime::block_on(crate::files::git_changes(work.clone())).unwrap().into_iter().map(|c| c.path).collect();
        assert_eq!(all, ["a.txt", "fica.txt", "novo.txt", "some.txt", "sub/[x].txt", "sub/x.txt"]);
        let picked: Vec<String> = ["a.txt", "novo.txt", "some.txt", "sub/[x].txt"].map(String::from).to_vec();
        // A sessão pode rodar numa subpasta: os caminhos continuam os da raiz.
        let sub = dir.join("sub").to_string_lossy().to_string();
        let tree = stage(&sub, Some(&picked)).unwrap().tree.clone();
        assert_eq!(commit(&work, "x", &all, &stage(&work, None).unwrap().tree, Some(&picked)).unwrap_err(), FILES_CHANGED, "a conferência era de outra escolha");
        assert!(commit(&work, "x", &all, &tree, Some(&[])).is_err());
        commit(&sub, "parcial", &all, &tree, Some(&picked)).unwrap();

        assert_eq!(run(&work, &["rev-parse", "HEAD^{tree}"]).unwrap().trim(), tree);
        let names = run(&work, &["show", "--name-status", "--no-renames", "--format=", "HEAD"]).unwrap();
        assert_eq!(names.trim().lines().collect::<Vec<_>>(), ["M\ta.txt", "D\tantigo.txt", "A\tnovo.txt", "D\tsome.txt", "A\tsub/[x].txt"]);
        assert_eq!(run(&work, &["status", "--porcelain", "-uall"]).unwrap().lines().collect::<Vec<_>>(), ["M  fica.txt", " M sub/x.txt"], "o que ficou de fora continua como estava");
    }

    #[test]
    fn commit_parcial_nao_quebra_um_merge_em_andamento() {
        let (work, _) = sandbox("merge-parcial");
        let dir = std::path::Path::new(&work);
        run(&work, &["checkout", "-q", "-b", "outra"]).unwrap();
        std::fs::write(dir.join("b.txt"), "1").unwrap();
        run(&work, &["add", "-A"]).unwrap();
        run(&work, &["commit", "-q", "-m", "b"]).unwrap();
        run(&work, &["checkout", "-q", "-"]).unwrap();
        run(&work, &["merge", "-q", "--no-commit", "--no-ff", "outra"]).unwrap();
        assert!(stage(&work, Some(&["b.txt".into()])).err().unwrap().contains("merge em andamento"));
        assert!(stage(&work, None).is_ok());
    }
}
