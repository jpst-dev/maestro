//! Leitura do GitLab para o quadro: MR da branch de cada sessão, aprovações,
//! comentários e conflitos. Usa um token pessoal só de leitura (`read_api`)
//! guardado no cofre do sistema (Gerenciador de Credenciais no Windows,
//! Keychain no macOS), nunca em arquivo.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::review::{ChangeRequest, Ci, Review, ReviewThread};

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

/// Escrita na API (responder e resolver fios). Precisa de token com `api`.
fn write(base_url: &str, token: &str, method: reqwest::Method, path: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    let resp = client()?
        .request(method, format!("{}{path}", api(base_url)))
        .header("PRIVATE-TOKEN", token)
        .form(form)
        .send()
        .map_err(|e| format!("Não foi possível falar com o GitLab: {e}"))?;
    match resp.status().as_u16() {
        200 | 201 => resp.json().map_err(|e| e.to_string()),
        401 => Err("Token do GitLab inválido ou vencido".into()),
        403 => Err("O token do GitLab só lê. Para o Claude responder os comentários, conecte um token com o escopo api (Configurações › Integrações).".into()),
        404 => Err("Fio ou MR não encontrado no GitLab".into()),
        code => Err(format!("GitLab respondeu {code}")),
    }
}

/// Resposta a um fio de revisão do MR.
#[derive(serde::Deserialize, Debug, Clone)]
pub struct ThreadReply {
    /// Id da discussão no GitLab.
    pub thread: String,
    pub body: String,
    /// Marcar o fio como resolvido depois de responder.
    #[serde(default)]
    pub resolve: bool,
}

