//! Read-only session comparisons. Never use checkout bytes for a committed side.
use super::{MAX_FILE, branch_base, branch_name, decode, git_cmd, looks_binary, untracked_lines};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

const UNAVAILABLE: &str = "Não foi possível verificar a comparação local com a base.";
const STALE: &str = "A revisão mudou. Atualize os arquivos para comparar novamente.";

fn read(root: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = git_cmd(root);
    // A read-only diff never rewrites line endings. Avoid the conversion warning
    // without ignoring other diagnostics or changing Git's normalization.
    if args.first() == Some(&"diff") {
        cmd.args(["-c", "core.safecrlf=false"]);
    }
    let out = cmd.args(args)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .output()
        .map_err(|_| UNAVAILABLE)?;
    if !out.status.success() || !out.stderr.is_empty() {
        return Err(UNAVAILABLE.into());
    }
    Ok(out.stdout)
}

fn line(root: &str, args: &[&str]) -> Result<String, String> {
    let bytes = read(root, args)?;
    let value = std::str::from_utf8(&bytes).map_err(|_| UNAVAILABLE)?;
    Ok(value.strip_suffix('\n').unwrap_or(value).to_owned())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    branch: String,
    head_sha: String,
    base: String,
    base_ref: String,
    base_sha: String,
    merge_base_sha: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Stat {
    pub path: String,
    pub status: String,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

#[derive(Serialize)]
pub struct List {
    pub revision: Revision,
    pub files: Vec<Stat>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum File {
    Text { before: String, after: String },
    Binary,
    TooLarge,
    Unsupported,
}

fn revision(root: &str, base: Option<&str>, branch: &str) -> Result<Revision, String> {
    if branch.is_empty()
        || line(root, &["symbolic-ref", "--quiet", "HEAD"])? != format!("refs/heads/{branch}")
    {
        return Err(STALE.into());
    }
    if let Some(target) = base {
        read(root, &["check-ref-format", &format!("refs/heads/{target}")])?;
    }
    if line(root, &["rev-parse", "--is-shallow-repository"])? != "false" {
        return Err(UNAVAILABLE.into());
    }
    let sha = |name: &str| {
        line(
            root,
            &["rev-parse", "--verify", &format!("{name}^{{commit}}")],
        )
    };
    let head_sha = sha("HEAD")?;
    let (base_ref, Some(ancestor)) = branch_base(root, base, &head_sha).ok_or(UNAVAILABLE)? else {
        return Err(UNAVAILABLE.into());
    };
    let base_sha = sha(&base_ref)?;
    let merge_base_sha = line(root, &["merge-base", "--all", &base_sha, &head_sha])?;
    if merge_base_sha != ancestor || !merge_base_sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(UNAVAILABLE.into());
    }
    Ok(Revision {
        branch: branch.into(),
        head_sha,
        base: branch_name(&base_ref).into(),
        base_ref,
        base_sha,
        merge_base_sha,
    })
}

fn verify(root: &str, base: Option<&str>, expected: &Revision) -> Result<(), String> {
    if revision(root, base, &expected.branch)? != *expected {
        return Err(STALE.into());
    }
    Ok(())
}

fn diff(root: &str, from: &str, to: Option<&str>, format: &str) -> Result<Vec<u8>, String> {
    let mut args = vec![
        "diff",
        "--relative",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "-z",
        format,
        from,
    ];
    args.extend(to);
    args.extend(["--", "."]);
    read(root, &args)
}

type Counts = (Option<u64>, Option<u64>);

fn fields(bytes: &[u8]) -> Result<Vec<&str>, String> {
    if bytes.is_empty() {
        return Ok(vec![]);
    }
    let text = std::str::from_utf8(bytes).map_err(|_| UNAVAILABLE)?;
    Ok(text
        .strip_suffix('\0')
        .ok_or(UNAVAILABLE)?
        .split('\0')
        .collect())
}

fn numbers(bytes: &[u8]) -> Result<HashMap<String, Counts>, String> {
    let mut result = HashMap::new();
    for row in fields(bytes)? {
        let mut parts = row.splitn(3, '\t');
        let a = parts.next().ok_or(UNAVAILABLE)?;
        let b = parts.next().ok_or(UNAVAILABLE)?;
        let path = parts.next().filter(|s| !s.is_empty()).ok_or(UNAVAILABLE)?;
        let counts = if (a, b) == ("-", "-") {
            (None, None)
        } else {
            (
                Some(a.parse().map_err(|_| UNAVAILABLE)?),
                Some(b.parse().map_err(|_| UNAVAILABLE)?),
            )
        };
        if result.insert(path.to_owned(), counts).is_some() {
            return Err(UNAVAILABLE.into());
        }
    }
    Ok(result)
}

pub fn list(root: &str, base: Option<&str>, branch: &str) -> Result<List, String> {
    let revision = revision(root, base, branch)?;
    let compare = |format| {
        diff(
            root,
            &revision.merge_base_sha,
            Some(&revision.head_sha),
            format,
        )
    };
    let mut stats = numbers(&compare("--numstat")?)?;
    let names = compare("--name-status")?;
    let rows = fields(&names)?;
    if rows.len() != stats.len() * 2 {
        return Err(UNAVAILABLE.into());
    }
    let mut files = Vec::new();
    for row in rows.as_chunks::<2>().0 {
        let (status, path) = (row[0], row[1]);
        let (added, removed) = stats.remove(path).ok_or(UNAVAILABLE)?;
        if !matches!(status, "M" | "A" | "D" | "T") {
            return Err(UNAVAILABLE.into());
        }
        files.push(Stat {
            path: path.into(),
            status: status.into(),
            added,
            removed,
        });
    }
    verify(root, base, &revision)?;
    Ok(List { revision, files })
}

fn blob(root: &str, sha: &str, path: &str) -> Result<Result<String, File>, String> {
    let entry = read(root, &["ls-tree", "-z", sha, "--", path])?;
    let rows = fields(&entry)?;
    let [row] = rows.as_slice() else {
        return Err(UNAVAILABLE.into());
    };
    let (meta, name) = row.split_once('\t').ok_or(UNAVAILABLE)?;
    if name != path {
        return Err(UNAVAILABLE.into());
    }
    let mut parts = meta.split_whitespace();
    if !matches!(parts.next(), Some("100644" | "100755")) || parts.next() != Some("blob") {
        return Ok(Err(File::Unsupported));
    }
    let id = parts.next().ok_or(UNAVAILABLE)?;
    let size: u64 = line(root, &["cat-file", "-s", id])?
        .parse()
        .map_err(|_| UNAVAILABLE)?;
    if size > MAX_FILE {
        return Ok(Err(File::TooLarge));
    }
    let bytes = read(root, &["cat-file", "blob", id])?;
    if bytes.len() as u64 != size {
        return Err(UNAVAILABLE.into());
    }
    if looks_binary(&bytes) {
        return Ok(Err(File::Binary));
    }
    Ok(Ok(decode(&bytes).0))
}

pub fn file(
    root: &str,
    base: Option<&str>,
    expected: &Revision,
    path: &str,
) -> Result<File, String> {
    super::resolve(root, path)?;
    verify(root, base, expected)?;
    let from = &expected.merge_base_sha;
    let to = &expected.head_sha;
    let names = read(
        root,
        &[
            "diff",
            "--relative",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "-z",
            "--name-status",
            from,
            to,
            "--",
            path,
        ],
    )?;
    let rows = fields(&names)?;
    let [status, name] = rows.as_slice() else {
        return Err(UNAVAILABLE.into());
    };
    if *name != path || !matches!(*status, "A" | "M" | "D" | "T") {
        return Err(UNAVAILABLE.into());
    }
    let before = if *status == "A" {
        Ok(String::new())
    } else {
        blob(root, from, path)?
    };
    let after = if *status == "D" {
        Ok(String::new())
    } else {
        blob(root, to, path)?
    };
    verify(root, base, expected)?;
    Ok(match (before, after) {
        (Ok(before), Ok(after)) => File::Text { before, after },
        (Err(reason), _) | (_, Err(reason)) => reason,
    })
}

#[derive(Serialize)]
pub struct Local {
    pub prefix: String,
    pub files: Vec<Stat>,
}

// Keep repository paths in the existing delivery contract. Only display paths
// below this session, and never use a subtotal as proof of a commit snapshot.
pub fn local(root: &str) -> Result<Local, String> {
    let prefix = line(root, &["rev-parse", "--show-prefix"])?;
    // git_changes is authoritative. Failing to count lines should not hide
    // otherwise verified changes, nor lose their repository-relative prefix.
    let files = local_counts(root, &prefix).unwrap_or_default();
    Ok(Local { prefix, files })
}

fn local_counts(root: &str, prefix: &str) -> Result<Vec<Stat>, String> {
    let status = || {
        read(
            root,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        )
    };
    let raw = status()?;
    let head = || line(root, &["rev-parse", "--verify", "HEAD"]).ok();
    let start = head();
    let mut counts = start
        .as_deref()
        .and_then(|sha| diff(root, sha, None, "--numstat").ok())
        .and_then(|bytes| numbers(&bytes).ok())
        .unwrap_or_default();
    let mut files = Vec::new();
    let mut budget = 500;
    for change in super::parse_status(&raw)? {
        let Some(path) = change.path.strip_prefix(prefix) else {
            continue;
        };
        let (added, removed) = match change.status.as_str() {
            "?" if budget > 0 => {
                budget -= 1;
                let file = Path::new(root).join(path);
                if file.symlink_metadata().is_ok_and(|m| m.is_file()) {
                    (untracked_lines(&file), Some(0))
                } else {
                    (None, None)
                }
            }
            "R" | "U" => (None, None),
            _ => counts.remove(path).unwrap_or_default(),
        };
        files.push(Stat {
            path: path.into(),
            status: change.status,
            added,
            removed,
        });
    }
    if status()? != raw || head() != start {
        return Err(STALE.into());
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn committed_rejects_partial_or_duplicate_rows() {
        assert!(numbers(b"1\t2\tbad").is_err());
        assert!(numbers(b"1\t2\tx\0-\t-\tx\0").is_err());
        assert!(numbers(b"-\t0\tbad\0").is_err());
        assert_eq!(
            numbers(b"1\t2\ta\tb\0").unwrap()["a\tb"],
            (Some(1), Some(2))
        );
    }
}
