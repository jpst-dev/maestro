//! Arquivos da sessão para o painel de código: árvore carregada pasta a pasta
//! (respeitando o .gitignore), leitura e gravação de arquivos, busca por nome
//! e as alterações em relação ao último commit.
//!
//! Todo caminho vem relativo à pasta da sessão (`root`) e é conferido para não
//! sair dela.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Instant, UNIX_EPOCH};

use ignore::WalkBuilder;
use serde::Serialize;

mod committed;

/// Arquivos maiores que isso não abrem no editor.
const MAX_FILE: u64 = 5 * 1024 * 1024;
/// A lista de arquivos para a busca por nome é refeita depois disso.
const INDEX_TTL_SECS: u64 = 30;
/// Limite da lista para a busca, para repositórios gigantes.
const INDEX_MAX: usize = 300_000;

/// Junta `rel` à pasta da sessão sem deixar sair dela (`..`, caminho absoluto).
fn resolve(root: &str, rel: &str) -> Result<PathBuf, String> {
    let mut path = PathBuf::from(root);
    for part in Path::new(rel).components() {
        match part {
            Component::Normal(p) => path.push(p),
            Component::CurDir => {}
            _ => return Err(format!("Caminho fora da pasta da sessão: {rel}")),
        }
    }
    Ok(path)
}

/// Caminho relativo com `/`, como o git e o frontend usam.
fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn walker(dir: &Path, respect_ignore: bool) -> WalkBuilder {
    let mut b = WalkBuilder::new(dir);
    b.hidden(false)
        .git_ignore(respect_ignore)
        .git_global(respect_ignore)
        .git_exclude(respect_ignore)
        .ignore(respect_ignore)
        .parents(respect_ignore)
        // Funciona também fora de um repositório git.
        .require_git(false)
        .filter_entry(|e| e.file_name() != ".git");
    b
}

#[derive(Serialize, Debug, PartialEq)]
pub struct DirEntry {
    pub name: String,
    /// Relativo à pasta da sessão, com `/`.
    pub path: String,
    pub dir: bool,
    /// Ignorado pelo .gitignore (só aparece quando pedido).
    pub ignored: bool,
}

pub fn list_dir(root: &str, rel: &str, show_ignored: bool) -> Result<Vec<DirEntry>, String> {
    let root_path = PathBuf::from(root);
    let dir = resolve(root, rel)?;
    if !dir.is_dir() {
        return Err(format!("Pasta não encontrada: {rel}"));
    }
    let children = |respect: bool| -> HashMap<PathBuf, bool> {
        walker(&dir, respect)
            .max_depth(Some(1))
            .build()
            .filter_map(Result::ok)
            .filter(|e| e.depth() == 1)
            .map(|e| {
                let is_dir = e.file_type().is_some_and(|t| t.is_dir())
                    // Junction/link para pasta (ex.: packages do meweb).
                    || (e.path_is_symlink() && e.path().is_dir());
                (e.into_path(), is_dir)
            })
            .collect()
    };
    let kept = children(true);
    let all = if show_ignored { children(false) } else { HashMap::new() };
    let mut list: Vec<DirEntry> = if show_ignored { &all } else { &kept }
        .iter()
        .map(|(p, &dir)| DirEntry {
            name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            path: relative(&root_path, p),
            dir,
            ignored: !kept.contains_key(p),
        })
        .collect();
    list.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(list)
}

#[tauri::command]
pub async fn fs_list_dir(root: String, dir: String, show_ignored: bool) -> Result<Vec<DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir(&root, &dir, show_ignored))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    /// Arquivos antigos do Windows (acentos em ANSI).
    Windows1252,
}

/// Texto do arquivo e a codificação em que estava.
pub fn decode(bytes: &[u8]) -> (String, Encoding) {
    if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        return (String::from_utf8_lossy(rest).into_owned(), Encoding::Utf8Bom);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_string(), Encoding::Utf8),
        Err(_) => {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            (text.into_owned(), Encoding::Windows1252)
        }
    }
}

pub fn encode(text: &str, encoding: Encoding) -> Vec<u8> {
    match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [b"\xEF\xBB\xBF".as_slice(), text.as_bytes()].concat(),
        Encoding::Windows1252 => encoding_rs::WINDOWS_1252.encode(text).0.into_owned(),
    }
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|&b| b == 0)
}

fn mtime(path: &Path) -> Result<u64, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    Ok(meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// `None` quando o arquivo é binário ou grande demais.
    pub text: Option<String>,
    pub encoding: Encoding,
    pub mtime: u64,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blob: Option<String>,
}

// Em modo automático o add conserva CRLF já presente no índice. hash-object
// não consulta esse índice. Use só a coluna i/ e os atributos, nunca o w/.
fn indexed_crlf(root: &str, rel: &str) -> Option<bool> {
    let out = local_git_out(root, &["--literal-pathspecs", "ls-files", "--eol", "-z", "--", rel])?;
    if out.is_empty() {
        return Some(false); // arquivo novo
    }
    let entry = out.strip_suffix('\0')?;
    if entry.contains('\0') {
        return None; // índice em conflito
    }
    let fields = entry.split_once('\t')?.0;
    let indexed = fields.split_whitespace().next()?;
    let attr = fields.split_once("attr/")?.1.trim();
    Some(matches!(indexed, "i/crlf" | "i/mixed") && (attr.is_empty() || attr.starts_with("text=auto")))
}

// Usa somente os bytes que o leitor recebeu. Sem -w, o Git só calcula a identidade.
fn displayed_blob(root: &str, rel: &str, bytes: &[u8]) -> Option<String> {
    use std::io::Write;
    use std::process::Stdio;
    let mut cmd = git_cmd(root);
    cmd.args(["hash-object", "--stdin"]);
    if bytes.windows(2).any(|w| w == b"\r\n") && indexed_crlf(root, rel)? {
        // Não ignore um filtro, uma codificação ou a expansão de $Id$.
        // Se houver outra transformação, exija a conferência explícita.
        let out = local_git_out(root, &["check-attr", "-z", "--all", "--", rel])?;
        let attrs: Vec<_> = out.split_terminator('\0').collect();
        let (entries, rest) = attrs.as_chunks::<3>();
        if !rest.is_empty() || entries.iter().any(|[_, name, _]| matches!(*name, "filter" | "ident" | "working-tree-encoding")) {
            return None;
        }
        cmd.arg("--no-filters");
    } else {
        cmd.args(["--path", rel]);
    }
    let mut child = cmd
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let sent = child.stdin.take()?.write_all(bytes);
    let out = child.wait_with_output().ok()?;
    sent.ok()?;
    let hash = std::str::from_utf8(&out.stdout).ok()?.trim();
    (out.status.success() && !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_hexdigit())).then(|| hash.to_owned())
}

