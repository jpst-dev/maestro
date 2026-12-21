//! Sugestões sob demanda. O cliente só escolhe as consultas e os valores permitidos.
use crate::{
    mepro, mepro_pages as pages,
    mepro_reports::{MY_OPEN, ReportError, report_error, safe_value, valid_project},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Query {
    MyTeams {},
    Teams {},
    Sprints { team: String },
    Types { team: String },
    MyProjects {},
    MyTypes {},
}

#[derive(Debug, Serialize)]
pub struct Group {
    pub project: Option<String>,
    pub value: Option<String>,
    pub total: u64,
}

pub(crate) fn label(value: &Value) -> Result<Option<&str>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let name = value.as_str().ok_or(pages::INVALID)?;
    Ok((!name.trim().is_empty() && name.trim() != "(vazio)").then_some(name))
}

// O contrato de /count não prevê paginação. A falta de grupos não dispensa esta conferência.
pub(crate) fn count_total(page: &Value) -> Result<u64, String> {
    if !page["preset"].is_null()
        || !page["entendido"].is_null()
        || !page["next_cursor"].is_null()
        || page["mais"] == true
        || page["has_more"] == true
    {
        return Err(pages::INVALID.into());
    }
    page["total"].as_u64().ok_or_else(|| pages::INVALID.into())
}

// Só a dimensão Time permite sobreposição. Nunca usar a soma como total de cards.
pub(crate) fn groups(page: &Value, fields: &[&str]) -> Result<Vec<Group>, String> {
    let team = fields == ["Time"];
    let total = count_total(page)?;
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut count = 0_u64;
    let rows = match &page["grupos"] {
        Value::Null if total == 0 => &[][..],
        Value::Array(rows) => rows.as_slice(),
        _ => return Err(pages::INVALID.into()),
    };
    for group in rows {
        let n = group["total"].as_u64().ok_or(pages::INVALID)?;
        count = count.checked_add(n).ok_or(pages::INVALID)?;
        let values = group["valores"].as_array().ok_or(pages::INVALID)?;
        if values.len() != fields.len() || n > total {
            return Err(pages::INVALID.into());
        }
        let project = if team {
            None
        } else {
            let code = values[0].as_str().ok_or(pages::INVALID)?.to_ascii_uppercase();
            if !valid_project(&code) {
                return Err(pages::INVALID.into());
            }
            Some(code)
        };
        let value = if fields == ["projeto"] {
            None
        } else {
            label(values.last().ok_or(pages::INVALID)?)?.map(str::to_owned)
        };
        if !seen.insert((project.clone(), value.clone())) {
            return Err(pages::INVALID.into());
        }
        if n > 0 && (!team || value.is_some()) {
            result.push(Group {
                project,
                value,
                total: n,
            });
        }
    }
    if count < total || (!team && count != total) {
        return Err(pages::INVALID.into());
    }
    if !page["avisos"].is_null() {
        let overlap = format!(
            "um card com mais de um valor conta em cada grupo: a soma dos grupos ({count}) passa do total de cards ({total})"
        );
        for notice in page["avisos"].as_array().ok_or(pages::INVALID)? {
            let message = notice.as_str().ok_or(pages::INVALID)?.trim().trim_end_matches('.');
            if !team || count <= total || message.to_lowercase() != overlap {
                return Err(pages::INVALID.into());
            }
        }
    }
    Ok(result)
}

