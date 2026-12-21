//! API do ME.PRO (https://mepro-api.mercadoe.rocks/docs): status e responsável
//! dos cards no quadro, "meus cards" na Nova tarefa e a troca de status ao
//! abrir a aba e ao mergear o MR. O token pessoal (`mepro_pat_…`) fica no cofre
//! do sistema, nunca em arquivo.

use std::time::Duration;
use crate::mepro_budget as budget;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://mepro-api.mercadoe.rocks/v1";
const KEYRING_SERVICE: &str = "claude-workspace-mepro";
const FIELDS: [&str; 10] = ["key", "titulo", "macro", "tipo", "profundidade", "status", "status_categoria", "responsavel_nome", "pai_key", "raiz_key"];

#[derive(Serialize, Deserialize, Debug, PartialEq, Default)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Card {
    pub key: String,
    pub titulo: Option<String>,
    /// Projeto do card no ME.PRO (PI, PD, PF, CP…).
    #[serde(rename = "macro", default)]
    pub macro_: Option<String>,
    pub tipo: Option<String>,
    /// Nível na hierarquia (iniciativa, subprojeto, tarefa, subtarefa…); a Ideia do PI vem sem.
    #[serde(default)]
    pub profundidade: Option<String>,
    pub status: Option<String>,
    /// todo, in_progress ou done.
    pub status_categoria: Option<String>,
    pub responsavel_nome: Option<String>,
    pub pai_key: Option<String>,
    #[serde(default)]
    pub raiz_key: Option<String>,
    /// Só no `GET /issues/{key}` (não vai no `FIELDS`).
    #[serde(default)]
    pub descricao: Option<String>,
}

/// Chave segura para pôr na URL e no filtro (só letras, números e `-`).
fn valid_key(key: &str) -> Result<&str, String> {
    if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        Ok(key)
    } else {
        Err(format!("Chave inválida: {key}"))
    }
}

/// Minúsculas e sem acento, para comparar títulos.
fn fold(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
            'é' | 'ê' | 'è' => 'e',
            'í' => 'i',
            'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ü' => 'u',
            'ç' => 'c',
            c => c,
        })
        .collect()
}

thread_local! {
    static POLLING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static GENERATION: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

fn call(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let read = budget::is_read(method.as_str(), path);
    let generation = GENERATION.get();
    let key = budget::operation(token, generation, method.as_str(), path, &body);
    let send = || {
        let mut status = 0;
        let mut retry = None;
        let answer = request(base, token, method, path, body, &mut status, &mut retry);
        (status, retry, answer)
    };
    let current = || generation == 0 || connection().is_ok_and(|c| *c == generation);
    if !read {
        if !current() { return Err("A conexão com o ME.PRO mudou. Atualize o quadro.".into()); }
        return send().2;
    }
    budget::read(base, key, POLLING.get(), current, send)
}

fn request(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>,
           status: &mut u16, retry_after: &mut Option<u64>) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let mut req = client.request(method, format!("{base}{path}")).bearer_auth(token);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().map_err(|e| {
        if e.is_timeout() { *status = 504; }
        "Não foi possível falar com o ME.PRO"
    })?;
    let code = resp.status().as_u16();
    let retry = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(String::from);
    *status = code;
    *retry_after = retry.as_deref().and_then(|s| s.parse().ok());
    let v: Value = resp.json().unwrap_or(Value::Null);
    if code < 300 {
        return Ok(v);
    }
    // Erros vêm como problem+json: o `title` já é uma frase em português.
    let title = v.get("title").and_then(Value::as_str).unwrap_or("");
    Err(match code {
        401 => "Token do ME.PRO inválido ou vencido".into(),
        429 => format!("Muitas chamadas ao ME.PRO; tente em {}s", retry.as_deref().unwrap_or("60")),
        _ if !title.is_empty() => format!("ME.PRO: {title}"),
        _ => format!("ME.PRO respondeu {code}"),
    })
}

fn items(v: Value) -> Vec<Card> {
    v.get("items").cloned().and_then(|i| serde_json::from_value(i).ok()).unwrap_or_default()
}

/// Confere o token (qualquer token válido lê as próprias permissões).
pub fn check(base: &str, token: &str) -> Result<(), String> {
    call(base, token, reqwest::Method::GET, "/me/permissions", None).map(|_| ())
}

/// Vários cards numa chamada só (o limite é de 60 leituras por minuto).
pub fn cards(base: &str, token: &str, keys: &[String]) -> Result<Vec<Card>, String> {
    let keys: Vec<&String> = keys.iter().filter(|k| k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).take(100).collect();
    if keys.is_empty() {
        return Ok(vec![]);
    }
    let filtro = format!("key in ({})", keys.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(", "));
    let body = json!({ "filtro": filtro, "fields": FIELDS, "limit": 100 });
    let page = call(base, token, reqwest::Method::POST, "/search", Some(body))?;
    card_batch(page, &keys)
}

fn card_batch(mut page: Value, keys: &[&String]) -> Result<Vec<Card>, String> {
    let rows = page.get_mut("items").ok_or("Lista de cards ausente")?.take();
    let cards: Vec<Card> = serde_json::from_value(rows).map_err(|_| "Lista de cards inválida")?;
    let mut seen = std::collections::HashSet::new();
    if !page["next_cursor"].is_null() || page["mais"] == true || page["has_more"] == true
        || (!page["total"].is_null() && page["total"].as_u64() != Some(cards.len() as u64))
        || cards.iter().any(|c| !seen.insert(&c.key))
    {
        return Err("Não foi possível confirmar a lista completa de cards.".into());
    }
    // Só uma chave exata pode atualizar a tarefa. Uma chave movida não invalida as outras.
    Ok(cards.into_iter().filter(|c| keys.iter().any(|key| key.as_str() == c.key)).collect())
}