pub fn read_file(root: &str, rel: &str, for_diff: bool) -> Result<FileContent, String> {
    let path = resolve(root, rel)?;
    let size = std::fs::metadata(&path).map_err(|e| format!("Não foi possível abrir {rel}: {e}"))?.len();
    let mtime = mtime(&path)?;
    if size > MAX_FILE {
        return Ok(FileContent { blob: None, text: None, encoding: Encoding::Utf8, mtime, size, binary: false, too_large: true });
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("Não foi possível ler {rel}: {e}"))?;
    if looks_binary(&bytes) {
        return Ok(FileContent { blob: None, text: None, encoding: Encoding::Utf8, mtime, size, binary: true, too_large: false });
    }
    let (text, encoding) = decode(&bytes);
    let blob = if for_diff { displayed_blob(root, rel, &bytes) } else { None };
    Ok(FileContent { blob, text: Some(text), encoding, mtime, size, binary: false, too_large: false })
}

#[tauri::command]
pub async fn fs_read_file(root: String, path: String, for_diff: Option<bool>) -> Result<FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || read_file(&root, &path, for_diff.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

/// Data de modificação (ms), para saber se o Claude mexeu no arquivo aberto.
#[tauri::command]
pub fn fs_mtime(root: String, path: String) -> Result<u64, String> {
    mtime(&resolve(&root, &path)?)
}

/// Grava o arquivo. Se `expected_mtime` não bate (alguém mexeu desde que foi
/// aberto), devolve erro `conflito` e não grava.
pub fn write_file(root: &str, rel: &str, text: &str, encoding: Encoding, expected_mtime: Option<u64>) -> Result<u64, String> {
    let path = resolve(root, rel)?;
    if let Some(expected) = expected_mtime
        && path.exists()
        && mtime(&path)? != expected
    {
        return Err("conflito".into());
    }
    std::fs::write(&path, encode(text, encoding)).map_err(|e| format!("Não foi possível salvar {rel}: {e}"))?;
    mtime(&path)
}

#[tauri::command]
pub fn fs_write_file(root: String, path: String, text: String, encoding: String, expected_mtime: Option<u64>) -> Result<u64, String> {
    let encoding = match encoding.as_str() {
        "utf-8-bom" => Encoding::Utf8Bom,
        "windows-1252" => Encoding::Windows1252,
        _ => Encoding::Utf8,
    };
    write_file(&root, &path, &text, encoding, expected_mtime)
}

/// Lista de arquivos e quando foi feita.
type Indexed = (Instant, Arc<Vec<String>>);

/// Lista de arquivos de cada pasta, para a busca por nome.
#[derive(Default)]
pub struct FileIndex(Mutex<HashMap<(String, bool), Indexed>>);

fn index_files(root: &str, show_ignored: bool) -> Vec<String> {
    let root_path = PathBuf::from(root);
    walker(&root_path, !show_ignored)
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .take(INDEX_MAX)
        .map(|e| relative(&root_path, e.path()))
        .collect()
}

/// Pontua `path` para a busca: as letras de `query` precisam aparecer em
/// ordem. Vale mais acertar no nome do arquivo, em sequência e no começo de
/// palavras. `None` se não casa.
pub fn score(path: &str, query: &str) -> Option<i64> {
    let lower = path.to_lowercase();
    let hay: Vec<char> = lower.chars().collect();
    let name_start = lower.rfind('/').map(|i| lower[..=i].chars().count()).unwrap_or(0);
    let mut score = 0i64;
    let mut pos = 0usize;
    let mut last: Option<usize> = None;
    for q in query.to_lowercase().chars().filter(|c| !c.is_whitespace()) {
        let q = if q == '\\' { '/' } else { q };
        let found = (pos..hay.len()).find(|&i| hay[i] == q)?;
        score += 1;
        if last == Some(found.wrapping_sub(1)) {
            score += 5;
        }
        if found == 0 || matches!(hay[found - 1], '/' | '_' | '-' | '.' | ' ') {
            score += 3;
        }
        if found >= name_start {
            score += 4;
        }
        last = Some(found);
        pos = found + 1;
    }
    // Caminhos curtos primeiro, entre parecidos.
    Some(score * 100 - hay.len() as i64)
}

pub fn find(files: &[String], query: &str, limit: usize) -> Vec<String> {
    let mut hits: Vec<(i64, &String)> = files.iter().filter_map(|f| score(f, query).map(|s| (s, f))).collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
    hits.into_iter().take(limit).map(|(_, f)| f.clone()).collect()
}

#[tauri::command]
pub async fn fs_find(index: tauri::State<'_, FileIndex>, root: String, query: String, show_ignored: Option<bool>) -> Result<Vec<String>, String> {
    let show = show_ignored.unwrap_or(false);
    let key = (root.clone(), show);
    let cached = index
        .0
        .lock()
        .unwrap()
        .get(&key)
        .filter(|(at, _)| at.elapsed().as_secs() < INDEX_TTL_SECS)
        .map(|(_, files)| files.clone());
    let files = match cached {
        Some(f) => f,
        None => {
            let r = root.clone();
            let files = Arc::new(
                tauri::async_runtime::spawn_blocking(move || index_files(&r, show)).await.map_err(|e| e.to_string())?,
            );
            index.0.lock().unwrap().insert(key, (Instant::now(), files.clone()));
            files
        }
    };
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    Ok(find(&files, &query, 60))
}

fn git_cmd(dir: &str) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir);
    // Sem janela de console piscando no Windows.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    pub path: String,
    /// M alterado, A novo, D apagado, R renomeado, U em conflito, ? fora do git.
    pub status: String,
}

/// O painel e a conferência do commit precisam da mesma saída, sem avisos do stderr.
pub(crate) fn status_output(root: &str) -> Result<std::process::Output, String> {
    git_cmd(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["-c", "core.quotepath=off", "status", "--porcelain=v1", "-z", "--untracked-files=all"])
        .output()
        .map_err(|e| format!("Não foi possível rodar o git: {e}"))
}

/// Com -z, o destino vem primeiro. Nunca devolver uma lista parcial para o commit.
pub(crate) fn parse_status(bytes: &[u8]) -> Result<Vec<Change>, String> {
    const INVALID: &str = "Não foi possível conferir a lista de alterações do Git.";
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    let mut parts = bytes.strip_suffix(b"\0").ok_or(INVALID)?.split(|&b| b == 0);
    while let Some(item) = parts.next() {
        // The old name in R/C is a separate raw field and never enters Change.
        let item = std::str::from_utf8(item).map_err(|_| "O Git retornou um caminho que não está em UTF-8.")?;
        let mut chars = item.chars();
        let (Some(x), Some(y), Some(' ')) = (chars.next(), chars.next(), chars.next()) else {
            return Err(INVALID.into());
        };
        let path = chars.as_str();
        if path.is_empty() {
            return Err(INVALID.into());
        }
        // O índice e a pasta podem combinar estados (por exemplo, DA após add -N).
        // Validar os códigos separadamente evita rejeitar combinações legítimas.
        let ordinary = |c| matches!(c, ' ' | 'M' | 'T' | 'A' | 'D' | 'R' | 'C');
        let status = match (x, y) {
            ('?', '?') => "?",
            ('U', 'A' | 'D' | 'U') | ('A' | 'D', 'U') | ('A', 'A') | ('D', 'D') => "U",
            (' ', ' ') => return Err(INVALID.into()),
            _ if !ordinary(x) || !ordinary(y) => return Err(INVALID.into()),
            ('R' | 'C', _) | (_, 'R' | 'C') => {
                parts.next().filter(|old| !old.is_empty()).ok_or(INVALID)?;
                "R"
            }
            ('D', 'A') => "M",
            ('D', _) | (_, 'D') => "D",
            ('A', _) => "A",
            _ => "M",
        };
        list.push(Change { path: path.to_string(), status: status.into() });
    }
    list.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(list)
}

