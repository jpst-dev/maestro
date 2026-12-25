//! API do ME.PRO (https://mepro-api.mercadoe.rocks/docs): status e responsável
//! dos cards no quadro, "meus cards" na Nova tarefa e a troca de status ao
//! abrir a aba e ao mergear o MR. O token pessoal (`mepro_pat_…`) fica no cofre
//! do sistema, nunca em arquivo.

use std::time::Duration;
use crate::{mepro_budget as budget, mepro_changes, mepro_kept, mepro_pages as pages};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(crate) const API: &str = "https://mepro-api.mercadoe.rocks/v1";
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
    /// Só em `my_cards`: a sprint mais recente do card, como o ME.PRO escreve.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// Chave segura para pôr na URL e no filtro (só letras, números e `-`).
pub(crate) fn valid_key(key: &str) -> Result<&str, String> {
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
    static REPORT_CANCEL: std::cell::RefCell<Option<std::sync::Arc<std::sync::atomic::AtomicBool>>> = const { std::cell::RefCell::new(None) };
    static GENERATION: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

pub(crate) fn with_report_cancel<T>(flag: std::sync::Arc<std::sync::atomic::AtomicBool>, f: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) { REPORT_CANCEL.set(None); }
    }
    REPORT_CANCEL.set(Some(flag));
    let _reset = Reset;
    f()
}

pub(crate) fn report_active() -> bool {
    REPORT_CANCEL.with_borrow(|flag| !flag.as_ref().is_some_and(|f| f.load(std::sync::atomic::Ordering::Relaxed)))
}

const NO_TOKEN: &str = "Token do ME.PRO inválido ou vencido";
const NO_ACCESS: &str = "Sem acesso ao ME.PRO (403)";

fn denied(error: &str) -> bool {
    error == NO_TOKEN || error == NO_ACCESS
}

/// O que o ME.PRO respondeu quando não fez o que foi pedido.
#[derive(Debug, Default)]
pub(crate) struct Refused {
    /// Zero quando não houve resposta.
    pub status: u16,
    pub code: String,
    /// A frase do ME.PRO, quando veio.
    pub title: String,
    pub message: String,
}

/// Escrita: vai uma vez só, sem repetir, e nunca depois de trocar de conta.
pub(crate) fn write(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, Refused> {
    let generation = GENERATION.get();
    if generation != 0 && !connection().is_ok_and(|c| *c == generation) {
        return Err(Refused { message: "A conexão com o ME.PRO mudou. Atualize o quadro.".into(), code: "conta".into(), ..Default::default() });
    }
    let answer = request(base, token, method, path, body, &mut 0, &mut None);
    // Mesmo sem resposta, a mudança pode ter chegado.
    budget::written(base);
    answer
}

/// As leituras dividem as conexões abertas: abrir uma por chamada custava cerca de 0,25 s.
#[derive(Default)]
struct Http(std::sync::Mutex<Option<reqwest::blocking::Client>>);
static HTTP: Http = Http(std::sync::Mutex::new(None));

impl Http {
    fn client(&self) -> Result<reqwest::blocking::Client, String> {
        let mut kept = self.0.lock().map_err(|e| e.to_string())?;
        if let Some(client) = &*kept {
            return Ok(client.clone());
        }
        Ok(kept.insert(new_client()?).clone())
    }

    /// Depois de uma falha: a rede, a VPN ou o proxy podem ter mudado.
    fn renew(&self) {
        if let Ok(mut kept) = self.0.lock() {
            *kept = None;
        }
    }
}

fn new_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none()).pool_idle_timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())
}

pub(crate) fn call(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !budget::is_read(method.as_str(), path) {
        return write(base, token, method, path, body).map_err(|e| e.message);
    }
    let generation = GENERATION.get();
    let key = budget::operation(token, generation, method.as_str(), path, &body);
    let send = || {
        let mut status = 0;
        let mut retry = None;
        let answer = request(base, token, method, path, body, &mut status, &mut retry).map_err(|e| e.message);
        (status, retry, answer)
    };
    let current = || generation == 0 || connection().is_ok_and(|c| *c == generation);
    let result = budget::read(base, key, POLLING.get(), || current() && report_active(), send);
    if !report_active() { return Err("cancelled".into()); }
    result
}

