//! Leitura do GitLab para o quadro: MR da branch de cada sessão, aprovações,
//! comentários e conflitos. Usa um token pessoal só de leitura (`read_api`)
//! guardado no cofre do sistema (Gerenciador de Credenciais no Windows,
//! Keychain no macOS), nunca em arquivo.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::review::{ChangeRequest, Ci, Review};

const KEYRING_SERVICE: &str = "claude-workspace-gitlab";

/// `host` e caminho do projeto a partir da URL do remoto do git.
/// Aceita `git@host:grupo/repo.git`, `ssh://git@host:2222/grupo/repo.git`
/// e `https://host/grupo/repo.git`.
pub fn parse_remote(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let (host, path) = if let Some(rest) = url.split_once("://").map(|(_, r)| r) {
        let rest = rest.rsplit_once('@').map(|(_, r)| r).unwrap_or(rest);
        let (host, path) = rest.split_once('/')?;
        (host.split(':').next()?.to_string(), path.to_string())
    } else {
        // scp: git@host:grupo/repo.git
        let rest = url.rsplit_once('@').map(|(_, r)| r).unwrap_or(url);
        let (host, path) = rest.split_once(':')?;
        (host.to_string(), path.to_string())
    };
    let path = path.trim_end_matches('/').trim_end_matches(".git").trim_matches('/').to_string();
    (!host.is_empty() && path.contains('/')).then(|| (host.to_lowercase(), path))
}

/// Host de uma URL base (`https://gitlab.miisy.me/` -> `gitlab.miisy.me`).
pub fn host_of(base_url: &str) -> String {
    let rest = base_url.split_once("://").map(|(_, r)| r).unwrap_or(base_url);
    rest.split(['/', ':']).next().unwrap_or("").to_lowercase()
}

pub(crate) fn api(base_url: &str) -> String {
    format!("{}/api/v4", base_url.trim_end_matches('/'))
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())
}

pub(crate) fn get(base_url: &str, token: &str, path: &str) -> Result<Value, String> {
    let resp = client()?
        .get(format!("{}{path}", api(base_url)))
        .header("PRIVATE-TOKEN", token)
        .send()
        .map_err(|e| format!("Não foi possível falar com o GitLab: {e}"))?;
    match resp.status().as_u16() {
        200 => resp.json().map_err(|e| e.to_string()),
        401 => Err("Token do GitLab inválido ou vencido".into()),
        403 => Err("O token não tem permissão (precisa de read_api)".into()),
        404 => Err("Não encontrado no GitLab".into()),
        code => Err(format!("GitLab respondeu {code}")),
    }
}

/// Codifica o caminho do projeto para a URL (`grupo/repo` -> `grupo%2Frepo`).
pub(crate) fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TokenInfo {
    pub username: Option<String>,
    pub name: Option<String>,
    pub scopes: Vec<String>,
    /// AAAA-MM-DD, quando o token vence.
    pub expires_at: Option<String>,
}

pub fn token_info(base_url: &str, token: &str) -> Result<TokenInfo, String> {
    let me = get(base_url, token, "/user")?;
    // Disponível desde o GitLab 16; se falhar, segue sem a data.
    let pat = get(base_url, token, "/personal_access_tokens/self").unwrap_or(Value::Null);
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(String::from);
    Ok(TokenInfo {
        username: s(&me, "username"),
        name: s(&pat, "name"),
        scopes: pat
            .get("scopes")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default(),
        expires_at: s(&pat, "expires_at"),
    })
}

/// Estado do pipeline do GitLab no formato comum.
fn ci_of(status: &str) -> Ci {
    match status {
        "success" => Ci::Passed,
        "failed" => Ci::Failed,
        "running" | "pending" | "created" | "preparing" | "waiting_for_resource" | "scheduled" => Ci::Running,
        _ => Ci::None,
    }
}

fn pipeline_ci(mr: &Value) -> (Ci, bool) {
    let head = mr["sha"].as_str().unwrap_or("").trim();
    let pipeline = &mr["head_pipeline"];
    if pipeline.is_null() {
        return (Ci::None, head.is_empty());
    }
    let revision = pipeline["sha"].as_str().unwrap_or("").trim();
    if !matches!(head.len(), 40 | 64) || !head.bytes().all(|b| b.is_ascii_hexdigit()) || !head.eq_ignore_ascii_case(revision) {
        return (Ci::None, true);
    }
    let status = pipeline["status"].as_str().unwrap_or("");
    let ci = ci_of(status);
    (ci, ci == Ci::None)
}

