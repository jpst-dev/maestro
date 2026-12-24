//! Leitura do GitHub para o quadro: PR da branch de cada sessão, reviews,
//! checks (CI) e conflitos. Serve para github.com e para GitHub Enterprise.
//! O token fica no cofre do sistema, como o do GitLab; dá para trazer o do
//! GitHub CLI (`gh auth token`) com um clique nas Configurações.

use std::collections::HashMap;
use std::process::Command;
use std::time::Duration;

use serde_json::Value;

use crate::gitlab::{host_of, TokenInfo};
use crate::review::{ChangeRequest, Ci, Review};

const KEYRING_SERVICE: &str = "claude-workspace-github";

/// Raiz da API: api.github.com para o github.com, `/api/v3` no Enterprise.
fn api(base_url: &str) -> String {
    if host_of(base_url) == "github.com" {
        "https://api.github.com".into()
    } else {
        format!("{}/api/v3", base_url.trim_end_matches('/'))
    }
}

pub(crate) fn send(base_url: &str, token: &str, path: &str) -> Result<reqwest::blocking::Response, String> {
    let resp = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("{}{path}", api(base_url)))
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "claude-workspace")
        .send()
        .map_err(|e| format!("Não foi possível falar com o GitHub: {e}"))?;
    match resp.status().as_u16() {
        200 => Ok(resp),
        401 => Err("Token do GitHub inválido ou vencido".into()),
        403 => Err("O GitHub recusou: sem permissão ou limite de consultas".into()),
        404 => Err("Não encontrado no GitHub (o token tem acesso a este repositório?)".into()),
        code => Err(format!("GitHub respondeu {code}")),
    }
}

pub(crate) fn get(base_url: &str, token: &str, path: &str) -> Result<Value, String> {
    send(base_url, token, path)?.json().map_err(|e| e.to_string())
}

/// POST na API; devolve o código e o corpo (o chamador decide o que é erro).
pub(crate) fn post(base_url: &str, token: &str, path: &str, body: &Value) -> Result<(u16, Value), String> {
    let resp = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .post(format!("{}{path}", api(base_url)))
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "claude-workspace")
        .json(body)
        .send()
        .map_err(|e| format!("Não foi possível falar com o GitHub: {e}"))?;
    let code = resp.status().as_u16();
    Ok((code, resp.json().unwrap_or(Value::Null)))
}

/// Codifica um valor de query (`feature/x` -> `feature%2Fx`).
pub(crate) fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn token_info(base_url: &str, token: &str) -> Result<TokenInfo, String> {
    let resp = send(base_url, token, "/user")?;
    let header = |k: &str| resp.headers().get(k).and_then(|v| v.to_str().ok()).map(String::from);
    // Token clássico informa os escopos; o fine-grained, a data de vencimento.
    let scopes = header("x-oauth-scopes")
        .map(|s| s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect())
        .unwrap_or_default();
    let expires_at = header("github-authentication-token-expiration").map(|s| s.chars().take(10).collect());
    let me: Value = resp.json().map_err(|e| e.to_string())?;
    Ok(TokenInfo {
        username: me.get("login").and_then(Value::as_str).map(String::from),
        name: None,
        scopes,
        expires_at,
    })
}

/// Último review de cada pessoa decide: mudanças pedidas pesa mais que aprovação.
fn review_of(reviews: &Value) -> (Review, Vec<String>) {
    let mut last: Vec<(String, String)> = Vec::new();
    for r in reviews.as_array().into_iter().flatten() {
        let who = r.pointer("/user/login").and_then(Value::as_str).unwrap_or("").to_string();
        let state = r.get("state").and_then(Value::as_str).unwrap_or("").to_string();
        if !matches!(state.as_str(), "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED") {
            continue; // comentário não muda a decisão
        }
        last.retain(|(w, _)| w != &who);
        last.push((who, state));
    }
    let approved: Vec<String> = last.iter().filter(|(_, s)| s == "APPROVED").map(|(w, _)| w.clone()).collect();
    let review = if last.iter().any(|(_, s)| s == "CHANGES_REQUESTED") {
        Review::Changes
    } else if approved.is_empty() {
        Review::Pending
    } else {
        Review::Approved
    };
    (review, approved)
}