/// Pares (nome novo, nome antigo) dos arquivos renomeados, da mesma saída do status.
pub(crate) fn rename_sources(bytes: &[u8]) -> Vec<(String, String)> {
    let mut parts = bytes.split(|&b| b == 0);
    let mut list = Vec::new();
    while let Some(item) = parts.next() {
        let codes = item.get(..2).unwrap_or_default();
        if !codes.contains(&b'R') && !codes.contains(&b'C') {
            continue;
        }
        let Some(old) = parts.next() else { break };
        // Numa cópia o arquivo de origem continua no lugar.
        if let (true, Ok(new), Ok(old)) = (codes.contains(&b'R'), std::str::from_utf8(&item[3..]), std::str::from_utf8(old)) {
            list.push((new.to_string(), old.to_string()));
        }
    }
    list
}

/// Arquivos alterados em relação ao último commit (vazio fora do git).
#[tauri::command]
pub async fn git_changes(root: String) -> Result<Vec<Change>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = status_output(&root)?;
        if !out.status.success() {
            // Um índice ilegível não é uma pasta limpa. Em worktrees .git pode ser arquivo.
            let has_git = |path: &Path| path.ancestors().any(|dir| dir.join(".git").try_exists().unwrap_or(true));
            let path = Path::new(&root);
            // A junction into a subfolder can hide the repository's ancestors.
            if has_git(path) || path.canonicalize().map_or(true, |real| has_git(&real)) {
                return Err("Não foi possível conferir a lista de alterações do Git.".into());
            }
            return Ok(Vec::new());
        }
        parse_status(&out.stdout)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_committed_changes(root: String, base: Option<String>, branch: String) -> Result<committed::List, String> {
    tauri::async_runtime::spawn_blocking(move || committed::list(&root, base.as_deref(), &branch)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_committed_file(root: String, base: Option<String>, revision: committed::Revision, path: String) -> Result<committed::File, String> {
    tauri::async_runtime::spawn_blocking(move || committed::file(&root, base.as_deref(), &revision, &path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_local_stats(root: String) -> Result<committed::Local, String> {
    tauri::async_runtime::spawn_blocking(move || committed::local(&root)).await.map_err(|e| e.to_string())?
}

/// Arquivo alterado na branch, com as linhas (None = binário).
#[derive(Serialize, Debug, PartialEq)]
pub struct FileStat {
    pub path: String,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

/// A branch comparada com a base: commits à frente/atrás e arquivos com +/−.
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BranchSummary {
    pub counted: bool,
    pub branch: Option<String>,
    pub head_sha: Option<String>,
    pub base_ref: Option<String>,
    pub base_sha: Option<String>,
    pub remote_sha: Option<String>,
    /// Branch base usada na comparação (ex.: "develop"); None sem base.
    pub base: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileStat>,
}

/// Lê `git diff --numstat -z --no-renames`.
pub fn parse_numstat(out: &str) -> Vec<FileStat> {
    out.split('\0')
        .filter_map(|item| {
            let mut it = item.trim_start_matches('\n').splitn(3, '\t');
            let (a, r, path) = (it.next()?, it.next()?, it.next()?);
            if path.is_empty() {
                return None;
            }
            Some(FileStat { path: path.to_string(), added: a.parse().ok(), removed: r.parse().ok() })
        })
        .collect()
}

fn git_out(root: &str, args: &[&str]) -> Option<String> {
    let out = git_cmd(root).args(args).env("GIT_TERMINAL_PROMPT", "0").output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

// A background comparison must not download objects from a partial clone.
fn local_git_out(root: &str, args: &[&str]) -> Option<String> {
    let out = git_cmd(root).args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_NO_LAZY_FETCH", "1").output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// Linhas de um arquivo novo (fora do git); None se binário ou grande demais.
fn untracked_lines(path: &Path) -> Option<u64> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if looks_binary(&bytes) {
        return None;
    }
    let n = bytes.iter().filter(|&&b| b == b'\n').count() as u64;
    Some(if bytes.last().is_some_and(|&b| b != b'\n') { n + 1 } else { n })
}

/// Base da branch e o ancestral comum. Sem ancestral (clone raso, históricos
/// sem ligação), tenta o próximo candidato e, por fim, devolve a primeira
/// base que existe sem ele.
fn branch_base(root: &str, base: Option<&str>, head: &str) -> Option<(String, Option<String>)> {
    let candidates = match base {
        Some(b) => vec![format!("refs/remotes/origin/{b}"), format!("refs/heads/{b}")],
        None => vec![local_git_out(root, &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])?],
    };
    let mut found = None;
    for reference in candidates {
        if local_git_out(root, &["rev-parse", "--verify", "--quiet", &format!("{reference}^{{commit}}")]).is_some() {
            let ancestor = local_git_out(root, &["merge-base", &reference, head]);
            if ancestor.is_some() {
                return Some((reference, ancestor));
            }
            found.get_or_insert((reference, None));
        }
    }
    found
}

fn branch_name(reference: &str) -> &str {
    reference.strip_prefix("refs/remotes/origin/").or_else(|| reference.strip_prefix("refs/heads/")).unwrap_or(reference)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlapSnapshot {
    repo: String,
    root: String,
    head: String,
    base: Option<String>,
    ignore_case: bool,
    paths: Vec<String>,
    complete: bool,
}

fn overlap_snapshot(root: &str, base: Option<&str>, limit: usize) -> Result<OverlapSnapshot, String> {
    let error = "Não foi possível identificar a worktree.";
    let identity = || git_out(root, &["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD"]);
    let info = identity().ok_or(error)?;
    let mut lines = info.lines();
    let canonical = |path: Option<&str>| {
        std::fs::canonicalize(path.ok_or(error)?).ok().and_then(|p| p.into_os_string().into_string().ok()).ok_or(error)
    };
    let repo = canonical(lines.next())?;
    let folder = lines.next().ok_or(error)?;
    let worktree = canonical(Some(folder))?;
    let head = lines.next().ok_or(error)?.to_owned();
    // A troca de branch invalida a coleta mesmo quando o commit é o mesmo.
    lines.next().ok_or(error)?;
    if lines.next().is_some() { return Err(error.into()); }
    let resolved = branch_base(folder, base, &head);
    let case = git_out(folder, &["config", "--bool", "--default=false", "core.ignorecase"]);
    let mut complete = resolved.as_ref().is_some_and(|(_, a)| a.is_some()) && case.is_some();
    let mut paths = std::collections::BTreeSet::new();
    // Git -z preserva espaços, acentos e quebras de linha. Renomeações contam nas duas pontas.
    let mut collect = |args: &[&str], prefix: usize| {
        let output = git_cmd(folder).args(args).env("GIT_OPTIONAL_LOCKS", "0").env("GIT_NO_LAZY_FETCH", "1").output();
        let Ok(out) = output else { complete = false; return; };
        if !out.status.success() || !out.stderr.is_empty() { complete = false; }
        if !out.stdout.is_empty() && !out.stdout.ends_with(&[0]) { complete = false; }
        for entry in out.stdout.split(|b| *b == 0).filter(|e| !e.is_empty()) {
            let Some(path) = entry.get(prefix..).and_then(|bytes| std::str::from_utf8(bytes).ok()) else {
                complete = false;
                continue;
            };
            if paths.len() >= limit && !paths.contains(path) { complete = false; break; }
            paths.insert(path.to_owned());
        }
    };
    if let Some((_, Some(ancestor))) = &resolved {
        collect(&["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", ancestor, &head, "--"], 0);
    }
    collect(&["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"], 3);
    if identity().as_ref() != Some(&info) { return Err("A revisão mudou durante a comparação.".into()); }
    Ok(OverlapSnapshot {
        repo, root: worktree, head, paths: paths.into_iter().collect(), complete,
        base: resolved.map(|(r, _)| branch_name(&r).to_owned()),
        ignore_case: case.as_deref() == Some("true"),
    })
}

#[tauri::command]
pub async fn git_overlap(root: String, base: Option<String>) -> Result<OverlapSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || overlap_snapshot(&root, base.as_deref(), 5000))
        .await.map_err(|e| e.to_string())?
}

fn parse_counts(text: &str) -> Option<(u32, u32)> {
    let mut parts = text.split_whitespace();
    let pair = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    parts.next().is_none().then_some(pair)
}

// Pin both commits. A missing, shallow or changing checkout cannot prove a distance.
fn branch_counts(root: &str, base: Option<&str>) -> (BranchSummary, Option<String>) {
    let mut sum = BranchSummary::default();
    let identity = || local_git_out(root, &["symbolic-ref", "--quiet", "HEAD"]);
    let branch = identity();
    sum.branch = branch.as_deref().and_then(|b| b.strip_prefix("refs/heads/")).map(str::to_owned);
    let commit = |r: &str| local_git_out(root, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]);
    sum.head_sha = commit("HEAD");
    let Some(head) = sum.head_sha.as_deref() else { return (sum, None) };
    let Some((reference, ancestor)) = branch_base(root, base, head) else { return (sum, None) };
    sum.base = Some(branch_name(&reference).to_owned());
    sum.base_sha = commit(&reference);
    if let Some(sha) = sum.base_sha.as_deref()
        && ancestor.is_some()
        && branch.is_some()
        && local_git_out(root, &["rev-parse", "--is-shallow-repository"]).as_deref() == Some("false")
        && let Some((behind, ahead)) = local_git_out(root, &["rev-list", "--left-right", "--count", &format!("{sha}...{head}"), "--"])
            .and_then(|text| parse_counts(&text))
        && identity() == branch && commit("HEAD") == sum.head_sha && commit(&reference) == sum.base_sha
    {
        sum.behind = behind;
        sum.ahead = ahead;
        sum.counted = true;
    }
    sum.base_ref = Some(reference);
    (sum, ancestor)
}

pub(crate) fn verified_base(root: &str, branch: &str, target: &str, remote: &str) -> Option<BranchSummary> {
    let (mut sum, _) = branch_counts(root, Some(target));
    if !sum.counted || sum.branch.as_deref() != Some(branch)
        || sum.base_ref.as_deref()? != format!("refs/remotes/origin/{target}")
    {
        return None;
    }
    if sum.base_sha.as_deref() != Some(remote) {
        // Return the mismatched pair for guidance, never a distance to an obsolete ref.
        sum.counted = false;
        sum.ahead = 0;
        sum.behind = 0;
    }
    sum.remote_sha = Some(remote.to_owned());
    Some(sum)
}

/// Resumo da branch para a aba Resumo: compara com `base` (a branch do PR) ou,
/// sem ela, com a branch padrão do remoto. Os arquivos somam o que já foi
/// commitado na branch e o que ainda não foi.
#[tauri::command]
pub async fn git_summary(root: String, base: Option<String>) -> Result<BranchSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (mut sum, ancestor) = branch_counts(&root, base.as_deref());
        if sum.head_sha.is_none() { return Ok(sum); }
        let from = ancestor.unwrap_or_else(|| "HEAD".into());
        let diff = git_out(&root, &["-c", "core.quotepath=off", "diff", "--numstat", "-z", "--no-renames", &from, "--"]).unwrap_or_default();
        sum.files = parse_numstat(&diff);
        let others = git_out(&root, &["-c", "core.quotepath=off", "ls-files", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
        for path in others.split('\0').filter(|p| !p.is_empty()).take(500) {
            sum.files.push(FileStat { path: path.to_string(), added: untracked_lines(&Path::new(&root).join(path)), removed: Some(0) });
        }
        // Os que mais mudaram primeiro.
        sum.files.sort_by_key(|f| std::cmp::Reverse(f.added.unwrap_or(0) + f.removed.unwrap_or(0)));
        Ok(sum)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Conteúdo do arquivo no último commit, para mostrar as diferenças. `None`
/// se o arquivo é novo.
#[tauri::command]
pub async fn git_head_file(root: String, path: String) -> Result<Option<String>, String> {
    resolve(&root, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = git_cmd(&root)
            .args(["show", &format!("HEAD:./{path}")])
            .output()
            .map_err(|e| format!("Não foi possível rodar o git: {e}"))?;
        if !out.status.success() || looks_binary(&out.stdout) {
            return Ok(None);
        }
        Ok(Some(decode(&out.stdout).0))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Tamanho máximo de uma imagem colada no chat.
pub const MAX_IMAGE: usize = 20 * 1024 * 1024;

/// Grava uma imagem colada em `base/images/<sessão>/<ms>.<ext>` e devolve o caminho.
fn save_image(base: &Path, session: &str, ext: &str, data: &[u8]) -> Result<PathBuf, String> {
    let ext = ext.to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "gif", "webp"].contains(&ext.as_str()) {
        return Err(format!("Tipo de imagem não aceito: {ext}"));
    }
    if session.is_empty() || !session.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Sessão inválida".into());
    }
    if data.len() > MAX_IMAGE {
        return Err("Imagem grande demais (máximo 20 MB)".into());
    }
    let dir = base.join("images").join(session);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ms = UNIX_EPOCH.elapsed().map(|d| d.as_millis()).unwrap_or(0);
    // Nome livre: milissegundos e, se já existe, um sufixo.
    let mut path = dir.join(format!("{ms}.{ext}"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{ms}-{n}.{ext}"));
        n += 1;
    }
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Imagem colada no campo de mensagem do chat: vira um arquivo que a mensagem cita com `@`.
#[tauri::command]
pub fn chat_save_image(session: String, ext: String, data: Vec<u8>) -> Result<String, String> {
    save_image(&crate::activity::session_dir(), &session, &ext, &data).map(|p| p.to_string_lossy().into_owned())
}

/// Nome livre em `dir`: "foto.png", senão "foto (2).png", "foto (3).png"…
fn free_name(dir: &Path, name: &std::ffi::OsStr) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().unwrap_or(name).to_string_lossy();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|c| !c.exists()).unwrap()
}

fn copy_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    if src.is_dir() {
        std::fs::create_dir(dst)?;
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            copy_path(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ())
    }
}

/// Copia arquivos e pastas soltos de fora para `dir` da sessão, sem
/// sobrescrever nada. Devolve os caminhos novos, relativos.
fn copy_into(root: &str, dir: &str, paths: &[String]) -> Result<Vec<String>, String> {
    let dest = resolve(root, dir)?;
    if !dest.is_dir() {
        return Err(format!("Pasta não encontrada: {dir}"));
    }
    let mut out = Vec::new();
    for p in paths {
        let src = PathBuf::from(p);
        let name = src.file_name().ok_or_else(|| format!("Caminho sem nome: {p}"))?;
        if dest.starts_with(&src) {
            return Err(format!("Não dá para copiar {} para dentro dela mesma", name.to_string_lossy()));
        }
        let target = free_name(&dest, name);
        copy_path(&src, &target).map_err(|e| format!("Não foi possível copiar {}: {e}", name.to_string_lossy()))?;
        out.push(relative(Path::new(root), &target));
    }
    Ok(out)
}

#[tauri::command]
pub async fn fs_copy_into(root: String, dir: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || copy_into(&root, &dir, &paths))
        .await
        .map_err(|e| e.to_string())?
}

/// Últimas linhas da saída de um shell que o Claude deixou em segundo plano.
/// Só lê o arquivo `.output` de uma pasta `tasks`, onde o Claude Code grava.
fn output_tail(path: &Path, lines: usize) -> Result<String, String> {
    use std::io::{Read, Seek, SeekFrom};
    let ours = path.extension().is_some_and(|e| e == "output") && path.parent().and_then(Path::file_name).is_some_and(|d| d == "tasks");
    if !ours {
        return Err("Esse arquivo não é a saída de um shell do Claude".into());
    }
    let mut f = std::fs::File::open(path).map_err(|e| format!("Não deu para abrir a saída: {e}"))?;
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    // Só o fim: saídas de build podem ter megabytes.
    f.seek(SeekFrom::Start(len.saturating_sub(64 * 1024))).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&buf).replace("\r\n", "\n");
    let all: Vec<&str> = text.lines().collect();
    Ok(all[all.len().saturating_sub(lines)..].join("\n"))
}

#[tauri::command]
pub fn shell_output_tail(path: String) -> Result<String, String> {
    output_tail(Path::new(&path), 40)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_so_o_fim_da_saida_do_shell() {
        let dir = std::env::temp_dir().join(format!("mae-tail-{}", std::process::id())).join("tasks");
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("b1.output");
        std::fs::write(&out, (1..=100).map(|n| format!("linha {n}\r\n")).collect::<String>()).unwrap();
        let tail = output_tail(&out, 3).unwrap();
        assert_eq!(tail, "linha 98\nlinha 99\nlinha 100");
        // Fora da pasta tasks, ou outra extensão: recusa.
        let other = dir.parent().unwrap().join("b1.output");
        std::fs::write(&other, "x").unwrap();
        assert!(output_tail(&other, 3).is_err());
        assert!(output_tail(&dir.join("segredo.txt"), 3).is_err());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn copia_para_a_pasta_sem_sobrescrever() {
        let base = std::env::temp_dir().join(format!("mae-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (root, fora) = (base.join("proj"), base.join("fora"));
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::create_dir_all(fora.join("pasta")).unwrap();
        std::fs::write(fora.join("a.txt"), "1").unwrap();
        std::fs::write(fora.join("pasta/b.txt"), "2").unwrap();
        std::fs::write(root.join("docs/a.txt"), "velho").unwrap();
        let r = root.to_string_lossy().to_string();
        let src = |n: &str| fora.join(n).to_string_lossy().to_string();

        let out = copy_into(&r, "docs", &[src("a.txt"), src("pasta")]).unwrap();
        assert_eq!(out, vec!["docs/a (2).txt", "docs/pasta"]);
        assert_eq!(std::fs::read_to_string(root.join("docs/a.txt")).unwrap(), "velho");
        assert_eq!(std::fs::read_to_string(root.join("docs/pasta/b.txt")).unwrap(), "2");
        assert!(copy_into(&r, "docs", &[root.join("docs").to_string_lossy().to_string()]).is_err());
        assert!(copy_into(&r, "../fora", &[src("a.txt")]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn le_numstat() {
        let out = "61\t27\tsrc/Frete.cs\x00-\t-\tlogo.png\x0025\t0\ttests/a b.cs\x00";
        assert_eq!(
            parse_numstat(out),
            vec![
                FileStat { path: "src/Frete.cs".into(), added: Some(61), removed: Some(27) },
                FileStat { path: "logo.png".into(), added: None, removed: None },
                FileStat { path: "tests/a b.cs".into(), added: Some(25), removed: Some(0) },
            ]
        );
    }

    #[test]
    fn overlap_worktrees() {
        let dir = temp_dir("overlap");
        let a = dir.join("a");
        let b = dir.join("b");
        std::fs::create_dir(&a).unwrap();
        let run = |path: &Path, args: &[&str]| {
            let out = git_cmd(path.to_str().unwrap()).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?} {}", String::from_utf8_lossy(&out.stderr));
        };
        run(&a, &["init", "-q", "-b", "main"]);
        for file in ["ação.cs", "old", "delete"] { std::fs::write(a.join(file), "original").unwrap(); }
        run(&a, &["add", "."]);
        run(&a, &["commit", "-qm", "base"]);
        run(&a, &["worktree", "add", "-qb", "other", b.to_str().unwrap()]);
        run(&a, &["checkout", "-qb", "feature"]);
        std::fs::write(a.join("ação.cs"), "commit").unwrap();
        run(&a, &["commit", "-qam", "change"]);
        std::fs::write(b.join("ação.cs"), "local").unwrap();
        run(&b, &["mv", "old", "new"]);
        std::fs::remove_file(b.join("delete")).unwrap();
        std::fs::write(b.join("novo arquivo"), "new").unwrap();
        let read = |p: &Path, base: &str, limit| overlap_snapshot(p.to_str().unwrap(), Some(base), limit).unwrap();
        let one = read(&a, "main", 100);
        let two = read(&b, "main", 100);
        assert!(one.complete && two.complete);
        assert_eq!(one.repo, two.repo);
        assert_ne!(one.root, two.root);
        assert_eq!(one.paths, ["ação.cs"]);
        assert_eq!(two.paths, ["ação.cs", "delete", "new", "novo arquivo", "old"]);
        assert!(!read(&b, "missing", 100).complete);
        assert!(!read(&b, "main", 1).complete);
        // Sem ancestral comum: a base continua conhecida, a comparação fica parcial.
        run(&a, &["checkout", "-q", "--orphan", "solo"]);
        run(&a, &["commit", "-qm", "solo"]);
        let a_str = a.to_str().unwrap();
        let head = git_out(a_str, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(branch_base(a_str, Some("main"), &head), Some(("refs/heads/main".into(), None)));
        let solo = read(&a, "main", 100);
        assert_eq!(solo.base.as_deref(), Some("main"));
        assert!(!solo.complete);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn develop_not_main_stale_tracking_ref_and_detached_head() {
        let dir = temp_dir("base-notice");
        let root = dir.to_str().unwrap();
        let run = |args: &[&str]| {
            assert!(git_cmd(root).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap().status.success());
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["commit", "--allow-empty", "-qm", "start"]);
        run(&["branch", "topic"]);
        run(&["checkout", "-qb", "develop"]);
        run(&["commit", "--allow-empty", "-qm", "next"]);
        let remote = git_out(root, &["rev-parse", "HEAD"]).unwrap();
        run(&["checkout", "-q", "topic"]);
        let head = git_out(root, &["rev-parse", "HEAD"]).unwrap();
        let check = |sha: &str| verified_base(root, "topic", "develop", sha);
        assert!(check(&remote).is_none());
        run(&["update-ref", "refs/remotes/origin/develop", &remote]);
        let stale = check(&head).expect("identify a mismatched tracking ref");
        assert!(!stale.counted);
        assert_eq!(stale.remote_sha.as_deref(), Some(head.as_str()));
        assert_eq!(stale.base_sha.as_deref(), Some(remote.as_str()));
        let s = check(&remote).unwrap();
        assert_eq!((s.ahead, s.behind), (0, 1));
        assert_eq!(s.head_sha.as_deref(), Some(head.as_str()));
        assert!(verified_base(root, "other", "develop", &remote).is_none());
        run(&["checkout", "-q", "--detach"]);
        assert!(check(&remote).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn partial_clone_summary_can_read_missing_blobs() {
        let dir = temp_dir("partial-summary");
        let root = dir.to_str().unwrap();
        let run = |args: &[&str]| git_out(root, args).unwrap();
        run(&["init", "-q", "-b", "main", "source"]);
        run(&["-C", "source", "config", "uploadpack.allowFilter", "true"]);
        std::fs::write(dir.join("source/file.txt"), "original\n").unwrap();
        run(&["-C", "source", "add", "file.txt"]);
        run(&["-C", "source", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "initial"]);
        // This fixture owns both paths. Limit local transport to the two commands that read its source.
        run(&["-c", "protocol.file.allow=always", "clone", "-q", "--no-local", "--filter=blob:none", "--no-checkout", "source", "clone"]);
        run(&["-C", "clone", "read-tree", "HEAD"]);
        std::fs::write(dir.join("clone/file.txt"), "edited\n").unwrap();
        assert!(run(&["-C", "clone", "rev-list", "--objects", "--missing=print", "HEAD"]).contains('?'));
        let diff = git_out(root, &["-C", "clone", "-c", "protocol.file.allow=always", "diff", "--numstat", "-z", "--no-renames", "HEAD", "--"]);
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(parse_numstat(&diff.unwrap_or_default()).len(), 1);
    }

    #[test]
    fn invalid_counts_are_not_zero() {
        for text in ["", "0", "0 error", "2 3 4", "-1 2"] {
            assert_eq!(parse_counts(text), None);
        }
        assert_eq!(parse_counts("3\t1"), Some((3, 1)));
    }

    #[test]
    fn resumo_da_branch() {
        let dir = std::env::temp_dir().join(format!("mae-sum-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        let g = |args: &[&str]| assert!(git_cmd(&root).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap().status.success(), "{args:?}");
        g(&["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "1\n2\n").unwrap();
        g(&["add", "."]);
        g(&["commit", "-qm", "base"]);
        g(&["checkout", "-qb", "feature"]);
        std::fs::write(dir.join("a.txt"), "1\n3\n4\n").unwrap();
        g(&["commit", "-qam", "muda"]);
        std::fs::write(dir.join("novo.txt"), "x\ny").unwrap();
        let s = tauri::async_runtime::block_on(git_summary(root.clone(), Some("main".into()))).unwrap();
        assert_eq!((s.base.as_deref(), s.ahead, s.behind), (Some("main"), 1, 0));
        assert_eq!(
            s.files,
            vec![
                FileStat { path: "a.txt".into(), added: Some(2), removed: Some(1) },
                FileStat { path: "novo.txt".into(), added: Some(2), removed: Some(0) },
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn changes_repo(name: &str) -> PathBuf {
        let dir = temp_dir(name);
        let root = dir.join("scope");
        std::fs::create_dir(&root).unwrap();
        run_git(&dir, &["init", "-q", "-b", "develop"]);
        std::fs::write(root.join("ação a.txt"), "A\n").unwrap();
        std::fs::write(dir.join("ação a.txt"), "outside\n").unwrap();
        run_git(&dir, &["add", "."]);
        run_git(&dir, &["commit", "-qm", "base"]);
        run_git(&dir, &["checkout", "-qb", "feature"]);
        std::fs::write(root.join("ação a.txt"), "C\n").unwrap();
        std::fs::write(dir.join("ação a.txt"), "outside 2\n").unwrap();
        run_git(&dir, &["commit", "-qam", "feature"]);
        std::fs::write(root.join("ação a.txt"), "D\n").unwrap();
        run_git(&root, &["add", "."]);
        std::fs::write(root.join("ação a.txt"), "E\nE2\n").unwrap();
        std::fs::write(root.join("new"), "hello").unwrap();
        root
    }

    fn run_git(dir: &Path, args: &[&str]) {
        let out = git_cmd(dir.to_str().unwrap()).args(["-c","core.autocrlf=false","-c","user.name=test","-c","user.email=test@test","-c","commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn committed_excludes_worktree_and_index() {
        let dir = changes_repo("committed");
        let root = dir.to_str().unwrap();
        let base = Some("develop");
        let list = committed::list(root, base, "feature").unwrap();
        assert_eq!(list.files, vec![committed::Stat { path: "ação a.txt".into(), status: "M".into(), added: Some(1), removed: Some(1) }]);
        let read = |path| committed::file(root, base, &list.revision, path);
        let expected = committed::File::Text { before: "A\n".into(), after: "C\n".into() };
        assert_eq!(read("ação a.txt").unwrap(), expected);
        assert!(read("../ação a.txt").is_err());
        assert!(read("new").is_err());
        std::fs::write(dir.join("ação a.txt"), "A\n").unwrap();
        assert_eq!(read("ação a.txt").unwrap(), expected);
        assert_eq!(git_out(root, &["show", ":./ação a.txt"]).unwrap(), "D");
        run_git(&dir, &["checkout", "-qb", "other"]);
        assert!(read("ação a.txt").is_err());
        assert!(committed::list(root, base, "feature").is_err());
        run_git(&dir, &["checkout", "-q", "feature"]);
        run_git(&dir, &["branch", "-f", "develop", "HEAD"]);
        assert!(read("ação a.txt").is_err());
        assert!(committed::list(root, base, "feature").unwrap().files.is_empty());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn committed_tracks_local_origin_head_and_clean_checkout() {
        let dir = changes_repo("comparison-origin");
        let root = dir.to_str().unwrap();
        assert!(committed::list(root, None, "feature").is_err());
        run_git(&dir, &["update-ref", "refs/remotes/origin/develop", "develop"]);
        run_git(&dir, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
        let initial = committed::list(root, None, "feature").unwrap();
        run_git(&dir, &["restore", "--source=HEAD", "--staged", "--worktree", "."]);
        std::fs::remove_file(dir.join("new")).unwrap();
        let clean = committed::list(root, Some("develop"), "feature").unwrap();
        assert_eq!(clean.revision, initial.revision);
        assert_eq!(clean.files, initial.files);
        let read = || committed::file(root, None, &initial.revision, "ação a.txt");
        assert_eq!(read().unwrap(), committed::File::Text { before: "A\n".into(), after: "C\n".into() });
        run_git(&dir, &["update-ref", "refs/remotes/origin/develop", "HEAD"]);
        assert!(read().is_err());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn committed_reads_only_verified_blobs() {
        use committed::File;
        let dir = changes_repo("branch-blobs");
        let root = dir.to_str().unwrap();
        let base = Some("develop");
        run_git(&dir, &["mv", "ação a.txt", "renamed"]);
        for (path, bytes) in [("empty", vec![]), ("binary", vec![0, 1]), ("big", vec![b'x'; MAX_FILE as usize + 1])] {
            std::fs::write(dir.join(path), bytes).unwrap();
        }
        run_git(&dir, &["add", "."]);
        run_git(&dir, &["commit", "-qm", "rename"]);
        let list = committed::list(root, base, "feature").unwrap();
        let read = |path| committed::file(root, base, &list.revision, path).unwrap();
        assert_eq!(read("empty"), File::Text { before: "".into(), after: "".into() });
        assert_eq!(read("binary"), File::Binary);
        assert_eq!(read("big"), File::TooLarge);
        assert_eq!(read("ação a.txt"), File::Text { before: "A\n".into(), after: "".into() });
        assert_eq!(read("renamed"), File::Text { before: "".into(), after: "E\nE2\n".into() });
        assert!(committed::list(root, Some("missing"), "feature").is_err());
        run_git(&dir, &["checkout", "-q", "--detach"]);
        assert!(committed::list(root, base, "feature").is_err());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn local_stats_match_status() {
        let dir = changes_repo("local-stats");
        let root = dir.to_str().unwrap();
        let local = committed::local(root).unwrap();
        assert_eq!(local.prefix, "scope/");
        assert_eq!(local.files, [
            committed::Stat { path: "ação a.txt".into(), status: "M".into(), added: Some(2), removed: Some(1) },
            committed::Stat { path: "new".into(), status: "?".into(), added: Some(1), removed: Some(0) }
        ]);
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn local_stats_keep_verified_prefix_when_counts_fail() {
        let dir = changes_repo("local-stats-unavailable");
        let root = dir.to_str().unwrap();
        // Metadata failure must not change the independent status contract.
        std::fs::write(dir.parent().unwrap().join(".git/index"), b"bad").unwrap();
        assert!(tauri::async_runtime::block_on(git_changes(root.into())).is_err());
        let local = committed::local(root).unwrap();
        assert_eq!(local.prefix, "scope/");
        assert!(local.files.is_empty());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn find_ignored_is_opt_in() {
        let root = temp_dir("find-ignored");
        std::fs::write(root.join(".gitignore"), "ignored\n").unwrap();
        std::fs::write(root.join("ignored"), "example").unwrap();
        let find_ignored = |enabled| index_files(root.to_str().unwrap(), enabled).contains(&"ignored".to_owned());
        assert!(!find_ignored(false));
        assert!(find_ignored(true));
        std::fs::remove_dir_all(root).unwrap();
    }

    fn temp_dir(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("cw-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn nao_sai_da_pasta_da_sessao() {
        assert!(resolve("/r", "../x").is_err());
        assert!(resolve("/r", "/etc/passwd").is_err());
        assert_eq!(resolve("/r", "a/./b.txt").unwrap(), PathBuf::from("/r/a/b.txt"));
        assert_eq!(resolve("/r", "").unwrap(), PathBuf::from("/r"));
    }

    #[test]
    fn lista_pasta_respeitando_gitignore() {
        let root = temp_dir("lista");
        std::fs::write(root.join(".gitignore"), "bin/\n*.log\n").unwrap();
        std::fs::create_dir_all(root.join("bin")).unwrap();
        std::fs::create_dir_all(root.join("src/sub")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("src/b.cs"), "x").unwrap();
        std::fs::write(root.join("src/A.cs"), "x").unwrap();
        std::fs::write(root.join("src/x.log"), "x").unwrap();
        std::fs::write(root.join("README.md"), "x").unwrap();
        let r = root.to_str().unwrap();

        let names = |l: Vec<DirEntry>| l.into_iter().map(|e| (e.path, e.dir, e.ignored)).collect::<Vec<_>>();
        assert_eq!(
            names(list_dir(r, "", false).unwrap()),
            vec![("src".into(), true, false), (".gitignore".into(), false, false), ("README.md".into(), false, false)]
        );
        // O .gitignore da pasta de cima vale dentro da subpasta.
        assert_eq!(
            names(list_dir(r, "src", false).unwrap()),
            vec![("src/sub".into(), true, false), ("src/A.cs".into(), false, false), ("src/b.cs".into(), false, false)]
        );
        let with_ignored = names(list_dir(r, "", true).unwrap());
        assert!(with_ignored.contains(&("bin".into(), true, true)));
        assert!(!with_ignored.iter().any(|(p, _, _)| p == ".git"));
    }

    #[test]
    fn le_e_grava_mantendo_a_codificacao() {
        let root = temp_dir("codif");
        let r = root.to_str().unwrap();
        // "ação" em ANSI.
        std::fs::write(root.join("velho.cs"), b"a\xe7\xe3o\r\n").unwrap();
        std::fs::write(root.join("bom.txt"), b"\xEF\xBB\xBFoi").unwrap();
        std::fs::write(root.join("img.png"), b"\x89PNG\0\0").unwrap();

        let f = read_file(r, "velho.cs", false).unwrap();
        assert_eq!(f.text.as_deref(), Some("ação\r\n"));
        assert_eq!(f.encoding, Encoding::Windows1252);
        write_file(r, "velho.cs", "ações\r\n", f.encoding, Some(f.mtime)).unwrap();
        assert_eq!(std::fs::read(root.join("velho.cs")).unwrap(), b"a\xe7\xf5es\r\n");

        let f = read_file(r, "bom.txt", false).unwrap();
        assert_eq!((f.text.as_deref(), f.encoding), (Some("oi"), Encoding::Utf8Bom));
        write_file(r, "bom.txt", "olá", f.encoding, None).unwrap();
        assert_eq!(std::fs::read(root.join("bom.txt")).unwrap(), "\u{feff}olá".as_bytes());

        assert!(read_file(r, "img.png", false).unwrap().binary);
    }

    #[test]
    fn nao_grava_por_cima_de_alteracao_de_fora() {
        let root = temp_dir("conflito");
        let r = root.to_str().unwrap();
        std::fs::write(root.join("a.txt"), "1").unwrap();
        let f = read_file(r, "a.txt", false).unwrap();
        assert_eq!(write_file(r, "a.txt", "2", f.encoding, Some(f.mtime + 1)), Err("conflito".into()));
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap(), "1");
    }

    #[test]
    fn busca_por_nome_prefere_o_nome_do_arquivo() {
        let files: Vec<String> = [
            "dotNET/Web/Controllers/PedidoController.cs",
            "dotNET/Web/Views/Pedido/Index.cshtml",
            "docs/planejamento.md",
            "src/pc.ts",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(find(&files, "pedidocontroller", 5)[0], "dotNET/Web/Controllers/PedidoController.cs");
        assert_eq!(find(&files, "pc", 5)[0], "src/pc.ts");
        assert_eq!(find(&files, "views\\pedido", 5)[0], "dotNET/Web/Views/Pedido/Index.cshtml");
        assert!(find(&files, "zzz", 5).is_empty());
    }

    #[test]
    fn status_handles_both_rename_and_copy_columns() {
        for xy in [" R", " C", "R ", "C ", "RM", "CM"] {
            let out = format!("{xy}  novo nome.cs\0Relatorio.cs\0?? z.cs\0");
            assert_eq!(
                parse_status(out.as_bytes()).unwrap(),
                vec![Change { path: " novo nome.cs".into(), status: "R".into() }, Change { path: "z.cs".into(), status: "?".into() }],
                "{xy:?}"
            );
        }
    }

    #[test]
    fn status_ignores_utf8_source_as_one_field() {
        for old in ["faço.cs", "opções.cs", " M outro.cs", "ação\ntexto", "x"] {
            let out = format!(" R novo.cs\0{old}\0");
            assert_eq!(parse_status(out.as_bytes()).unwrap(), vec![Change { path: "novo.cs".into(), status: "R".into() }]);
        }
    }

    #[test]
    fn status_rejects_incomplete_or_invalid_records_without_partial_results() {
        assert_eq!(parse_status(b"").unwrap(), Vec::new());
        for record in [
            " R new\0", "C  new\0\0", " M \0", "M \0", " M last", "\0", " Mxname\0", "xx path\0",
            "  nothing\0", "?? invalid\0 R next\0old", "ç name\0", " M a\0\0?? b\0",
        ] {
            let out = format!("?? valid\0{record}");
            assert!(parse_status(out.as_bytes()).is_err(), "{record:?}");
        }
    }

    #[test]
    fn status_allows_intent_to_add_after_an_index_deletion() {
        let out = b"DA a\0 R new\0old\0R  old\0first\0";
        let changes = parse_status(out).unwrap();
        let paths: Vec<_> = changes.iter().map(|c| c.path.as_str()).collect();
        assert_eq!(paths, ["a", "new", "old"]);
    }

    #[test]
    fn status_only_requires_utf8_for_returned_paths() {
        for xy in ["R ", "C ", " R", " C"] {
            let mut out = format!("{xy} faço.cs\0").into_bytes();
            out.extend_from_slice(b"fa\xe7o.cs\0?? z.cs\0");
            assert_eq!(
                parse_status(&out).unwrap(),
                vec![Change { path: "faço.cs".into(), status: "R".into() }, Change { path: "z.cs".into(), status: "?".into() }]
            );
        }
        assert!(parse_status(b"?? ok\0 R bad\xff\0old\0").is_err());
        assert!(parse_status(b"?? ok\0 R new\0bad\xff").is_err());
    }

    #[test]
    fn status_marks_all_unmerged_pairs_as_conflicts() {
        for xy in ["AA", "DD", "AU", "UA", "UD", "DU", "UU"] {
            let out = format!("{xy} conflict\0");
            assert_eq!(parse_status(out.as_bytes()).unwrap()[0].status, "U", "{xy}");
        }
    }

    #[test]
    fn status_never_replaces_invalid_filename_bytes() {
        assert!(parse_status(b"?? bad\xff.cs\0").is_err());
    }

    #[test]
    fn le_status_do_git() {
        let out = " M src/a.cs\0?? novo.txt\0R  novo-nome.cs\0velho.cs\0D  apagado.cs\0UU conflito.cs\0A  add.cs\0";
        let list = parse_status(out.as_bytes()).unwrap();
        let got: Vec<(&str, &str)> = list.iter().map(|c| (c.path.as_str(), c.status.as_str())).collect();
        assert_eq!(
            got,
            vec![("add.cs", "A"), ("apagado.cs", "D"), ("conflito.cs", "U"), ("novo-nome.cs", "R"), ("novo.txt", "?"), ("src/a.cs", "M")]
        );
    }

    #[test]
    fn status_outside_a_repository_stays_empty() {
        let root = temp_dir("no-repository");
        std::fs::write(root.join("local.txt"), "fixture").unwrap();
        let changes = tauri::async_runtime::block_on(git_changes(root.to_str().unwrap().into())).unwrap();
        assert!(changes.is_empty());
    }

    #[test]
    fn status_e_versao_do_commit_num_repositorio_real() {
        let root = temp_dir("git");
        let r = root.to_str().unwrap();
        let run = |args: &[&str]| assert!(git_cmd(r).args(args).output().unwrap().status.success());
        run(&["init", "-q", "-b", "main"]);
        std::fs::create_dir_all(root.join("pasta com espaço")).unwrap();
        std::fs::write(root.join("pasta com espaço/ação.txt"), "antes\n").unwrap();
        run(&["add", "."]);
        run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
        std::fs::write(root.join("pasta com espaço/ação.txt"), "depois\n").unwrap();

        let changes = tauri::async_runtime::block_on(git_changes(r.into())).unwrap();
        assert_eq!(changes, vec![Change { path: "pasta com espaço/ação.txt".into(), status: "M".into() }]);
        let head = tauri::async_runtime::block_on(git_head_file(r.into(), "pasta com espaço/ação.txt".into())).unwrap();
        assert_eq!(head.as_deref(), Some("antes\n"));
    }

    #[test]
    fn salva_imagem_colada() {
        let base = temp_dir("imagem");
        let path = save_image(&base, "s-1_a", "png", &[1, 2, 3]).unwrap();
        assert!(path.starts_with(base.join("images").join("s-1_a")));
        assert_eq!(path.extension().unwrap(), "png");
        assert_eq!(std::fs::read(&path).unwrap(), vec![1, 2, 3]);
        // Duas seguidas não se sobrescrevem.
        let other = save_image(&base, "s-1_a", "PNG", &[4]).unwrap();
        assert_ne!(path, other);
    }

    #[test]
    fn recusa_extensao_e_sessao_estranhas() {
        let base = temp_dir("imagem-ruim");
        assert!(save_image(&base, "s1", "exe", &[1]).is_err());
        assert!(save_image(&base, "../x", "png", &[1]).is_err());
        assert!(save_image(&base, "", "png", &[1]).is_err());
        assert!(save_image(&base, "s1", "png", &vec![0; MAX_IMAGE + 1]).is_err());
    }
}