/// Cards do usuário que ainda não foram concluídos, os mexidos por último primeiro.
pub fn my_cards(base: &str, token: &str) -> Result<Vec<Card>, String> {
    let path = format!("/issues?responsavel=eu&atualizado_desde=-60d&limit=100&fields={}", FIELDS.join(","));
    let mut list = items(call(base, token, reqwest::Method::GET, &path, None)?);
    list.retain(|c| c.status_categoria.as_deref() != Some("done"));
    Ok(list)
}

/// Um card com a hierarquia (macro, profundidade, raiz) e a descrição.
pub fn issue(base: &str, token: &str, key: &str) -> Result<Card, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}", valid_key(key)?), None)?;
    serde_json::from_value(v).map_err(|e| format!("Resposta inesperada do ME.PRO: {e}"))
}

fn search_page(base: &str, token: &str, filtro: String) -> Result<Value, String> {
    let body = json!({ "filtro": filtro, "fields": FIELDS, "limit": 100 });
    call(base, token, reqwest::Method::POST, "/search", Some(body))
}

fn search(base: &str, token: &str, filtro: String) -> Result<Vec<Card>, String> {
    search_page(base, token, filtro).map(items)
}

// Uma página serve para exibir a árvore. Só um conjunto completo pode autorizar o pai.
fn children_for_transition(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    let mut page = search_page(base, token, format!("parent = {}", valid_key(key)?))?;
    let rows = page.get_mut("items").ok_or("Lista de tarefas ausente")?.take();
    let children: Vec<Card> = serde_json::from_value(rows).map_err(|_| "Lista de tarefas inválida")?;
    let mut keys = std::collections::HashSet::new();
    if !page["next_cursor"].is_null() || page["mais"] == true || page["has_more"] == true
        || (!page["total"].is_null() && page["total"].as_u64() != Some(children.len() as u64))
        || (children.len() >= 100 && page.get("next_cursor").is_none() && page["total"].is_null())
        || children.iter().any(|c| c.pai_key.as_deref() != Some(key) || !keys.insert(&c.key) || c.status.as_deref().is_none_or(str::is_empty))
    {
        return Err("Lista de tarefas incompleta. O status do pai foi mantido.".into());
    }
    Ok(children)
}

/// Filhos diretos do card.
pub fn children(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    search(base, token, format!("parent = {}", valid_key(key)?))
}

/// Filhos e netos numa lista plana (cada um com o `pai_key`), em duas buscas no máximo.
// ponytail: uma página de 100 por nível; PDD com mais de 100 tarefas pede paginação.
pub fn tree(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    let mut list = children(base, token, key)?;
    if !list.is_empty() {
        let keys = list.iter().map(|c| c.key.as_str()).collect::<Vec<_>>().join(", ");
        let grand = search(base, token, format!("parent in ({keys})"))?;
        list.extend(grand);
    }
    Ok(list)
}

/// Texto dos docs do card, um depois do outro.
pub fn docs(base: &str, token: &str, key: &str) -> Result<String, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/docs", valid_key(key)?), None)?;
    let list = v.get("docs").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(list.iter().filter_map(|d| d.get("texto").and_then(Value::as_str)).collect::<Vec<_>>().join("\n\n---\n\n"))
}

/// "[projeto] título", sem repetir o prefixo quando o título do Bug já começa com ele.
fn task_name(project: &str, title: &str) -> String {
    let prefix = format!("[{project}]");
    let head = title.get(..prefix.len()).filter(|h| fold(h) == fold(&prefix));
    let rest = head.map_or(title, |h| title[h.len()..].trim_start());
    format!("{prefix} {}", if rest.is_empty() { title } else { rest })
}

/// Tarefa do projeto sob o Bug: reusa a que já começa com `[projeto]` ou cria
/// uma (tipo Tarefa, subtipo Desenvolvimento). O responsável é quem cria.
pub fn bug_task(base: &str, token: &str, bug: &str, project: &str, title: &str) -> Result<Card, String> {
    let prefix = fold(&format!("[{project}]"));
    if let Some(found) = children_for_transition(base, token, bug)?.into_iter().find(|c| c.titulo.as_deref().is_some_and(|t| fold(t).starts_with(&prefix))) {
        return Ok(found);
    }
    let name = task_name(project, title);
    // Sem Time o ME.PRO não deixa mudar o status: a tarefa nasce com o do Bug.
    let mut dados = json!({ "tipo": "Tarefa", "subtipo": "pf_desenvolvimento" });
    if let Some(team) = team_of(base, token, bug)? {
        dados["campos"] = json!({ "time": team });
    }
    let body = json!({
        "projeto": "PF",
        "card_type": "pf",
        "name": name,
        "parent_key": valid_key(bug)?,
        "idempotency_key": uuid_v4(),
        "dados": dados,
    });
    let v = call(base, token, reqwest::Method::POST, "/issues", Some(body))?;
    let key = v.get("key").and_then(Value::as_str).ok_or("O ME.PRO não devolveu a chave da tarefa criada")?;
    Ok(Card { key: key.into(), titulo: Some(name), pai_key: Some(bug.into()), ..Default::default() })
}

