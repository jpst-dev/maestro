//! Origem da tarefa: lê título e descrição de uma issue do Jira (Cloud ou
//! Server/Data Center) ou da issue `#n` do repositório (GitHub ou GitLab),
//! para a sessão já abrir com o contexto. Tokens no cofre do sistema.

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::gitlab::{host_of, TokenInfo};
use crate::review::{origin, provider_for};
use crate::{github, gitlab};

const JIRA_SERVICE: &str = "claude-workspace-jira";

/// Item de origem, no mesmo formato para Jira, GitHub e GitLab.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// PROJ-123 no Jira, #12 no repositório.
    pub key: String,
    pub title: String,
    pub body: String,
    pub url: String,
    /// Tipo (Bug, Story…) ou etiquetas.
    pub kind: Option<String>,
    pub status: Option<String>,
}

// ---------- Jira ----------

/// Credencial do Jira: no Cloud, e-mail + API token (Basic); no Server/Data
/// Center, só o token pessoal (Bearer).
#[derive(Debug, PartialEq)]
struct JiraAuth {
    email: Option<String>,
    token: String,
}

impl JiraAuth {
    fn encode(&self) -> String {
        match &self.email {
            Some(e) => format!("{e}\n{}", self.token),
            None => self.token.clone(),
        }
    }
    fn decode(s: &str) -> Self {
        match s.split_once('\n') {
            Some((e, t)) => JiraAuth { email: Some(e.to_string()), token: t.to_string() },
            None => JiraAuth { email: None, token: s.to_string() },
        }
    }
}

fn jira_get(base_url: &str, auth: &JiraAuth, path: &str) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let req = client.get(format!("{}/rest/api/2{path}", base_url.trim_end_matches('/'))).header("Accept", "application/json");
    let req = match &auth.email {
        Some(email) => req.basic_auth(email, Some(&auth.token)),
        None => req.bearer_auth(&auth.token),
    };
    let resp = req.send().map_err(|e| format!("Não foi possível falar com o Jira: {e}"))?;
    match resp.status().as_u16() {
        200 => resp.json().map_err(|e| e.to_string()),
        401 => Err("Token do Jira inválido ou vencido".into()),
        403 => Err("O Jira recusou: sem permissão".into()),
        404 => Err("Issue não encontrada no Jira (ou sem acesso)".into()),
        code => Err(format!("Jira respondeu {code}")),
    }
}

fn jira_entry(base_url: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(JIRA_SERVICE, &host_of(base_url)).map_err(|e| e.to_string())
}

fn jira_auth(base_url: &str) -> Result<JiraAuth, String> {
    let s = jira_entry(base_url)?.get_password().map_err(|_| "Conecte o Jira nas Configurações".to_string())?;
    Ok(JiraAuth::decode(&s))
}

fn jira_me(base_url: &str, auth: &JiraAuth) -> Result<TokenInfo, String> {
    let me = jira_get(base_url, auth, "/myself")?;
    let s = |k: &str| me.get(k).and_then(Value::as_str).map(String::from);
    Ok(TokenInfo { username: s("emailAddress").or_else(|| s("name")), name: s("displayName"), scopes: vec![], expires_at: None })
}

fn jira_issue_get(base_url: &str, auth: &JiraAuth, key: &str) -> Result<Issue, String> {
    // API v2: descrição em texto (wiki), igual no Cloud e no Server.
    let v = jira_get(base_url, auth, &format!("/issue/{}?fields=summary,description,issuetype,status", github::encode(key)))?;
    let f = |p: &str| v.pointer(p).and_then(Value::as_str).map(String::from);
    let key = f("/key").unwrap_or_else(|| key.to_uppercase());
    Ok(Issue {
        url: format!("{}/browse/{key}", base_url.trim_end_matches('/')),
        key,
        title: f("/fields/summary").unwrap_or_default(),
        body: f("/fields/description").unwrap_or_default(),
        kind: f("/fields/issuetype/name"),
        status: f("/fields/status/name"),
    })
}

#[tauri::command]
pub async fn jira_connect(base_url: String, email: Option<String>, token: String) -> Result<TokenInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let email = email.map(|e| e.trim().to_string()).filter(|e| !e.is_empty());
        let auth = JiraAuth { email, token: token.trim().to_string() };
        let info = jira_me(&base_url, &auth)?;
        jira_entry(&base_url)?.set_password(&auth.encode()).map_err(|e| e.to_string())?;
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn jira_disconnect(base_url: String) -> Result<(), String> {
    match jira_entry(&base_url)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn jira_status(base_url: String) -> Result<Option<TokenInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(auth) = jira_auth(&base_url) else { return Ok(None) };
        jira_me(&base_url, &auth).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn jira_issue(base_url: String, key: String) -> Result<Issue, String> {
    tauri::async_runtime::spawn_blocking(move || jira_issue_get(&base_url, &jira_auth(&base_url)?, &key))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- Issue do repositório ----------

pub fn github_issue(base_url: &str, token: &str, repo: &str, number: u64) -> Result<Issue, String> {
    let v = github::get(base_url, token, &format!("/repos/{repo}/issues/{number}"))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let labels: Vec<String> = v
        .get("labels")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|l| l.get("name").and_then(Value::as_str).map(String::from)).collect())
        .unwrap_or_default();
    Ok(Issue {
        key: format!("#{number}"),
        title: s("title"),
        body: s("body"),
        url: s("html_url"),
        kind: (!labels.is_empty()).then(|| labels.join(", ")),
        status: Some(s("state")).filter(|x| !x.is_empty()),
    })
}

