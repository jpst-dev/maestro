//! Edição do card do ME.PRO: título, descrição, responsável, sprint e anexos.
//! Cada escrita vai uma vez só; quem chama lê o card de novo depois dela.
use crate::mepro::{call, run, stored, uuid_v4, valid_key, write, Refused, API};
use base64::Engine;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

/// Alguém mudou o card depois que ele foi lido aqui. A tela lê de novo e guarda o rascunho.
const CONFLICT: &str = "conflict";
/// Limite do ME.PRO para o arquivo que vai no próprio pedido.
const MAX_FILE: u64 = 10_000_000;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    Title,
    Description,
    Assignee,
    Sprint,
}

/// Por que a mudança não foi gravada, com a frase do ME.PRO quando ela veio.
fn why(e: Refused) -> String {
    match (e.status, e.code.as_str(), e.title.as_str()) {
        (409, "conflict", _) => CONFLICT.into(),
        (403, _, "") => "O ME.PRO não deixa você mudar isso neste card".into(),
        (403, _, title) => format!("O ME.PRO não deixou: {title}"),
        _ => e.message,
    }
}

/// O que deu certo pela metade: avisos do ME.PRO e o que não chegou ao Jira.
fn notice(v: &Value) -> Option<String> {
    let mut said: Vec<String> = v["avisos"].as_array().into_iter().flatten().chain([&v["aviso"]]).filter_map(Value::as_str).map(String::from).collect();
    if let Some(e) = v["jira"]["erro"].as_str().filter(|e| !e.trim().is_empty()) {
        said.push(format!("O Jira não recebeu a mudança: {e}"));
    }
    Some(said.join(" ")).filter(|s| !s.trim().is_empty())
}

fn edit(base: &str, token: &str, key: &str, version: i64, field: Field, value: &str) -> Result<Option<String>, String> {
    // Só a descrição guarda as quebras de linha, e só ela pode ficar vazia.
    let line = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let (name, value) = match field {
        Field::Title => ("summary", line),
        Field::Description => ("description", value.to_string()),
        Field::Assignee => ("assignee", line),
        Field::Sprint => ("sprint", line),
    };
    if value.is_empty() && field != Field::Description {
        return Err("Falta o valor para salvar".into());
    }
    let value = if field == Field::Assignee { email_of(base, token, &value)?.unwrap_or(value) } else { value };
    let body = json!({ "fields": { name: value }, "expected_version": version, "idempotency_key": uuid_v4() });
    write(base, token, Method::PATCH, &format!("/issues/{}", valid_key(key)?), Some(body)).map(|v| notice(&v)).map_err(why)
}