/// Time do card (ex. "Time APIA") ou, se ele não tem, o do pai mais próximo que tenha.
fn team_of(base: &str, token: &str, key: &str) -> Result<Option<String>, String> {
    let mut key = valid_key(key)?.to_string();
    for _ in 0..6 {
        let v = call(base, token, reqwest::Method::GET, &format!("/issues/{key}?abas=campos"), None)?;
        let fields = v.get("campos").and_then(Value::as_array).ok_or("O ME.PRO não confirmou os campos do card")?;
        let team = fields.iter().find(|c| c.get("field_id").and_then(Value::as_str) == Some("team_id"));
        if let Some(t) = team.and_then(|c| c.get("valor")).and_then(Value::as_str).filter(|t| !t.trim().is_empty()) {
            return Ok(Some(t.to_string()));
        }
        match v.get("pai_key").and_then(Value::as_str) {
            Some(p) => key = valid_key(p)?.to_string(),
            None => break,
        }
    }
    Ok(None)
}

fn move_card(base: &str, token: &str, key: &str, status: &str) -> Result<String, String> {
    let body = json!({ "new_status": status, "idempotency_key": uuid_v4() });
    let v = call(base, token, reqwest::Method::POST, &format!("/issues/{key}/transition"), Some(body))?;
    if v["key"] != key || v["status"] != status {
        return Err("O ME.PRO não confirmou a mudança. Atualize o quadro antes de tentar de novo.".into());
    }
    Ok(status.to_string())
}

/// Move o card; devolve o status novo. Card sem Time (o ME.PRO recusa mudar o
/// status) recebe o Time do pai e o app tenta de novo.
pub fn transition(base: &str, token: &str, key: &str, status: &str) -> Result<String, String> {
    match move_card(base, token, key, status) {
        Err(e) if status != "Ready for Testing" && e.contains("campo Time") => {
            let Some(team) = team_of(base, token, key)? else { return Err(e) };
            let body = json!({ "fields": { "team": team }, "idempotency_key": uuid_v4() });
            call(base, token, reqwest::Method::PATCH, &format!("/issues/{}", valid_key(key)?), Some(body))
                .map_err(|err| format!("{e} (não deu para preencher com o Time do pai, {team}: {err})"))?;
            move_card(base, token, key, status)
        }
        r => r,
    }
}

/// Status para onde o card pode ir (`destinos`). Sem par no Jira, é o
/// conjunto inteiro de status do projeto do card.
pub fn transitions(base: &str, token: &str, key: &str, expected_status: Option<&str>) -> Result<Vec<String>, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/transitions", valid_key(key)?), None)?;
    if let Some(status) = expected_status
        && (v["key"] != key || v["status_atual"] != status || !v["destinos"].as_array().is_some_and(|a| a.iter().all(Value::is_string)))
    {
        return Err("O status ou os destinos do card não foram confirmados".into());
    }
    Ok(v.get("destinos").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default())
}

/// Retorno do card para o Claude: os comentários mais recentes (o "Retorno QA"
/// costuma ser o último) e a lista de anexos, em Markdown.
pub fn return_details(base: &str, token: &str, key: &str) -> Result<String, String> {
    let key = valid_key(key)?;
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{key}/comments?limit=10"), None)?;
    let comments = v.pointer("/comentarios/itens").and_then(Value::as_array).cloned().unwrap_or_default();
    let str_of = |c: &Value, f: &str| c.get(f).and_then(Value::as_str).unwrap_or("").to_string();
    let mut out = format!("Card {key}: comentários mais recentes primeiro.\n");
    for c in &comments {
        out += &format!("\n## {} · {}\n\n{}\n", str_of(c, "autor"), str_of(c, "criado_em"), str_of(c, "corpo").trim());
    }
    if comments.is_empty() {
        out += "\nSem comentários.\n";
    }
    // Anexos (vídeo e prints do QA): só os nomes; baixar pede o link do ME.PRO.
    let attachments = call(base, token, reqwest::Method::GET, &format!("/issues/{key}/attachments?limit=20"), None);
    if attachments.as_ref().is_err_and(|e| e == budget::DEFERRED) {
        return Err(budget::DEFERRED.into());
    }
    if let Ok(a) = attachments {
        let list = a.pointer("/anexos/itens").or_else(|| a.get("items")).and_then(Value::as_array).cloned().unwrap_or_default();
        if !list.is_empty() {
            out += "\n## Anexos (mais recentes primeiro)\n\n";
            for f in &list {
                out += &format!("- {} ({}), de {} em {}\n", str_of(f, "nome"), str_of(f, "tipo_mime"), str_of(f, "autor"), str_of(f, "criado_em"));
            }
            out += "\nPara ver um anexo, use o MCP do ME.PRO, se houver, ou peça ao usuário.\n";
        }
    }
    Ok(out)
}

