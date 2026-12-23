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

fn overlap_notice(text: &str, sum: u64, total: u64) -> bool {
    let Some((intro, numbers)) = text.split_once("a soma dos grupos (") else {
        return false;
    };
    let Some((first, rest)) = numbers.split_once(") passa do total de cards (") else {
        return false;
    };
    let Some((second, _)) = rest.split_once(')') else {
        return false;
    };
    intro.starts_with("um card com mais de um valor ")
        && intro.contains("conta em cada grupo")
        && first.parse::<u64>() == Ok(sum)
        && second.parse::<u64>() == Ok(total)
}

// Só a dimensão Time permite sobreposição. Nunca usar a soma como total de cards.
pub(crate) fn groups(page: &Value, fields: &[&str]) -> Result<Vec<Group>, String> {
    let team = fields == ["Time"];
    let multiple = fields.last() == Some(&"Time");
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
    if count < total || (!multiple && count != total) {
        return Err(pages::INVALID.into());
    }
    if !page["avisos"].is_null() {
        for notice in page["avisos"].as_array().ok_or(pages::INVALID)? {
            let message = notice.as_str().ok_or(pages::INVALID)?.trim().to_lowercase();
            if total == 0 && pages::empty_notice(&message) {
                continue;
            }
            if !multiple || count <= total || !overlap_notice(&message, count, total) {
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
    let mut options = groups(&page, fields)?;
    // Validar o conjunto antes de filtrar só os rótulos que não podem entrar na consulta.
    let usable = |g: &Group| {
        g.value
            .as_deref()
            .is_none_or(|name| safe_value(name) && !(fields.last() == Some(&"tipo") && name.contains(',')))
    };
    if fields.last() == Some(&"Sprint") {
        // Mesmo sem uma sprint selecionável, o projeto continua disponível para todas as sprints.
        let mut visible: HashSet<_> = options
            .iter()
            .filter(|g| usable(g))
            .map(|g| g.project.clone())
            .collect();
        options.retain_mut(|g| {
            if usable(g) {
                return true;
            }
            g.value = None;
            visible.insert(g.project.clone())
        });
    } else {
        options.retain(usable);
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
    fn recognizes_full_overlap_only_with_matching_team_totals() {
        let notice = "um card com mais de um valor (ex. dois times) conta em cada grupo: a soma dos grupos (12) passa do total de cards (10), que conta cada card uma vez.";
        let mut page = json!({"total":10,"avisos":[notice],"grupos":[
            {"valores":["A"],"total":8},{"valores":["B"],"total":4}]});
        assert_eq!(groups(&page, &["Time"]).unwrap().len(), 2);
        assert!(groups(&page, &["projeto"]).is_err());
        for wrong in [
            notice.replace("(12)", "(15)"),
            notice.replace("(10)", "(9)"),
            "Filtro ignorado".into(),
        ] {
            page["avisos"] = json!([wrong]);
            assert!(groups(&page, &["Time"]).is_err());
        }
    }

    #[test]
    fn empty_groups_must_match_an_explicit_zero() {
        let notice = "Os filtros existem, mas nenhum card visível para você atende a todos ao mesmo tempo. Tire um filtro de cada vez (ou use contar) para ver qual zera o resultado.";
        assert!(
            groups(&json!({"total":0,"avisos":[notice]}), &["Time"])
                .unwrap()
                .is_empty()
        );
        assert!(
            groups(&json!({"total":0,"grupos":[],"avisos":[notice]}), &["projeto", "tipo"])
                .unwrap()
                .is_empty()
        );
        for bad in [
            json!({"total":0,"avisos":["Filtro ignorado"]}),
            json!({"total":1,"grupos":[{"valores":["X"],"total":1}],"avisos":[notice]}),
        ] {
            assert!(groups(&bad, &["Time"]).is_err());
        }
    }

    #[test]
    fn unsupported_labels_do_not_hide_valid_choices_or_bypass_validation() {
        for (query, bad, good) in [
            (json!({"kind":"teams"}), json!(["A\" OR x"]), json!(["Time B"])),
            (
                json!({"kind":"sprints","team":"Time A"}),
                json!(["BETA", "antiga: 01"]),
                json!(["BETA", "Sprint 1"]),
            ),
            (
                json!({"kind":"myTypes"}),
                json!(["BETA", "A, B"]),
                json!(["BETA", "Bug"]),
            ),
        ] {
            let response = json!({"total":2,"grupos":[{"valores":bad,"total":1},{"valores":good,"total":1}]});
            let (result, _, _) = run(query, response);
            let options = result.unwrap();
            assert_eq!(options.len(), 1);
            assert_eq!(
                options[0].value.as_deref(),
                good.as_array().unwrap().last().unwrap().as_str()
            );
        }
    }

    #[test]
    fn unsupported_sprint_does_not_remove_the_project_from_the_picker() {
        let page = json!({"total":3,"grupos":[
            {"valores":["DEMO","Sprint 1"],"total":1},
            {"valores":["BETA","legado: 1"],"total":1},
            {"valores":["BETA","legado: 2"],"total":1}
        ]});
        let (rows, _, _) = run(json!({"kind":"sprints","team":"Time A"}), page);
        let rows = rows.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].value.as_deref(), Some("Sprint 1"));
        assert_eq!(rows[1].project.as_deref(), Some("BETA"));
        assert_eq!(rows[1].value, None);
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
