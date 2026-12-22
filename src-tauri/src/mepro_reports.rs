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
struct ReadEstimate {
    completed: u64,
    minimum: u64,
}

struct Progress<'a> {
    cancel: &'a AtomicBool,
    estimate: &'a dyn Fn(ReadEstimate),
    completed: std::cell::Cell<u64>,
}
impl<'a> Progress<'a> {
    fn new(cancel: &'a AtomicBool, estimate: &'a dyn Fn(ReadEstimate)) -> Self {
        Self {
            cancel,
            estimate,
            completed: std::cell::Cell::new(0),
        }
    }

    fn advance(&self, minimum: u64) {
        let completed = self.completed.get() + 1;
        self.completed.set(completed);
        (self.estimate)(ReadEstimate {
            completed,
            minimum: minimum.max(completed),
        });
    }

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

// O projeto de tarefas pode omitir "macro". O prefixo da chave e o nome de
// exibição não identificam o código usado em /count.
fn resolve_projects(rows: &mut [Value], projects: &[String], groups: Option<&[options::Group]>) -> Result<(), String> {
    let mut missing = 0;
    for row in rows.iter_mut() {
        if row.get("macro").is_none() {
            missing += 1;
            continue;
        }
        let code = row["macro"].as_str().ok_or(pages::INVALID)?.to_ascii_uppercase();
        if !projects.contains(&code) {
            return Err(pages::INVALID.into());
        }
        row["macro"] = Value::String(code);
    }
    if missing == 0 {
        return Ok(());
    }
    let code = if let [only] = projects {
        only.as_str()
    } else {
        let mut remaining = HashMap::new();
        for group in groups.ok_or(pages::INVALID)? {
            let project = group.project.as_ref().ok_or(pages::INVALID)?;
            if !projects.contains(project) {
                return Err(pages::INVALID.into());
            }
            *remaining.entry(project.as_str()).or_insert(0_u64) += group.total;
        }
        for code in rows.iter().filter_map(|r| r["macro"].as_str()) {
            let n = remaining.get_mut(code).ok_or(pages::INVALID)?;
            *n = n.checked_sub(1).ok_or(pages::INVALID)?;
        }
        let mut candidates = remaining.into_iter().filter(|(_, n)| *n > 0);
        let (code, n) = candidates.next().ok_or(pages::INVALID)?;
        if candidates.next().is_some() || n != missing {
            return Err(pages::INVALID.into());
        }
        code
    };
    for row in rows.iter_mut().filter(|r| r.get("macro").is_none()) {
        row["macro"] = json!(code);
    }
    Ok(())
}

// Uma omissão só vira ausência confirmada se o grupo vazio e os valores
// visíveis fecharem com o mesmo recorte. A leitura extra é por campo, nunca por card.
fn confirm_omissions(
    base: &str,
    token: &str,
    filter: &str,
    rows: &mut [Value],
    field: &str,
    progress: &Progress<'_>,
) -> Result<(), String> {
    if !rows
        .iter()
        .any(|r| r["campos"][field].is_null() && (field != "Sprint" || r["status_categoria"] == "in_progress"))
    {
        return Ok(());
    }
    progress.check()?;
    let dimensions = ["projeto", field];
    let page = mepro::call(
        base,
        token,
        reqwest::Method::POST,
        "/count",
        Some(json!({"filtro":filter,"agrupar_por":dimensions})),
    )?;
    progress.advance(0);
    let total = options::count_total(&page)?;
    if page["grupos"].is_null() {
        pages::page_total(&page)?;
        return Ok(());
    }
    let groups = options::groups(&page, &dimensions)?;
    if total != rows.len() as u64 || !distribution_matches(&groups, rows, Some(field)) {
        return Ok(());
    }
    for row in rows {
        if row["campos"][field].is_null() {
            if !(row["campos"].is_null() || row["campos"].is_object()) {
                return Err(pages::INVALID.into());
            }
            row["campos"][field] = if field == "Impedimento" {
                json!(false)
            } else {
                json!([])
            };
        }
    }
    Ok(())
}

// A REST junta os times com ", ", que também pode fazer parte de um nome.
// Para cada sufixo, guardar o primeiro nome da única leitura possível. Uma
// entrada ausente indica que não há solução e None indica ambiguidade.
fn joined_teams<'a>(text: &str, names: &[&'a str]) -> Option<HashSet<&'a str>> {
    let mut choices = HashMap::<usize, Option<&str>>::new();
    for start in text.rmatch_indices(", ").map(|(i, _)| i + 2).chain([0]) {
        for &name in names {
            let Some(tail) = text[start..].strip_prefix(name) else {
                continue;
            };
            let choice = if tail.is_empty() {
                Some(name)
            } else if let Some(rest) = tail.strip_prefix(", ")
                && let Some(next) = choices.get(&(text.len() - rest.len()))
            {
                next.map(|_| name)
            } else {
                continue;
            };
            choices.entry(start).and_modify(|path| *path = None).or_insert(choice);
        }
    }
    let mut result = HashSet::new();
    let mut start = 0;
    while start < text.len() {
        let name = choices.get(&start).copied().flatten()?;
        if !result.insert(name) {
            return None;
        }
        start += name.len() + 2;
    }
    Some(result)
}