pub fn gitlab_issue(base_url: &str, token: &str, project: &str, number: u64) -> Result<Issue, String> {
    let v = gitlab::get(base_url, token, &format!("/projects/{}/issues/{number}", gitlab::encode(project)))?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let labels: Vec<String> = v
        .get("labels")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|l| l.as_str().map(String::from)).collect())
        .unwrap_or_default();
    Ok(Issue {
        key: format!("#{number}"),
        title: s("title"),
        body: s("description"),
        url: s("web_url"),
        kind: (!labels.is_empty()).then(|| labels.join(", ")),
        status: Some(s("state")).filter(|x| !x.is_empty()),
    })
}

/// Issue `#n` do repositório da pasta `path` (GitHub ou GitLab pelo remoto).
#[tauri::command]
pub async fn repo_issue(github_url: String, gitlab_url: String, path: String, number: u64) -> Result<Option<Issue>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(remote) = origin(&path) else { return Ok(None) };
        match provider_for(&remote, &github_url, &gitlab_url) {
            Some(("github", repo)) => github_issue(&github_url, &github::stored_token(&github_url)?, &repo, number).map(Some),
            Some((_, project)) => gitlab_issue(&gitlab_url, &gitlab::stored_token(&gitlab_url)?, &project, number).map(Some),
            None => Ok(None),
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
    fn credencial_do_jira_vai_e_volta() {
        let cloud = JiraAuth { email: Some("a@b.com".into()), token: "t".into() };
        assert_eq!(JiraAuth::decode(&cloud.encode()), cloud);
        let server = JiraAuth { email: None, token: "pat".into() };
        assert_eq!(JiraAuth::decode(&server.encode()), server);
    }

    /// Jira simulado: Basic (Cloud) ou Bearer (Server).
    fn fake_jira() -> String {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let auth = req
                    .headers()
                    .iter()
                    .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case("Authorization"))
                    .map(|h| h.value.as_str().to_string())
                    .unwrap_or_default();
                // "a@b.com:tok" em base64
                let ok = auth == "Basic YUBiLmNvbTp0b2s=" || auth == "Bearer pat";
                let url = req.url().to_string();
                let (code, body) = if !ok {
                    (401, "{}".to_string())
                } else if url == "/rest/api/2/myself" {
                    (200, r#"{"displayName":"João","emailAddress":"a@b.com"}"#.into())
                } else if url == "/rest/api/2/issue/APP-7?fields=summary,description,issuetype,status" {
                    (200, r#"{"key":"APP-7","fields":{"summary":"Login com SSO","description":"Passos:\n1. abrir","issuetype":{"name":"Bug"},"status":{"name":"To Do"}}}"#.into())
                } else {
                    (404, "{}".into())
                };
                let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code));
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn le_issue_do_jira_simulado() {
        let base = fake_jira();
        let cloud = JiraAuth { email: Some("a@b.com".into()), token: "tok".into() };
        assert_eq!(jira_me(&base, &cloud).unwrap().name.as_deref(), Some("João"));
        let issue = jira_issue_get(&base, &JiraAuth { email: None, token: "pat".into() }, "APP-7").unwrap();
        assert_eq!(issue.title, "Login com SSO");
        assert_eq!(issue.kind.as_deref(), Some("Bug"));
        assert_eq!(issue.url, format!("{base}/browse/APP-7"));
        assert_eq!(jira_me(&base, &JiraAuth { email: None, token: "x".into() }).unwrap_err(), "Token do Jira inválido ou vencido");
        assert!(jira_issue_get(&base, &cloud, "APP-8").is_err());
    }

    #[test]
    fn le_issue_do_github_simulado() {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let body = if req.url() == "/api/v3/repos/jp/app/issues/12" {
                    r#"{"title":"Quebra no Safari","body":"Detalhes","html_url":"https://gh/i/12","state":"open","labels":[{"name":"bug"}]}"#
                } else {
                    "{}"
                };
                let _ = req.respond(tiny_http::Response::from_string(body));
            }
        });
        let issue = github_issue(&format!("http://127.0.0.1:{port}"), "tok", "jp/app", 12).unwrap();
        assert_eq!(issue.key, "#12");
        assert_eq!(issue.title, "Quebra no Safari");
        assert_eq!(issue.kind.as_deref(), Some("bug"));
    }
}