fn read(base: &str, token: &str, query: Value) -> Result<Vec<Group>, String> {
    let request: Query = serde_json::from_value(query).map_err(|_| "invalid")?;
    let (fields, filter): (&[&str], String) = match request {
        Query::MyTeams {} => (&["Time"], MY_OPEN.into()),
        Query::Teams {} => (&["Time"], "statusCategory != done".into()),
        Query::MyProjects {} => (&["projeto"], MY_OPEN.into()),
        Query::MyTypes {} => (&["projeto", "tipo"], MY_OPEN.into()),
        Query::Sprints { team } if safe_value(&team) => (
            &["projeto", "Sprint"],
            format!(r#"team = "{team}" AND statusCategory != done"#),
        ),
        Query::Types { team } if safe_value(&team) => (
            &["projeto", "tipo"],
            format!(r#"team = "{team}" AND statusCategory != done"#),
        ),
        _ => return Err("invalid".into()),
    };
    let body = json!({"filtro":filter, "agrupar_por":fields});
    let page = mepro::call(base, token, reqwest::Method::POST, "/count", Some(body))?;
    let options = groups(&page, fields)?;
    for name in options.iter().filter_map(|g| g.value.as_deref()) {
        if !safe_value(name) || (fields.last() == Some(&"tipo") && name.contains(',')) {
            return Err(pages::INVALID.into());
        }
    }
    Ok(options)
}

#[tauri::command]
pub async fn mepro_report_options(app: tauri::AppHandle, query: Value) -> Result<Vec<Group>, ReportError> {
    if app.config().identifier != "com.maestro.me" {
        return Err(report_error("Conecte o ME.PRO nas Configurações".into()));
    }
    mepro::run(false, move || read(mepro::API, &mepro::stored()?, query))
        .await
        .map_err(report_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tiny_http::{Response, Server};

    fn run(query: Value, result: Value) -> (Result<Vec<Group>, String>, String, Value) {
        let server = std::sync::Arc::new(Server::http("127.0.0.1:0").unwrap());
        let base = format!("http://{}", server.server_addr());
        let listener = server.clone();
        let seen = std::thread::spawn(move || {
            let Ok(mut req) = listener.recv() else {
                return (String::new(), Value::Null);
            };
            let mut text = String::new();
            req.as_reader().read_to_string(&mut text).unwrap();
            let line = format!("{} {}", req.method(), req.url());
            req.respond(Response::from_string(result.to_string())).unwrap();
            (line, serde_json::from_str(&text).unwrap_or(Value::Null))
        });
        let rows = read(&base, "fake", query);
        server.unblock();
        let (path, body) = seen.join().unwrap();
        (rows, path, body)
    }
    fn one(name: &str) -> Value {
        json!({"total":1,"grupos":[{"valores":[name],"total":1}]})
    }

    #[test]
    fn my_teams_allow_verified_overlap_without_exposing_the_empty_marker() {
        for (kind, filter) in [
            ("myTeams", "assignee = currentUser() AND statusCategory != done"),
            ("teams", "statusCategory != done"),
        ] {
            let (result, path, body) = run(
                json!({"kind":kind}),
                json!({"total":10,"grupos":[
                    {"valores":["Time Operação, Alfa [legado]"],"total":9},
                    {"valores":["Time B"],"total":2},{"valores":["(vazio)"],"total":1}],
                    "avisos":["um card com mais de um valor conta em cada grupo: a soma dos grupos (12) passa do total de cards (10)"]}),
            );
            assert_eq!(path, "POST /count");
            assert_eq!(body, json!({"filtro":filter,"agrupar_por":["Time"]}));
            assert_eq!(
                json!(result.unwrap()),
                json!([
                    {"project":null,"value":"Time Operação, Alfa [legado]","total":9},
                    {"project":null,"value":"Time B","total":2}
                ])
            );
        }
    }

    #[test]
    fn counts_return_project_and_exact_labels_in_one_call_including_empty_projects() {
        for (kind, field) in [("sprints", "Sprint"), ("types", "tipo")] {
            let (rows, path, body) = run(
                json!({"kind":kind, "team":"Time A, B [legado]"}),
                json!({"total":5,"grupos":[
                    {"valores":["pi","[AB] História  3"],"total":3},
                    {"valores":["PF","(vazio)"],"total":2}]}),
            );
            assert_eq!(path, "POST /count");
            assert_eq!(
                body,
                json!({"filtro":r#"team = "Time A, B [legado]" AND statusCategory != done"#,"agrupar_por":["projeto",field]})
            );
            assert_eq!(
                json!(rows.unwrap()),
                json!([
                    {"project":"PI","value":"[AB] História  3","total":3},
                    {"project":"PF","value":null,"total":2}
                ])
            );
        }
    }

    #[test]
    fn personal_options_are_limited_to_my_open_cards() {
        for (kind, dimensions, labels) in [
            ("myProjects", json!(["projeto"]), json!(["PF"])),
            ("myTypes", json!(["projeto", "tipo"]), json!(["PF", "História"])),
        ] {
            let (rows, path, body) = run(
                json!({"kind":kind}),
                json!({"total":1,"grupos":[{"valores":labels,"total":1}]}),
            );
            assert_eq!(path, "POST /count");
            assert_eq!(
                body,
                json!({"filtro":"assignee = currentUser() AND statusCategory != done","agrupar_por":dimensions})
            );
            assert_eq!(json!(rows.unwrap())[0]["project"], "PF");
        }
    }

    #[test]
    fn the_empty_marker_is_not_a_team() {
        assert!(run(json!({"kind":"teams"}), one("(vazio)")).0.unwrap().is_empty());
    }

    #[test]
    fn reject_raw_filters_and_unverified_groups() {
        for req in [
            json!({"kind":"sprints","team":"x\" OR true"}),
            json!({"kind":"teams","filtro":"all"}),
            json!({"kind":"sprints","team":"A","project":"B OR C"}),
            json!({"kind":"sprints","team":"(vazio)"}),
            json!({"kind":"myProjects","team":"A"}),
        ] {
            assert_eq!(read("invalid", "fake", req).unwrap_err(), "invalid");
        }
        let req = json!({"kind":"sprints","team":"A"});
        for bad in [
            json!({"total":4}),
            json!({"total":4,"grupos":[]}),
            one("ALFA"),
            json!({"total":1,"grupos":[{"valores":["(vazio)","S"],"total":1}]}),
            json!({"total":1,"grupos":[{"valores":[null,"S"],"total":1}]}),
            json!({"total":1,"grupos":[{"valores":["PF","S"],"total":1}],"avisos":["Filtro ignorado"]}),
            json!({"total":3,"grupos":[{"valores":["PF","S"],"total":1}]}),
            json!({"total":1,"grupos":[{"valores":["PF","S"],"total":1}],"next_cursor":"more"}),
            json!({"total":2,"grupos":[{"valores":["PF","S"],"total":1},{"valores":["pf","S"],"total":1}]}),
        ] {
            assert!(run(req.clone(), bad).0.is_err());
        }
        for bad in [
            json!({"total":1,"grupos":[{"valores":["Time B"],"total":1}],"avisos":["Filtro ignorado"]}),
            json!({"total":2,"grupos":[{"valores":["Time B"],"total":1}]}),
            json!({"total":1,"grupos":[{"valores":["A"],"total":1},{"valores":["B"],"total":1}],
            "avisos":["um card com mais de um valor conta em cada grupo: a soma dos grupos (3) passa do total de cards (1)"]}),
        ] {
            assert!(run(json!({"kind":"teams"}), bad).0.is_err());
        }
        assert!(run(req, json!({"total":0})).0.unwrap().is_empty());
    }
}
