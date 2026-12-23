//! Leitura do GitLab para o quadro: MR da branch de cada sessão, aprovações,
//! comentários e conflitos. Usa um token pessoal só de leitura (`read_api`)
//! guardado no cofre do sistema (Gerenciador de Credenciais no Windows,
//! Keychain no macOS), nunca em arquivo.

use std::hash::BuildHasher;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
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

/// HTTPS identifica uma instância também pela porta. SSH usa outra porta.
pub(crate) fn matches_instance(remote: &str, base: &str) -> bool {
    let Some((host, _)) = parse_remote(remote) else { return false };
    if host != host_of(base) {
        return false;
    }
    if let Ok(url) = reqwest::Url::parse(remote.trim())
        && matches!(url.scheme(), "http" | "https")
    {
        return reqwest::Url::parse(base).is_ok_and(|expected| url.origin() == expected.origin());
    }
    true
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
    #[serde(rename = "lastNote")]
    pub last_note: u64,
    pub body: String,
    /// Marcar o fio como resolvido depois de responder.
    #[serde(default)]
    pub resolve: bool,
}

/// Responde (e, se pedido, resolve) os fios no MR aberto da branch. Para no
/// primeiro erro e diz até onde foi: o que já saiu não volta.
fn reply_threads(
    base_url: &str, token: &str, project: &str, branch: &str, expected: &MrIdentity,
    replies: &[ThreadReply], mut active: impl FnMut() -> bool,
) -> Result<String, String> {
    let current = current_conversation(base_url, token, project, branch, expected)?;
    let iid = expected.iid;
    // Um push não troca a conversa. Uma resposta nova ou um fio resolvido muda o que foi aprovado.
    let threads = open_threads(&discussions(base_url, token, project, iid)?, current.username.as_deref(), "");
    for (index, r) in replies.iter().enumerate() {
        if r.last_note == 0 || replies[..index].iter().any(|sent| sent.thread == r.thread)
            || !threads.iter().any(|t| t.id == r.thread && t.last_note == r.last_note)
        {
            return Err("O fio mudou, foi resolvido ou não pôde ser conferido. Atualize o quadro antes de responder.".into());
        }
    }
    let mut done = Vec::new();
    for r in replies {
        let base = format!("/projects/{}/merge_requests/{iid}/discussions/{}", expected.project_id, encode(&r.thread));
        let changed = "A conta ou a branch mudou durante o envio";
        let step = (|| {
            if !active() {
                return Err(changed.to_string());
            }
            write(base_url, token, reqwest::Method::POST, &format!("{base}/notes"), &[("body", r.body.as_str())])?;
            done.push(r.thread.clone());
            if r.resolve {
                if !active() {
                    return Err(changed.to_string());
                }
                write(base_url, token, reqwest::Method::PUT, &base, &[("resolved", "true")])?;
                if let Some(last) = done.last_mut() {
                    last.push_str(" (resolvido)");
                }
            }
            Ok(())
        })();
        if let Err(e) = step {
            let sent = if done.is_empty() { "Nenhuma resposta saiu".to_string() } else { format!("Já saíram: {}", done.join(", ")) };
            return Err(format!("{e}. {sent}."));
        }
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

pub(crate) fn allows_discussions(token: &Value, user: u64) -> bool {
    token["user_id"] == user && token["active"] == true && token["revoked"] != true
        && token["scopes"].as_array().is_some_and(|scopes| scopes.iter().any(|scope| scope == "api"))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GitlabAccount {
    user_id: u64,
    #[serde(flatten)]
    profile: TokenInfo,
}

fn review_profile(base_url: &str, token: &str) -> Result<GitlabAccount, String> {
    let response = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| crate::automation_store::UNVERIFIED)?
        .get(format!("{}/user", api(base_url)))
        .header("PRIVATE-TOKEN", token)
        .send()
        .map_err(|_| crate::automation_store::UNVERIFIED)?;
    match response.status().as_u16() {
        401 | 403 => Err(crate::automation_store::ACCOUNT_CHANGED.into()),
        200 => profile(
            base_url,
            token,
            response.json().map_err(|_| crate::automation_store::UNVERIFIED)?,
        ),
        _ => Err(crate::automation_store::UNVERIFIED.into()),
    }
}

pub fn token_info(base_url: &str, token: &str) -> Result<GitlabAccount, String> {
    profile(base_url, token, get(base_url, token, "/user")?)
}

fn profile(base_url: &str, token: &str, me: Value) -> Result<GitlabAccount, String> {
    let user_id = me["id"]
        .as_u64()
        .filter(|id| *id > 0 && *id <= 9_007_199_254_740_991)
        .ok_or("Não foi possível confirmar a conta do GitLab.")?;
    crate::automation_store::remember_verified(base_url, token, user_id);
    // Disponível desde o GitLab 16; se falhar, segue sem a data.
    let pat = get(base_url, token, "/personal_access_tokens/self").unwrap_or(Value::Null);
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(String::from);
    let profile = TokenInfo {
        username: s(&me, "username"),
        name: s(&pat, "name"),
        scopes: pat
            .get("scopes")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default(),
        expires_at: s(&pat, "expires_at"),
    };
    Ok(GitlabAccount { user_id, profile })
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

#[derive(Debug, PartialEq, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MrRole {
    #[serde(rename = "self")]
    Own,
    Other,
    Unknown,
}

/// Identidade do MR na conta atual, com a versão conferida para efeitos de código.
#[derive(Debug, PartialEq, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MrIdentity {
    pub role: MrRole,
    pub account_id: u64,
    pub instance: String,
    pub project: String,
    pub project_id: u64,
    pub iid: u64,
    pub branch: String,
    pub target_branch: String,
    pub head_sha: String,
    /// Commit integrado informado pelo GitLab (merge ou squash), nunca inferido da ponta da branch.
    pub merge_commit_sha: Option<String>,
}

fn classify_mr_role(account: u64, author: u64, verified: bool) -> MrRole {
    if !verified || account == 0 || author == 0 {
        MrRole::Unknown
    } else if account == author {
        MrRole::Own
    } else {
        MrRole::Other
    }
}

pub(crate) fn full_sha(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| b.is_ascii_hexdigit()) && sha.bytes().any(|b| b != b'0')
}

