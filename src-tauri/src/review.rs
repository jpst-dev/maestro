//! PR/MR da branch de cada sessão, venha do GitHub ou do GitLab. O provedor
//! é escolhido pelo remoto `origin` do repositório: o host do GitHub
//! configurado vai para o GitHub, o do GitLab para o GitLab.

use std::path::Path;
use std::process::Command;

use serde::Serialize;

use crate::{github, gitlab};

/// Resultado de uma rodada de CI (checks do GitHub ou pipeline do GitLab).
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Ci {
    None,
    Running,
    Passed,
    Failed,
}

/// Situação das revisões humanas.
#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Review {
    Pending,
    Approved,
    Changes,
}

/// PR do GitHub ou MR do GitLab, no mesmo formato.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeRequest {
    /// "github" ou "gitlab"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gitlab: Option<gitlab::MrIdentity>,
    pub provider: &'static str,
    /// Número do PR (#12) ou iid do MR (!12).
    pub number: u64,
    pub title: String,
    /// "open", "merged" ou "closed"
    pub state: String,
    pub draft: bool,
    pub web_url: String,
    pub target_branch: String,
    /// Último commit da branch, para não repetir o mesmo aviso ao Claude.
    pub head_sha: String,
    pub conflict: bool,
    /// GitLab can report no conflict while it is still checking the merge.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_checked: Option<bool>,
    /// O que mais segura o merge, se houver: "discussions", "rebase", "blocked".
    pub blocker: Option<String>,
    pub review: Review,
    pub approved_by: Vec<String>,
    pub comments: u64,
    /// Fios de revisão abertos que esperam resposta de quem abriu o MR
    /// (o último comentário é de outra pessoa). `None` quando não foram lidos
    /// (GitHub, MR fechado ou falha na consulta).
    pub threads: Option<Vec<ReviewThread>>,
    pub ci: Ci,
    /// Falta uma consulta de CI ou a revisão do pipeline não confere.
    pub ci_unconfirmed: bool,
    /// Quem foi chamado para revisar.
    pub reviewers: Vec<String>,
    /// Última mudança no MR, em ISO 8601.
    pub updated_at: Option<String>,
}

/// Fio de revisão aberto, como a API do GitLab devolve em `discussions`.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    /// Id da discussão no GitLab (para responder e resolver depois).
    pub id: String,
    /// Quem abriu o fio.
    pub author: String,
    /// Arquivo e linha, quando o comentário é no diff.
    pub path: Option<String>,
    pub line: Option<u64>,
    /// Texto do primeiro comentário, cortado.
    pub body: String,
    /// Respostas depois do primeiro comentário.
    pub replies: u64,
    /// Id do último comentário: um comentário novo muda o pedido ao Claude.
    pub last_note: u64,
    /// A resposta também depende do texto integral da última fala.
    pub last_note_version: Option<String>,
    pub last_author: Option<String>,
    pub last_body: Option<String>,
    pub web_url: String,
}

pub(crate) fn origin(path: &str) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.args(["remote", "get-url", "origin"]).current_dir(Path::new(path));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok().filter(|o| o.status.success())?;
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Qual provedor atende o remoto (`None` se nenhum dos dois).
pub fn provider_for(remote: &str, github_url: &str, gitlab_url: &str) -> Option<(&'static str, String)> {
    let (host, project) = gitlab::parse_remote(remote)?;
    if host == gitlab::host_of(github_url) {
        Some(("github", project))
    } else if gitlab::matches_instance(remote, gitlab_url) {
        Some(("gitlab", project))
    } else {
        None
    }
}

/// Uma origem sem integração não comprova a ausência de MR.
#[derive(Serialize)]
#[serde(untagged)]
pub enum ReviewStatus {
    Checked { cr: Option<Box<ChangeRequest>>, #[serde(rename = "originId")] origin_id: String },
    Unsupported { unsupported: bool },
}

#[tauri::command]
pub async fn review_status(
    github_url: String, gitlab_url: String, path: String, branch: String, polling: Option<bool>,
) -> Result<ReviewStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let remote = origin(&path).unwrap_or_default();
        let provider = provider_for(&remote, &github_url, &gitlab_url);
        let change = match provider {
            Some(("github", repo)) => github::pull_request(&github_url, &github::stored_token(&github_url)?, &repo, &branch)?,
            Some((_, project)) => gitlab::merge_request(&gitlab_url, &gitlab::stored_token(&gitlab_url)?, &project, &branch, polling.unwrap_or(false))?,
            None => return Ok(ReviewStatus::Unsupported { unsupported: true }),
        };
        Ok(ReviewStatus::Checked { cr: change.map(Box::new), origin_id: crate::review_scheduler::fingerprint(remote.trim()) })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_is_distinct_from_no_mr() {
        let unsupported = ReviewStatus::Unsupported { unsupported: true };
        assert_eq!(serde_json::to_value(unsupported).unwrap(), serde_json::json!({"unsupported":true}));
        let empty = ReviewStatus::Checked { cr: None, origin_id: "alpha".into() };
        assert_eq!(serde_json::to_value(empty).unwrap(), serde_json::json!({"cr":null,"originId":"alpha"}));
    }

    #[test]
    fn escolhe_o_provedor_pelo_remoto() {
        let gh = "https://github.com";
        let gl = "https://gitlab.miisy.me";
        assert_eq!(provider_for("git@github.com:jpst-dev/claude-workspace.git", gh, gl), Some(("github", "jpst-dev/claude-workspace".into())));
        assert_eq!(provider_for("https://gitlab.miisy.me/meweb/meweb.git", gh, gl), Some(("gitlab", "meweb/meweb".into())));
        assert_eq!(provider_for("https://ghe.empresa.com/a/b.git", "https://ghe.empresa.com", gl), Some(("github", "a/b".into())));
        assert_eq!(provider_for("https://gl:8443/g/r.git", gh, "https://gl:9443"), None);
        assert_eq!(provider_for("https://gl:8443/g/r.git", gh, "https://gl:8443"), Some(("gitlab", "g/r".into())));
        assert_eq!(provider_for("https://bitbucket.org/a/b.git", gh, gl), None);
    }
}
