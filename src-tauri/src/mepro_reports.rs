//! Relatórios privados sob demanda. Os filtros e as projeções são montados aqui.
use crate::{mepro, mepro_options as options, mepro_pages as pages};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) const MY_OPEN: &str = "assignee = currentUser() AND statusCategory != done";
const INVALID: &str = "invalid";
const FIELDS: &[&str] = &[
    "key",
    "macro",
    "tipo",
    "titulo",
    "status",
    "status_categoria",
    "updated_at",
    "pai_key",
    "Sprint",
];

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    Sprint {
        selection: Selection,
        types: Types,
        group_by: Grouping,
        stale_days: u16,
    },
    Attention {
        selection: Selection,
        types: Types,
        group_by: Grouping,
        stale_days: u16,
    },
    MyHygiene {
        project_codes: Vec<String>,
        types: Types,
    },
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Selection {
    Team {
        team: String,
        project_codes: Vec<String>,
        sprint: Sprint,
    },
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Sprint {
    Selected { by_project: HashMap<String, String> },
    All,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Grouping {
    Stage,
    Assignee,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Include,
    Exclude,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Types {
    mode: Mode,
    values: Vec<String>,
}

pub(crate) fn safe_value(s: &str) -> bool {
    !s.trim().is_empty()
        && s.trim() != "(vazio)"
        && s.chars().count() <= 120
        && s.chars().all(|c| c.is_alphanumeric() || " -._/()&+,[]".contains(c))
}
pub(crate) fn valid_project(p: &str) -> bool {
    p.len() <= 32
        && p.starts_with(|c: char| c.is_ascii_alphabetic())
        && p.chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}
fn validate(projects: &[String], types: &Types) -> Result<(), String> {
    if projects.is_empty()
        || projects.len() > 20
        || projects.iter().collect::<HashSet<_>>().len() != projects.len()
        || projects.iter().any(|p| !valid_project(p))
        || (types.mode == Mode::Include && types.values.is_empty())
        || types.values.len() > 30
        || types.values.iter().any(|s| !safe_value(s))
    {
        return Err(INVALID.into());
    }
    Ok(())
}
struct Progress<'a> {
    cancel: &'a AtomicBool,
    estimate: &'a dyn Fn(u64),
}
impl Progress<'_> {
    fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    }
}

// Com "filtro", o ME.PRO não devolve a interpretação de uma consulta MEQ.
// Uma interpretação inesperada ou um preset indicam outra modalidade de consulta.
fn search(base: &str, token: &str, body: &Value, cursor: Option<&str>) -> Result<Value, String> {
    let page = pages::post(base, token, body, cursor)?;
    if !page["entendido"].is_null() || page["total"].as_u64().is_none() {
        return Err(pages::INVALID.into());
    }
    Ok(page)
}

fn verify_distribution(groups: Vec<options::Group>, rows: &[Value], by_sprint: bool) -> Result<(), String> {
    let mut expected = HashMap::new();
    for group in groups {
        expected.insert((group.project.ok_or(pages::INVALID)?, group.value), group.total);
    }
    for row in rows {
        let project = row["macro"].as_str().ok_or(pages::INVALID)?.to_ascii_uppercase();
        let sprint = if by_sprint {
            options::label(&row["campos"]["Sprint"])?.map(str::to_owned)
        } else {
            None
        };
        let remaining = expected.get_mut(&(project, sprint)).ok_or(pages::INVALID)?;
        *remaining = remaining.checked_sub(1).ok_or(pages::INVALID)?;
    }
    if expected.values().any(|&n| n != 0) {
        return Err(pages::INVALID.into());
    }
    Ok(())
}