// Só o polling reutiliza a conta. Detalhes, respostas e revalidações consultam /user de novo.
struct CachedUser {
    key: u64,
    at: Instant,
    id: u64,
    username: Option<String>,
}

fn account(base: &str, token: &str, polling: bool) -> (u64, Option<String>) {
    static HASH: OnceLock<std::collections::hash_map::RandomState> = OnceLock::new();
    static CACHE: Mutex<Option<CachedUser>> = Mutex::new(None);
    let key = HASH.get_or_init(Default::default).hash_one((base, token));
    if polling && let Ok(cache) = CACHE.lock() && let Some(user) = cache.as_ref()
        && user.key == key && user.at.elapsed() < Duration::from_secs(90)
    {
        return (user.id, user.username.clone());
    }
    let user = get(base, token, "/user").unwrap_or(Value::Null);
    let id = user["id"].as_u64().unwrap_or(0);
    let username = user["username"].as_str().map(String::from);
    if let Ok(mut cache) = CACHE.lock() {
        *cache = (id > 0).then(|| CachedUser { key, at: Instant::now(), id, username: username.clone() });
    }
    (id, username)
}

struct Lookup {
    mr: Value,
    identity: MrIdentity,
    username: Option<String>,
}

// Nunca promover leitura incompleta a "sem MR" nem escolher o primeiro alvo.
fn lookup(base: &str, token: &str, project: &str, branch: &str, polling: bool) -> Result<Option<Lookup>, String> {
    let path = format!("/projects/{}/merge_requests", encode(project));
    let list = |state: &str| -> Result<Vec<Value>, String> {
        let query = format!("{path}?source_branch={}&state={state}&order_by=updated_at&sort=desc&per_page=2", encode(branch));
        match get(base, token, &query)? {
            Value::Array(rows) => Ok(rows),
            _ => Err("Lista de MRs inválida".into()),
        }
    };
    let mut all = list("all")?;
    let mut ambiguous_history = false;
    let item = match all.len() {
        0 => return Ok(None),
        1 => all.remove(0),
        _ => {
            // A lista pode conter MRs encerrados ou esconder o aberto na página seguinte.
            let mut opened = list("opened")?;
            match opened.len() {
                1 if opened[0]["state"] == "opened" => opened.remove(0),
                0 if all.iter().all(|m| matches!(m["state"].as_str(), Some("closed" | "merged"))) => {
                    // MRs fechados não competem com o único merge. A primeira página
                    // do histórico pode conter só fechados, por isso filtramos no servidor.
                    let mut merged = list("merged")?;
                    if merged.len() == 1 && merged[0]["state"] == "merged" {
                        merged.remove(0)
                    } else {
                        ambiguous_history = true;
                        all.remove(0)
                    }
                }
                _ => return Err("Mais de um MR possível para a branch. Confira o destino no GitLab.".into()),
            }
        }
    };
    let iid = item["iid"].as_u64().filter(|n| *n > 0).ok_or("MR sem IID válido")?;
    let mr = get(base, token, &format!("{path}/{iid}"))?;
    let (account_id, username) = account(base, token, polling);
    let author = mr["author"]["id"].as_u64().unwrap_or(0);
    let project_id = mr["project_id"].as_u64().unwrap_or(0);
    let configured = reqwest::Url::parse(base).map_err(|_| "Endereço do GitLab inválido")?;
    let instance = configured.as_str().trim_end_matches('/');
    let target = mr["target_branch"].as_str().unwrap_or("");
    let head = mr["sha"].as_str().unwrap_or("");
    let web_url = |m: &Value| m["web_url"].as_str().and_then(|raw| reqwest::Url::parse(raw).ok());
    let url = web_url(&mr);
    let canonical = url.as_ref().and_then(|u| u.as_str().strip_prefix(&format!("{instance}/")))
        .and_then(|path| path.strip_suffix(&format!("/-/merge_requests/{iid}")))
        .filter(|path| path.eq_ignore_ascii_case(project));
    let verified = !ambiguous_history && canonical.is_some() && project_id > 0 && !target.is_empty() && !branch.is_empty() && full_sha(head)
        && matches!(mr["state"].as_str(), Some("opened" | "merged" | "closed"))
        && item["state"] == mr["state"] && [&item, &mr].iter().all(|m| {
            m["iid"] == iid && m["project_id"] == project_id && m["source_project_id"] == project_id
                && m["target_project_id"] == project_id && m["author"]["id"] == author
                && m["source_branch"] == branch && m["target_branch"] == target && web_url(m) == url
        });
    let identity = MrIdentity {
        role: classify_mr_role(account_id, author, verified),
        account_id, instance: instance.into(), project: canonical.unwrap_or(project).into(), project_id, iid,
        branch: branch.into(), target_branch: target.into(), head_sha: head.into(),
        merge_commit_sha: if mr["state"] == "merged" {
            mr["merge_commit_sha"].as_str().or_else(|| mr["squash_commit_sha"].as_str()).filter(|s| full_sha(s)).map(String::from)
        } else {
            None
        },
    };
    Ok(Some(Lookup { mr, identity, username }))
}

