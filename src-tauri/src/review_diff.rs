//! Leitura de uma única versão. Os caminhos do diff são texto, nunca caminhos locais.
use super::*;
use serde_json::json;

const INVALID: &str = "incomplete";
const CHANGED: &str = "changed";
const DENIED: &str = "denied";
pub(crate) const APPROVAL_UNKNOWN: &str = "approval_unknown";
pub(crate) const NOT_REQUESTED: &str = "not_requested";

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    #[serde(skip)]
    pub title: String,
    pub version_id: u64,
    pub files: Vec<Patch>,
    pub omitted: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub old_path: String,
    pub new_path: String,
    pub lines: Vec<Line>,
    pub reason: Option<&'static str>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Line {
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
}

fn range(raw: &str, prefix: char) -> Option<(u32, u32)> {
    let raw = raw.strip_prefix(prefix)?;
    let (first, count) = raw.split_once(',').unwrap_or((raw, "1"));
    let first = first.parse::<u32>().ok()?;
    let count = count.parse::<u32>().ok()?;
    if first == 0 && count != 0 {
        return None;
    }
    Some((first, first.checked_add(count)?))
}

// As posições vêm dos dois intervalos declarados em cada hunk, nunca do modelo.
fn parse_lines(text: &str) -> Option<Vec<Line>> {
    let (mut old, mut new, mut old_end, mut new_end) = (0, 0, 0, 0);
    let mut lines = Vec::new();
    for raw in text.lines() {
        if let Some(header) = raw.strip_prefix("@@ ") {
            if old != old_end || new != new_end {
                return None;
            }
            let (ranges, _) = header.split_once(" @@")?;
            let (a, b) = ranges.split_once(' ')?;
            let (o, oe) = range(a, '-')?;
            let (n, ne) = range(b, '+')?;
            if o < old_end || n < new_end {
                return None;
            }
            (old, old_end, new, new_end) = (o, oe, n, ne);
            continue;
        }
        if raw == "\\ No newline at end of file" {
            continue;
        }
        let marker = raw.as_bytes().first()?;
        if !matches!(marker, b'+' | b'-' | b' ') || lines.len() >= 2000 || raw.len() > 4096 || raw.contains('\0') {
            return None;
        }
        let before = (*marker != b'+').then_some(old);
        let after = (*marker != b'-').then_some(new);
        old = old.checked_add(u32::from(before.is_some()))?;
        new = new.checked_add(u32::from(after.is_some()))?;
        if old > old_end || new > new_end {
            return None;
        }
        lines.push(Line {
            old: before,
            new: after,
            text: raw[1..].to_owned(),
        });
    }
    (old == old_end && new == new_end && lines.iter().any(|l| l.old.is_none() || l.new.is_none())).then_some(lines)
}

pub(crate) fn project(data: &Value) -> Result<Diff, String> {
    let version_id = number(&data["id"]).map_err(|_| INVALID)?;
    let rows = data["diffs"].as_array().filter(|a| !a.is_empty()).ok_or(INVALID)?;
    let mut omitted = vec![];
    let size = data["real_size"].as_str().and_then(|s| s.parse::<usize>().ok());
    if size != Some(rows.len()) || data["state"] != "collected" || data["overflow"] == true || rows.len() > 100 {
        omitted.push("A lista de arquivos pode estar incompleta. Confira o restante no GitLab.".into());
    }
    let mut files = vec![];
    let mut seen = HashSet::new();
    let mut remaining = 96 * 1024;
    for row in rows.iter().take(100) {
        let path = |key: &str| {
            field(&row[key])
                .ok()
                .filter(|s| s.len() <= 1024 && !s.chars().any(char::is_control))
                .map(str::to_owned)
                .ok_or(INVALID)
        };
        let old_path = path("old_path")?;
        let new_path = path("new_path")?;
        if !seen.insert((old_path.clone(), new_path.clone())) {
            return Err(INVALID.into());
        }
        let raw = row["diff"].as_str().unwrap_or_default();
        let mut lines = vec![];
        let reason = if row["collapsed"] == true {
            Some("Recolhido pelo GitLab")
        } else if row["too_large"] == true || raw.len() > remaining {
            Some("Acima do limite de leitura")
        } else if raw.is_empty() || raw.starts_with("Binary files") || row["binary"] == true {
            Some("Binário ou sem trecho disponível")
        } else if let Some(parsed) = parse_lines(raw) {
            remaining -= raw.len();
            lines = parsed;
            None
        } else {
            Some("Trecho incompleto ou formato não reconhecido")
        };
        if let Some(why) = reason {
            omitted.push(format!("{new_path} · {why}"))
        }
        files.push(Patch {
            old_path,
            new_path,
            lines,
            reason,
        });
    }
    Ok(Diff {
        title: String::new(),
        version_id,
        files,
        omitted,
    })
}