fn team_rows(
    base: &str,
    token: &str,
    projects: &[String],
    team: &str,
    types: &Types,
    fields: &[&str],
    progress: &Progress<'_>,
) -> Result<(Vec<Value>, bool), String> {
    let mut filter = format!(
        "project in ({}) AND team = \"{}\" AND statusCategory != done",
        projects.join(", "),
        team
    );
    if !types.values.is_empty() {
        let op = if types.mode == Mode::Include { "in" } else { "not in" };
        let values = types
            .values
            .iter()
            .map(|v| format!("\"{v}\""))
            .collect::<Vec<_>>()
            .join(", ");
        filter.push_str(&format!(" AND issuetype {op} ({values})"));
    }
    progress.check()?;
    let dimensions: &[&str] = if fields.contains(&"Sprint") {
        &["projeto", "Sprint"]
    } else {
        &["projeto"]
    };
    let count = mepro::call(
        base,
        token,
        reqwest::Method::POST,
        "/count",
        Some(json!({"filtro":filter,"agrupar_por":dimensions})),
    )?;
    let total = options::count_total(&count)?;
    let groups = if count["grupos"].is_null() {
        pages::page_total(&count)?;
        None
    } else {
        Some(options::groups(&count, dimensions)?)
    };
    let pages = total.div_ceil(100);
    if pages > 10 {
        (progress.estimate)(pages + 1); // inclui a leitura de /count
    }
    let body = json!({"filtro":filter,"fields":fields,"contar":true,"limit":100});
    let rows = pages::collect(
        |cursor| {
            progress.check()?;
            search(base, token, &body, cursor)
        },
        Some(total),
        true,
    )?;
    let local_project_counts = groups.is_none();
    if let Some(groups) = groups {
        verify_distribution(groups, &rows, fields.contains(&"Sprint"))?;
    } else if fields.contains(&"Sprint") {
        for row in &rows {
            if options::label(&row["campos"]["Sprint"])?.is_none() {
                return Err(pages::INVALID.into());
            }
        }
    }
    Ok((rows, local_project_counts))
}