// Cada card consome uma unidade do grupo do projeto e valor correspondentes.
// Só Time pode consumir mais de uma, e cada nome precisa estar explícito.
fn distribution_matches(groups: &[options::Group], rows: &[Value], field: Option<&str>) -> bool {
    let mut remaining: HashMap<_, _> = groups
        .iter()
        .map(|g| ((g.project.as_deref(), g.value.as_deref()), g.total))
        .collect();
    let mut teams = HashMap::<&str, Vec<&str>>::new();
    if field == Some("Time") && groups.iter().map(|g| g.total).sum::<u64>() > rows.len() as u64 {
        for group in groups {
            if let (Some(project), Some(name)) = (group.project.as_deref(), group.value.as_deref()) {
                teams.entry(project).or_default().push(name);
            }
        }
    }
    for row in rows {
        let Some(project) = row["macro"].as_str() else {
            return false;
        };
        let mut take = |name| {
            let Some(n) = remaining.get_mut(&(Some(project), name)) else {
                return false;
            };
            if *n == 0 {
                return false;
            }
            *n -= 1;
            true
        };
        let matched = match field.map(|f| &row["campos"][f]) {
            None => take(None),
            Some(Value::Bool(b)) if field == Some("Impedimento") => take(Some(if *b { "true" } else { "false" })),
            Some(Value::String(text)) if text.contains(", ") && teams.contains_key(project) => {
                joined_teams(text, &teams[project]).is_some_and(|names| names.into_iter().all(|name| take(Some(name))))
            }
            Some(Value::Array(teams)) if field == Some("Time") => {
                !teams.is_empty()
                    && teams
                        .iter()
                        .all(|t| matches!(options::label(t), Ok(Some(name)) if take(Some(name))))
            }
            Some(value) => options::label(value).is_ok_and(take),
        };
        if !matched {
            return false;
        }
    }
    remaining.values().all(|&n| n == 0)
}

fn verify_distribution(groups: Vec<options::Group>, rows: &[Value], by_sprint: bool) -> Result<(), String> {
    if !distribution_matches(&groups, rows, by_sprint.then_some("Sprint")) {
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
    let minimum = 1 + total.div_ceil(100).max(1); // /count e ao menos uma página
    progress.advance(minimum);
    let body = json!({"filtro":filter,"fields":fields,"contar":true,"limit":100});
    let mut rows = pages::collect(
        |cursor| {
            progress.check()?;
            let page = search(base, token, &body, cursor)?;
            progress.advance(minimum);
            Ok(page)
        },
        Some(total),
        true,
    )?;
    resolve_projects(&mut rows, projects, groups.as_deref())?;
    let local_project_counts = total > 0 && groups.is_none();
    if let Some(groups) = groups {
        verify_distribution(groups, &rows, fields.contains(&"Sprint"))?;
    } else if fields.contains(&"Sprint") {
        for row in &rows {
            if options::label(&row["campos"]["Sprint"])?.is_none() {
                return Err(pages::INVALID.into());
            }
        }
    }
    confirm_omissions(base, token, &filter, &mut rows, "Impedimento", progress)?;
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
        let mut list = pages::collect(
            |cursor| {
                progress.check()?;
                let page = search(base, token, &body, cursor)?;
                let total = page["total"].as_u64().ok_or(pages::INVALID)?;
                if cursor.is_none() {
                    minimum += total.div_ceil(100).saturating_sub(1);
                }
                progress.advance(minimum);
                Ok(page)
            },
            None,
            true,
        )?;
        resolve_projects(&mut list, std::slice::from_ref(project), None)?;
        rows.extend(list);
    }
    let filter = if let [only] = projects {
        format!("project = {only} AND {MY_OPEN}")
    } else {
        format!("project in ({}) AND {MY_OPEN}", projects.join(", "))
    };
    for field in ["Time", "Sprint"] {
        confirm_omissions(base, token, &filter, &mut rows, field, progress)?;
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
            let Some(value) = row["campos"].get(source) else {
                continue;
            };
            if source == "Impedimento" {
                let flag = value
                    .as_bool()
                    .or_else(|| value.as_str()?.trim().to_ascii_lowercase().parse::<bool>().ok());
                if let Some(blocked) = flag {
                    item[target] = json!(blocked);
                }
            } else if value.is_string()
                || value.is_boolean()
                || value.as_array().is_some_and(|v| v.iter().all(Value::is_string))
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
        "total": output.len(), "rows": output, "checkedAt": now, "readCount": progress.completed.get(),
        "localProjectCounts": local_project_counts,
        "sprintCountsVerified": !personal && !local_project_counts && fields.contains(&"Sprint")
    }))
}