/// Comentário novo no card (o ME.PRO não deixa editar nem apagar pela API).
pub fn comment(base: &str, token: &str, key: &str, body: &str) -> Result<(), String> {
    if body.trim().is_empty() {
        return Err("Comentário vazio".into());
    }
    let req = json!({ "body": body, "idempotency_key": uuid_v4() });
    call(base, token, reqwest::Method::POST, &format!("/issues/{}/comments", valid_key(key)?), Some(req)).map(|_| ())
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Deployment {
    Confirmed,
    Unconfirmed,
    Unknown,
}

/// Um horário posterior não prova inclusão. A aba observada pode não trazer
/// o SHA implantado ou o caminho canônico. Nesse caso não há autorização.
fn check_deployment(v: &Value, key: &str, expected: &crate::gitlab::MrIdentity) -> Deployment {
    let tab = &v["desenvolvimento"];
    let Some(items) = tab["itens"].as_array() else { return Deployment::Unknown };
    let Some(sha) = expected.merge_commit_sha.as_deref().filter(|s| crate::gitlab::full_sha(s)) else {
        return Deployment::Unknown;
    };
    if expected.role != crate::gitlab::MrRole::Own || expected.account_id == 0 || expected.project_id == 0 || expected.iid == 0
        || v["key"] != key || tab["mais"] != false || !v["next_cursor"].is_null() || !tab["next_cursor"].is_null()
        || v["mais"] == true || items.iter().any(|i| !i.is_object()) {
        return Deployment::Unknown;
    }
    let repo = format!("{}/{}/-", expected.instance, expected.project);
    let url = format!("{repo}/merge_requests/{}", expected.iid);
    let linked = items.iter().any(|i| {
        let d = &i["detalhe"];
        i["tipo"] == "mr" && i["estado"] == "merged" && i["projeto"] == expected.project && i["url"] == url
            && d["iid"] == expected.iid && d["so_citado_na_descricao"] == false
            && d["origem"] == expected.branch && d["destino"] == expected.target_branch
    });
    if !linked {
        return Deployment::Unconfirmed;
    }
    let prefix = format!("{repo}/deployments/");
    let deployed = items.iter().any(|i| {
        let id = i["url"].as_str().and_then(|s| s.strip_prefix(&prefix)).and_then(|s| s.parse::<u64>().ok());
        i["tipo"] == "deploy" && i["estado"] == "successful" && i["projeto"] == expected.project
            && id.is_some_and(|id| id > 0) && i["detalhe"]["ambiente"] == "trunk" && i["detalhe"]["sha"] == sha
    });
    if deployed { Deployment::Confirmed } else { Deployment::Unconfirmed }
}

fn deployed(base: &str, token: &str, key: &str, expected: &crate::gitlab::MrIdentity) -> Result<Deployment, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/development", valid_key(key)?), None)?;
    Ok(check_deployment(&v, key, expected))
}

/// UUID v4 (a API exige um na `idempotency_key`). Os bits aleatórios vêm do
/// `RandomState` da biblioteca padrão, que é semeado pelo sistema a cada uso.
fn uuid_v4() -> String {
    use std::hash::{BuildHasher, Hasher};
    let half = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    let n = (u128::from(half()) << 64 | u128::from(half())) & !(0xF000u128 << 64 | 0xC000u128 << 48) | (0x4000u128 << 64 | 0x8000u128 << 48);
    let h = format!("{n:032x}");
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, "token").map_err(|e| e.to_string())
}

fn stored() -> Result<String, String> {
    entry()?.get_password().map_err(|_| "Conecte o ME.PRO nas Configurações".to_string())
}

// A leitura dos cards e cada ação derivada precisam usar a mesma conexão.
// O identificador só vale nesta execução e não contém dados da credencial.
static CONNECTION: std::sync::Mutex<u64> = std::sync::Mutex::new(1);

fn connection() -> Result<std::sync::MutexGuard<'static, u64>, String> {
    CONNECTION.lock().map_err(|_| "Conexão com o ME.PRO indisponível".into())
}

fn token_for(expected: u64) -> Result<String, String> {
    let current = connection()?;
    if *current != expected {
        return Err("A conexão com o ME.PRO mudou. Atualize o quadro.".into());
    }
    stored()
}

#[derive(Serialize)]
pub struct CardBatch {
    connection: u64,
    cards: Vec<Card>,
}

/// Roda fora da thread da interface (as chamadas são bloqueantes).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    run(false, f).await
}