/// MR mais recente da branch no projeto (`grupo/repo`), com aprovações e pipeline.
pub fn merge_request(base_url: &str, token: &str, project: &str, branch: &str) -> Result<Option<ChangeRequest>, String> {
    let list = get(
        base_url,
        token,
        &format!(
            "/projects/{}/merge_requests?source_branch={}&state=all&order_by=updated_at&sort=desc&per_page=1",
            encode(project),
            encode(branch)
        ),
    )?;
    let Some(item) = list.as_array().and_then(|a| a.first()) else { return Ok(None) };
    let iid = item.get("iid").and_then(Value::as_u64).unwrap_or(0);
    // O MR sozinho traz o pipeline (`head_pipeline`), que a lista não traz.
    let one = get(base_url, token, &format!("/projects/{}/merge_requests/{iid}", encode(project))).unwrap_or(Value::Null);
    let mr = if one.is_object() { &one } else { item };
    let s = |k: &str| mr.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let approvals = get(base_url, token, &format!("/projects/{}/merge_requests/{iid}/approvals", encode(project))).unwrap_or(Value::Null);
    let approved_by: Vec<String> = approvals
        .get("approved_by")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.pointer("/user/name").and_then(Value::as_str).map(String::from)).collect())
        .unwrap_or_default();
    let status = s("detailed_merge_status");
    let state = match s("state").as_str() {
        "opened" => "open",
        "merged" => "merged",
        _ => "closed",
    };
    let (ci, ci_unconfirmed) = pipeline_ci(mr);
    Ok(Some(ChangeRequest {
        provider: "gitlab",
        number: iid,
        title: s("title"),
        state: state.into(),
        draft: mr.get("draft").and_then(Value::as_bool).unwrap_or(false),
        web_url: s("web_url"),
        target_branch: s("target_branch"),
        head_sha: s("sha"),
        conflict: mr.get("has_conflicts").and_then(Value::as_bool).unwrap_or(false) || status == "conflict",
        blocker: match status.as_str() {
            "discussions_not_resolved" => Some("discussions".into()),
            "need_rebase" => Some("rebase".into()),
            _ => None,
        },
        review: if status == "requested_changes" {
            Review::Changes
        } else if approved_by.is_empty() {
            Review::Pending
        } else {
            Review::Approved
        },
        approved_by,
        comments: mr.get("user_notes_count").and_then(Value::as_u64).unwrap_or(0),
        ci,
        ci_unconfirmed: ci_unconfirmed || !one.is_object(),
    }))
}

fn keyring_entry(base_url: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &host_of(base_url)).map_err(|e| e.to_string())
}

pub fn stored_token(base_url: &str) -> Result<String, String> {
    keyring_entry(base_url)?.get_password().map_err(|_| "Conecte o GitLab nas Configurações".to_string())
}