/// Responde (e, se pedido, resolve) os fios no MR aberto da branch. Para no
/// primeiro erro e diz até onde foi: o que já saiu não volta.
pub fn reply_threads(base_url: &str, token: &str, project: &str, branch: &str, replies: &[ThreadReply]) -> Result<String, String> {
    let list = get(
        base_url,
        token,
        &format!("/projects/{}/merge_requests?source_branch={}&state=opened&per_page=1", encode(project), encode(branch)),
    )?;
    let iid = list.as_array().and_then(|a| a.first()).and_then(|m| m["iid"].as_u64()).ok_or("Nenhum MR aberto para esta branch")?;
    let mut done = Vec::new();
    for r in replies {
        let base = format!("/projects/{}/merge_requests/{iid}/discussions/{}", encode(project), encode(&r.thread));
        let step = write(base_url, token, reqwest::Method::POST, &format!("{base}/notes"), &[("body", r.body.as_str())]).and_then(|_| {
            if r.resolve {
                write(base_url, token, reqwest::Method::PUT, &base, &[("resolved", "true")]).map(|_| ())
            } else {
                Ok(())
            }
        });
        if let Err(e) = step {
            let sent = if done.is_empty() { "Nenhuma resposta saiu".to_string() } else { format!("Já saíram: {}", done.join(", ")) };
            return Err(format!("{e}. {sent}."));
        }
        done.push(if r.resolve { format!("{} (resolvido)", r.thread) } else { r.thread.clone() });
    }
    Ok(format!("Respostas enviadas no MR !{iid}: {}.", done.join(", ")))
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

/// Usuário dono do token, lembrado por host e token (trocar o token pergunta de novo).
fn token_user(base_url: &str, token: &str) -> Option<String> {
    static USERS: OnceLock<Mutex<HashMap<(String, u64), String>>> = OnceLock::new();
    let mut h = DefaultHasher::new();
    token.hash(&mut h);
    let key = (host_of(base_url), h.finish());
    let users = USERS.get_or_init(Default::default);
    if let Some(name) = users.lock().ok()?.get(&key) {
        return Some(name.clone());
    }
    let name = get(base_url, token, "/user").ok()?.get("username")?.as_str()?.to_string();
    users.lock().ok()?.insert(key, name.clone());
    Some(name)
}

const THREAD_BODY_MAX: usize = 600;

/// Fios abertos que esperam quem abriu o MR: resolvíveis, ainda não
/// resolvidos e com o último comentário de outra pessoa (se for do dono do
/// token, ele já respondeu e a vez é do revisor).
pub(crate) fn open_threads(discussions: &[Value], me: Option<&str>, mr_url: &str) -> Vec<ReviewThread> {
    let mut out = Vec::new();
    for d in discussions {
        let notes: Vec<&Value> = d["notes"]
            .as_array()
            .map(|a| a.iter().filter(|n| !n["system"].as_bool().unwrap_or(false)).collect())
            .unwrap_or_default();
        let (Some(first), Some(last)) = (notes.first(), notes.last()) else { continue };
        let open = notes.iter().any(|n| n["resolvable"].as_bool().unwrap_or(false) && !n["resolved"].as_bool().unwrap_or(false));
        if !open || (me.is_some() && last["author"]["username"].as_str() == me) {
            continue;
        }
        let pos = &first["position"];
        let text = |v: &Value| v.as_str().filter(|t| !t.is_empty()).map(String::from);
        let body = first["body"].as_str().unwrap_or("").trim();
        let body = if body.chars().count() > THREAD_BODY_MAX {
            format!("{}…", body.chars().take(THREAD_BODY_MAX).collect::<String>().trim_end())
        } else {
            body.to_string()
        };
        out.push(ReviewThread {
            id: d["id"].as_str().unwrap_or("").to_string(),
            author: text(&first["author"]["name"]).or_else(|| text(&first["author"]["username"])).unwrap_or_default(),
            path: text(&pos["new_path"]).or_else(|| text(&pos["old_path"])),
            line: pos["new_line"].as_u64().or_else(|| pos["old_line"].as_u64()),
            body,
            replies: notes.len() as u64 - 1,
            last_note: last["id"].as_u64().unwrap_or(0),
            web_url: first["id"].as_u64().map(|id| format!("{mr_url}#note_{id}")).unwrap_or_else(|| mr_url.to_string()),
        });
    }
    out
}

/// Discussões do MR, até 500 (5 páginas de 100).
fn discussions(base_url: &str, token: &str, project: &str, iid: u64) -> Result<Vec<Value>, String> {
    let mut all = Vec::new();
    for page in 1..=5 {
        let v = get(base_url, token, &format!("/projects/{}/merge_requests/{iid}/discussions?per_page=100&page={page}", encode(project)))?;
        let items = v.as_array().cloned().unwrap_or_default();
        let full = items.len() == 100;
        all.extend(items);
        if !full {
            break;
        }
    }
    Ok(all)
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
    // Só o MR aberto pede algo; uma falha aqui não derruba o resto do cartão.
    let threads = (state == "open")
        .then(|| {
            let me = token_user(base_url, token);
            discussions(base_url, token, project, iid).ok().map(|d| open_threads(&d, me.as_deref(), &s("web_url")))
        })
        .flatten();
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
        threads,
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

/// Responde os fios do MR da branch da pasta `path` (só GitLab).
#[tauri::command]
pub async fn gitlab_reply(gitlab_url: String, path: String, branch: String, replies: Vec<ThreadReply>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let remote = crate::review::origin(&path).ok_or("Esta pasta não tem remoto origin")?;
        let (host, project) = parse_remote(&remote).ok_or("Remoto origin não reconhecido")?;
        if host != host_of(&gitlab_url) {
            return Err("O MR desta sessão não está no GitLab configurado".into());
        }
        reply_threads(&gitlab_url, &stored_token(&gitlab_url)?, &project, &branch, &replies)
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
            for mut req in server.incoming_requests() {
                let method = req.method().as_str().to_string();
                let mut body = String::new();
                let _ = std::io::Read::read_to_string(req.as_reader(), &mut body);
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
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/42/discussions?per_page=100&page=1" {
                    (200, r#"[{"id":"d1","notes":[{"id":7,"body":"Trate o nulo","author":{"name":"Marina","username":"marina"},"resolvable":true,"resolved":false,"position":{"new_path":"a.cs","new_line":12}}]}]"#.into())
                } else if url.starts_with("/api/v4/projects/meweb%2Fmeweb/merge_requests?source_branch=feature%2FPF-2&state=opened") {
                    (200, r#"[{"iid":43}]"#.into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/43/discussions/d1/notes" && method == "POST" {
                    (if body == "body=Feito%2C+tratei+o+nulo" { 201 } else { 400 }, "{}".into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/43/discussions/d1" && method == "PUT" {
                    (if body == "resolved=true" { 200 } else { 400 }, "{}".into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/43/discussions/d2/notes" {
                    (403, "{}".into())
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
        let threads = mr.threads.as_deref().unwrap();
        assert_eq!(threads.len(), 1);
        assert_eq!(threads[0].author, "Marina");
        assert_eq!(threads[0].path.as_deref(), Some("a.cs"));
        assert_eq!(threads[0].line, Some(12));
        assert_eq!(threads[0].web_url, "https://g/mr/42#note_7");
        assert_eq!(merge_request(&base, "tok", "meweb/meweb", "sem-mr").unwrap(), None);
    }

    #[test]
    fn fios_abertos_esperando_o_autor() {
        let note = |id: u64, who: &str, resolvable: bool, resolved: bool| {
            serde_json::json!({"id": id, "body": format!("nota {id}"), "author": {"name": who.to_uppercase(), "username": who}, "resolvable": resolvable, "resolved": resolved})
        };
        let system = serde_json::json!({"id": 99, "system": true, "body": "mudou a linha", "author": {"username": "rafa"}, "resolvable": false});
        let ds = vec![
            // aberto, último de outra pessoa: entra
            serde_json::json!({"id": "a", "notes": [note(1, "rafa", true, false), system.clone()]}),
            // resolvido: sai
            serde_json::json!({"id": "b", "notes": [note(2, "rafa", true, true)]}),
            // eu respondi por último: a vez é do revisor
            serde_json::json!({"id": "c", "notes": [note(3, "rafa", true, false), note(4, "joao", true, false)]}),
            // revisor voltou a comentar depois de mim: entra, com o último id
            serde_json::json!({"id": "d", "notes": [note(5, "rafa", true, false), note(6, "joao", true, false), note(8, "rafa", true, false)]}),
            // comentário comum, não resolvível: sai
            serde_json::json!({"id": "e", "notes": [note(9, "rafa", false, false)]}),
        ];
        let t = open_threads(&ds, Some("joao"), "https://g/mr/1");
        assert_eq!(t.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["a", "d"]);
        assert_eq!((t[0].replies, t[0].last_note, t[0].author.as_str()), (0, 1, "RAFA"));
        assert_eq!((t[1].replies, t[1].last_note), (2, 8));
        assert_eq!(t[0].path, None);
        // Sem saber quem é o dono do token, todo fio aberto conta.
        assert_eq!(open_threads(&ds, None, "u").len(), 3);
        let long = serde_json::json!({"id": "f", "notes": [{"id": 1, "body": "x".repeat(700), "author": {"name": "R"}, "resolvable": true, "resolved": false}]});
        assert_eq!(open_threads(&[long], None, "u")[0].body.chars().count(), THREAD_BODY_MAX + 1);
    }

    #[test]
    fn responde_e_resolve_fios_no_gitlab_simulado() {
        let base = fake_gitlab();
        let ok = |thread: &str, resolve: bool| ThreadReply { thread: thread.into(), body: "Feito, tratei o nulo".into(), resolve };
        assert_eq!(reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &[ok("d1", true)]).unwrap(), "Respostas enviadas no MR !43: d1 (resolvido).");
        let err = reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &[ok("d1", false), ok("d2", false)]).unwrap_err();
        assert!(err.starts_with("O token do GitLab só lê"), "{err}");
        assert!(err.ends_with("Já saíram: d1."), "{err}");
        assert_eq!(reply_threads(&base, "tok", "meweb/meweb", "sem-mr", &[ok("d1", false)]).unwrap_err(), "Nenhum MR aberto para esta branch");
    }
}