fn request(base: &str, token: &str, method: reqwest::Method, path: &str, body: Option<Value>,
           status: &mut u16, retry_after: &mut Option<u64>) -> Result<Value, Refused> {
    let silent = |status: u16, message: String| Refused { status, message, ..Default::default() };
    // Um anexo sobe inteiro no pedido.
    let wait = if path.ends_with("/attachments") { 120 } else { 15 };
    // A escrita vai uma vez só: não arrisca uma conexão que o servidor já fechou.
    let client = if budget::is_read(method.as_str(), path) { HTTP.client() } else { new_client() }.map_err(|e| silent(0, e))?;
    let mut req = client.request(method, format!("{base}{path}")).timeout(Duration::from_secs(wait)).bearer_auth(token);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().map_err(|e| {
        HTTP.renew();
        if e.is_timeout() { *status = 504; return silent(504, "ME.PRO respondeu 504".into()); }
        silent(0, "Não foi possível falar com o ME.PRO".into())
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
    let message = match code {
        401 => NO_TOKEN.into(),
        403 => NO_ACCESS.into(),
        504 => "ME.PRO respondeu 504".into(),
        429 => format!("Muitas chamadas ao ME.PRO; tente em {}s", retry.as_deref().unwrap_or("60")),
        _ if !title.is_empty() => format!("ME.PRO: {title}"),
        _ => format!("ME.PRO respondeu {code}"),
    };
    Err(Refused { status: code, code: v["code"].as_str().unwrap_or("").into(), title: title.into(), message })
}

fn items(rows: Vec<Value>) -> Result<Vec<Card>, String> {
    serde_json::from_value(Value::Array(rows)).map_err(|_| pages::INVALID.into())
}

/// Confere o token (qualquer token válido lê as próprias permissões).
pub fn check(base: &str, token: &str) -> Result<(), String> {
    call(base, token, reqwest::Method::GET, "/me/permissions", None).map(|_| ())
}

/// Cada lote de chaves e cada cursor passam pela mesma cota.
pub fn cards(base: &str, token: &str, keys: &[String]) -> Result<Vec<Card>, String> {
    let mut seen = std::collections::HashSet::new();
    let keys: Vec<&String> = keys.iter().filter(|k| valid_key(k).is_ok() && seen.insert(k.as_str())).collect();
    let mut out = vec![];
    for batch in keys.chunks(100) {
        let filtro = format!("key in ({})", batch.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(", "));
        let body = json!({ "filtro": filtro, "fields": FIELDS, "limit": 100 });
        out.extend(card_batch(|cursor| pages::post(base, token, &body, cursor), batch)?);
    }
    Ok(out)
}

fn card_batch(read: impl FnMut(Option<&str>) -> Result<Value, String>, keys: &[&String]) -> Result<Vec<Card>, String> {
    let cards = items(pages::collect(read, None, false)?)?;
    let selected: Vec<_> = cards.into_iter().filter(|c| keys.iter().any(|key| key.as_str() == c.key)).collect();
    if selected.iter().any(|c| c.status.as_deref().is_none_or(|s| s.trim().is_empty())) {
        return Err(pages::INVALID.into());
    }
    Ok(selected)
}

/// O servidor não aceitou o pedido, com ou sem explicação. Falha de rede, cota e acesso não entram.
fn refusal(error: &str) -> bool {
    error.starts_with("ME.PRO: ") || matches!(error, "ME.PRO respondeu 400" | "ME.PRO respondeu 422")
}

/// Cards do usuário mexidos nos últimos 60 dias, com a sprint e os concluídos.
pub fn my_cards(base: &str, token: &str) -> Result<Vec<Card>, String> {
    let known = format!("/issues?responsavel=eu&atualizado_desde=-60d&limit=100&fields={}", FIELDS.join(","));
    let full = format!("{known},updated_at,Sprint");
    let mut path = &full;
    let mut rows = pages::collect(|cursor| {
        let page = pages::get(base, token, path, cursor);
        // Se o servidor recusar um dos campos extras, a lista vem sem eles.
        let refused = match &page {
            Ok(p) => pages::page_total(p).is_err(),
            Err(e) => refusal(e),
        };
        if cursor.is_none() && refused {
            path = &known;
            return pages::get(base, token, path, None);
        }
        page
    }, None, true)?;
    for row in &mut rows {
        let sprint = &row["campos"]["Sprint"];
        let last = sprint.as_array().and_then(|a| a.last()).unwrap_or(sprint);
        row["sprint"] = json!(last.as_str().map(str::trim).filter(|s| !s.is_empty() && *s != "(vazio)"));
    }
    let list = items(rows)?;
    if list.iter().any(|c| !matches!(c.status_categoria.as_deref(), Some("done" | "todo" | "in_progress"))) {
        return Err(pages::INVALID.into());
    }
    Ok(list)
}

/// Os cards pedidos e os pais deles, até o topo: de que PDD ou Bug cada um faz parte.
pub fn ancestors(base: &str, token: &str, keys: &[String]) -> Result<Vec<Card>, String> {
    let mut asked = std::collections::HashSet::new();
    let mut next = keys.to_vec();
    let mut out = vec![];
    for _ in 0..5 {
        next.retain(|k| asked.insert(k.clone()));
        if next.is_empty() {
            break;
        }
        let found = cards(base, token, &next)?;
        next = found.iter().filter_map(|c| c.pai_key.clone()).collect();
        out.extend(found);
    }
    Ok(out)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct News {
    key: String,
    /// Autor e data do último comentário; vazios quando só há anexos.
    author: String,
    at: String,
    /// O começo dele, em uma linha.
    body: String,
    comments: Count,
    files: Count,
}

/// Quantos vieram na leitura. `more`: o ME.PRO tem mais do que mandou.
#[derive(Serialize, Debug, PartialEq)]
pub struct Count {
    n: usize,
    more: bool,
}

/// Com abas, o ME.PRO devolve até 20 cards por página, e até cinco itens por aba, os mais recentes.
const NEWS_BATCH: usize = 20;

fn count(card: &Value, tab: &str) -> Count {
    let n = card["partes"][tab].as_array().map_or(0, Vec::len);
    Count { n, more: card["abas"].as_array().into_iter().flatten().any(|a| a["aba"] == tab && a["mais"] == true) }
}

/// O último comentário de cada card pedido e quantos comentários e anexos ele tem.
pub fn card_news(base: &str, token: &str, keys: &[String]) -> Result<Vec<News>, String> {
    let mut seen = std::collections::HashSet::new();
    let keys: Vec<&str> = keys.iter().map(String::as_str).filter(|k| valid_key(k).is_ok() && seen.insert(*k)).collect();
    let text = |c: &Value, f: &str| c[f].as_str().unwrap_or("").trim().to_string();
    let mut out = vec![];
    for batch in keys.chunks(NEWS_BATCH) {
        let body = json!({ "filtro": format!("key in ({})", batch.join(", ")), "fields": ["titulo"], "abas": ["comentarios", "anexos"], "limit": NEWS_BATCH });
        let page = pages::post(base, token, &body, None)?;
        for card in page["items"].as_array().ok_or(pages::INVALID)? {
            let (comments, files) = (count(card, "comentarios"), count(card, "anexos"));
            if comments.n + files.n == 0 {
                continue;
            }
            let latest = card["partes"]["comentarios"].as_array().and_then(|l| l.iter().max_by_key(|c| c["criado_em"].as_str())).unwrap_or(&Value::Null);
            out.push(News { key: text(card, "key"), author: text(latest, "autor"), at: text(latest, "criado_em"), body: text(latest, "corpo").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect(), comments, files });
        }
    }
    Ok(out)
}

/// Um card com a hierarquia (macro, profundidade, raiz) e a descrição.
pub fn issue(base: &str, token: &str, key: &str) -> Result<Card, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}", valid_key(key)?), None)?;
    serde_json::from_value(v).map_err(|e| format!("Resposta inesperada do ME.PRO: {e}"))
}

fn search(base: &str, token: &str, filtro: String) -> Result<Vec<Card>, String> {
    let body = json!({ "filtro": filtro, "fields": FIELDS, "limit": 100 });
    items(pages::collect(|cursor| pages::post(base, token, &body, cursor), None, false)?)
}

fn children_for_transition(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    let list = children(base, token, key)?;
    if list.iter().any(|c| c.status.as_deref().is_none_or(|s| s.trim().is_empty())) {
        return Err("Lista de tarefas incompleta. O status do pai foi mantido.".into());
    }
    Ok(list)
}

pub fn children(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    let list = search(base, token, format!("parent = {}", valid_key(key)?))?;
    if list.iter().any(|c| c.pai_key.as_deref() != Some(key) || c.key == key) {
        return Err(pages::INVALID.into());
    }
    Ok(list)
}

/// Dois níveis. Uma página ausente invalida a árvore toda.
pub fn tree(base: &str, token: &str, key: &str) -> Result<Vec<Card>, String> {
    let mut list = children(base, token, key)?;
    let parents: Vec<_> = list.iter().map(|c| c.key.clone()).collect();
    let mut seen: std::collections::HashSet<_> = parents.iter().cloned().collect();
    seen.insert(key.to_owned());
    for batch in parents.chunks(100) {
        let grand = search(base, token, format!("parent in ({})", batch.join(", ")))?;
        if grand.iter().any(|c| c.pai_key.as_ref().is_none_or(|p| !batch.contains(p)) || !seen.insert(c.key.clone())) {
            return Err(pages::INVALID.into());
        }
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
    // A poll can see the server-side change before the POST returns.
    crate::automation_scheduler::own_transition(key);
    let response = call(base, token, reqwest::Method::POST, &format!("/issues/{key}/transition"), Some(body));
    crate::automation_scheduler::own_transition(key);
    let v = response?;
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

/// O que a aba Desenvolvimento diz sobre a chegada do MR ao trunk.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Deployment {
    /// Há um deploy com sucesso no trunk depois do merge.
    Reported { title: String, at: String },
    Waiting,
    Unknown,
}

/// O ME.PRO liga o deploy ao card, mas não diz o commit que ele levou: um
/// horário posterior é um sinal, não uma prova. Quem chama sempre pergunta.
fn check_deployment(v: &Value, key: &str, expected: &crate::gitlab::MrIdentity) -> Deployment {
    let tab = &v["desenvolvimento"];
    let Some(items) = tab["itens"].as_array() else { return Deployment::Unknown };
    if expected.role != crate::gitlab::MrRole::Own || expected.account_id == 0 || expected.project_id == 0 || expected.iid == 0
        || v["key"] != key || tab["mais"] == true || !tab["next_cursor"].is_null() || items.iter().any(|i| !i.is_object()) {
        return Deployment::Unknown;
    }
    // Datas em UTC no mesmo formato comparam como texto.
    let time = |at: &Value| at.as_str().filter(|s| s.len() >= 20 && s.ends_with('Z')).map(|s| s[..19].to_string());
    let url = format!("{}/{}/-/merge_requests/{}", expected.instance, expected.project, expected.iid);
    let merged: Vec<&Value> = items.iter().filter(|i| i["tipo"] == "mr" && i["estado"] == "merged" && i["detalhe"]["so_citado_na_descricao"] == false).collect();
    let linked = merged.iter().any(|i| {
        let d = &i["detalhe"];
        i["projeto"] == expected.project && i["url"] == url && d["iid"] == expected.iid && d["origem"] == expected.branch && d["destino"] == expected.target_branch
    });
    // Com outro MR do projeto mergeado depois, só vale o deploy que vem depois dos dois.
    let last = merged.iter().filter(|i| i["projeto"] == expected.project).map(|i| time(&i["detalhe"]["mergeado_em"])).collect::<Option<Vec<_>>>();
    let Some(last) = last.filter(|_| linked).and_then(|all| all.into_iter().max()) else { return Deployment::Waiting };
    // O deploy vem com o nome do servidor de build ("TeamCity/app"). Ele só pode ter outro nome se o card tiver um projeto só.
    let name = |project: &str| project.rsplit('/').next().unwrap_or_default().to_lowercase();
    let alone = merged.iter().all(|i| i["projeto"] == expected.project);
    let first = items.iter()
        .filter(|i| i["tipo"] == "deploy" && i["estado"] == "successful" && i["detalhe"]["ambiente"] == "trunk"
            && (alone || i["projeto"].as_str().is_some_and(|p| name(p) == name(&expected.project))))
        .filter_map(|i| time(&i["quando"]).filter(|at| *at > last).map(|at| (at, i)))
        .min_by(|a, b| a.0.cmp(&b.0));
    match first {
        Some((_, i)) => Deployment::Reported { title: i["titulo"].as_str().unwrap_or("").trim().into(), at: i["quando"].as_str().unwrap_or("").into() },
        None => Deployment::Waiting,
    }
}

fn deployed(base: &str, token: &str, key: &str, expected: &crate::gitlab::MrIdentity) -> Result<Deployment, String> {
    let v = call(base, token, reqwest::Method::GET, &format!("/issues/{}/development", valid_key(key)?), None)?;
    Ok(check_deployment(&v, key, expected))
}

/// UUID v4 (a API exige um na `idempotency_key`). Os bits aleatórios vêm do
/// `RandomState` da biblioteca padrão, que é semeado pelo sistema a cada uso.
pub(crate) fn uuid_v4() -> String {
    use std::hash::{BuildHasher, Hasher};
    let half = || std::collections::hash_map::RandomState::new().build_hasher().finish();
    let n = (u128::from(half()) << 64 | u128::from(half())) & !(0xF000u128 << 64 | 0xC000u128 << 48) | (0x4000u128 << 64 | 0x8000u128 << 48);
    let h = format!("{n:032x}");
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, "token").map_err(|e| e.to_string())
}

pub(crate) fn stored() -> Result<String, String> {
    entry()?.get_password().map_err(|_| "Conecte o ME.PRO nas Configurações".to_string())
}

// A leitura dos cards e cada ação derivada precisam usar a mesma conexão.
// O identificador só vale nesta execução e não contém dados da credencial.
static CONNECTION: std::sync::Mutex<u64> = std::sync::Mutex::new(1);

fn connection() -> Result<std::sync::MutexGuard<'static, u64>, String> {
    CONNECTION.lock().map_err(|_| "Conexão com o ME.PRO indisponível".into())
}