/// Confere o token e guarda no cofre do sistema.
#[tauri::command]
pub async fn gitlab_connect(base_url: String, token: String) -> Result<TokenInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = token_info(&base_url, token.trim())?;
        keyring_entry(&base_url)?.set_password(token.trim()).map_err(|e| e.to_string())?;
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn gitlab_disconnect(base_url: String) -> Result<(), String> {
    match keyring_entry(&base_url)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Situação do token guardado (`None` se não houver).
#[tauri::command]
pub async fn gitlab_status(base_url: String) -> Result<Option<TokenInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(token) = stored_token(&base_url) else { return Ok(None) };
        token_info(&base_url, &token).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn remotos() {
        let r = |u: &str| parse_remote(u).map(|(h, p)| format!("{h}|{p}"));
        assert_eq!(r("git@gitlab.miisy.me:meweb/meweb.git").as_deref(), Some("gitlab.miisy.me|meweb/meweb"));
        assert_eq!(r("https://gitlab.miisy.me/grupo/sub/api.git\n").as_deref(), Some("gitlab.miisy.me|grupo/sub/api"));
        assert_eq!(r("ssh://git@GitLab.miisy.me:2222/g/r.git").as_deref(), Some("gitlab.miisy.me|g/r"));
        assert_eq!(r("https://user:tok@gitlab.miisy.me/g/r").as_deref(), Some("gitlab.miisy.me|g/r"));
        assert_eq!(r("/caminho/local"), None);
        assert_eq!(host_of("https://gitlab.miisy.me/"), "gitlab.miisy.me");
        assert_eq!(host_of("http://localhost:8080"), "localhost");
        assert_eq!(encode("g/sub/r"), "g%2Fsub%2Fr");
        assert_eq!(encode("feature/PF-1-login"), "feature%2FPF-1-login");
    }

    /// GitLab simulado: responde conforme o caminho e confere o token.
    fn fake_gitlab() -> String {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let ok = req.headers().iter().any(|h| h.field.as_str().as_str().eq_ignore_ascii_case("PRIVATE-TOKEN") && h.value.as_str() == "tok");
                let url = req.url().to_string();
                let (code, body) = if !ok {
                    (401, "{}".to_string())
                } else if url == "/api/v4/user" {
                    (200, r#"{"username":"joao"}"#.into())
                } else if url == "/api/v4/personal_access_tokens/self" {
                    (200, r#"{"name":"claude-workspace","scopes":["read_api"],"expires_at":"2027-01-10"}"#.into())
                } else if url.starts_with("/api/v4/projects/meweb%2Fmeweb/merge_requests?source_branch=feature%2FPF-1") {
                    (200, r#"[{"iid":42,"title":"PF-1 login","state":"opened","draft":false,"web_url":"https://g/mr/42","has_conflicts":true,"detailed_merge_status":"conflict","user_notes_count":3,"target_branch":"master"}]"#.into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/42" {
                    (200, r#"{"iid":42,"title":"PF-1 login","state":"opened","draft":false,"web_url":"https://g/mr/42","has_conflicts":true,"detailed_merge_status":"conflict","user_notes_count":3,"target_branch":"master","sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_pipeline":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","status":"failed"}}"#.into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/42/approvals" {
                    (200, r#"{"approved_by":[{"user":{"name":"Maria"}}]}"#.into())
                } else if url.contains("/merge_requests?") {
                    (200, "[]".into())
                } else {
                    (404, "{}".into())
                };
                let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code));
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn pipeline_must_belong_to_current_commit() {
        let sha = "a".repeat(40);
        for status in ["canceled", "manual"] {
            let mr = serde_json::json!({"sha": sha, "head_pipeline":{"status":status,"sha":sha}});
            assert_eq!(pipeline_ci(&mr), (Ci::None, true));
        }
        for status in ["failed", "success"] {
            for revision in [Some("b".repeat(40)), Some("a".repeat(7)), None] {
                let mr = serde_json::json!({"sha": sha, "head_pipeline":{"status":status, "sha":revision}});
                assert_eq!(pipeline_ci(&mr), (Ci::None, true));
            }
        }
        assert_eq!(pipeline_ci(&serde_json::json!({"sha": sha, "head_pipeline":null})), (Ci::None, false));
        let mr = serde_json::json!({"sha": sha, "head_pipeline":{"status":"failed","sha":sha.to_uppercase()}});
        assert_eq!(pipeline_ci(&mr), (Ci::Failed, false));
    }

    #[test]
    fn le_token_e_mr_do_gitlab_simulado() {
        let base = fake_gitlab();
        let info = token_info(&base, "tok").unwrap();
        assert_eq!(info.username.as_deref(), Some("joao"));
        assert_eq!(info.scopes, ["read_api"]);
        assert_eq!(info.expires_at.as_deref(), Some("2027-01-10"));
        assert_eq!(token_info(&base, "errado").unwrap_err(), "Token do GitLab inválido ou vencido");

        let mr = merge_request(&base, "tok", "meweb/meweb", "feature/PF-1").unwrap().unwrap();
        assert_eq!(mr.number, 42);
        assert_eq!(mr.state, "open");
        assert!(mr.conflict);
        assert_eq!(mr.ci, Ci::Failed);
        assert_eq!(mr.review, Review::Approved);
        assert_eq!(mr.comments, 3);
        assert_eq!(mr.approved_by, ["Maria"]);
        assert_eq!(merge_request(&base, "tok", "meweb/meweb", "sem-mr").unwrap(), None);
    }
}