fn message(error: Failure) -> String {
    match error {
        Failure::Denied | Failure::Origin => DENIED,
        Failure::Limited(_) => "limited",
        _ => INVALID,
    }
    .into()
}

fn fetch(
    api: &Api<'_>,
    scope: &Scope,
    repo: &str,
    iid: u64,
    revision: &Value,
    automatic: Option<&crate::automation_policy::Rule>,
) -> Result<Diff, String> {
    let get = |path: &str| api.get(path).map_err(message);
    let user = || -> Result<(), String> {
        if get("/user")?["id"] != scope.user_id {
            return Err(DENIED.into());
        }
        Ok(())
    };
    user()?;
    let (project_id, name) = api.project(repo).map_err(message)?;
    if project_id != scope.project_id {
        return Err(DENIED.into());
    }
    let root = format!("/projects/{project_id}/merge_requests/{iid}");
    let current = || -> Result<(u64, u64, String), String> {
        let mr = get(&root)?;
        if mr["iid"] != iid
            || mr["project_id"] != project_id
            || mr["target_project_id"] != project_id
            || mr["source_project_id"] != project_id
            || !same_url(&mr["web_url"], &format!("{}/{name}/-/merge_requests/{iid}", api.base))
        {
            return Err(DENIED.into());
        }
        // Perder a atribuição de um MR não revoga o acesso aos outros.
        if !is_request(&mr, scope, iid, &mut HashSet::new()).map_err(message)? {
            user()?;
            return Err(NOT_REQUESTED.into());
        }
        let version = version_of(
            &mr,
            field(&mr["source_branch"]).map_err(message)?,
            field(&mr["target_branch"]).map_err(message)?,
        )
        .ok_or(CHANGED)?;
        if json!(version) != *revision {
            return Err(CHANGED.into());
        }
        if let Some(rule) = automatic {
            if rule
                .filters
                .get("author")
                .is_some_and(|a| mr["author"]["username"] != *a)
                || rule
                    .filters
                    .get("prefix")
                    .is_some_and(|prefix| !mr["source_branch"].as_str().is_some_and(|s| s.starts_with(prefix)))
            {
                return Err(NOT_REQUESTED.into());
            }
            match api.approval(&root, scope.user_id).map_err(message)? {
                "absent" => {}
                "present" => return Err(NOT_REQUESTED.into()),
                _ => return Err(APPROVAL_UNKNOWN.into()),
            }
        }
        Ok((
            number(&mr["id"]).map_err(message)?,
            number(&mr["author"]["id"]).map_err(message)?,
            field(&mr["title"]).map_err(message)?.to_owned(),
        ))
    };
    let identity = current()?;
    let matches = |v: &Value| {
        v["merge_request_id"] == identity.0
            && v["base_commit_sha"] == revision["baseSha"]
            && v["start_commit_sha"] == revision["startSha"]
            && v["head_commit_sha"] == revision["headSha"]
    };
    let versions = get(&format!("{root}/versions?per_page=100&page=1"))?;
    let version = versions
        .as_array()
        .and_then(|a| a.first())
        .filter(|v| matches(v))
        .ok_or(CHANGED)?;
    let id = number(&version["id"]).map_err(message)?;
    // Um patch grande ou ilegível não impede a conclusão local após conferir
    // a versão e o acesso. Nenhum trecho fica habilitado para análise.
    let detail = get(&format!("{root}/versions/{id}")).and_then(|data| {
        if data["id"] != id || !matches(&data) {
            return Err(CHANGED.into());
        }
        project(&data)
    });
    let mut diff = match detail {
        Ok(diff) => diff,
        Err(e) if e == INVALID => Diff {
            title: String::new(),
            version_id: id,
            files: vec![],
            omitted: vec!["Não foi possível ler os arquivos desta versão. Confira no GitLab.".into()],
        },
        Err(e) => return Err(e),
    };
    let after = current()?;
    if (after.0, after.1) != (identity.0, identity.1) {
        return Err(DENIED.into());
    }
    user()?;
    if after.2 != identity.2 {
        return Err(CHANGED.into());
    }
    diff.title = identity.2;
    Ok(diff)
}