fn current_conversation(base: &str, token: &str, project: &str, branch: &str, expected: &MrIdentity) -> Result<Lookup, String> {
    let current = lookup(base, token, project, branch, false)?.ok_or("Nenhum MR aberto para esta branch")?;
    let id = &current.identity;
    if current.mr["state"] != "opened" || id.role != MrRole::Own || expected.role != MrRole::Own
        || id.account_id != expected.account_id || id.instance != expected.instance || id.project_id != expected.project_id
        || id.project != expected.project || id.iid != expected.iid || id.branch != expected.branch || id.target_branch != expected.target_branch
    {
        return Err("A conta ou o MR mudou. Atualize o quadro antes de responder.".into());
    }
    Ok(current)
}

pub(crate) fn own_open_mr(base: &str, token: &str, project: &str, branch: &str, expected: &MrIdentity) -> Result<Value, String> {
    let current = current_conversation(base, token, project, branch, expected)?;
    if &current.identity != expected {
        return Err("A versão do MR mudou. Atualize o quadro.".into());
    }
    Ok(current.mr)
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

/// MR inequívoco da branch no projeto (`grupo/repo`), com aprovações e pipeline.
pub fn merge_request(base_url: &str, token: &str, project: &str, branch: &str, polling: bool) -> Result<Option<ChangeRequest>, String> {
    let Some(Lookup { mr, identity, username }) = lookup(base_url, token, project, branch, polling)? else { return Ok(None) };
    let iid = identity.iid;
    let s = |k: &str| mr.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let approvals = get(base_url, token, &format!("/projects/{}/merge_requests/{iid}/approvals", encode(project))).unwrap_or(Value::Null);
    let approved_by: Vec<String> = approvals
        .get("approved_by")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.pointer("/user/name").and_then(Value::as_str).map(String::from)).collect())
        .unwrap_or_default();
    let status = s("detailed_merge_status");
    // A negative has_conflicts is provisional during a mergeability recheck.
    let conflict_checked = mr["has_conflicts"].is_boolean()
        && !matches!(status.as_str(), "checking" | "unchecked" | "preparing")
        && match mr.get("merge_status").and_then(Value::as_str) {
            Some("can_be_merged" | "cannot_be_merged") => true,
            None => matches!(status.as_str(), "mergeable" | "conflict"),
            _ => false,
        };
    let state = match s("state").as_str() {
        "opened" => "open",
        "merged" => "merged",
        _ => "closed",
    };
    let (ci, ci_unconfirmed) = pipeline_ci(&mr);
    // Só o MR aberto pede algo; uma falha aqui não derruba o resto do cartão.
    let threads = (state == "open" && identity.role == MrRole::Own)
        .then(|| {
            discussions(base_url, token, project, iid).ok().map(|d| open_threads(&d, username.as_deref(), &s("web_url")))
        })
        .flatten();
    Ok(Some(ChangeRequest {
        provider: "gitlab",
        gitlab: Some(identity),
        number: iid,
        title: s("title"),
        state: state.into(),
        draft: mr.get("draft").and_then(Value::as_bool).unwrap_or(false),
        web_url: s("web_url"),
        target_branch: s("target_branch"),
        head_sha: s("sha"),
        conflict: mr.get("has_conflicts").and_then(Value::as_bool).unwrap_or(false) || status == "conflict",
        conflict_checked: Some(conflict_checked),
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
        ci_unconfirmed,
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
pub async fn gitlab_connect(base_url: String, token: String) -> Result<GitlabAccount, String> {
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

fn status_token(result: Result<String, keyring::Error>) -> Result<Option<String>, String> {
    match result {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Não foi possível consultar o cofre do GitLab.".into()),
    }
}

/// Situação do token guardado (`None` se não houver).
#[tauri::command]
pub async fn gitlab_status(base_url: String, review: Option<bool>) -> Result<Option<GitlabAccount>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring_entry(&base_url).map_err(|_| "Não foi possível consultar o cofre do GitLab.")?;
        let Some(token) = status_token(entry.get_password())? else { return Ok(None) };
        if review == Some(true) {
            return review_profile(&base_url, &token).map(Some);
        }
        token_info(&base_url, &token).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Responde os fios do MR da branch da pasta `path` (só GitLab).
#[tauri::command]
pub async fn gitlab_reply(gitlab_url: String, path: String, branch: String, expected: MrIdentity, replies: Vec<ThreadReply>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let remote = crate::review::origin(&path).ok_or("Esta pasta não tem remoto origin")?;
        let (_, project) = parse_remote(&remote).ok_or("Remoto origin não reconhecido")?;
        if !matches_instance(&remote, &gitlab_url) {
            return Err("O MR desta sessão não está no GitLab configurado".into());
        }
        let token = stored_token(&gitlab_url)?;
        reply_threads(&gitlab_url, &token, &project, &branch, &expected, &replies, || {
            stored_token(&gitlab_url).is_ok_and(|active| active == token)
                && crate::review::origin(&path).as_ref() == Some(&remote)
                && crate::git::git_branch(path.clone()).as_ref() == Some(&branch)
        })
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
            let mut fail_user = false;
            for mut req in server.incoming_requests() {
                let method = req.method().as_str().to_string();
                let mut body = String::new();
                let _ = std::io::Read::read_to_string(req.as_reader(), &mut body);
                let ok = req.headers().iter().any(|h| h.field.as_str().as_str().eq_ignore_ascii_case("PRIVATE-TOKEN") && h.value.as_str() == "tok");
                let url = req.url().replace("MeWeb%2Fmeweb", "meweb%2Fmeweb");
                let (code, body) = if req.headers().iter().any(|h| h.value.as_str() == "forbidden") {
                    (403, "{}".to_string())
                } else if !ok {
                    (401, "{}".to_string())
                } else if url == "/api/v4/user" && fail_user {
                    (500, "{}".into())
                } else if url == "/api/v4/user" {
                    (200, r#"{"id":7,"username":"joao"}"#.into())
                } else if url == "/api/v4/personal_access_tokens/self" {
                    (200, r#"{"name":"claude-workspace","scopes":["read_api"],"expires_at":"2027-01-10"}"#.into())
                } else if let Some((n, iid)) = (1..=20).map(|n| (n, 41 + n)).find(|(n, iid)| {
                    url.contains(&format!("source_branch=feature%2FPF-{n}&")) || url == format!("/api/v4/projects/meweb%2Fmeweb/merge_requests/{iid}")
                }) {
                    let mut mr = serde_json::json!({
                        "iid":iid, "title":"PF-1 login", "state":"opened", "draft":false, "has_conflicts":true,
                        "web_url":format!("http://127.0.0.1:{port}/meweb/meweb/-/merge_requests/{iid}"),
                        "source_branch":format!("feature/PF-{n}"), "target_branch":"master", "author":{"id":7,"username":"joao"},
                        "project_id":17, "source_project_id":17, "target_project_id":17, "user_notes_count":3,
                        "detailed_merge_status":"conflict", "sha":"a".repeat(40), "head_pipeline":{"sha":"a".repeat(40),"status":"failed"}
                    });
                    match n {
                        3 => mr["author"]["id"] = 9.into(),
                        4 => mr["author"]["id"] = Value::Null,
                        5 => mr["source_project_id"] = 18.into(),
                        6 => mr["web_url"] = "https://other/meweb/meweb/-/merge_requests/47".into(),
                        13 => {
                            mr["state"] = "merged".into();
                            mr["squash_commit_sha"] = "b".repeat(40).into();
                        }
                        14..=20 => {
                            let (details, status) = match n {
                                14 => ("checking", "can_be_merged"),
                                15 => ("unchecked", "unchecked"),
                                16 => ("preparing", "checking"),
                                17 => ("mergeable", "can_be_merged"),
                                18 => ("ci_still_running", "cannot_be_merged_recheck"),
                                19 => ("ci_still_running", "can_be_merged"),
                                _ => ("mergeable", ""),
                            };
                            mr["has_conflicts"] = false.into();
                            mr["detailed_merge_status"] = details.into();
                            if !status.is_empty() { mr["merge_status"] = status.into(); }
                        }
                        _ => {}
                    }
                    fail_user = n == 10;
                    if matches!(n, 9 | 11 | 12) { mr["state"] = "merged".into(); }
                    if url.contains('?') && matches!(n, 9 | 11 | 12) && url.contains("state=opened") {
                        (200, "[]".into())
                    } else if url.contains('?') && n == 11 {
                        (200, format!(r#"[{mr},{{"iid":91,"state":"merged"}}]"#))
                    } else if url.contains('?') && n == 12 && url.contains("state=all") {
                        (200, r#"[{"iid":91,"state":"closed"},{"iid":92,"state":"closed"}]"#.into())
                    } else if url.contains('?') && (7..=9).contains(&n) && (n == 8 || url.contains("state=all")) {
                        let old = serde_json::json!({"iid":90, "state":if n == 8 { "opened" } else { "closed" }});
                        (200, format!("[{mr},{old}]"))
                    } else {
                        (200, if url.contains('?') { format!("[{mr}]") } else { mr.to_string() })
                    }
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/42/approvals" {
                    (200, r#"{"approved_by":[{"user":{"name":"Maria"}}]}"#.into())
                } else if url == "/api/v4/projects/meweb%2Fmeweb/merge_requests/42/discussions?per_page=100&page=1" {
                    (200, r#"[{"id":"d1","notes":[{"id":7,"body":"Trate o nulo","author":{"name":"Marina","username":"marina"},"resolvable":true,"resolved":false,"position":{"new_path":"a.cs","new_line":12}}]}]"#.into())
                } else if url.contains("/merge_requests/43/discussions?") {
                    (200, r#"[{"id":"d1","notes":[{"id":7,"resolvable":true,"resolved":false}]},{"id":"d2","notes":[{"id":7,"resolvable":true,"resolved":false}]}]"#.into())
                } else if url == "/api/v4/projects/17/merge_requests/43/discussions/d1/notes" && method == "POST" {
                    (if body == "body=Feito%2C+tratei+o+nulo" { 201 } else { 400 }, "{}".into())
                } else if url == "/api/v4/projects/17/merge_requests/43/discussions/d1" && method == "PUT" {
                    (if body == "resolved=true" { 200 } else { 400 }, "{}".into())
                } else if url == "/api/v4/projects/17/merge_requests/43/discussions/d2/notes" {
                    (403, "{}".into())
                } else if url.contains("source_branch=ambiguous&") {
                    (200, r#"[{"iid":42},{"iid":43}]"#.into())
                } else if url.contains("source_branch=broken&") {
                    (200, "{}".into())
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
    fn gitlab_conflict_check_distinguishes_recalculation_from_a_clean_result() {
        let base = fake_gitlab();
        for (n, checked) in [(14, false), (15, false), (16, false), (17, true), (18, false), (19, true), (20, true)] {
            let branch = format!("feature/PF-{n}");
            let mr = merge_request(&base, "tok", "meweb/meweb", &branch, true).unwrap().unwrap();
            assert!(!mr.conflict);
            assert_eq!(serde_json::to_value(mr).unwrap()["conflictChecked"], checked, "{branch}");
        }
    }

    #[test]
    fn ambiguous_or_broken_lookup_is_not_an_absent_mr() {
        let base = fake_gitlab();
        for branch in ["ambiguous", "broken"] {
            assert!(merge_request(&base, "tok", "meweb/meweb", branch, false).is_err());
        }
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
    fn automation_account_failure_is_not_a_disconnect() {
        assert_eq!(super::status_token(Ok("fake".into())).unwrap().as_deref(), Some("fake"));
        assert!(super::status_token(Err(keyring::Error::NoEntry)).unwrap().is_none());
        assert!(super::status_token(Err(keyring::Error::BadEncoding(vec![255]))).is_err());
    }

    #[test]
    fn le_token_e_mr_do_gitlab_simulado() {
        let base = fake_gitlab();
        let info = token_info(&base, "tok").unwrap();
        assert_eq!(serde_json::to_value(&info).unwrap()["userId"], 7);
        let info = info.profile;
        assert_eq!(info.username.as_deref(), Some("joao"));
        assert_eq!(info.scopes, ["read_api"]);
        assert_eq!(info.expires_at.as_deref(), Some("2027-01-10"));
        for token in ["errado", "forbidden"] {
            assert_eq!(review_profile(&base, token).unwrap_err(), "account_changed");
        }
        assert_eq!(token_info(&base, "errado").unwrap_err(), "Token do GitLab inválido ou vencido");

        let mr = merge_request(&base, "tok", "meweb/meweb", "feature/PF-1", false).unwrap().unwrap();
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
        assert_eq!(threads[0].web_url, format!("{base}/meweb/meweb/-/merge_requests/42#note_7"));
        assert_eq!(merge_request(&base, "tok", "meweb/meweb", "sem-mr", false).unwrap(), None);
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
    fn account_author_and_origin_must_match_even_with_the_same_username() {
        let base = fake_gitlab();
        for (n, role) in [(1, MrRole::Own), (3, MrRole::Other), (4, MrRole::Unknown), (5, MrRole::Unknown), (6, MrRole::Unknown)] {
            let branch = format!("feature/PF-{n}");
            let mr = merge_request(&base, "tok", "meweb/meweb", &branch, false).unwrap().unwrap();
            let identity = mr.gitlab.unwrap();
            assert_eq!(identity.role, role);
            if role != MrRole::Own {
                assert!(mr.threads.is_none());
                assert!(reply_threads(&base, "tok", "meweb/meweb", &branch, &identity, &[], || true).is_err());
            }
        }
        assert_eq!(classify_mr_role(0, 7, true), MrRole::Unknown);
    }

    #[test]
    fn replies_survive_push_but_not_another_mr_or_branch() {
        let base = fake_gitlab();
        let mut before = lookup(&base, "tok", "meweb/meweb", "feature/PF-2", false).unwrap().unwrap().identity;
        before.head_sha = "b".repeat(40);
        let reply = ThreadReply { last_note: 7, thread: "d1".into(), body: "Feito, tratei o nulo".into(), resolve: true };
        let send = |mr: &MrIdentity| reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", mr, std::slice::from_ref(&reply), || true);
        assert!(own_open_mr(&base, "tok", "meweb/meweb", "feature/PF-2", &before).is_err());
        assert!(send(&before).is_ok());
        before.iid += 1;
        assert!(send(&before).is_err());
        before.iid -= 1;
        before.branch = "other".into();
        assert!(send(&before).is_err());
    }

    #[test]
    fn case_only_remote_difference_uses_canonical_project() {
        let base = fake_gitlab();
        let identity = lookup(&base, "tok", "MeWeb/meweb", "feature/PF-1", false).unwrap().unwrap().identity;
        assert_eq!(identity.role, MrRole::Own);
        assert_eq!(identity.project, "meweb/meweb");
    }

    #[test]
    fn only_open_mr_wins_over_history_but_multiple_candidates_never_authorize_actions() {
        let base = fake_gitlab();
        let read = |branch| merge_request(&base, "tok", "meweb/meweb", branch, false);
        assert_eq!(read("feature/PF-7").unwrap().unwrap().gitlab.unwrap().role, MrRole::Own);
        assert!(read("feature/PF-8").is_err());
        assert_eq!(read("feature/PF-10").unwrap().unwrap().gitlab.unwrap().role, MrRole::Unknown);
    }

    #[test]
    fn equivalent_instance_urls_preserve_authority() {
        let base = fake_gitlab().replacen("http://", "HTTP://", 1);
        let identity = lookup(&base, "tok", "meweb/meweb", "feature/PF-1", false).unwrap().unwrap().identity;
        assert_eq!(identity.role, MrRole::Own);
        assert!(matches_instance("https://GIT.EXAMPLE/g/r.git", "https://git.example:443"));
        assert!(!matches_instance("https://GIT.EXAMPLE/g/r.git", "http://git.example"));
    }

    #[test]
    fn merged_squash_uses_explicit_commit_and_never_guesses_from_head() {
        let base = fake_gitlab();
        let read = |branch| lookup(&base, "tok", "meweb/meweb", branch, false).unwrap().unwrap().identity;
        assert_eq!(read("feature/PF-13").merge_commit_sha, Some("b".repeat(40)));
        assert_eq!(read("feature/PF-9").merge_commit_sha, None);
    }

    #[test]
    fn closed_then_merged_keeps_author_even_when_closed_mrs_fill_the_first_page() {
        let base = fake_gitlab();
        for branch in ["feature/PF-9", "feature/PF-12"] {
            let mr = merge_request(&base, "tok", "meweb/meweb", branch, false).unwrap().unwrap();
            assert_eq!(mr.state, "merged");
            assert_eq!(mr.gitlab.unwrap().role, MrRole::Own);
        }
    }

    #[test]
    fn two_merged_stay_unknown() {
        let base = fake_gitlab();
        let mr = merge_request(&base, "tok", "meweb/meweb", "feature/PF-11", false).unwrap().unwrap();
        assert_eq!(mr.gitlab.unwrap().role, MrRole::Unknown);
    }

    #[test]
    fn responde_e_resolve_fios_no_gitlab_simulado() {
        let base = fake_gitlab();
        let expected = lookup(&base, "tok", "meweb/meweb", "feature/PF-2", false).unwrap().unwrap().identity;
        let mut stale = expected.clone();
        stale.account_id += 1;
        assert!(reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &stale, &[], || true).is_err());
        let ok = |thread: &str, resolve: bool| ThreadReply { last_note: 7, thread: thread.into(), body: "Feito, tratei o nulo".into(), resolve };
        assert_eq!(reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &expected, &[ok("d1", true)], || true).unwrap(), "Respostas enviadas no MR !43: d1 (resolvido).");
        let mut changed = ok("d1", true);
        changed.last_note = 6;
        assert!(reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &expected, &[changed], || true).unwrap_err().contains("fio mudou"));
        let mut active = [true, false].into_iter();
        let partial = reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &expected, &[ok("d1", true)], || active.next().unwrap()).unwrap_err();
        assert!(partial.contains("Já saíram: d1.") && !partial.contains("(resolvido)"));
        let err = reply_threads(&base, "tok", "meweb/meweb", "feature/PF-2", &expected, &[ok("d1", false), ok("d2", false)], || true).unwrap_err();
        assert!(err.starts_with("O token do GitLab só lê"), "{err}");
        assert!(err.ends_with("Já saíram: d1."), "{err}");
        assert_eq!(reply_threads(&base, "tok", "meweb/meweb", "sem-mr", &expected, &[ok("d1", false)], || true).unwrap_err(), "Nenhum MR aberto para esta branch");
    }
}