/// Junta check runs (Actions e apps) e statuses antigos num resultado só.
fn ci_of(check_runs: &Value, status: &Value) -> Ci {
    let mut seen = false;
    let mut running = false;
    let mut inconclusive = false;
    // Só a rodada mais recente de cada check conta (re-run substitui a anterior).
    let mut latest: HashMap<String, &Value> = HashMap::new();
    for run in check_runs.get("check_runs").and_then(Value::as_array).into_iter().flatten() {
        let name = run.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let id = run.get("id").and_then(Value::as_u64).unwrap_or(0);
        let newer = latest.get(&name).is_none_or(|old| old.get("id").and_then(Value::as_u64).unwrap_or(0) < id);
        if newer {
            latest.insert(name, run);
        }
    }
    for run in latest.values() {
        seen = true;
        if run.get("status").and_then(Value::as_str) != Some("completed") {
            running = true;
            continue;
        }
        match run["conclusion"].as_str() {
            Some("failure" | "timed_out" | "action_required" | "startup_failure") => return Ci::Failed,
            Some("success" | "neutral" | "skipped") => {}
            _ => inconclusive = true,
        }
    }
    if status.get("total_count").and_then(Value::as_u64).unwrap_or(0) > 0 {
        seen = true;
        match status.get("state").and_then(Value::as_str) {
            Some("failure" | "error") => return Ci::Failed,
            Some("pending") => running = true,
            Some("success") => {}
            _ => inconclusive = true,
        }
    }
    if inconclusive {
        return Ci::None;
    }
    match (seen, running) {
        (false, _) => Ci::None,
        (true, true) => Ci::Running,
        (true, false) => Ci::Passed,
    }
}

/// PR mais recente da branch no repositório (`dono/repo`).
pub fn pull_request(base_url: &str, token: &str, repo: &str, branch: &str) -> Result<Option<ChangeRequest>, String> {
    let owner = repo.split('/').next().unwrap_or("");
    let list = get(
        base_url,
        token,
        &format!("/repos/{repo}/pulls?head={}&state=all&sort=updated&direction=desc&per_page=1", encode(&format!("{owner}:{branch}"))),
    )?;
    let Some(item) = list.as_array().and_then(|a| a.first()) else { return Ok(None) };
    let number = item.get("number").and_then(Value::as_u64).unwrap_or(0);
    // O PR sozinho traz mergeable_state e contagem de comentários.
    let one = get(base_url, token, &format!("/repos/{repo}/pulls/{number}")).unwrap_or(Value::Null);
    let pr = if one.is_object() { &one } else { item };
    let s = |k: &str| pr.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let merged = pr.get("merged_at").is_some_and(|v| !v.is_null());
    let state = if merged { "merged" } else if s("state") == "open" { "open" } else { "closed" };
    let reviews = get(base_url, token, &format!("/repos/{repo}/pulls/{number}/reviews?per_page=100")).unwrap_or(Value::Null);
    let (review, approved_by) = review_of(&reviews);
    let sha = pr.pointer("/head/sha").and_then(Value::as_str).unwrap_or("").to_string();
    let (ci, ci_unconfirmed) = if sha.is_empty() || state != "open" {
        (Ci::None, state == "open")
    } else {
        let runs = get(base_url, token, &format!("/repos/{repo}/commits/{sha}/check-runs?per_page=100")).unwrap_or(Value::Null);
        let status = get(base_url, token, &format!("/repos/{repo}/commits/{sha}/status")).unwrap_or(Value::Null);
        checked_ci(&runs, &status)
    };
    let mergeable_state = s("mergeable_state");
    let count = |k: &str| pr.get(k).and_then(Value::as_u64).unwrap_or(0);
    Ok(Some(ChangeRequest {
        gitlab: None,
        provider: "github",
        number,
        title: s("title"),
        state: state.into(),
        draft: pr.get("draft").and_then(Value::as_bool).unwrap_or(false),
        web_url: s("html_url"),
        target_branch: pr.pointer("/base/ref").and_then(Value::as_str).unwrap_or("").to_string(),
        head_sha: sha.clone(),
        conflict: mergeable_state == "dirty",
        conflict_checked: None,
        blocker: match mergeable_state.as_str() {
            "behind" => Some("rebase".into()),
            _ => None,
        },
        review,
        approved_by,
        comments: count("comments") + count("review_comments"),
        threads: None,
        ci,
        ci_unconfirmed: ci_unconfirmed || !one.is_object(),
        reviewers: pr["requested_reviewers"].as_array()
            .map(|a| a.iter().filter_map(|x| x["login"].as_str().map(String::from)).collect()).unwrap_or_default(),
        updated_at: pr["updated_at"].as_str().map(String::from),
    }))
}