pub(crate) fn report_connection() -> u64 {
    GENERATION.get()
}

pub(crate) fn token_for(expected: u64) -> Result<String, String> {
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

#[derive(Serialize)]
pub struct ChangeBatch {
    connection: u64,
    #[serde(flatten)]
    changes: mepro_changes::Changes,
}

/// Roda fora da thread da interface (as chamadas são bloqueantes).
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    run(false, f).await
}

/// Para ler em outra thread com a mesma conexão e prioridade de quem pediu:
/// sem isto, a leitura escaparia da troca de conta.
pub(crate) fn carry<T>(f: impl FnOnce() -> T) -> impl FnOnce() -> T {
    let (generation, polling) = (GENERATION.get(), POLLING.get());
    move || {
        GENERATION.set(generation);
        POLLING.set(polling);
        f()
    }
}

pub(crate) async fn run<T: Send + 'static>(polling: bool, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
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

/// Na pasta local do computador: a outra pode ser copiada para a rede pelo Windows.
fn kept_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

fn forget_kept(app: &tauri::AppHandle) -> Result<(), String> {
    crate::mepro_card::forget();
    mepro_kept::forget(&kept_dir(app)?).map_err(|e| format!("Não consegui apagar a lista de cards guardada: {e}"))
}

#[tauri::command]
pub async fn mepro_connect(app: tauri::AppHandle, token: String) -> Result<(), String> {
    blocking(move || {
        check(API, token.trim())?;
        let mut current = connection()?;
        forget_kept(&app)?;
        entry()?.set_password(token.trim()).map_err(|e| e.to_string())?;
        *current += 1;
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn mepro_disconnect(app: tauri::AppHandle) -> Result<(), String> {
    let mut current = connection()?;
    *current += 1;
    let forgotten = forget_kept(&app);
    match entry()?.delete_credential() {
        // Sem o token, o que tiver sobrado no arquivo não abre mais.
        Ok(()) | Err(keyring::Error::NoEntry) => forgotten,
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
pub async fn mepro_my_cards(app: tauri::AppHandle, polling: Option<bool>) -> Result<CardBatch, String> {
    run(polling.unwrap_or(false), move || {
        let id = *connection()?;
        let token = token_for(id)?;
        let read = my_cards(API, &token);
        // Com a conexão presa: a lista de uma conta não chega depois de ela sair.
        let current = connection()?;
        if *current == id {
            match &read {
                Ok(cards) => {
                    let at = std::time::UNIX_EPOCH.elapsed().map_or(0, |d| d.as_millis() as u64);
                    // Falhar aqui só faz a próxima abertura esperar a leitura.
                    let _ = kept_dir(&app).and_then(|dir| mepro_kept::save(&dir, &token, at, cards));
                }
                Err(e) if denied(e) => { let _ = forget_kept(&app); }
                Err(_) => {}
            }
        }
        Ok(CardBatch { connection: id, cards: read? })
    }).await
}

/// A última lista lida, para mostrar enquanto a nova não chega.
#[tauri::command]
pub async fn mepro_kept_cards(app: tauri::AppHandle) -> Result<Option<mepro_kept::Kept>, String> {
    run(false, move || {
        let _current = connection()?;
        Ok(mepro_kept::load(&kept_dir(&app)?, &stored()?))
    }).await
}

/// O que mudou desde o cursor. `skip`: só anda até o fim do feed, sem trazer nada.
#[tauri::command]
pub async fn mepro_changes(cursor: Option<String>, skip: bool, polling: Option<bool>) -> Result<ChangeBatch, String> {
    run(polling.unwrap_or(false), move || {
        let connection = *connection()?;
        let changes = mepro_changes::changes(API, &token_for(connection)?, cursor.as_deref(), skip)?;
        Ok(ChangeBatch { connection, changes })
    }).await
}

#[tauri::command]
pub async fn mepro_ancestors(keys: Vec<String>, polling: Option<bool>) -> Result<Vec<Card>, String> {
    run(polling.unwrap_or(false), move || ancestors(API, &stored()?, &keys)).await
}

#[tauri::command]
pub async fn mepro_card_news(keys: Vec<String>, polling: Option<bool>) -> Result<Vec<News>, String> {
    run(polling.unwrap_or(false), move || card_news(API, &stored()?, &keys)).await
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
pub async fn mepro_transition(
    app: tauri::AppHandle,
    key: String,
    status: String,
    connection: u64,
    automatic: Option<bool>,
) -> Result<String, String> {
    blocking(move || {
        if automatic.unwrap_or(false) {
            crate::automation_pause::check(&app)?;
        }
        transition(API, &token_for(connection)?, valid_key(&key)?, &status)
    }).await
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
pub(crate) mod tests {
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
    fn reads_share_one_connection_until_it_fails() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr());
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let from = req.remote_addr().unwrap().port().to_string();
                let _ = req.respond(tiny_http::Response::from_string(from));
            }
        });
        let http = Http::default();
        let port = || http.client().unwrap().get(&url).send().unwrap().text().unwrap();
        let first = port();
        assert_eq!(port(), first);
        http.renew();
        assert_ne!(port(), first);
    }

    #[test]
    fn another_thread_keeps_the_connection() {
        GENERATION.set(7);
        POLLING.set(true);
        let seen = std::thread::scope(|all| all.spawn(carry(|| (GENERATION.get(), POLLING.get()))).join().unwrap());
        GENERATION.set(0);
        POLLING.set(false);
        assert_eq!(seen, (7, true));
    }

    #[test]
    fn my_cards_reads_all_pages() {
        for count in [101, 201] {
            let (base, log) = page_server(move |n| {
                let end = (n * 100).min(count);
                let items: Vec<_> = ((n - 1) * 100..end)
                    .map(|i| {
                        json!({
                            "key":format!("PI-{i}"), "status_categoria":if i<100 {"done"} else {"todo"}
                        })
                    })
                    .collect();
                (
                    200,
                    json!({"items":items,"total":count,"next_cursor":(end<count).then(||format!("a /&+{n}"))}),
                )
            });
            assert_eq!(my_cards(&base, "tok").unwrap().len(), count);
            let log = log.lock().unwrap();
            assert_eq!(log.len(), count.div_ceil(100));
            assert!(log[1].contains("cursor=a%20%2F%26%2B1") || log[1].contains("cursor=a+%2F%26%2B1"));
            assert!(log.iter().all(|l| l.contains("responsavel=eu&atualizado_desde=-60d")));
        }
    }

    #[test]
    fn my_cards_bring_sprint_update_and_done() {
        let (base, log) = page_server(|_| (200, json!({"items":[
            {"key":"PF-1","status_categoria":"todo","updated_at":"2026-12-23T10:00:00Z","campos":{"Sprint":"[OM] Sprint 2 - Q4/2026"}},
            {"key":"PF-2","status_categoria":"done","campos":{"Sprint":["Sprint 1", "Sprint 2"]}},
            {"key":"PF-3","status_categoria":"todo","campos":null}
        ]})));
        let list = my_cards(&base, "tok").unwrap();
        assert_eq!(list.iter().map(|c| c.sprint.as_deref()).collect::<Vec<_>>(), [Some("[OM] Sprint 2 - Q4/2026"), Some("Sprint 2"), None]);
        assert_eq!(list[0].updated_at.as_deref(), Some("2026-12-23T10:00:00Z"));
        assert!(log.lock().unwrap()[0].contains("updated_at,Sprint"));
    }

    // Um campo que o servidor recusa não pode esconder os cards.
    #[test]
    fn my_cards_fall_back_to_the_known_fields() {
        for refused in [
            (422, json!({"title":"Campo desconhecido: Sprint"})),
            (200, json!({"items":[], "avisos":["Campo desconhecido: Sprint"]})),
        ] {
            let (base, log) = page_server(move |n| if n == 1 { refused.clone() } else {
                (200, json!({"items":[{"key":"PF-1","status_categoria":"todo"}]}))
            });
            assert_eq!(my_cards(&base, "tok").unwrap().len(), 1);
            let log = log.lock().unwrap();
            assert_eq!(log.len(), 2);
            assert!(!log[1].contains("Sprint"));
        }
        // Falta de acesso não é campo recusado: não repete.
        let (base, log) = page_server(|_| (403, json!({"title":"Sem acesso"})));
        assert!(my_cards(&base, "tok").is_err());
        assert_eq!(log.lock().unwrap().len(), 1);
    }

    #[test]
    fn ancestors_climb_to_the_top_without_repeating() {
        let (base, log) = page_server(|n| (200, match n {
            1 => json!({"items":[{"key":"PI-2","status":"To Do","pai_key":"PI-1"},{"key":"PF-9","status":"To Do","pai_key":null}]}),
            _ => json!({"items":[{"key":"PI-1","status":"To Do","pai_key":"PI-2"}]}),
        }));
        let list = ancestors(&base, "tok", &["PI-2".into(), "PF-9".into(), "PI-2".into()]).unwrap();
        assert_eq!(list.iter().map(|c| c.key.as_str()).collect::<Vec<_>>(), ["PI-2", "PF-9", "PI-1"]);
        assert_eq!(log.lock().unwrap().len(), 2);
    }

    // Formato lido no ME.PRO: as abas vêm em `partes`, e `abas` diz quando há mais.
    #[test]
    fn card_news_bring_the_latest_comment_and_the_counts() {
        let old = json!({"criado_em":"2026-12-01T10:00:00Z","autor":"Ana"});
        let (base, log) = page_server(move |_| (200, json!({"total":4,"items":[
            {"key":"PF-1","partes":{"comentarios":[
                {"autor":"Ana","criado_em":"2026-12-22T10:00:00Z","corpo":"antes"},
                {"autor":"Paula","criado_em":"2026-12-23T10:00:00Z","corpo":"depois"}
            ],"anexos":[{"nome":"a.png"}]},"abas":[{"aba":"comentarios","disponivel":true},{"aba":"anexos","disponivel":true,"mais":true}]},
            {"key":"PF-2","partes":{"comentarios":[]},"abas":[{"aba":"comentarios","disponivel":false,"motivo":"vazia"}]},
            {"key":"PF-3"},
            {"key":"PF-4","partes":{"comentarios":[old,old,old,old,old]},"abas":[{"aba":"comentarios","disponivel":true}]}
        ]})));
        let list = card_news(&base, "tok", &["PF-1".into(), "PF-2".into(), "PF-3".into(), "PF-4".into(), "PF-1".into(), "../x".into()]).unwrap();
        let count = |n: u32, more: bool| json!({"n": n, "more": more});
        assert_eq!(serde_json::to_value(&list).unwrap(), json!([
            {"key":"PF-1","author":"Paula","at":"2026-12-23T10:00:00Z","body":"depois","comments":count(2, false),"files":count(1, true)},
            {"key":"PF-4","author":"Ana","at":"2026-12-01T10:00:00Z","body":"","comments":count(5, false),"files":count(0, false)}
        ]));
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 1);
        assert!(log[0].starts_with("/search ") && log[0].contains("key in (PF-1, PF-2, PF-3, PF-4)") && log[0].contains(r#""abas":["comentarios","anexos"]"#), "{log:?}");
    }

    // Com abas, o ME.PRO devolve no máximo 20 cards por página.
    #[test]
    fn card_news_ask_for_twenty_cards_at_a_time() {
        let (base, log) = page_server(|n| (200, json!({"items":[{"key":format!("PF-{n}"),"partes":{"comentarios":[{"autor":"Ana","criado_em":"2026-12-23T10:00:00Z"}]}}]})));
        let keys: Vec<String> = (1..=45).map(|n| format!("PF-{n}")).collect();
        assert_eq!(card_news(&base, "tok", &keys).unwrap().len(), 3);
        assert_eq!(log.lock().unwrap().len(), 3);
        assert!(card_news(&base, "tok", &[]).unwrap().is_empty());
        assert_eq!(log.lock().unwrap().len(), 3);
        let (base, _) = page_server(|_| (200, json!({})));
        assert!(card_news(&base, "tok", &keys).is_err());
    }

    pub(crate) fn page_server(reply: impl Fn(usize) -> (u16, Value) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr());
        let log = Arc::new(Mutex::new(vec![]));
        let calls = log.clone();
        std::thread::spawn(move || {
            while let Ok(Some(mut req)) = server.recv_timeout(Duration::from_secs(3)) {
                let mut body = String::new();
                req.as_reader().read_to_string(&mut body).unwrap();
                let n = {
                    let mut l = calls.lock().unwrap();
                    l.push(format!("{} {body}", req.url()));
                    l.len()
                };
                let (code, answer) = reply(n);
                let _ = req.respond(tiny_http::Response::from_string(answer.to_string()).with_status_code(code));
            }
        });
        (url, log)
    }

    #[test]
    fn my_cards_missing_items_never_means_empty() {
        for bad in [
            json!({}),
            json!({"items":null}),
            json!({"items":{}}),
            json!({"items":[{}]}),
            json!({"items":[{"key":""}]}),
        ] {
            let (base, _) = page_server(move |_| (200, bad.clone()));
            assert!(my_cards(&base, "tok").is_err());
        }
        let (base, _) = page_server(|_| (200, json!({"items":[]})));
        assert!(my_cards(&base, "tok").unwrap().is_empty());
    }

    #[test]
    fn short_page_repeated_cursor_and_page_two_failure() {
        for kind in ["repeat", "failed", "duplicate", "ok"] {
            let (base, _) = page_server(move |n| {
                if n == 1 {
                    (
                        200,
                        json!({"items":[{"key":"PI-1","status_categoria":"todo"}],"next_cursor":"abc"}),
                    )
                } else {
                    match kind {
                        "repeat" => (
                            200,
                            json!({"items":[{"key":"PI-2","status_categoria":"todo"}],"next_cursor":"abc"}),
                        ),
                        "duplicate" => (200, json!({"items":[{"key":"PI-1","version":3}]})),
                        "failed" => (504, json!({})),
                        _ => (200, json!({"items":[{"key":"PI-2","status_categoria":"todo"}]})),
                    }
                }
            });
            let result = my_cards(&base, "tok");
            if kind == "ok" {
                assert_eq!(result.unwrap().len(), 2)
            } else {
                assert!(result.is_err(), "{kind}")
            }
        }
    }

    #[test]
    fn notice_blocks_parent_move_and_duplicate_bug_task_before_writes() {
        let (base, log) = page_server(|n| match n {
            1 | 2 => (200, json!({
                "items":[{"key":"PF-2","status":"To Do","pai_key":"PF-1","titulo":"[Other] Test"}],
                "next_cursor":null, "avisos":["Esta página traz 1 de 2."]
            })),
            _ => (200, json!({"key":"PF-3","campos":[]})),
        });
        let children = children_for_transition(&base, "tok", "PF-1");
        let task = bug_task(&base, "tok", "PF-1", "meweb", "Test");
        let requests = log.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests.iter().all(|s| s.starts_with("/search ")));
        assert!(children.is_err() && task.is_err());
    }

    #[test]
    fn parent_transition_rejects_a_full_page_without_end_evidence() {
        let (base, _) = page_server(|_| {
            let items: Vec<_> = (0..100)
                .map(|n| {
                    json!({
                        "key": format!("PI-{n}"), "pai_key": "PI-200", "status": "To Do"
                    })
                })
                .collect();
            (200, json!({"items":items}))
        });
        assert!(children_for_transition(&base, "test", "PI-200").is_err());
    }

    #[test]
    fn incomplete_status_cannot_feed_track_card() {
        let key = "PI-1".to_string();
        assert!(card_batch(|_| Ok(json!({"items":[{"key":"PI-1"}]})), &[&key]).is_err());
        let (base, _) = page_server(|_| (200, json!({"items":[{"key":"PI-1"}]})));
        assert!(my_cards(&base, "test").is_err());
    }

    #[test]
    fn batches_and_two_level_tree_follow_cursors() {
        let (base, log) = page_server(|n| {
            (
                200,
                json!({"items":[{"key":if n==1 {"PF-1"} else {"PF-101"},"status":"To Do"}]}),
            )
        });
        let keys = (1..=101).map(|n| format!("PF-{n}")).collect::<Vec<_>>();
        assert_eq!(cards(&base, "tok", &keys).unwrap().len(), 2);
        assert_eq!(log.lock().unwrap().len(), 2);
        let (base, log) = page_server(|n| {
            (
                200,
                json!({"items":[{"key":format!("PI-{n}"),"pai_key":if n<=2 {"PI-0"} else {"PI-1"},"status":"To Do"}],"next_cursor":(n==1 || n==3).then_some("next")}),
            )
        });
        assert_eq!(tree(&base, "tok", "PI-0").unwrap().len(), 4);
        assert!(log.lock().unwrap()[1].contains(r#""cursor":"next""#));
        assert!(log.lock().unwrap()[2].contains("parent in (PI-1, PI-2)"));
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

    // Formato lido no ME.PRO: o deploy não traz o commit, e o projeto dele vem com o nome do servidor de build.
    fn dev_tab(items: Value) -> Value {
        json!({"key":"PF-5","tipo":"Tarefa","desenvolvimento":{"itens":items}})
    }
    fn merged_mr() -> Value {
        json!({"tipo":"mr","estado":"merged","projeto":"group/app","url":"https://gitlab.test/group/app/-/merge_requests/42","quando":"2026-12-14T13:07:29Z",
            "detalhe":{"iid":42,"so_citado_na_descricao":false,"origem":"feature/PF-5","destino":"develop","mergeado_em":"2026-12-14T13:07:29Z"}})
    }
    fn trunk(project: &str, at: &str) -> Value {
        json!({"tipo":"deploy","estado":"successful","projeto":project,"titulo":format!("{project} #9 → trunk"),"quando":at,"url":"https://teamcity.test/viewLog.html?buildId=9","detalhe":{"ambiente":"trunk"}})
    }

    #[test]
    fn a_trunk_deploy_after_the_merge_is_reported() {
        let expected = expected_mr();
        let check = |v: &Value| check_deployment(v, "PF-5", &expected);
        let good = dev_tab(json!([merged_mr(), trunk("TeamCity/app", "2026-12-14T14:00:00Z"), trunk("TeamCity/app", "2026-12-14T15:00:00Z")]));
        // O primeiro depois do merge é o que levou o código.
        assert_eq!(check(&good), Deployment::Reported { title: "TeamCity/app #9 → trunk".into(), at: "2026-12-14T14:00:00Z".into() });
        for (field, change) in [
            ("/1/quando", json!("2026-12-14T13:00:00Z")), ("/1/estado", json!("failed")), ("/1/detalhe/ambiente", json!("qa")),
            ("/0/detalhe/so_citado_na_descricao", json!(true)), ("/0/estado", json!("opened")), ("/0/projeto", json!("other/app")),
            ("/0/detalhe/iid", json!(43)), ("/0/url", json!("https://other/group/app/-/merge_requests/42")), ("/0/detalhe/origem", json!("outra")),
        ] {
            let mut v = dev_tab(json!([merged_mr(), trunk("TeamCity/app", "2026-12-14T14:00:00Z")]));
            *v["desenvolvimento"]["itens"].pointer_mut(field).unwrap() = change;
            assert_eq!(check(&v), Deployment::Waiting, "{field}");
        }
    }

    #[test]
    fn a_deploy_of_another_project_does_not_count() {
        let expected = expected_mr();
        let other = json!({"tipo":"mr","estado":"merged","projeto":"group/site","detalhe":{"iid":7,"so_citado_na_descricao":false,"mergeado_em":"2026-12-14T10:00:00Z"}});
        let site = trunk("Jenkins/deploy-geral", "2026-12-14T15:00:00Z");
        // Um projeto só no card: o deploy é dele, mesmo com outro nome no servidor.
        assert!(matches!(check_deployment(&dev_tab(json!([merged_mr(), site])), "PF-5", &expected), Deployment::Reported { .. }));
        assert_eq!(check_deployment(&dev_tab(json!([merged_mr(), other, site])), "PF-5", &expected), Deployment::Waiting);
        assert!(matches!(check_deployment(&dev_tab(json!([merged_mr(), other, trunk("TeamCity/App", "2026-12-14T15:00:00Z")])), "PF-5", &expected), Deployment::Reported { .. }));
        // Outro MR do mesmo projeto entrou depois: vale o deploy que vem depois dele.
        let mut later = merged_mr();
        later["detalhe"]["iid"] = json!(50);
        later["detalhe"]["mergeado_em"] = json!("2026-12-14T16:00:00Z");
        assert_eq!(check_deployment(&dev_tab(json!([merged_mr(), later, trunk("TeamCity/app", "2026-12-14T15:00:00Z")])), "PF-5", &expected), Deployment::Waiting);
    }

    #[test]
    fn an_incomplete_or_foreign_read_says_nothing_about_the_deploy() {
        let expected = expected_mr();
        let good = dev_tab(json!([merged_mr(), trunk("TeamCity/app", "2026-12-14T14:00:00Z")]));
        assert_eq!(check_deployment(&good, "PF-6", &expected), Deployment::Unknown);
        for (field, value) in [("mais", json!(true)), ("next_cursor", json!("2")), ("itens", Value::Null), ("itens", json!(["x"]))] {
            let mut v = good.clone();
            v["desenvolvimento"][field] = value;
            assert_eq!(check_deployment(&v, "PF-5", &expected), Deployment::Unknown);
        }
        let mut stale = expected.clone();
        stale.role = crate::gitlab::MrRole::Other;
        assert_eq!(check_deployment(&good, "PF-5", &stale), Deployment::Unknown);
        assert_eq!(serde_json::to_value([check_deployment(&good, "PF-5", &expected), Deployment::Waiting]).unwrap(),
            json!([{"state":"reported","title":"TeamCity/app #9 → trunk","at":"2026-12-14T14:00:00Z"}, {"state":"waiting"}]));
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
        let cards = card_batch(|_| Ok(page.clone()), &[&key, &"PF-2".to_string()]).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].key, key);
        assert_eq!(cards[0].status.as_deref(), Some("Return QA"));
        assert!(card_batch(|_| Ok(json!({"items":[{"key":"pf-1"}]})), &[&key]).unwrap().is_empty());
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
            assert!(card_batch(|_| Ok(page.clone()), &[&key]).is_err());
        }
        assert_eq!(card_batch(|_| Ok(json!({"items":[]})), &[&key]).unwrap(), vec![]);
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
        assert_eq!(mine.iter().map(|c| c.key.as_str()).collect::<Vec<_>>(), ["PI-3", "PI-4"]);

        assert!(transition(&base, "tok", "PI-3", "In Development").is_err());
        assert_eq!(transition(&base, "tok", "PI-2", "In Development").unwrap(), "In Development");
        let last = seen.lock().unwrap().last().unwrap().clone();
        assert!(last.contains(r#""new_status":"In Development""#));
        assert!(!last.contains("maestro-"), "a chave precisa ser UUID: {last}");
        assert_eq!(transitions(&base, "tok", "PF-2", Some("In Development")).unwrap(), ["In Development", "Code Review", "Return QA"]);
        assert!(transitions(&base, "tok", "../x", None).is_err());
        for key in ["PF-5", "PF-6", "PF-7"] {
            // Sem o MR esperado na aba, nenhum deploy conta.
            assert_eq!(deployed(&base, "tok", key, &expected_mr()).unwrap(), Deployment::Waiting);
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
