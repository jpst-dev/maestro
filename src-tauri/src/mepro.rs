//! API do ME.PRO (https://mepro-api.mercadoe.rocks/docs): status e responsável
//! dos cards no quadro, "meus cards" na Nova tarefa e a troca de status ao
//! abrir a aba e ao mergear o MR. O token pessoal (`mepro_pat_…`) fica no cofre
//! do sistema, nunca em arquivo.

use std::time::Duration;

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

fn call(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let mut req = client.request(method, format!("{base}{path}")).bearer_auth(token);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().map_err(|e| format!("Não foi possível falar com o ME.PRO: {e}"))?;
    let code = resp.status().as_u16();
    let retry = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(String::from);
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
    call(base, token, reqwest::Method::POST, "/search", Some(body)).map(items)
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

fn search(base: &str, token: &str, filtro: String) -> Result<Vec<Card>, String> {
    let body = json!({ "filtro": filtro, "fields": FIELDS, "limit": 100 });
    call(base, token, reqwest::Method::POST, "/search", Some(body)).map(items)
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
    if let Some(found) = children(base, token, bug)?.into_iter().find(|c| c.titulo.as_deref().is_some_and(|t| fold(t).starts_with(&prefix))) {
        return Ok(found);
    }
    let name = task_name(project, title);
    // Sem Time o ME.PRO não deixa mudar o status: a tarefa nasce com o do Bug.
    let mut dados = json!({ "tipo": "Tarefa", "subtipo": "pf_desenvolvimento" });
    if let Ok(Some(team)) = team_of(base, token, bug) {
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
        let team = v.get("campos").and_then(Value::as_array).and_then(|a| a.iter().find(|c| c.get("field_id").and_then(Value::as_str) == Some("team_id")));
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
    Ok(v.get("status").and_then(Value::as_str).unwrap_or(status).to_string())
}

/// Move o card; devolve o status novo. Card sem Time (o ME.PRO recusa mudar o
/// status) recebe o Time do pai e o app tenta de novo.
pub fn transition(base: &str, token: &str, key: &str, status: &str) -> Result<String, String> {
    match move_card(base, token, key, status) {
        Err(e) if e.contains("campo Time") => {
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
pub fn transitions(base: &str, token: &str, key: &str) -> Result<Vec<String>, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/transitions", valid_key(key)?), None)?;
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
    if let Ok(a) = call(base, token, reqwest::Method::GET, &format!("/issues/{key}/attachments?limit=20"), None) {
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

/// Primeira lista de objetos da resposta (a aba Desenvolvimento vem em
/// `itens`, `items` ou dentro de um objeto, conforme a rota).
fn first_list(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Object(o) => ["itens", "items"]
            .iter()
            .find_map(|k| o.get(*k).and_then(Value::as_array).cloned())
            .or_else(|| o.values().map(first_list).find(|l| !l.is_empty()))
            .unwrap_or_default(),
        _ => vec![],
    }
}

/// O código do card chegou ao trunk depois do último merge? Lê a aba
/// Desenvolvimento: um deploy com sucesso no ambiente trunk mais novo que o
/// último MR mergeado. Sem MR mergeado, não conta (o deploy pode ser antigo).
pub fn deployed(base: &str, token: &str, key: &str) -> Result<bool, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/development", valid_key(key)?), None)?;
    let items = first_list(&v);
    let text = |i: &Value, f: &str| i.get(f).and_then(Value::as_str).unwrap_or("").to_lowercase();
    let detail = |i: &Value, f: &str| i.pointer(&format!("/detalhe/{f}")).and_then(Value::as_str).unwrap_or("").to_string();
    // Datas ISO em UTC ("2026-12-14T13:07:29Z") comparam como texto.
    let merged = items
        .iter()
        .filter(|i| text(i, "tipo") == "mr" && text(i, "estado") == "merged")
        .map(|i| Some(detail(i, "mergeado_em")).filter(|d| !d.is_empty()).unwrap_or_else(|| i.get("quando").and_then(Value::as_str).unwrap_or("").to_string()))
        .max();
    let Some(merged) = merged else { return Ok(false) };
    Ok(items.iter().any(|i| {
        text(i, "tipo") == "deploy"
            && text(i, "estado") == "successful"
            && detail(i, "ambiente").eq_ignore_ascii_case("trunk")
            && i.get("quando").and_then(Value::as_str).unwrap_or("") > merged.as_str()
    }))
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

/// Roda fora da thread da interface (as chamadas são bloqueantes).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mepro_connect(token: String) -> Result<(), String> {
    blocking(move || {
        check(API, token.trim())?;
        entry()?.set_password(token.trim()).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub fn mepro_disconnect() -> Result<(), String> {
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
pub async fn mepro_cards(keys: Vec<String>) -> Result<Vec<Card>, String> {
    blocking(move || cards(API, &stored()?, &keys)).await
}

#[tauri::command]
pub async fn mepro_my_cards() -> Result<Vec<Card>, String> {
    blocking(move || my_cards(API, &stored()?)).await
}

#[tauri::command]
pub async fn mepro_issue(key: String) -> Result<Card, String> {
    blocking(move || issue(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_children(key: String) -> Result<Vec<Card>, String> {
    blocking(move || children(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_tree(key: String) -> Result<Vec<Card>, String> {
    blocking(move || tree(API, &stored()?, &key)).await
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
pub async fn mepro_transition(key: String, status: String) -> Result<String, String> {
    blocking(move || transition(API, &stored()?, &key, &status)).await
}

#[tauri::command]
pub async fn mepro_transitions(key: String) -> Result<Vec<String>, String> {
    blocking(move || transitions(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_return_details(key: String) -> Result<String, String> {
    blocking(move || return_details(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_deployed(key: String) -> Result<bool, String> {
    blocking(move || deployed(API, &stored()?, &key)).await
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
                    (200, r#"{"items":[{"key":"PF-2","titulo":"[Meweb] Correção","pai_key":"PF-1"}]}"#.into())
                } else if url == "/search" && body.contains("parent in (PF-2)") {
                    (200, r#"{"items":[{"key":"PF-3","titulo":"neto","pai_key":"PF-2"}]}"#.into())
                } else if url == "/search" && body.contains("parent = PF-9") {
                    (200, r#"{"items":[]}"#.into())
                } else if url == "/search" {
                    (200, format!(r#"{{"items":[{}]}}"#, card("PI-2", "todo")))
                } else if url.starts_with("/issues?responsavel=eu") {
                    (200, format!(r#"{{"items":[{},{}]}}"#, card("PI-3", "in_progress"), card("PI-4", "done")))
                } else if url == "/issues/PF-2/comments" && req.method().as_str() == "POST" {
                    (201, r#"{"id":"c1"}"#.into())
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
                    (200, format!(r#"{{"key":"x","desenvolvimento":{{"itens":[{items}]}}}}"#))
                } else if url == "/issues/PF-2/transitions" {
                    (200, r#"{"key":"PF-2","status_atual":"In Development","destinos":["In Development","Code Review","Return QA"],"fonte":"me_pro"}"#.into())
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

        assert_eq!(transition(&base, "tok", "PI-2", "In Development").unwrap(), "In Development");
        let last = seen.lock().unwrap().last().unwrap().clone();
        assert!(last.contains(r#""new_status":"In Development""#));
        assert!(!last.contains("maestro-"), "a chave precisa ser UUID: {last}");
        assert_eq!(transitions(&base, "tok", "PF-2").unwrap(), ["In Development", "Code Review", "Return QA"]);
        assert!(transitions(&base, "tok", "../x").is_err());
        assert!(deployed(&base, "tok", "PF-5").unwrap(), "deploy no trunk depois do merge");
        assert!(!deployed(&base, "tok", "PF-6").unwrap(), "trunk antes do merge e QA depois não contam");
        assert!(!deployed(&base, "tok", "PF-7").unwrap(), "sem MR mergeado não conta");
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