async fn run<T: Send + 'static>(polling: bool, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let generation = *connection()?;
    tauri::async_runtime::spawn_blocking(move || {
        POLLING.set(polling);
        GENERATION.set(generation);
        let result = f();
        GENERATION.set(0);
        POLLING.set(false);
        result
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mepro_connect(token: String) -> Result<(), String> {
    blocking(move || {
        check(API, token.trim())?;
        let mut current = connection()?;
        entry()?.set_password(token.trim()).map_err(|e| e.to_string())?;
        *current += 1;
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn mepro_disconnect() -> Result<(), String> {
    let mut current = connection()?;
    *current += 1;
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Se há token guardado (sem chamar a API: o quadro descobre se venceu).
#[tauri::command]
pub fn mepro_status() -> bool {
    stored().is_ok()
}

#[tauri::command]
pub async fn mepro_cards(keys: Vec<String>, polling: Option<bool>) -> Result<CardBatch, String> {
    run(polling.unwrap_or(false), move || {
        let connection = *connection()?;
        let cards = cards(API, &token_for(connection)?, &keys)?;
        Ok(CardBatch { connection, cards })
    }).await
}

#[tauri::command]
pub async fn mepro_my_cards() -> Result<Vec<Card>, String> {
    blocking(move || my_cards(API, &stored()?)).await
}

#[tauri::command]
pub async fn mepro_issue(key: String, connection: Option<u64>, polling: Option<bool>) -> Result<Card, String> {
    run(polling.unwrap_or(false), move || issue(API, &connection.map_or_else(stored, token_for)?, &key)).await
}

#[tauri::command]
pub async fn mepro_children(key: String, connection: Option<u64>, polling: Option<bool>) -> Result<Vec<Card>, String> {
    run(polling.unwrap_or(false), move || match connection {
        Some(id) => children_for_transition(API, &token_for(id)?, &key),
        None => children(API, &stored()?, &key),
    }).await
}

#[tauri::command]
pub async fn mepro_tree(key: String, polling: Option<bool>) -> Result<Vec<Card>, String> {
    run(polling.unwrap_or(false), move || tree(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_docs(key: String) -> Result<String, String> {
    blocking(move || docs(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_bug_task(bug: String, project: String, title: String) -> Result<Card, String> {
    blocking(move || bug_task(API, &stored()?, &bug, &project, &title)).await
}

#[tauri::command]
pub async fn mepro_transition(key: String, status: String, connection: u64) -> Result<String, String> {
    blocking(move || transition(API, &token_for(connection)?, valid_key(&key)?, &status)).await
}

#[tauri::command]
pub async fn mepro_transitions(key: String, expected_status: String, connection: u64, polling: Option<bool>) -> Result<Vec<String>, String> {
    run(polling.unwrap_or(false), move || transitions(API, &token_for(connection)?, &key, Some(&expected_status))).await
}

#[tauri::command]
pub async fn mepro_return_details(key: String, polling: Option<bool>) -> Result<String, String> {
    run(polling.unwrap_or(false), move || return_details(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_deployed(key: String, expected: crate::gitlab::MrIdentity, connection: u64) -> Result<Deployment, String> {
    run(true, move || deployed(API, &token_for(connection)?, &key, &expected)).await
}

#[tauri::command]
pub async fn mepro_comment(key: String, body: String) -> Result<(), String> {
    blocking(move || comment(API, &stored()?, &key, &body)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// ME.PRO simulado: confere o Bearer e guarda os corpos recebidos.
    fn fake() -> (String, Arc<Mutex<Vec<String>>>) {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let seen = Arc::new(Mutex::new(vec![]));
        let log = seen.clone();
        std::thread::spawn(move || {
            for mut req in server.incoming_requests() {
                let ok = req.headers().iter().any(|h| h.field.equiv("Authorization") && h.value.as_str() == "Bearer tok");
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let url = req.url().to_string();
                log.lock().unwrap().push(format!("{} {url} {body}", req.method()));
                let card = |k: &str, cat: &str| format!(r#"{{"key":"{k}","titulo":"t","status":"To Do","status_categoria":"{cat}","responsavel_nome":"Ana","pai_key":"PI-1","version":3}}"#);
                let (code, body) = if !ok {
                    (401, r#"{"type":"x","title":"sem token","status":401,"code":"unauthorized"}"#.to_string())
                } else if url == "/me/permissions" {
                    (200, r#"{"admin":false,"personas":[],"tipos":[]}"#.into())
                } else if url == "/issues/PI-5877" {
                    (200, r#"{"key":"PI-5877","titulo":"Obrigatoriedade","macro":"PI","tipo":"Iniciativa","profundidade":"iniciativa","raiz_key":"PI-5302","descricao":"d"}"#.into())
                } else if url == "/issues/PI-5877/docs" {
                    (200, r#"{"docs":[{"texto":"a"},{"texto":"b"}]}"#.into())
                } else if url == "/issues/PF-69?abas=campos" {
                    (504, "{}".into())
                } else if url == "/issues/PF-9?abas=campos" || url == "/issues/PI-8?abas=campos" {
                    (200, r#"{"key":"x","campos":[{"field_id":"team_id","nome":"Time","valor":"Time APIA"}]}"#.into())
                } else if url == "/issues/PI-7?abas=campos" {
                    (200, r#"{"key":"PI-7","pai_key":"PI-8","campos":[{"field_id":"relator","valor":"Ana"}]}"#.into())
                } else if url == "/issues/PI-7" && req.method().as_str() == "PATCH" {
                    (200, r#"{"key":"PI-7","version":2}"#.into())
                } else if url == "/issues/PI-7/transition" {
                    // Recusa até o card ganhar um Time, como o ME.PRO real.
                    if log.lock().unwrap().iter().any(|l| l.starts_with("PATCH /issues/PI-7 ")) {
                        (200, r#"{"key":"PI-7","status":"In Development","version":3}"#.into())
                    } else {
                        (422, r#"{"type":"x","title":"Preencha o campo Time para mudar o status deste card.","status":422,"code":"invalid"}"#.into())
                    }
                } else if url == "/issues" && req.method().as_str() == "POST" {
                    (201, r#"{"key":"PF-10","name":"[meweb] Correção"}"#.into())
                } else if url == "/search" && body.contains("parent = PF-1\"") {
                    (200, r#"{"items":[{"key":"PF-2","titulo":"[Meweb] Correção","status":"In Development","pai_key":"PF-1"}]}"#.into())
                } else if url == "/search" && body.contains("parent = PF-68") {
                    (200, "[]".into())
                } else if url == "/search" && body.contains("parent = PF-66") {
                    (200, r#"{"items":[{"key":"PF-2","status":"In Development","pai_key":"PF-66"}],"next_cursor":"page2"}"#.into())
                } else if url == "/search" && body.contains("parent = PF-67") {
                    (200, r#"{"items":[{"key":"PF-2","status":"In Development","pai_key":"PF-67"}],"total":2}"#.into())
                } else if url == "/search" && body.contains("parent in (PF-2)") {
                    (200, r#"{"items":[{"key":"PF-3","titulo":"neto","pai_key":"PF-2"}]}"#.into())
                } else if url == "/search" && (body.contains("parent = PF-9") || body.contains("parent = PF-69")) {
                    (200, r#"{"items":[]}"#.into())
                } else if url == "/search" {
                    (200, format!(r#"{{"items":[{}]}}"#, card("PI-2", "todo")))
                } else if url.starts_with("/issues?responsavel=eu") {
                    (200, format!(r#"{{"items":[{},{}]}}"#, card("PI-3", "in_progress"), card("PI-4", "done")))
                } else if url == "/issues/PF-2/comments" && req.method().as_str() == "POST" {
                    (201, r#"{"id":"c1"}"#.into())
                } else if url == "/issues/PF-71/comments?limit=10" {
                    (200, r#"{"comentarios":{"itens":[{"corpo":"QA"}]}}"#.into())
                } else if url == "/issues/PF-71/attachments?limit=20" {
                    (429, "{}".into())
                } else if url == "/issues/PF-2/comments?limit=10" {
                    (200, r#"{"key":"PF-2","comentarios":{"itens":[{"autor":"Otavio","corpo":"Retorno QA - 14/12/2026\nNão calcula.","criado_em":"2026-12-14T18:35:36Z"}],"next_cursor":null}}"#.into())
                } else if url == "/issues/PF-2/attachments?limit=20" {
                    (200, r#"{"anexos":{"itens":[{"nome":"retorno.mp4","tipo_mime":"video/mp4","autor":"Otavio","criado_em":"2026-12-14T18:35:40Z"}]}}"#.into())
                } else if url.starts_with("/issues/PF-") && url.ends_with("/development") {
                    let mr = r#"{"tipo":"mr","estado":"merged","quando":"2026-12-14T13:07:29Z","detalhe":{"mergeado_em":"2026-12-14T13:07:29Z"}}"#;
                    let deploy = |when: &str, env: &str| format!(r#"{{"tipo":"deploy","estado":"successful","quando":"{when}","detalhe":{{"ambiente":"{env}"}}}}"#);
                    let items = match url.as_str() {
                        "/issues/PF-5/development" => format!("{mr},{}", deploy("2026-12-14T15:00:00Z", "trunk")),
                        "/issues/PF-6/development" => format!("{mr},{},{}", deploy("2026-12-13T10:00:00Z", "trunk"), deploy("2026-12-14T15:00:00Z", "qa")),
                        _ => deploy("2026-12-14T15:00:00Z", "trunk"),
                    };
                    (200, format!(r#"{{"key":"{}","desenvolvimento":{{"mais":false,"itens":[{items}]}}}}"#, url.split('/').nth(2).unwrap()))
                } else if url == "/issues/PF-2/transitions" {
                    (200, r#"{"key":"PF-2","status_atual":"In Development","destinos":["In Development","Code Review","Return QA"],"fonte":"me_pro"}"#.into())
                } else if url == "/issues/PI-3/transition" {
                    (200, r#"{"key":"PI-3"}"#.into())
                } else if url == "/issues/PI-2/transition" {
                    (200, r#"{"key":"PI-2","status":"In Development","version":4}"#.into())
                } else {
                    (422, r#"{"type":"x","title":"Status inválido para este card","status":422,"code":"invalid"}"#.into())
                };
                let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code));
            }
        });
        (format!("http://127.0.0.1:{port}"), seen)
    }

    #[test]
    fn idempotency_key_e_uuid_v4() {
        let (a, b) = (uuid_v4(), uuid_v4());
        assert_ne!(a, b);
        let parts: Vec<&str> = a.split('-').collect();
        assert_eq!(parts.iter().map(|p| p.len()).collect::<Vec<_>>(), [8, 4, 4, 4, 12]);
        assert!(parts[2].starts_with('4'), "{a}");
        assert!("89ab".contains(&parts[3][..1]), "{a}");
        assert!(a.chars().all(|c| c == '-' || c.is_ascii_hexdigit()));
    }

    fn expected_mr() -> crate::gitlab::MrIdentity {
        crate::gitlab::MrIdentity {
            role: crate::gitlab::MrRole::Own, account_id: 7, project_id: 17, project: "group/app".into(),
            instance: "https://gitlab.test".into(), iid: 42, branch: "feature/PF-5".into(),
            target_branch: "develop".into(), head_sha: "a".repeat(40), merge_commit_sha: Some("b".repeat(40)),
        }
    }

    #[test]
    fn parent_move_needs_every_child_from_the_same_read() {
        let (base, _) = fake();
        assert!(children_for_transition(&base, "tok", "PF-66").is_err());
        assert!(children_for_transition(&base, "tok", "PF-67").is_err());
        assert!(children_for_transition(&base, "tok", "PF-68").is_err());
        assert_eq!(children_for_transition(&base, "tok", "PF-1").unwrap().len(), 1);
    }

    #[test]
    fn stale_connection_cannot_read_a_replacement_credential() {
        assert!(token_for(0).unwrap_err().contains("mudou"));
    }

    #[test]
    fn deployment_requires_direct_link_and_exact_integrated_version() {
        let expected = expected_mr();
        // Evidência sintética. O contrato observado não garante um SHA no deploy.
        let proof = json!({"key":"PF-5","desenvolvimento":{"mais":false,"itens":[
            {"tipo":"mr","estado":"merged","projeto":"group/app","url":"https://gitlab.test/group/app/-/merge_requests/42",
                "detalhe":{"iid":42,"so_citado_na_descricao":false,"origem":"feature/PF-5","destino":"develop"}},
            {"tipo":"deploy","estado":"successful","projeto":"group/app","url":"https://gitlab.test/group/app/-/deployments/9",
                "detalhe":{"ambiente":"trunk","sha":"b".repeat(40)}}
        ]}});
        let check = |v: &Value| check_deployment(v, "PF-5", &expected);
        assert_eq!(check(&proof), Deployment::Confirmed);
        assert_eq!(check_deployment(&proof, "PF-6", &expected), Deployment::Unknown);
        for (field, change) in [
            ("/0/detalhe/so_citado_na_descricao", json!(true)), ("/0/detalhe/so_citado_na_descricao", Value::Null),
            ("/0/projeto", json!("other/app")), ("/0/detalhe/iid", json!(43)),
            ("/0/url", json!("https://other/group/app/-/merge_requests/42")),
            ("/1/url", json!("https://gitlab.test/other/app/-/deployments/9")), ("/1/projeto", json!("other/app")),
            ("/1/detalhe/sha", json!("a".repeat(40))), ("/1/detalhe/sha", Value::Null),
            ("/1/detalhe/ambiente", json!("qa")), ("/1/estado", json!("failed")),
        ] {
            let mut v = proof.clone();
            *v["desenvolvimento"]["itens"].pointer_mut(field).unwrap() = change;
            assert_ne!(check(&v), Deployment::Confirmed, "{field}");
        }
        for (field, value) in [("mais", json!(true)), ("next_cursor", json!("2")), ("itens", Value::Null)] {
            let mut v = proof.clone();
            v["desenvolvimento"][field] = value;
            assert_eq!(check(&v), Deployment::Unknown);
        }
        let mut nul = expected.clone();
        nul.merge_commit_sha = Some("0".repeat(40));
        let mut empty = proof.clone();
        empty["desenvolvimento"]["itens"][1]["detalhe"]["sha"] = json!("0".repeat(40));
        assert_ne!(check_deployment(&empty, "PF-5", &nul), Deployment::Confirmed);
        let mut stale = expected.clone();
        stale.role = crate::gitlab::MrRole::Other;
        assert_eq!(check_deployment(&proof, "PF-5", &stale), Deployment::Unknown);
    }

    #[test]
    fn no_creation_after_incomplete_read_or_team_timeout() {
        for key in ["PF-69", "PF-66", "PF-68"] {
            let (base, seen) = fake();
            assert!(bug_task(&base, "tok", key, "meweb", "Test").is_err());
            assert!(!seen.lock().unwrap().iter().any(|l| l.starts_with("POST /issues ")));
        }
    }

    #[test]
    fn deferred_attachment_read_keeps_the_automatic_return_pending() {
        let (base, _) = fake();
        POLLING.set(true);
        let result = return_details(&base, "tok", "PF-71");
        POLLING.set(false);
        assert_eq!(result.unwrap_err(), "MEPRO_READ_DEFERRED");
    }

    #[test]
    fn card_batch_keeps_requested_cards_when_another_key_changes() {
        let key = "PF-1".to_string();
        let page = json!({"items":[{"key":"PF-99"},{"key":"PF-1","status":"Return QA"}],"total":2});
        let cards = card_batch(page, &[&key, &"PF-2".to_string()]).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].key, key);
        assert_eq!(cards[0].status.as_deref(), Some("Return QA"));
        assert!(card_batch(json!({"items":[{"key":"pf-1"}]}), &[&key]).unwrap().is_empty());
    }

    #[test]
    fn card_batch_rejects_malformed_partial_or_duplicate_results() {
        let key = "PF-1".to_string();
        for page in [
            json!({}), json!({"items":{}}), json!({"items":[],"next_cursor":"next"}),
            json!({"items":[],"total":1}), json!({"items":[{"key":"PF-2"},{"key":"PF-2"}]}),
            json!({"items":[{"key":"PF-2"}],"has_more":true}), json!({"items":[{"key":"PF-2"}],"mais":true}),
            json!({"items":[{"key":"PF-1"},{"key":"PF-1"}]}),
        ] {
            assert!(card_batch(page, &[&key]).is_err());
        }
        assert_eq!(card_batch(json!({"items":[]}), &[&key]).unwrap(), vec![]);
    }

    #[test]
    fn le_e_move_cards_no_mepro_simulado() {
        let (base, seen) = fake();
        check(&base, "tok").unwrap();
        assert_eq!(check(&base, "errado").unwrap_err(), "Token do ME.PRO inválido ou vencido");

        let c = cards(&base, "tok", &["PI-2".into(), "x; drop".into()]).unwrap();
        assert_eq!(c[0].key, "PI-2");
        assert_eq!(c[0].responsavel_nome.as_deref(), Some("Ana"));
        assert!(seen.lock().unwrap().last().unwrap().contains(r#""filtro":"key in (PI-2)""#));
        assert_eq!(cards(&base, "tok", &[]).unwrap(), vec![]);

        let mine = my_cards(&base, "tok").unwrap();
        assert_eq!(mine.iter().map(|c| c.key.as_str()).collect::<Vec<_>>(), ["PI-3"]);

        assert!(transition(&base, "tok", "PI-3", "In Development").is_err());
        assert_eq!(transition(&base, "tok", "PI-2", "In Development").unwrap(), "In Development");
        let last = seen.lock().unwrap().last().unwrap().clone();
        assert!(last.contains(r#""new_status":"In Development""#));
        assert!(!last.contains("maestro-"), "a chave precisa ser UUID: {last}");
        assert_eq!(transitions(&base, "tok", "PF-2", Some("In Development")).unwrap(), ["In Development", "Code Review", "Return QA"]);
        assert!(transitions(&base, "tok", "../x", None).is_err());
        for key in ["PF-5", "PF-6", "PF-7"] {
            assert_ne!(deployed(&base, "tok", key, &expected_mr()).unwrap(), Deployment::Confirmed);
        }
        assert!(transitions(&base, "tok", "PF-2", Some("Waiting for Build")).is_err());
        comment(&base, "tok", "PF-2", "*Evidência de teste – PF-2*").unwrap();
        let last = seen.lock().unwrap().last().unwrap().clone();
        assert!(last.starts_with("POST /issues/PF-2/comments ") && last.contains(r#""body":"*Evidência de teste – PF-2*""#) && last.contains("idempotency_key"), "{last}");
        assert!(comment(&base, "tok", "PF-2", "  ").is_err());
        let back = return_details(&base, "tok", "PF-2").unwrap();
        assert!(back.contains("## Otavio · 2026-12-14T18:35:36Z\n\nRetorno QA - 14/12/2026\nNão calcula."), "{back}");
        assert!(back.contains("- retorno.mp4 (video/mp4), de Otavio"), "{back}");
        assert_eq!(transition(&base, "tok", "PI-9", "X").unwrap_err(), "ME.PRO: Status inválido para este card");
    }

    #[test]
    fn hierarquia_arvore_docs_e_tarefa_do_bug() {
        let (base, seen) = fake();
        let c = issue(&base, "tok", "PI-5877").unwrap();
        assert_eq!((c.macro_.as_deref(), c.profundidade.as_deref(), c.raiz_key.as_deref()), (Some("PI"), Some("iniciativa"), Some("PI-5302")));
        assert_eq!(c.descricao.as_deref(), Some("d"));
        assert!(issue(&base, "tok", "x; drop").is_err());
        assert_eq!(docs(&base, "tok", "PI-5877").unwrap(), "a\n\n---\n\nb");

        // Árvore: filhos e netos numa lista plana, cada um com o pai.
        let t = tree(&base, "tok", "PF-1").unwrap();
        assert_eq!(t.iter().map(|c| (c.key.as_str(), c.pai_key.as_deref())).collect::<Vec<_>>(), [("PF-2", Some("PF-1")), ("PF-3", Some("PF-2"))]);
        assert!(tree(&base, "tok", "x; drop").is_err());

        // Reusa a tarefa que já existe: o projeto bate sem ligar para maiúsculas e acentos.
        let t = bug_task(&base, "tok", "PF-1", "méweb", "Correção").unwrap();
        assert_eq!(t.key, "PF-2");
        assert!(!seen.lock().unwrap().iter().any(|l| l.starts_with("POST /issues ")));

        // Sem tarefa do projeto: cria uma, filha do Bug, tipo Tarefa, subtipo Desenvolvimento.
        let t = bug_task(&base, "tok", "PF-9", "meweb", "Correção").unwrap();
        assert_eq!(t.key, "PF-10");
        assert_eq!(t.titulo.as_deref(), Some("[meweb] Correção"));
        let post = seen.lock().unwrap().iter().find(|l| l.starts_with("POST /issues ")).unwrap().clone();
        for part in [r#""projeto":"PF""#, r#""card_type":"pf""#, r#""parent_key":"PF-9""#, r#""name":"[meweb] Correção""#, r#""tipo":"Tarefa""#, r#""subtipo":"pf_desenvolvimento""#, r#""idempotency_key":""#, r#""campos":{"time":"Time APIA"}"#] {
            assert!(post.contains(part), "{part} em {post}");
        }
    }

    #[test]
    fn card_sem_time_recebe_o_do_pai_e_move() {
        let (base, seen) = fake();
        assert_eq!(transition(&base, "tok", "PI-7", "In Development").unwrap(), "In Development");
        let patch = seen.lock().unwrap().iter().find(|l| l.starts_with("PATCH /issues/PI-7 ")).unwrap().clone();
        assert!(patch.contains(r#""fields":{"team":"Time APIA"}"#), "{patch}");
        // Outro erro não mexe no card.
        assert!(transition(&base, "tok", "PI-99", "x").is_err());
        assert!(!seen.lock().unwrap().iter().any(|l| l.contains("PI-99?abas")));
    }

    #[test]
    fn nome_da_tarefa_nao_repete_o_projeto() {
        assert_eq!(task_name("meweb", "Correção"), "[meweb] Correção");
        assert_eq!(task_name("meweb", "[meweb] Envio em lote"), "[meweb] Envio em lote");
        assert_eq!(task_name("meweb", "[MeWeb]  Envio"), "[meweb] Envio");
        assert_eq!(task_name("meweb", "[outro] Envio"), "[meweb] [outro] Envio");
        assert_eq!(task_name("meweb", "[meweb]"), "[meweb] [meweb]");
    }

    #[test]
    fn fold_ignora_caixa_e_acento() {
        assert_eq!(fold("[Méweb-Ação]"), "[meweb-acao]");
    }
}