/// A API pede o e-mail do responsável, e a busca de pessoas não o devolve: ele
/// vem de um card da pessoa. Sem achar, `None`, e o ME.PRO decide pelo nome.
fn email_of(base: &str, token: &str, name: &str) -> Result<Option<String>, String> {
    let body = json!({ "filtro": format!(r#"assignee = "{}""#, name.replace(['"', '\\'], "")), "fields": ["responsavel_nome", "responsavel_email"], "limit": 20 });
    let Ok(page) = call(base, token, Method::POST, "/search", Some(body)) else { return Ok(None) };
    let mut found: Vec<&str> = vec![];
    for card in page["items"].as_array().into_iter().flatten().filter(|c| c["responsavel_nome"].as_str().is_some_and(|n| n.trim() == name)) {
        let Some(mail) = card["responsavel_email"].as_str().map(str::trim).filter(|m| m.contains('@')) else { continue };
        if !found.iter().any(|m| m.eq_ignore_ascii_case(mail)) {
            found.push(mail);
        }
    }
    match found[..] {
        [] => Ok(None),
        [mail] => Ok(Some(mail.into())),
        _ => Err(format!("Há mais de uma pessoa chamada {name}. Troque o responsável pelo ME.PRO.")),
    }
}

/// Nomes de quem usa o ME.PRO, até 8 por busca. Ele não devolve o e-mail.
fn people(base: &str, token: &str, term: &str) -> Result<Vec<String>, String> {
    let url = reqwest::Url::parse_with_params("https://x/people", [("termo", term.trim())]).map_err(|e| e.to_string())?;
    let v = call(base, token, Method::GET, &format!("/people?{}", url.query().unwrap_or_default()), None)?;
    let found = v["pessoas"].as_array().ok_or("O ME.PRO não devolveu as pessoas.")?;
    Ok(once(found.iter().filter_map(|p| p["nome"].as_str())))
}

/// As sprints dos cards do mesmo projeto mexidos no último mês: o ME.PRO não
/// tem uma lista delas. As com mais cards primeiro. Card sem projeto (`macro`)
/// é do projeto Tarefas, e a chave dele pode ser TASK ou PI.
fn sprints(base: &str, token: &str, project: Option<&str>) -> Result<Vec<String>, String> {
    let project = valid_key(project.unwrap_or("tarefas"))?;
    let filter = format!(r#"project = {project} AND "Sprint" is not EMPTY AND updated >= -30d"#);
    let v = call(base, token, Method::POST, "/count", Some(json!({ "filtro": filter, "agrupar_por": ["Sprint"] })))?;
    let groups = v["grupos"].as_array().ok_or("O ME.PRO não devolveu as sprints.")?;
    // Card que passou por duas sprints vem com as duas no mesmo valor.
    Ok(once(groups.iter().filter_map(|g| g["valores"][0].as_str()).flat_map(|s| s.split(','))))
}

fn once<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for name in names.map(str::trim).filter(|n| !n.is_empty() && *n != "(vazio)") {
        if !out.iter().any(|o| o == name) {
            out.push(name.into());
        }
    }
    out
}

fn attach(base: &str, token: &str, key: &str, path: &Path) -> Result<Option<String>, String> {
    let route = format!("/issues/{}/attachments", valid_key(key)?);
    let unread = |e: std::io::Error| format!("Não consegui ler o arquivo: {e}");
    let info = std::fs::metadata(path).map_err(unread)?;
    if !info.is_file() {
        return Err("Escolha um arquivo.".into());
    }
    if info.len() == 0 {
        return Err("O arquivo está vazio.".into());
    }
    if info.len() > MAX_FILE {
        return Err("O arquivo passa de 10 MB. Anexe pelo ME.PRO.".into());
    }
    // O ME.PRO usa estes sinais para citar o anexo na descrição.
    let name: String = path.file_name().unwrap_or_default().to_string_lossy().chars().map(|c| if "!|[]".contains(c) || c.is_control() { '-' } else { c }).collect();
    let content = base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).map_err(unread)?);
    let body = json!({ "filename": name, "conteudo_base64": content, "idempotency_key": uuid_v4() });
    write(base, token, Method::POST, &route, Some(body)).map(|v| notice(&v)).map_err(|e| {
        // Sem resposta, o arquivo pode ter chegado.
        if matches!(e.status, 0 | 500..) && e.code != "conta" { format!("{}. Confira no card se o arquivo chegou antes de anexar de novo.", e.message) } else { why(e) }
    })
}

/// Devolve o aviso do ME.PRO, quando houver.
#[tauri::command]
pub async fn mepro_edit_card(key: String, version: i64, field: Field, value: String) -> Result<Option<String>, String> {
    run(false, move || edit(API, &stored()?, &key, version, field, &value)).await
}

#[tauri::command]
pub async fn mepro_people(term: String) -> Result<Vec<String>, String> {
    run(false, move || people(API, &stored()?, &term)).await
}

#[tauri::command]
pub async fn mepro_card_sprints(project: Option<String>) -> Result<Vec<String>, String> {
    run(false, move || sprints(API, &stored()?, project.as_deref())).await
}

#[tauri::command]
pub async fn mepro_attach(key: String, path: String) -> Result<Option<String>, String> {
    run(false, move || attach(API, &stored()?, &key, Path::new(&path))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mepro_card::tests::answering;

    #[test]
    fn saves_one_field_against_the_version_read() {
        let (base, log) = answering(|_| (200, json!({"key":"PF-2","version":8,"fields":["summary"],"avisos":[]})));
        assert_eq!(edit(&base, "tok", "PF-2", 7, Field::Title, "  Novo  título\n"), Ok(None));
        edit(&base, "tok", "PF-2", 8, Field::Description, "h2. Oi\n\n[~pessoa:7]\n").unwrap();
        edit(&base, "tok", "PF-2", 10, Field::Sprint, "[Compras] Sprint 2").unwrap();
        let sent: Vec<Value> = log.lock().unwrap().iter().map(|l| serde_json::from_str(l.strip_prefix("PATCH /issues/PF-2 ").unwrap()).unwrap()).collect();
        assert_eq!(sent.iter().map(|b| b["fields"].clone()).collect::<Vec<_>>(), [
            json!({"summary":"Novo título"}), json!({"description":"h2. Oi\n\n[~pessoa:7]\n"}), json!({"sprint":"[Compras] Sprint 2"}),
        ]);
        assert_eq!(sent.iter().map(|b| b["expected_version"].as_i64().unwrap()).collect::<Vec<_>>(), [7, 8, 10]);
        assert!(sent.iter().all(|b| b["idempotency_key"].as_str().is_some_and(|k| k.len() == 36) && b.as_object().unwrap().len() == 3));
    }

    // A API pede o e-mail, e a busca de pessoas só dá o nome: ele vem de um card da pessoa.
    #[test]
    fn the_assignee_goes_by_email() {
        let change = |found: (u16, Value)| {
            let (base, log) = answering(move |l| if l == "/search" { found.clone() } else { (200, json!({"key":"PF-2","version":8})) });
            let done = edit(&base, "tok", "PF-2", 7, Field::Assignee, " Ana  Souza ");
            let log = log.lock().unwrap().clone();
            assert!(log[0].starts_with("POST /search ") && log[0].contains(r#"assignee = \"Ana Souza\""#), "{log:?}");
            let sent = log.iter().find_map(|l| l.strip_prefix("PATCH /issues/PF-2 ")).map(|b| serde_json::from_str::<Value>(b).unwrap()["fields"].clone());
            (done, sent)
        };
        let of = |name: &str, mail: &str| json!({"key":"PF-9","responsavel_nome":name,"responsavel_email":mail});
        let found = |rows: Value| change((200, json!({"items":rows})));
        assert_eq!(found(json!([of("Ana Souza", "ana@x.test"), of("Ana Souza", "ANA@x.test"), of("Ana Souza Lima", "lima@x.test")])), (Ok(None), Some(json!({"assignee":"ana@x.test"}))));
        // Sem card dela ou sem a busca, vai o nome, e o ME.PRO decide.
        assert_eq!(found(json!([])).1, Some(json!({"assignee":"Ana Souza"})));
        assert_eq!(change((422, json!({"title":"filtro inválido"}))).1, Some(json!({"assignee":"Ana Souza"})));
        // Duas pessoas com o mesmo nome: não escolhe por conta própria.
        let (done, sent) = found(json!([of("Ana Souza", "ana@x.test"), of("Ana Souza", "ana2@x.test")]));
        assert!(done.unwrap_err().contains("mais de uma pessoa") && sent.is_none());
    }

    #[test]
    fn an_empty_value_is_not_sent() {
        let (base, log) = answering(|_| (200, json!({"key":"PF-2","version":8})));
        for field in [Field::Title, Field::Assignee, Field::Sprint] {
            assert!(edit(&base, "tok", "PF-2", 7, field, "  ").is_err());
        }
        assert!(edit(&base, "tok", "PF-2/x", 7, Field::Title, "t").is_err());
        assert!(log.lock().unwrap().is_empty());
        assert!(edit(&base, "tok", "PF-2", 7, Field::Description, "").is_ok());
    }

    #[test]
    fn says_why_the_change_was_not_saved() {
        let refused = |status: u16, body: Value| {
            let (base, log) = answering(move |_| (status, body.clone()));
            let e = edit(&base, "tok", "PF-2", 7, Field::Title, "t").unwrap_err();
            assert_eq!(log.lock().unwrap().len(), 1);
            e
        };
        assert_eq!(refused(409, json!({"title":"versão antiga","code":"conflict"})), CONFLICT);
        assert_eq!(refused(409, json!({"title":"pedido repetido","code":"outro"})), "ME.PRO: pedido repetido");
        assert_eq!(refused(403, json!({"title":"a sua persona não edita este campo","code":"forbidden"})), "O ME.PRO não deixou: a sua persona não edita este campo");
        assert_eq!(refused(403, json!({})), "O ME.PRO não deixa você mudar isso neste card");
        assert_eq!(refused(422, json!({"title":"sprint não encontrada"})), "ME.PRO: sprint não encontrada");
    }

    #[test]
    fn passes_on_what_the_mepro_warned() {
        let warned = |body: Value| {
            let (base, _) = answering(move |_| (200, body.clone()));
            edit(&base, "tok", "PF-2", 7, Field::Title, "t").unwrap()
        };
        assert_eq!(warned(json!({"avisos":["Um aviso."],"jira":{"enviado":true}})), Some("Um aviso.".into()));
        assert_eq!(warned(json!({"avisos":null,"jira":{"enviado":false,"erro":"sem permissão"}})), Some("O Jira não recebeu a mudança: sem permissão".into()));
    }

    #[test]
    fn finds_people_by_name() {
        let (base, log) = answering(|_| (200, json!({"termo":"a","pessoas":[{"id":"1","nome":"Ana"},{"nome":" Caio "},{"id":"3"},{"nome":"Ana"}]})));
        assert_eq!(people(&base, "tok", " a&b ç "), Ok(vec!["Ana".into(), "Caio".into()]));
        assert_eq!(log.lock().unwrap()[0].trim(), "GET /people?termo=a%26b+%C3%A7");
        let (base, _) = answering(|_| (200, json!({})));
        assert!(people(&base, "tok", "a").is_err());
    }

    #[test]
    fn lists_the_sprints_of_the_project_in_use() {
        let (base, log) = answering(|_| (200, json!({"total":9,"grupos":[
            {"valores":["[Compras] Sprint 2"],"total":5},{"valores":["[Compras] Sprint 1, [Compras] Sprint 2"],"total":2},{"valores":[null],"total":1},{"valores":["(vazio)"],"total":1}
        ]})));
        assert_eq!(sprints(&base, "tok", Some("PF")), Ok(vec!["[Compras] Sprint 2".into(), "[Compras] Sprint 1".into()]));
        let log = log.lock().unwrap();
        assert!(log[0].starts_with("POST /count ") && log[0].contains("project = PF AND") && log[0].contains(r#""agrupar_por":["Sprint"]"#));
        // Card sem projeto é do projeto Tarefas, seja a chave TASK ou PI.
        let (base, log) = answering(|_| (200, json!({"total":0,"grupos":[]})));
        sprints(&base, "tok", None).unwrap();
        assert!(log.lock().unwrap()[0].contains("project = tarefas AND"));
        let (base, _) = answering(|_| (200, json!({"total":9})));
        assert!(sprints(&base, "tok", Some("PF")).is_err());
        assert!(sprints(&base, "tok", Some("x or 1=1")).is_err());
    }

    #[test]
    fn attaches_a_file_in_one_request() {
        let dir = std::env::temp_dir().join(format!("maestro-{}", uuid_v4()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("tela [1]!.png");
        std::fs::write(&file, b"oi").unwrap();
        let (base, log) = answering(|_| (201, json!({"key":"PF-2","attachment_id":"a","repetida":false})));
        assert_eq!(attach(&base, "tok", "PF-2", &file), Ok(None));
        let sent = log.lock().unwrap()[0].clone();
        let body: Value = serde_json::from_str(sent.strip_prefix("POST /issues/PF-2/attachments ").unwrap()).unwrap();
        assert_eq!((body["filename"].as_str(), body["conteudo_base64"].as_str()), (Some("tela -1--.png"), Some("b2k=")));
        assert!(body["idempotency_key"].is_string());

        // Vazio, grande demais ou pasta: nem sai daqui.
        let empty = dir.join("vazio.txt");
        std::fs::write(&empty, b"").unwrap();
        let big = dir.join("video.mp4");
        std::fs::File::create(&big).unwrap().set_len(MAX_FILE + 1).unwrap();
        assert!(attach(&base, "tok", "PF-2", &empty).unwrap_err().contains("vazio"));
        assert!(attach(&base, "tok", "PF-2", &big).unwrap_err().contains("10 MB"));
        assert!(attach(&base, "tok", "PF-2", &dir).is_err());
        assert_eq!(log.lock().unwrap().len(), 1);

        let (base, _) = answering(|_| (504, json!({})));
        assert!(attach(&base, "tok", "PF-2", &file).unwrap_err().contains("Confira"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