#[derive(Serialize)]
pub struct ReportError {
    pub(crate) code: &'static str,
}
pub(crate) fn report_error(message: String) -> ReportError {
    let code = match message.as_str() {
        "invalid" => "invalid",
        "cancelled" => "cancelled",
        "Sem acesso ao ME.PRO (403)" | "Token do ME.PRO inválido ou vencido" | "Conecte o ME.PRO nas Configurações" => {
            "denied"
        }
        crate::mepro_budget::DEFERRED => "limited",
        "ME.PRO respondeu 504" => "timeout",
        s if s.starts_with("A conexão com o ME.PRO mudou") => "denied",
        s if s.starts_with("A leitura do ME.PRO demorou") => "timeout",
        s if s.starts_with("Muitas chamadas") || s.starts_with("Limite de leituras") => "limited",
        _ => "incomplete",
    };
    ReportError { code }
}

pub(crate) fn recheck(request: Value, token: &str, cancel: &AtomicBool) -> Result<Value, String> {
    read(mepro::API, token, request, &Progress::new(cancel, &|_| {}))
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
        let notify = |estimate: ReadEstimate| {
            let _ = app.emit(
                "mepro://report-estimate",
                json!({
                    "id":reading,"reads":estimate.minimum,"completed":estimate.completed
                }),
            );
        };
        let token = mepro::token_for(mepro::report_connection())?;
        let mut data = read(mepro::API, &token, request.clone(), &Progress::new(&cancel, &notify))?;
        if mepro::token_for(mepro::report_connection())? != token {
            return Err("A conexão com o ME.PRO mudou".into());
        }
        data["routine"] = crate::routine_runner::register(request, &data, &token).unwrap_or(Value::Null);
        Ok(data)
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
                let dimension = body["agrupar_por"][1].as_str().unwrap_or_default().to_owned();
                let beta = body["filtro"] == format!("project = BETA AND {MY_OPEN}");
                let url = r.url().to_owned();
                calls.lock().unwrap().push((url.clone(), body));
                let mut status = 200;
                let mut item = json!({"key":"DEMO-1","macro":"DEMO","tipo":"Bug","status":"To Do","status_categoria":"todo","version":1,"campos":{"Sprint":"Sprint 12","Time":"Demo","Impedimento":"true","private":"hidden"},"responsavel_nome":"Teste","descricao":"hidden"});
                if matches!(case, "missing-sprint" | "hidden-sprint" | "no-groups-missing") {
                    item.as_object_mut().unwrap().remove("campos");
                }
                if matches!(case, "no-macro" | "personal-empty" | "personal-hidden") {
                    item.as_object_mut().unwrap().remove("macro");
                }
                if matches!(case, "personal-empty" | "personal-hidden") {
                    item["status_categoria"] = json!("in_progress");
                    item.as_object_mut().unwrap().remove("campos");
                }
                if matches!(case, "unblocked" | "blocked-hidden" | "denied-proof") {
                    item["campos"].as_object_mut().unwrap().remove("Impedimento");
                }
                if matches!(case, "multi-team" | "malformed-team") {
                    item["status_categoria"] = json!("in_progress");
                    if beta {
                        item["key"] = json!("TASK-2");
                        item.as_object_mut().unwrap().remove("macro");
                        item.as_object_mut().unwrap().remove("campos");
                    } else {
                        item["campos"]["Time"] = if case == "multi-team" {
                            json!("One, Two, Legacy")
                        } else {
                            json!([null])
                        };
                    }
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
                        "denied-proof" if dimension == "Impedimento" => {
                            status = 403;
                            json!({})
                        }
                        "blocked-hidden" if dimension == "Impedimento" => {
                            json!({"total":1,"grupos":[{"valores":["DEMO","true"],"total":1}]})
                        }
                        "multi-team" | "malformed-team" if dimension == "Sprint" => json!({"total":2,"grupos":[
                            {"valores":["DEMO","Sprint 12"],"total":1},{"valores":["BETA","(vazio)"],"total":1}]}),
                        "multi-team" => json!({"total":2,"grupos":[{"valores":["DEMO","One"],"total":1},
                            {"valores":["DEMO","Two, Legacy"],"total":1},{"valores":["BETA","(vazio)"],"total":1}],
                            "avisos":["um card com mais de um valor (ex. dois times) conta em cada grupo: a soma dos grupos (3) passa do total de cards (2), que conta cada card uma vez."]}),
                        "malformed-team" => json!({"total":2,"grupos":[
                            {"valores":["DEMO","(vazio)"],"total":1},{"valores":["BETA","(vazio)"],"total":1}]}),
                        "personal-hidden" => json!({"total":1,"grupos":[{"valores":["DEMO","Presente"],"total":1}]}),
                        "personal-empty" => json!({"total":1,"grupos":[{"valores":["DEMO","(vazio)"],"total":1}]}),
                        "mixed" if dimension == "Impedimento" => json!({"total":2,"grupos":[
                            {"valores":["DEMO","true"],"total":1},{"valores":["DEMO","(vazio)"],"total":1}]}),
                        "unblocked" | "missing-sprint" if dimension == "Impedimento" => {
                            json!({"total":1,"grupos":[{"valores":["DEMO","(vazio)"],"total":1}]})
                        }
                        "mixed-projects" | "ambiguous" => json!({"total":2,"grupos":[
                            {"valores":["DEMO","Sprint 12"],"total":1},{"valores":["BETA","Sprint 12"],"total":1}]}),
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
                        "mixed-projects" | "ambiguous" => {
                            let mut another = item.clone();
                            another["key"] = json!("TASK-7");
                            another.as_object_mut().unwrap().remove("macro");
                            if case == "ambiguous" {
                                item.as_object_mut().unwrap().remove("macro");
                            }
                            json!({"total":2,"items":[another,item]})
                        }
                        "mixed" if second => {
                            item["key"] = json!("DEMO-2");
                            item.as_object_mut().unwrap().remove("campos");
                            json!({"items":[item],"total":2})
                        }
                        "mixed" => {
                            json!({"total":2,"items":[item],"avisos":["Esta página traz 1 de 2 cards. O total exato é 2. Para listar todos, repita com next_cursor até ele não vir; para contar por cliente, status ou campo, use agrupar_por (ou countIssues)."],"next_cursor":"opaque"})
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
        let result = read(&base, "test", req, &Progress::new(&AtomicBool::new(false), &|_| {}));
        let requests = log.lock().unwrap().clone();
        (result, requests)
    }
    #[test]
    fn missing_macro_needs_a_unique_project_not_the_key_prefix() {
        assert_eq!(fake("no-macro", team()).0.unwrap()["rows"][0]["project"], "DEMO");
        let mut request = team();
        request["selection"]["projectCodes"] = json!(["DEMO", "BETA"]);
        request["selection"]["sprint"]["byProject"]["BETA"] = json!("Sprint 12");
        let data = fake("mixed-projects", request.clone()).0.unwrap();
        assert_eq!(data["rows"][0]["project"], "BETA");
        assert_eq!(data["rows"][1]["project"], "DEMO");
        assert!(fake("ambiguous", request).0.is_err());
        assert!(fake("mixed-projects", team()).0.is_err());
    }

    #[test]
    fn routine_estimate_includes_pages_and_additional_field_checks() {
        let personal = json!({"kind":"myHygiene","projectCodes":["DEMO"],"types":{"mode":"exclude","values":[]}});
        for (case, request) in [("ok", team()), ("unblocked", team()), ("personal-empty", personal)] {
            let (data, calls) = fake(case, request);
            assert_eq!(data.unwrap()["readCount"], calls.len(), "{case}");
        }
    }

    #[test]
    fn omitted_blockers_need_group_evidence_for_the_same_filter() {
        let (data, calls) = fake("unblocked", team());
        assert_eq!(data.unwrap()["rows"][0]["blocked"], false);
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[2].1["agrupar_por"], json!(["projeto", "Impedimento"]));
        assert_eq!(calls[2].1["filtro"], calls[1].1["filtro"]);
        let uncertain = fake("blocked-hidden", team()).0.unwrap();
        assert!(uncertain["rows"][0].get("blocked").is_none());
        assert_eq!(report_error(fake("denied-proof", team()).0.unwrap_err()).code, "denied");
    }

    #[test]
    fn personal_omissions_use_project_scope_and_two_independent_proofs() {
        let request = json!({"kind":"myHygiene","projectCodes":["DEMO"],"types":{"mode":"exclude","values":[]}});
        let (data, calls) = fake("personal-empty", request.clone());
        let result = data.unwrap();
        assert_eq!(result["rows"][0]["project"], "DEMO");
        assert_eq!(result["rows"][0]["team"], json!([]));
        assert_eq!(result["rows"][0]["sprint"], json!([]));
        assert_eq!(calls.len(), 3);
        for field in ["Time", "Sprint"] {
            assert!(calls.iter().any(|(path, body)| path == "/count"
                && body["agrupar_por"] == json!(["projeto", field])
                && body["filtro"] == calls[0].1["filtro"]));
        }
        let hidden = fake("personal-hidden", request).0.unwrap();
        assert!(hidden["rows"][0].get("team").is_none());
        assert!(hidden["rows"][0].get("sprint").is_none());
    }

    #[test]
    fn hygiene_checks_both_projects_together_and_never_treats_malformed_teams_as_empty() {
        let request = json!({"kind":"myHygiene","projectCodes":["DEMO","BETA"],"types":{"mode":"exclude","values":[]}});
        let (data, calls) = fake("multi-team", request.clone());
        let rows = &data.unwrap()["rows"];
        assert_eq!(calls.len(), 4);
        for (path, body) in &calls[2..] {
            assert_eq!(path, "/count");
            assert_eq!(body["filtro"], format!("project in (DEMO, BETA) AND {MY_OPEN}"));
        }
        assert_eq!(rows[0]["team"], "One, Two, Legacy");
        assert_eq!(rows[1]["project"], "BETA");
        assert_eq!(rows[1]["team"], json!([]));
        assert_eq!(rows[1]["sprint"], json!([]));
        let uncertain = fake("malformed-team", request).0.unwrap();
        assert!(uncertain["rows"][1].get("team").is_none());
        assert_eq!(uncertain["rows"][1]["sprint"], json!([]));
    }

    #[test]
    fn team_groups_match_only_unambiguous_names_within_the_same_project() {
        let matches = |names: &[&str], values: Vec<Value>| {
            let groups = names
                .iter()
                .map(|name| options::Group {
                    project: Some("DEMO".to_owned()),
                    value: Some(name.to_string()),
                    total: 1,
                })
                .collect::<Vec<_>>();
            let rows = values
                .into_iter()
                .map(|value| json!({"macro":"DEMO","campos":{"Time":value}}))
                .collect::<Vec<_>>();
            distribution_matches(&groups, &rows, Some("Time"))
        };
        assert!(matches(
            &["Time Um", "Time Dois", "Time Três, Legado"],
            vec![json!("Time Um, Time Dois, Time Três, Legado")]
        ));
        assert!(matches(&["A", "B, C"], vec![json!(["A", "B, C"])]));
        assert!(matches(&["A, B"], vec![json!("A, B")]));
        assert!(!matches(
            &["A", "B, C", "A, B", "C"],
            vec![json!("A, B, C"), json!("A, B, C")]
        ));
        assert!(!matches(&["A", "B"], vec![json!("A, Missing")]));
        assert!(!matches(&["A", "B"], vec![json!("A, A, B")]));
        assert!(!matches(&["A", "B"], vec![json!("A, B, ")]));
        assert!(!matches(&["A", "B"], vec![json!("A,B")]));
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
        assert_eq!(data["rows"][0]["blocked"], true);
        assert_eq!(data["rows"][1]["blocked"], false);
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
        assert_eq!(fake("empty", team()).0.unwrap()["localProjectCounts"], false);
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
            &Progress::new(&AtomicBool::new(true), &|_| {}),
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
    fn read_estimates_use_existing_totals_even_for_two_pages_before_the_next_read() {
        for (request, total, expected) in [
            (team(), 101, 3),
            (team(), 2250, 24),
            (
                json!({"kind":"myHygiene","projectCodes":["DEMO"],"types":{"mode":"exclude","values":[]}}),
                2250,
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
                        json!({"total":total})
                    } else {
                        json!({"total":total,"items":[{"key":"DEMO-1"}],"next_cursor":"next"})
                    };
                    r.respond(Response::from_string(reply.to_string())).unwrap();
                }
                count
            });
            let cancel = AtomicBool::new(false);
            let estimate = std::cell::Cell::new(0);
            let notify = |n: ReadEstimate| {
                assert_eq!(n.completed, 1);
                estimate.set(n.minimum);
                cancel.store(true, Ordering::Relaxed);
            };
            let result = read(&base, "test", request, &Progress::new(&cancel, &notify));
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
