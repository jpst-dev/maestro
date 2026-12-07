//! API do ME.PRO (https://mepro-api.mercadoe.rocks/docs): status e responsável
//! dos cards no quadro, "meus cards" na Nova tarefa e a troca de status ao
//! abrir a aba e ao mergear o MR. O token pessoal (`mepro_pat_…`) fica no cofre
//! do sistema, nunca em arquivo.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://mepro-api.mercadoe.rocks/v1";
const KEYRING_SERVICE: &str = "claude-workspace-mepro";
const FIELDS: [&str; 7] = ["key", "titulo", "tipo", "status", "status_categoria", "responsavel_nome", "pai_key"];

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Card {
    pub key: String,
    pub titulo: Option<String>,
    pub tipo: Option<String>,
    pub status: Option<String>,
    /// todo, in_progress ou done.
    pub status_categoria: Option<String>,
    pub responsavel_nome: Option<String>,
    pub pai_key: Option<String>,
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

/// Move o card; devolve o status novo.
pub fn transition(base: &str, token: &str, key: &str, status: &str) -> Result<String, String> {
    let body = json!({ "new_status": status, "idempotency_key": uuid_v4() });
    let v = call(base, token, reqwest::Method::POST, &format!("/issues/{key}/transition"), Some(body))?;
    Ok(v.get("status").and_then(Value::as_str).unwrap_or(status).to_string())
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
pub async fn mepro_transition(key: String, status: String) -> Result<String, String> {
    blocking(move || transition(API, &stored()?, &key, &status)).await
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
                } else if url == "/search" {
                    (200, format!(r#"{{"items":[{}]}}"#, card("PI-2", "todo")))
                } else if url.starts_with("/issues?responsavel=eu") {
                    (200, format!(r#"{{"items":[{},{}]}}"#, card("PI-3", "in_progress"), card("PI-4", "done")))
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
        assert_eq!(transition(&base, "tok", "PI-9", "X").unwrap_err(), "ME.PRO: Status inválido para este card");
    }
}
