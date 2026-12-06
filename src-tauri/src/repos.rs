//! Procura repositórios git dentro de uma pasta (ex.: a pasta `www` com todos
//! os projetos), para adicionar vários projetos de uma vez.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Até onde descer: `www/cliente/projeto` (3 níveis) cobre o comum.
const MAX_DEPTH: usize = 3;
const MAX_REPOS: usize = 300;
const TIMEOUT: Duration = Duration::from_secs(15);

/// Pastas que nunca guardam projetos e custam caro para percorrer.
const SKIPPED: &[&str] = &[
    "node_modules",
    "vendor",
    "dist",
    "build",
    "target",
    "bin",
    "obj",
    "__pycache__",
    "$RECYCLE.BIN",
    "System Volume Information",
];

#[derive(Serialize, Debug, PartialEq)]
pub struct FoundRepo {
    pub path: String,
    pub name: String,
    /// Caminho a partir da pasta escolhida, ex.: `cliente/projeto`.
    pub relative: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoScan {
    /// A própria pasta escolhida já é um repositório.
    pub is_repo: bool,
    pub repos: Vec<FoundRepo>,
    /// Parou antes de olhar tudo (limite de repositórios ou de tempo).
    pub truncated: bool,
}

/// `.git` pode ser pasta (repositório) ou arquivo (worktree ou submódulo).
fn has_git(dir: &Path) -> bool {
    dir.join(".git").exists()
}

fn skip(name: &str) -> bool {
    name.starts_with('.') || SKIPPED.iter().any(|s| s.eq_ignore_ascii_case(name))
}

pub fn scan(root: &Path, max_depth: usize, max_repos: usize, timeout: Duration) -> RepoScan {
    if has_git(root) {
        return RepoScan {
            is_repo: true,
            repos: vec![],
            truncated: false,
        };
    }
    let started = Instant::now();
    let mut repos = Vec::new();
    let mut truncated = false;
    // Em largura: os projetos mais rasos aparecem antes dos mais fundos.
    let mut queue: VecDeque<(PathBuf, Vec<String>)> =
        VecDeque::from([(root.to_path_buf(), vec![])]);
    'outer: while let Some((dir, segments)) = queue.pop_front() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut children: Vec<(String, PathBuf)> = entries
            .flatten()
            // Atalhos e junções ficam de fora: podem sair da pasta ou dar volta.
            .filter(|e| {
                e.file_type()
                    .map(|t| t.is_dir() && !t.is_symlink())
                    .unwrap_or(false)
            })
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                (!skip(&name)).then(|| (name, e.path()))
            })
            .collect();
        children.sort_by_key(|(n, _)| n.to_lowercase());
        for (name, path) in children {
            if repos.len() >= max_repos || started.elapsed() > timeout {
                truncated = true;
                break 'outer;
            }
            let mut rel = segments.clone();
            rel.push(name.clone());
            if has_git(&path) {
                // Não desce dentro do repositório: submódulos e pastas internas não viram projeto.
                repos.push(FoundRepo {
                    path: path.to_string_lossy().into_owned(),
                    name,
                    relative: rel.join("/"),
                });
            } else if rel.len() < max_depth {
                queue.push_back((path, rel));
            }
        }
    }
    RepoScan {
        is_repo: false,
        repos,
        truncated,
    }
}

#[tauri::command]
pub async fn repos_scan(path: String) -> Result<RepoScan, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("A pasta {path} não existe."));
    }
    tauri::async_runtime::spawn_blocking(move || scan(&root, MAX_DEPTH, MAX_REPOS, TIMEOUT))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("maestro-scan-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn repo(root: &Path, rel: &str) {
        fs::create_dir_all(root.join(rel).join(".git")).unwrap();
    }

    #[test]
    fn acha_repositorios_e_pula_o_que_nao_interessa() {
        let root = tmp("www");
        repo(&root, "beta");
        repo(&root, "Alpha");
        repo(&root, "cliente/loja");
        repo(&root, "a/b/c/fundo-demais");
        repo(&root, "node_modules/pacote");
        repo(&root, ".cache/algo");
        repo(&root, "beta/sub/interno");
        fs::create_dir_all(root.join("vazia")).unwrap();
        // Worktree: .git é um arquivo.
        fs::create_dir_all(root.join("wt")).unwrap();
        fs::write(root.join("wt/.git"), "gitdir: x").unwrap();

        let r = scan(&root, 3, 100, Duration::from_secs(5));
        let rel: Vec<_> = r.repos.iter().map(|x| x.relative.as_str()).collect();
        assert!(!r.is_repo);
        assert_eq!(rel, ["Alpha", "beta", "wt", "cliente/loja"]);
        assert!(!r.truncated);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pasta_que_ja_e_repositorio() {
        let root = tmp("repo");
        fs::create_dir_all(root.join(".git")).unwrap();
        assert!(scan(&root, 3, 100, Duration::from_secs(5)).is_repo);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn para_no_limite() {
        let root = tmp("limite");
        for n in ["a", "b", "c"] {
            repo(&root, n);
        }
        let r = scan(&root, 3, 2, Duration::from_secs(5));
        assert_eq!(r.repos.len(), 2);
        assert!(r.truncated);
        fs::remove_dir_all(root).unwrap();
    }
}