// A consulta de higiene usa a própria conta e não herda os 60 dias da Nova tarefa.
fn mine(
    base: &str,
    token: &str,
    projects: &[String],
    fields: &[&str],
    progress: &Progress<'_>,
) -> Result<Vec<Value>, String> {
    let mut rows = vec![];
    // Cada projeto exige ao menos uma leitura. Aproveitar seu total sem pedir outro /count.
    let mut minimum = projects.len() as u64;
    for project in projects {
        let body = json!({"filtro":format!("project = {project} AND {MY_OPEN}"),
            "fields":fields, "contar":true, "limit":100});
        let list = pages::collect(
            |cursor| {
                progress.check()?;
                let page = search(base, token, &body, cursor)?;
                let total = page["total"].as_u64().ok_or(pages::INVALID)?;
                if cursor.is_none() {
                    minimum += total.div_ceil(100).saturating_sub(1);
                    if minimum > 10 {
                        (progress.estimate)(minimum);
                    }
                }
                Ok(page)
            },
            None,
            true,
        )?;
        if list
            .iter()
            .any(|v| !v["macro"].as_str().is_some_and(|p| p.eq_ignore_ascii_case(project)))
        {
            return Err(pages::INVALID.into());
        }
        rows.extend(list);
    }
    Ok(rows)
}
fn read(base: &str, token: &str, request: Value, progress: &Progress<'_>) -> Result<Value, String> {
    let request: Request = serde_json::from_value(request).map_err(|_| INVALID)?;
    let mut fields = FIELDS.to_vec();
    let daily = matches!(request, Request::Sprint { .. });
    let (projects, types, personal, people, rows, local_project_counts) = match request {
        Request::MyHygiene { project_codes, types } => {
            validate(&project_codes, &types)?;
            fields.push("Time");
            let rows = mine(base, token, &project_codes, &fields, progress)?;
            (project_codes, types, true, false, rows, false)
        }
        Request::Sprint {
            selection,
            types,
            group_by,
            stale_days,
        }
        | Request::Attention {
            selection,
            types,
            group_by,
            stale_days,
        } => {
            let Selection::Team {
                team,
                project_codes,
                sprint,
            } = selection;
            validate(&project_codes, &types)?;
            if !safe_value(&team) || !(1..=365).contains(&stale_days) {
                return Err(INVALID.into());
            }
            match sprint {
                Sprint::Selected { by_project }
                    if by_project.len() == project_codes.len()
                        && project_codes
                            .iter()
                            .all(|code| by_project.get(code).is_some_and(|s| safe_value(s))) => {}
                Sprint::All if !daily => fields.retain(|&k| k != "Sprint"),
                _ => return Err(INVALID.into()),
            }
            fields.push("Impedimento");
            let people = group_by == Grouping::Assignee;
            if people {
                fields.push("responsavel_nome");
            }
            let (rows, local) = team_rows(base, token, &project_codes, &team, &types, &fields, progress)?;
            (project_codes, types, false, people, rows, local)
        }
    };
    progress.check()?;
    let mut output = Vec::new();
    let mut seen = HashSet::new();
    for row in rows {
        let project = row["macro"].as_str().ok_or(pages::INVALID)?.to_ascii_uppercase();
        let kind = row["tipo"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(pages::INVALID)?;
        let category = row["status_categoria"].as_str().ok_or(pages::INVALID)?;
        if !row["pai_key"].is_null() {
            mepro::valid_key(row["pai_key"].as_str().ok_or(pages::INVALID)?)?;
        }
        if !projects.contains(&project)
            || !seen.insert(row["key"].as_str().ok_or(pages::INVALID)?.to_owned())
            || row["version"].as_i64().is_none()
            || row["status"].as_str().is_none_or(|s| s.trim().is_empty())
            || !matches!(category, "todo" | "in_progress")
            || !(row["campos"].is_null() || row["campos"].is_object())
        {
            return Err(pages::INVALID.into());
        }
        let selected =
            types.values.iter().any(|s| s.to_lowercase() == kind.to_lowercase()) == (types.mode == Mode::Include);
        if !selected {
            if personal {
                continue;
            }
            return Err(pages::INVALID.into());
        }
        let mut item = json!({
            "key": row["key"], "project": project, "version": row["version"], "type": kind,
            "status": row["status"], "category": category, "title": row["titulo"].as_str(),
            "parent": row["pai_key"], "updatedAt": row["updated_at"].as_str()
        });
        for (source, target) in [
            ("Sprint", "sprint"),
            if personal {
                ("Time", "team")
            } else {
                ("Impedimento", "blocked")
            },
        ] {
            if let Some(value) = row["campos"].get(source)
                && (value.is_string()
                    || value.is_boolean()
                    || value.as_array().is_some_and(|v| v.iter().all(Value::is_string)))
            {
                item[target] = value.clone();
            }
        }
        if people {
            item["assignee"] = json!(row["responsavel_nome"].as_str());
        }
        output.push(item);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(json!({
        "total": output.len(), "rows": output, "checkedAt": now,
        "localProjectCounts": local_project_counts,
        "sprintCountsVerified": !personal && !local_project_counts && fields.contains(&"Sprint")
    }))
}

#[derive(Serialize)]
pub struct ReportError {
    code: &'static str,
}
pub(crate) fn report_error(message: String) -> ReportError {
    let code = match message.as_str() {
        "invalid" => "invalid",
        "cancelled" => "cancelled",
        "Sem acesso ao ME.PRO (403)" | "Token do ME.PRO inválido ou vencido" | "Conecte o ME.PRO nas Configurações" => {
            "denied"
        }
        "ME.PRO respondeu 504" => "timeout",
        s if s.starts_with("A conexão com o ME.PRO mudou") => "denied",
        s if s.starts_with("A leitura do ME.PRO demorou") => "timeout",
        s if s.starts_with("Muitas chamadas") || s.starts_with("Limite de leituras") => "limited",
        _ => "incomplete",
    };
    ReportError { code }
}

static ACTIVE: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

#[tauri::command]
pub async fn read_report_snapshot(app: tauri::AppHandle, id: String, request: Value) -> Result<Value, ReportError> {
    if app.config().identifier != "com.maestro.me" || id.is_empty() || id.len() > 64 {
        return Err(ReportError { code: "denied" });
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = ACTIVE.lock().unwrap();
        if active.contains_key(&id) {
            return Err(ReportError { code: "invalid" });
        }
        active.insert(id.clone(), cancel.clone());
    }
    let reading = id.clone();
    let result = mepro::run(false, move || {
        use tauri::Emitter;
        let notify = |reads| {
            let _ = app.emit("mepro://report-estimate", json!({"id":reading,"reads":reads}));
        };
        read(
            mepro::API,
            &mepro::stored()?,
            request,
            &Progress {
                cancel: &cancel,
                estimate: &notify,
            },
        )
    })
    .await;
    ACTIVE.lock().unwrap().remove(&id);
    result.map_err(report_error)
}

#[tauri::command]
pub fn cancel_report(id: String) {
    if let Some(cancel) = ACTIVE.lock().unwrap().get(&id) {
        cancel.store(true, Ordering::Relaxed);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tiny_http::{Response, Server};
    fn team() -> Value {
        json!({"kind":"sprint","selection":{"kind":"team","team":"Time Exemplo","projectCodes":["DEMO"],"sprint":{"kind":"selected","byProject":{"DEMO":"Sprint 12"}}},"types":{"mode":"exclude","values":["Caso de teste"]},"groupBy":"stage","staleDays":3})
    }
    fn fake(case: &'static str, req: Value) -> (Result<Value, String>, Vec<(String, Value)>) {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let log = Arc::new(Mutex::new(Vec::new()));
        let calls = log.clone();
        std::thread::spawn(move || {
            while let Ok(Some(mut r)) = server.recv_timeout(std::time::Duration::from_secs(2)) {
                let mut text = String::new();
                r.as_reader().read_to_string(&mut text).unwrap();
                let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                let second = body["cursor"] == "opaque";
                let url = r.url().to_owned();
                calls.lock().unwrap().push((url.clone(), body));
                let mut status = 200;
                let mut item = json!({"key":"DEMO-1","macro":"DEMO","tipo":"Bug","status":"To Do","status_categoria":"todo","version":1,"campos":{"Sprint":"Sprint 12","private":"hidden"},"responsavel_nome":"Teste","descricao":"hidden"});
                if matches!(case, "missing-sprint" | "hidden-sprint" | "no-groups-missing") {
                    item.as_object_mut().unwrap().remove("campos");
                }
                if case == "closed" {
                    item["status_categoria"] = json!("done");
                }
                let value = if url == "/count" {
                    match case {
                        "401" => status = 401,
                        "403" => status = 403,
                        "429" => status = 429,
                        "504" => status = 504,
                        _ => {}
                    }
                    match case {
                        "count-truncated" => json!({"total":1,"next_cursor":"more"}),
                        "all-sprints" => json!({"total":1,"grupos":[{"valores":["DEMO"],"total":1}]}),
                        "mixed" => json!({"total":2,"grupos":[
                            {"valores":["demo","Sprint 12"],"total":1},{"valores":["DEMO","(vazio)"],"total":1}]}),
                        "no-groups" | "no-groups-missing" => json!({"total":1}),
                        "missing-sprint" => {
                            json!({"total":1, "grupos":[{"valores":["demo","(vazio)"],"total":1}]})
                        }
                        "wrong-sprint" => {
                            json!({"total":1, "grupos":[{"valores":["DEMO","Sprint 11"],"total":1}]})
                        }
                        "groups" => json!({"total":1, "grupos":[{"valores":["DEMO"],"total":0}]}),
                        "empty" => json!({"total":0}),
                        "count-preset" => {
                            json!({"total":1, "preset":{"id":"other","nome":"other","tela":"board","filtros_aplicados":{}}})
                        }
                        _ => {
                            json!({"total":1, "grupos":[{"valores":["DEMO","Sprint 12"],"total":1}]})
                        }
                    }
                } else {
                    match case {
                        "mixed" if second => {
                            item["key"] = json!("DEMO-2");
                            item.as_object_mut().unwrap().remove("campos");
                            json!({"items":[item],"total":2})
                        }
                        "mixed" => {
                            json!({"total":2,"items":[item],"avisos":["Esta página traz 1 de 2."],"next_cursor":"opaque"})
                        }
                        "empty" => json!({"items":[],"total":0}),
                        "search-preset" => {
                            json!({"items":[item],"total":1,"preset":{"id":"other","nome":"other","tela":"board","filtros_aplicados":{}}})
                        }
                        "bad-parent" => {
                            let mut invalid = item.clone();
                            invalid["pai_key"] = json!(" ");
                            json!({"items":[invalid],"total":1})
                        }
                        "ignored" => json!({"items":[item],"total":1,"avisos":["Filtro ignorado"]}),
                        "missing" => json!({"total":1}),
                        "count" => json!({"items":[item],"total":2}),
                        "changed" => json!({"items":[item],"total":1,"entendido":{"filtro":"all"}}),
                        "cycle" => json!({"items":[item],"total":1,"next_cursor":"opaque"}),
                        "page2" if second => {
                            status = 504;
                            json!({})
                        }
                        "page2" => json!({"items":[item],"total":1,"next_cursor":"opaque"}),
                        "other" => {
                            json!({"items":[{"key":"X-1","macro":"X","status_categoria":"todo","tipo":"Bug"}],"total":1})
                        }
                        _ => {
                            json!({"items":[item],"total":1,"avisos":["Esta página traz 1 de 1."]})
                        }
                    }
                };
                let _ = r.respond(Response::from_string(value.to_string()).with_status_code(status));
            }
        });
        let result = read(
            &base,
            "test",
            req,
            &Progress {
                cancel: &AtomicBool::new(false),
                estimate: &|_| {},
            },
        );
        let requests = log.lock().unwrap().clone();
        (result, requests)
    }
    #[test]
    fn same_filter_count_search() {
        let (result, calls) = fake("ok", team());
        let data = result.unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "/count");
        assert_eq!(calls[0].1["agrupar_por"], json!(["projeto", "Sprint"]));
        assert_eq!(calls[1].0, "/search");
        assert_eq!(calls[0].1["filtro"], calls[1].1["filtro"]);
        assert!(
            calls[0].1["filtro"]
                .as_str()
                .unwrap()
                .contains("team = \"Time Exemplo\"")
        );
        assert!(!calls[0].1["filtro"].as_str().unwrap().contains("Sprint"));
        assert_eq!(calls[1].1["contar"], true);
        assert!(!calls[1].1.to_string().contains("responsavel_nome"));
        assert!(!data.to_string().contains("hidden"));
        assert!(!data.to_string().contains("Teste"));
        assert_eq!(data["total"], 1);
        let mut by_person = team();
        by_person["groupBy"] = json!("assignee");
        let (data, calls) = fake("ok", by_person);
        assert!(calls[1].1.to_string().contains("responsavel_nome"));
        assert!(data.unwrap().to_string().contains("Teste"));
    }
    #[test]
    fn distribution_matches_across_pages_or_stops_before_a_partial_count_can_be_used() {
        let (result, calls) = fake("mixed", team());
        let data = result.unwrap();
        assert_eq!(data["total"], 2);
        assert_eq!(data["rows"][0]["sprint"], "Sprint 12");
        assert!(data["rows"][1].get("sprint").is_none());
        assert_eq!(calls[2].1["cursor"], "opaque");
        assert_eq!(calls[2].1["filtro"], calls[0].1["filtro"]);
        let (result, calls) = fake("count-truncated", team());
        assert!(result.is_err());
        assert_eq!(calls.len(), 1);
    }

    #[test]
    fn all_sprints_supports_project_only_counts_without_requesting_sprint() {
        let mut req = team();
        req["kind"] = json!("attention");
        req["selection"]["sprint"] = json!({"kind":"all"});
        let (result, calls) = fake("all-sprints", req);
        assert_eq!(result.unwrap()["sprintCountsVerified"], false);
        assert_eq!(calls[0].1["agrupar_por"], json!(["projeto"]));
        assert!(!calls[1].1["fields"].to_string().contains("Sprint"));
    }

    #[test]
    fn omitted_sprint_needs_independent_confirmation() {
        let result = fake("missing-sprint", team()).0.unwrap();
        assert_eq!(result["sprintCountsVerified"], true);
        assert!(result["rows"][0].get("sprint").is_none());
        for case in ["hidden-sprint", "wrong-sprint", "no-groups-missing"] {
            assert!(fake(case, team()).0.is_err(), "{case}");
        }
    }

    #[test]
    fn accepts_literal_team_and_sprint_labels_but_rejects_placeholders_and_operators() {
        let mut request = team();
        request["selection"]["team"] = json!("Time Operação, A [teste]");
        request["selection"]["sprint"]["byProject"]["DEMO"] = json!("[AB] Sprint 1 -  Q1/2030");
        let (result, calls) = fake("ok", request);
        assert!(result.is_ok());
        assert!(
            calls[0].1["filtro"]
                .as_str()
                .unwrap()
                .contains(r#"team = "Time Operação, A [teste]""#)
        );
        for bad in ["(vazio)", "x\\", "a\" OR true", "Time\nB"] {
            let mut req = team();
            req["selection"]["team"] = json!(bad);
            assert!(fake("ok", req).1.is_empty(), "{bad}");
        }
    }

    #[test]
    fn missing_groups_keep_the_overall_check_but_flag_local_project_counts() {
        assert_eq!(fake("no-groups", team()).0.unwrap()["localProjectCounts"], true);
        assert_eq!(fake("ok", team()).0.unwrap()["localProjectCounts"], false);
    }

    #[test]
    fn incomplete_denied_and_empty_complete() {
        for case in [
            "ignored", "missing", "count", "cycle", "changed", "other", "page2", "401", "403", "429", "504",
        ] {
            let (r, _) = fake(case, team());
            assert!(r.is_err(), "{case}");
        }
        assert_eq!(fake("empty", team()).0.unwrap()["total"], 0);
    }
    #[test]
    fn reject_unexpected_preset_invalid_parent_and_hierarchy_mismatch() {
        for case in ["groups", "count-preset", "search-preset", "bad-parent"] {
            assert!(fake(case, team()).0.is_err(), "{case}");
        }
    }
    #[test]
    fn cancellation_and_structured_errors() {
        let cancelled = read(
            "invalid",
            "test",
            team(),
            &Progress {
                cancel: &AtomicBool::new(true),
                estimate: &|_| {},
            },
        )
        .unwrap_err();
        assert_eq!(report_error(cancelled).code, "cancelled");
        for (case, code) in [
            ("401", "denied"),
            ("403", "denied"),
            ("429", "limited"),
            ("504", "timeout"),
            ("page2", "timeout"),
            ("missing", "incomplete"),
        ] {
            assert_eq!(report_error(fake(case, team()).0.unwrap_err()).code, code, "{case}");
        }
    }
    #[test]
    fn invalid_selection_never_broadens_scope() {
        for path in [
            "/selection/team",
            "/selection/projectCodes/0",
            "/types/values/0",
            "/groupBy",
        ] {
            let mut request = team();
            *request.pointer_mut(path).unwrap() = json!("a\" OR project = b");
            assert!(fake("ok", request).1.is_empty());
        }
        for key in ["filtro", "prompt", "preset", "command"] {
            let mut request = team();
            request[key] = json!("ignored");
            assert!(fake("ok", request).1.is_empty());
        }
        let mut req = team();
        req["selection"]["sprint"] = json!({"kind":"all"});
        assert!(fake("ok", req).1.is_empty());
    }
    #[test]
    fn large_read_estimates_use_existing_totals_before_the_next_page() {
        for (request, expected) in [
            (team(), 24),
            (
                json!({"kind":"myHygiene","projectCodes":["DEMO"],"types":{"mode":"exclude","values":[]}}),
                23,
            ),
        ] {
            let server = Server::http("127.0.0.1:0").unwrap();
            let base = format!("http://{}", server.server_addr());
            let server = Arc::new(server);
            let listener = server.clone();
            let calls = std::thread::spawn(move || {
                let mut count = 0;
                while let Ok(r) = listener.recv() {
                    count += 1;
                    let reply = if r.url() == "/count" {
                        json!({"total":2250})
                    } else {
                        json!({"total":2250,"items":[{"key":"DEMO-1"}],"next_cursor":"next"})
                    };
                    r.respond(Response::from_string(reply.to_string())).unwrap();
                }
                count
            });
            let cancel = AtomicBool::new(false);
            let estimate = std::cell::Cell::new(0);
            let notify = |n| {
                estimate.set(n);
                cancel.store(true, Ordering::Relaxed);
            };
            let result = read(
                &base,
                "test",
                request,
                &Progress {
                    cancel: &cancel,
                    estimate: &notify,
                },
            );
            server.unblock();
            assert_eq!(estimate.get(), expected);
            assert_eq!(result.unwrap_err(), "cancelled");
            assert_eq!(calls.join().unwrap(), 1);
        }
    }

    #[test]
    fn personal_scope_only() {
        let req = json!({"kind":"myHygiene","projectCodes":["DEMO"],"types":{"mode":"exclude","values":[]}});
        let (result, calls) = fake("ok", req.clone());
        assert_eq!(result.unwrap()["total"], 1);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "/search");
        assert_eq!(
            calls[0].1["filtro"],
            "project = DEMO AND assignee = currentUser() AND statusCategory != done"
        );
        assert!(!calls[0].1.to_string().contains("responsavel_nome"));
        assert!(fake("closed", req).0.is_err());
    }
}