fn checked_ci(runs: &Value, status: &Value) -> (Ci, bool) {
    let ci = ci_of(runs, status);
    let incomplete = !status["total_count"].is_u64() || runs["check_runs"].as_array().is_none_or(|list| {
        runs["total_count"].as_u64().is_some_and(|total| total > list.len() as u64)
            || (ci == Ci::None && (!list.is_empty() || status["total_count"].as_u64().unwrap_or(0) > 0))
    });
    if incomplete && ci != Ci::Failed { (Ci::None, true) } else { (ci, incomplete) }
}

fn keyring_entry(base_url: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &host_of(base_url)).map_err(|e| e.to_string())
}

pub fn stored_token(base_url: &str) -> Result<String, String> {
    keyring_entry(base_url)?.get_password().map_err(|_| "Conecte o GitHub nas Configurações".to_string())
}

/// Confere o token e guarda no cofre do sistema.
#[tauri::command]
pub async fn github_connect(base_url: String, token: String) -> Result<TokenInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = token_info(&base_url, token.trim())?;
        keyring_entry(&base_url)?.set_password(token.trim()).map_err(|e| e.to_string())?;
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn github_disconnect(base_url: String) -> Result<(), String> {
    match keyring_entry(&base_url)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Situação do token guardado (`None` se não houver).
#[tauri::command]
pub async fn github_status(base_url: String) -> Result<Option<TokenInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(token) = stored_token(&base_url) else { return Ok(None) };
        token_info(&base_url, &token).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Token do GitHub CLI (`gh auth token`), para conectar sem criar outro token.
/// Só roda quando a pessoa clica no botão.
#[tauri::command]
pub async fn github_cli_token(base_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("gh");
        cmd.args(["auth", "token", "--hostname", &host_of(&base_url)]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().map_err(|_| "O GitHub CLI (gh) não foi encontrado".to_string())?;
        let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !token.is_empty() {
            Ok(token)
        } else {
            Err("O gh não está logado neste host. Rode `gh auth login` ou cole um token".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn api_do_github_e_do_enterprise() {
        assert_eq!(api("https://github.com"), "https://api.github.com");
        assert_eq!(api("https://ghe.empresa.com/"), "https://ghe.empresa.com/api/v3");
    }

    #[test]
    fn reviews_e_checks() {
        let reviews: Value = serde_json::from_str(
            r#"[{"user":{"login":"ana"},"state":"CHANGES_REQUESTED"},{"user":{"login":"bia"},"state":"APPROVED"},{"user":{"login":"ana"},"state":"COMMENTED"},{"user":{"login":"ana"},"state":"APPROVED"}]"#,
        )
        .unwrap();
        assert_eq!(review_of(&reviews), (Review::Approved, vec!["bia".to_string(), "ana".to_string()]));
        let changes: Value = serde_json::from_str(r#"[{"user":{"login":"ana"},"state":"CHANGES_REQUESTED"}]"#).unwrap();
        assert_eq!(review_of(&changes).0, Review::Changes);
        assert_eq!(review_of(&Value::Null).0, Review::Pending);

        let runs = |j: &str| serde_json::from_str::<Value>(j).unwrap();
        let none = Value::Null;
        assert_eq!(ci_of(&none, &none), Ci::None);
        assert_eq!(ci_of(&runs(r#"{"check_runs":[{"id":1,"name":"test","status":"completed","conclusion":"success"}]}"#), &none), Ci::Passed);
        assert_eq!(ci_of(&runs(r#"{"check_runs":[{"id":1,"name":"test","status":"in_progress","conclusion":null}]}"#), &none), Ci::Running);
        // Re-run que passou substitui a rodada que falhou.
        assert_eq!(
            ci_of(&runs(r#"{"check_runs":[{"id":2,"name":"test","status":"completed","conclusion":"success"},{"id":1,"name":"test","status":"completed","conclusion":"failure"}]}"#), &none),
            Ci::Passed
        );
        assert_eq!(ci_of(&none, &runs(r#"{"state":"failure","total_count":1}"#)), Ci::Failed);
        assert_eq!(ci_of(&none, &runs(r#"{"state":"pending","total_count":0}"#)), Ci::None);
    }

    /// GitHub simulado: responde conforme o caminho e confere o token.
    fn fake_github() -> String {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let ok = req.headers().iter().any(|h| h.field.as_str().as_str().eq_ignore_ascii_case("Authorization") && h.value.as_str() == "Bearer tok");
                let url = req.url().to_string();
                let mut headers = vec![];
                let (code, body) = if !ok {
                    (401, "{}".to_string())
                } else if url == "/api/v3/user" {
                    headers.push(tiny_http::Header::from_bytes("github-authentication-token-expiration", "2027-01-10 12:00:00 UTC").unwrap());
                    (200, r#"{"login":"jpst-dev"}"#.into())
                } else if url == "/api/v3/repos/jp/app/pulls?head=jp%3Afeat%2Flogin&state=all&sort=updated&direction=desc&per_page=1" {
                    (200, r#"[{"number":7}]"#.into())
                } else if url == "/api/v3/repos/jp/app/pulls/7" {
                    (200, r#"{"number":7,"title":"Login","state":"open","merged_at":null,"draft":false,"html_url":"https://gh/pull/7","mergeable_state":"dirty","comments":2,"review_comments":1,"head":{"sha":"abc"},"base":{"ref":"main"}}"#.into())
                } else if url == "/api/v3/repos/jp/app/pulls/7/reviews?per_page=100" {
                    (200, r#"[{"user":{"login":"ana"},"state":"CHANGES_REQUESTED"}]"#.into())
                } else if url == "/api/v3/repos/jp/app/commits/abc/check-runs?per_page=100" {
                    (200, r#"{"check_runs":[{"id":1,"name":"ci","status":"completed","conclusion":"failure"}]}"#.into())
                } else if url == "/api/v3/repos/jp/app/commits/abc/status" {
                    (200, r#"{"state":"pending","total_count":0}"#.into())
                } else if url.contains("/pulls?") {
                    (200, "[]".into())
                } else {
                    (404, "{}".into())
                };
                let mut resp = tiny_http::Response::from_string(body).with_status_code(code);
                for h in headers {
                    resp.add_header(h);
                }
                let _ = req.respond(resp);
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn incomplete_ci_preserves_confirmed_failure_only() {
        let passed = serde_json::json!({"state":"success", "total_count":1});
        let failed = serde_json::json!({"state":"failure", "total_count":1});
        assert_eq!(checked_ci(&Value::Null, &passed), (Ci::None, true));
        assert_eq!(checked_ci(&Value::Null, &failed), (Ci::Failed, true));
        let truncated = serde_json::json!({"total_count": 2, "check_runs":[{"status":"completed","conclusion":"success"}]});
        assert_eq!(checked_ci(&truncated, &passed), (Ci::None, true));
        let cancelled = serde_json::json!({"check_runs":[{"status":"completed","conclusion":"cancelled"}]});
        assert_eq!(checked_ci(&cancelled, &passed), (Ci::None, true));
        assert_eq!(checked_ci(&cancelled, &failed).0, Ci::Failed);
        assert_eq!(checked_ci(&serde_json::json!({"check_runs":[]}), &passed), (Ci::Passed, false));
    }

    #[test]
    fn le_token_e_pr_do_github_simulado() {
        let base = fake_github();
        let info = token_info(&base, "tok").unwrap();
        assert_eq!(info.username.as_deref(), Some("jpst-dev"));
        assert_eq!(info.expires_at.as_deref(), Some("2027-01-10"));
        assert_eq!(token_info(&base, "errado").unwrap_err(), "Token do GitHub inválido ou vencido");

        let pr = pull_request(&base, "tok", "jp/app", "feat/login").unwrap().unwrap();
        assert_eq!(pr.number, 7);
        assert_eq!(pr.state, "open");
        assert!(pr.conflict);
        assert_eq!(pr.review, Review::Changes);
        assert_eq!(pr.ci, Ci::Failed);
        assert!(!pr.ci_unconfirmed);
        assert_eq!(pr.comments, 3);
        assert_eq!(pr.target_branch, "main");
        assert_eq!(pr.head_sha, "abc");
        assert_eq!(pull_request(&base, "tok", "jp/app", "sem-pr").unwrap(), None);
    }
}