// O identificador da UI só seleciona um escopo que o PR 1 já conferiu com a mesma credencial.
pub(crate) fn connection(app: &tauri::AppHandle, scope: &Scope) -> Result<(String, String), String> {
    let store = app.store("workspace.json").map_err(|_| DENIED)?;
    let settings = store.get("settings").ok_or(DENIED)?;
    let edition = if app.config().identifier == "com.maestro.me" {
        "me"
    } else {
        "personal"
    };
    let url = Url::parse(settings["gitlabUrl"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
    let base = url.as_str().trim_end_matches('/');
    if scope.edition != edition
        || base != scope.instance
        || url.scheme() != "https"
        || url.port().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(DENIED.into());
    }
    let token = gitlab::stored_token(base).map_err(|_| DENIED)?;
    let ids = settings["reviewProjects"].as_array().ok_or(DENIED)?;
    let projects = store.get("projects").ok_or(DENIED)?;
    for project in projects.as_array().ok_or(DENIED)? {
        if !ids.contains(&project["id"]) {
            continue;
        }
        let Some(path) = project["path"]
            .as_str()
            .and_then(review::origin)
            .and_then(|r| project_path(&r, base))
        else {
            continue;
        };
        let key = scope_key(edition, base, &token, &path.to_ascii_lowercase());
        if SCOPES.lock().map_err(|_| DENIED)?.get(&key) == Some(scope) {
            return Ok((token, path));
        }
    }
    Err(DENIED.into())
}

pub fn load(app: &tauri::AppHandle, id: &str, revision: &str) -> Result<Diff, String> {
    load_for(app, id, revision, None)
}

pub(crate) fn load_for(
    app: &tauri::AppHandle,
    id: &str,
    revision: &str,
    automatic: Option<&crate::automation_policy::Rule>,
) -> Result<Diff, String> {
    let (scope, iid): (Scope, u64) = serde_json::from_str(id).map_err(|_| DENIED)?;
    if iid == 0 || serde_json::to_string(&(&scope, iid)).map_err(|_| DENIED)? != id {
        return Err(DENIED.into());
    }
    let (token, repo) = connection(app, &scope)?;
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| INVALID)?;
    let api = Api {
        base: &scope.instance,
        token: &token,
        client,
    };
    let diff = fetch(
        &api,
        &scope,
        &repo,
        iid,
        &serde_json::from_str(revision).map_err(|_| CHANGED)?,
        automatic,
    );
    if matches!(&diff, Err(reason) if reason == CHANGED) && api.get("/user").map_err(message)?["id"] != scope.user_id {
        return Err(DENIED.into());
    }
    if connection(app, &scope)? != (token, repo) {
        return Err(DENIED.into());
    }
    diff
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_http::{Response, Server};

    fn read_case(case: &'static str) -> Result<Value, String> {
        let server = Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let scope = Scope {
            edition: "me".into(),
            instance: base.clone(),
            user_id: 7,
            project_id: 9,
        };
        let revision = json!({"source":"feat","target":"main","headSha":"a".repeat(40),"baseSha":"b".repeat(40),"startSha":"c".repeat(40)});
        let host = base.clone();
        std::thread::spawn(move || {
            let mut seen = 0;
            let mut users = 0;
            let root = "/projects/9/merge_requests/42";
            while let Ok(Some(req)) = server.recv_timeout(Duration::from_secs(2)) {
                assert_eq!(req.method().as_str(), "GET");
                let url = req.url().strip_prefix("/api/v4").unwrap().split('?').next().unwrap();
                let mut v = json!({"id":91,"merge_request_id":30,"base_commit_sha":"b".repeat(40),
                    "head_commit_sha":"a".repeat(40),"start_commit_sha":"c".repeat(40),"state":"collected","real_size":"1"});
                let body = match url {
                    "/user" => {
                        users += 1;
                        json!({"id":if users>1 && matches!(case, "account" | "removed-account"){8}else{7}})
                    }
                    "/projects/g%2Frepo" => {
                        json!({"id":9,"path_with_namespace":"g/repo","web_url":format!("{host}/g/repo")})
                    }
                    path if path == root => {
                        seen += 1;
                        let mut mr = json!({"id":30,"iid":42,"title":"Test MR","project_id":9,"source_project_id":9,"target_project_id":9,
                            "web_url":format!("{host}/g/repo/-/merge_requests/42"),"draft":false,"state":"opened","author":{"id":8},
                            "reviewers":[{"id":7}],"source_branch":"feat","target_branch":"main","sha":"a".repeat(40),
                            "diff_refs":{"base_sha":"b".repeat(40),"head_sha":"a".repeat(40),"start_sha":"c".repeat(40)}});
                        if seen > 1 {
                            match case {
                                "head" => {
                                    mr["diff_refs"]["head_sha"] = json!("d".repeat(40));
                                    mr["sha"] = json!("d".repeat(40));
                                }
                                "title" => mr["title"] = json!("changed"),
                                "target" => mr["target_branch"] = json!("other"),
                                "reviewer" | "removed-account" => mr["reviewers"] = json!([]),
                                "merged" | "closed" => mr["state"] = json!(case),
                                "draft" => mr["draft"] = json!(true),
                                "foreign" => mr["project_id"] = json!(10),
                                "foreign-closed" => {
                                    mr["target_project_id"] = json!(10);
                                    mr["state"] = json!("closed");
                                }
                                _ => {}
                            }
                        }
                        mr
                    }
                    "/projects/9/merge_requests/42/approvals" => match case {
                        "auto-unknown" => json!({}),
                        "auto-approved" if seen > 1 => json!({"approved_by":[{"user":{"id":7}}]}),
                        _ => json!({"approved_by":[]}),
                    },
                    "/projects/9/merge_requests/42/versions" => json!([v]),
                    "/projects/9/merge_requests/42/versions/91" => {
                        if case == "base" {
                            v["base_commit_sha"] = json!("f".repeat(40));
                        }
                        if case == "start" {
                            v["start_commit_sha"] = json!("f".repeat(40));
                        }
                        if case == "overflow" {
                            v["state"] = json!("overflow");
                        }
                        v["diffs"] =
                            json!([{"old_path":"old","new_path":"new","diff":"@@ -3,2 +4,2 @@\n a\n-b\n+c\n"}]);
                        if case == "unavailable" {
                            v["diffs"] = json!([]);
                        }
                        v
                    }
                    _ => panic!("unexpected {url}"),
                };
                let code = if url.ends_with("/approvals") && case == "auto-server-error" && seen > 1 {
                    500
                } else {
                    200
                };
                req.respond(Response::from_string(body.to_string()).with_status_code(code))
                    .unwrap();
            }
        });
        let api = Api {
            base: &base,
            token: "test",
            client: Client::new(),
        };
        let automatic = case.starts_with("auto").then(|| {
            serde_json::from_value(json!({
            "id":"rule","name":"Review","version":1,"mode":"auto","trigger":"reviewRequested","action":"privateReview",
            "projectIds":["p"],"remoteIds":[9],"where":{"prefix":if case=="auto-prefix"{"fix"}else{"feat"}},
            "profileId":"review","comparePrevious":false,"instructions":"","localTime":""
        })).unwrap()
        });
        let diff = fetch(&api, &scope, "g/repo", 42, &revision, automatic.as_ref())?;
        Ok(json!(diff))
    }

    #[test]
    fn rechecks_auto_approval_and_filters_before_sending() {
        assert!(read_case("auto").is_ok());
        for case in ["auto-unknown", "auto-server-error"] {
            assert_eq!(read_case(case).unwrap_err(), "approval_unknown");
        }
        for case in ["auto-approved", "auto-prefix"] {
            assert_eq!(read_case(case).unwrap_err(), NOT_REQUESTED);
        }
    }
    #[test]
    fn open_has_no_side_effects() {
        let d = read_case("ok").unwrap();
        assert_eq!(d["versionId"], 91);
        assert_eq!(d["files"][0]["lines"][1]["old"], 4);
        assert_eq!(d["files"][0]["lines"][2]["new"], 5);
        assert!(d["omitted"].as_array().unwrap().is_empty());
        assert!(!read_case("overflow").unwrap()["omitted"].as_array().unwrap().is_empty());
    }
    #[test]
    fn unavailable_patch_keeps_verified_metadata_only() {
        let result = read_case("unavailable").unwrap();
        assert_eq!(result["versionId"], 91);
        assert_eq!(result["files"], json!([]));
        assert_eq!(result["omitted"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn head_changed_during_read() {
        for case in [
            "head",
            "base",
            "start",
            "target",
            "title",
            "account",
            "foreign",
            "foreign-closed",
            "removed-account",
        ] {
            assert_eq!(
                read_case(case).unwrap_err(),
                if matches!(case, "account" | "foreign" | "foreign-closed" | "removed-account") {
                    "denied"
                } else {
                    "changed"
                },
                "{case}"
            );
        }
    }
    #[test]
    fn no_longer_requested_is_not_project_denial() {
        for case in ["reviewer", "merged", "closed", "draft"] {
            assert_eq!(read_case(case).unwrap_err(), "not_requested", "{case}");
        }
    }
    #[test]
    fn collapsed_or_binary() {
        let data = json!({"id":3,"real_size":"5","state":"collected","diffs":[
            {"old_path":"f","new_path":"f","collapsed":true,"diff":""},
            {"old_path":"b","new_path":"b","diff":"Binary files differ"},
            {"old_path":"c","new_path":"c","too_large":true},
            {"old_path":"d","new_path":"d","diff":"@@ -0,0 +1,2 @@\n+only one\n"}
        ]});
        let d = project(&data).unwrap();
        assert_eq!(d.omitted.len(), 5);
        assert!(d.files.iter().all(|f| f.lines.is_empty()));
        assert!(project(&json!({"id":2,"state":"collected","diffs":[]})).is_err());
        assert!(parse_lines("@@ -0,0 +1 @@\n+one\n@@ -5 +6 @@\n-two\n+three\n").is_some());
        assert!(parse_lines("@@ -1 +1 @@\n-old\n+new\n@@ -1 +1 @@\n-old\n+new").is_none());
    }
}
