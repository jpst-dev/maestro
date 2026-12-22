//! Leitura de uma única versão. Os caminhos do diff são texto, nunca caminhos locais.
use super::*;
use serde_json::json;

const INVALID: &str = "incomplete";
const CHANGED: &str = "changed";
const DENIED: &str = "denied";
pub(crate) const UNCONFIRMED: &str = "investigation_unconfirmed";
pub(crate) const APPROVAL_UNKNOWN: &str = "approval_unknown";
pub(crate) const NOT_REQUESTED: &str = "not_requested";

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    #[serde(skip)]
    pub title: String,
    #[serde(skip)]
    pub author: Option<(u64, String)>,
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
        author: None,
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
    metadata_only: bool,
) -> Result<Diff, String> {
    let api_error = |failure| match failure {
        Failure::Temporary if metadata_only => "investigation_temporary".to_owned(),
        other => message(other),
    };
    let get = |path: &str| api.get(path).map_err(api_error);
    let user = || -> Result<(), String> {
        if get("/user")?["id"] != scope.user_id {
            return Err(DENIED.into());
        }
        Ok(())
    };
    user()?;
    let (project_id, name) = api.project(repo).map_err(api_error)?;
    if project_id != scope.project_id {
        return Err(DENIED.into());
    }
    let root = format!("/projects/{project_id}/merge_requests/{iid}");
    let current = || -> Result<(u64, u64, String, String), String> {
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
            mr["author"]["username"].as_str().unwrap_or_default().to_owned(),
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
    if metadata_only {
        if identity.3.trim().is_empty() || current()? != identity {
            return Err(CHANGED.into());
        }
        user()?;
        return Ok(Diff {
            title: identity.2,
            author: Some((identity.1, identity.3)),
            version_id: id,
            files: vec![],
            omitted: vec![],
        });
    }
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
            author: None,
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
    connection_paths(app, scope, Lookup::Diff).map(|(token, repo, _)| (token, repo))
}

type LocalPaths = Vec<std::path::PathBuf>;
#[derive(Clone, Copy)]
enum Lookup<'a> {
    Diff,
    Open,
    Preview,
    Pinned(&'a std::path::Path, &'a str),
}

impl Lookup<'_> {
    fn metadata_only(self) -> bool {
        matches!(self, Self::Preview | Self::Pinned(..))
    }
}

fn connection_paths(
    app: &tauri::AppHandle,
    scope: &Scope,
    lookup: Lookup<'_>,
) -> Result<(String, String, LocalPaths), String> {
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
    select_paths(
        projects.as_array().ok_or(DENIED)?,
        ids,
        scope,
        token,
        lookup,
        crate::review_investigation::origin,
    )
}

fn select_paths(
    projects: &[Value],
    ids: &[Value],
    scope: &Scope,
    token: String,
    lookup: Lookup<'_>,
    isolated_origin: impl Fn(&str) -> Result<String, String>,
) -> Result<(String, String, LocalPaths), String> {
    let base = &scope.instance;
    let edition = &scope.edition;
    let investigating = lookup.metadata_only();
    let selected = projects
        .iter()
        .filter(|p| ids.contains(&p["id"]))
        .filter_map(|p| p["path"].as_str());
    if let Lookup::Pinned(source, expected) = lookup {
        let key = scope_key(edition, base, &token, &expected.to_ascii_lowercase());
        let authorized = || -> Result<(), String> {
            if SCOPES.lock().map_err(|_| DENIED)?.get(&key) != Some(scope) {
                return Err(DENIED.into());
            }
            Ok(())
        };
        authorized()?;
        let is_source = |local: &&str| std::path::Path::new(local) == source;
        let mut reason = DENIED;
        if let Some(local) = selected.clone().find(is_source) {
            let path = isolated_origin(local)
                .ok()
                .and_then(|remote| project_path(&remote, base));
            authorized()?;
            match path {
                Some(path) if path.eq_ignore_ascii_case(expected) => {
                    return Ok((token, expected.to_owned(), vec![local.into()]));
                }
                None => reason = UNCONFIRMED,
                Some(_) => {}
            }
        }
        // A sibling can confirm the diff but must never become this reader's source.
        for local in selected.filter(|p| !is_source(p)) {
            match isolated_origin(local)
                .ok()
                .and_then(|remote| project_path(&remote, base))
            {
                Some(path) if path.eq_ignore_ascii_case(expected) => {
                    reason = "investigation_source";
                    break;
                }
                // An unrecognized alias or unreadable origin cannot prove revocation.
                None => reason = UNCONFIRMED,
                Some(_) => {}
            }
        }
        authorized()?;
        return Err(reason.into());
    }
    let mut matched = None;
    let mut paths = Vec::new();
    let mut failure = DENIED.to_owned();
    for local in selected {
        // Local URL rewrites may disappear under isolated Git. This blocks the
        // reader without revoking a still-valid remote diff.
        let origin = if investigating {
            match isolated_origin(local) {
                Ok(remote) => Some(remote),
                Err(e) => {
                    if failure == DENIED || matches!(e.as_str(), "investigation_git" | "investigation_owner") {
                        failure = e;
                    }
                    continue;
                }
            }
        } else {
            review::origin(local)
        };
        let Some(path) = origin.and_then(|r| project_path(&r, base)) else {
            if matches!(lookup, Lookup::Open) {
                failure = UNCONFIRMED.into();
            } else if investigating && failure == DENIED {
                failure = "investigation_unsafe".into();
            }
            continue;
        };
        let key = scope_key(edition, base, &token, &path.to_ascii_lowercase());
        if SCOPES.lock().map_err(|_| DENIED)?.get(&key) == Some(scope) {
            if !investigating {
                return Ok((token, path, vec![local.into()]));
            }
            matched.get_or_insert(path);
            paths.push(local.into());
        }
    }
    // This check only distinguishes an inconclusive local failure from lost
    // access. Returning a diff still requires the full key and GitLab checks.
    if failure == UNCONFIRMED {
        let credential = credential_key(edition, base, &token);
        if !SCOPES
            .lock()
            .map_err(|_| DENIED)?
            .iter()
            .any(|((key, _), cached)| *key == credential && cached == scope)
        {
            return Err(DENIED.into());
        }
    }
    Ok((token, matched.ok_or(failure)?, paths))
}

pub(crate) fn open(app: &tauri::AppHandle, id: &str, revision: &str) -> Result<Diff, String> {
    load_checked(app, id, revision, None, Lookup::Open).map(|(diff, _, _)| diff)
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
    load_checked(app, id, revision, automatic, Lookup::Diff).map(|(diff, _, _)| diff)
}

pub(crate) fn investigation_target(
    app: &tauri::AppHandle,
    id: &str,
    revision: &str,
    expected: Option<(&std::path::Path, &str)>,
) -> Result<(Diff, String, LocalPaths), String> {
    let lookup = expected.map_or(Lookup::Preview, |(source, project)| Lookup::Pinned(source, project));
    load_checked(app, id, revision, None, lookup)
}

fn common_sources(mut before: LocalPaths, after: &LocalPaths) -> Result<LocalPaths, String> {
    before.retain(|p| after.contains(p));
    if before.is_empty() {
        return Err("investigation_source".into());
    }
    Ok(before)
}

fn confirm_connection(
    token: &str,
    repo: &str,
    latest_token: &str,
    latest_repo: &str,
    metadata_only: bool,
) -> Result<(), String> {
    // GitLab verifies path_with_namespace case-insensitively. Reordering
    // selected copies may change the spelling during a preview.
    let same_repo = latest_repo == repo || (metadata_only && latest_repo.eq_ignore_ascii_case(repo));
    if latest_token != token || !same_repo {
        return Err(DENIED.into());
    }
    Ok(())
}

fn load_checked(
    app: &tauri::AppHandle,
    id: &str,
    revision: &str,
    automatic: Option<&crate::automation_policy::Rule>,
    lookup: Lookup<'_>,
) -> Result<(Diff, String, LocalPaths), String> {
    let metadata_only = lookup.metadata_only();
    let (scope, iid): (Scope, u64) = serde_json::from_str(id).map_err(|_| DENIED)?;
    if iid == 0 || serde_json::to_string(&(&scope, iid)).map_err(|_| DENIED)? != id {
        return Err(DENIED.into());
    }
    let (token, repo, local) = connection_paths(app, &scope, lookup)?;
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
        metadata_only,
    );
    if matches!(&diff, Err(reason) if reason == CHANGED) && api.get("/user").map_err(message)?["id"] != scope.user_id {
        return Err(DENIED.into());
    }
    if let Err(reason) = &diff
        && matches!(reason.as_str(), DENIED | NOT_REQUESTED)
    {
        return Err(reason.clone());
    }
    let latest = connection_paths(app, &scope, lookup)?;
    confirm_connection(&token, &repo, &latest.0, &latest.1, metadata_only)?;
    let diff = diff?;
    let local = if metadata_only {
        common_sources(local, &latest.2)?
    } else {
        local
    };
    Ok((diff, repo, local))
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
                            "web_url":format!("{host}/g/repo/-/merge_requests/42"),"draft":false,"state":"opened","author":{"id":8,"username":"ana"},
                            "reviewers":[{"id":7}],"source_branch":"feat","target_branch":"main","sha":"a".repeat(40),
                            "diff_refs":{"base_sha":"b".repeat(40),"head_sha":"a".repeat(40),"start_sha":"c".repeat(40)}});
                        if seen > 1 {
                            match case {
                                "head" => {
                                    mr["diff_refs"]["head_sha"] = json!("d".repeat(40));
                                    mr["sha"] = json!("d".repeat(40));
                                }
                                "investigation-author" => mr["author"]["username"] = json!("other"),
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
                let code = if case == "investigation-temporary" {
                    503
                } else if case == "investigation-limited" {
                    429
                } else if url.ends_with("/approvals") && case == "auto-server-error" && seen > 1 {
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
            client: Client::builder().timeout(Duration::from_secs(3)).build().unwrap(),
        };
        let automatic = case.starts_with("auto").then(|| {
            serde_json::from_value(json!({
            "id":"rule","name":"Review","version":1,"mode":"auto","trigger":"reviewRequested","action":"privateReview",
            "projectIds":["p"],"remoteIds":[9],"where":{"prefix":if case=="auto-prefix"{"fix"}else{"feat"}},
            "profileId":"review","comparePrevious":false,"instructions":"","localTime":""
        })).unwrap()
        });
        let metadata_only = case.starts_with("investigation");
        let diff = fetch(&api, &scope, "g/repo", 42, &revision, automatic.as_ref(), metadata_only)?;
        if metadata_only {
            assert_eq!(diff.author, Some((8, "ana".into())));
        }
        Ok(json!(diff))
    }

    fn repo_with_origin(remote: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(crate::automation_store::new_id().unwrap());
        std::fs::create_dir(&dir).unwrap();
        for args in [vec!["init", "--template="], vec!["remote", "add", "origin", remote]] {
            assert!(
                crate::hidden_command("git")
                    .args(args)
                    .current_dir(&dir)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
        }
        dir
    }

    #[test]
    fn investigation_shared_credential_does_not_substitute_another_project() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 11,
            project_id: 2,
        };
        let other = Scope {
            project_id: 3,
            ..scope.clone()
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        let other_key = scope_key("me", &scope.instance, &token, "group/other");
        let dir = repo_with_origin("https://example.invalid/group/other.git");
        let projects = [json!({"id":1,"path":dir})];
        let select = |target, mode| {
            select_paths(
                &projects,
                &[json!(1)],
                target,
                token.clone(),
                mode,
                crate::review_investigation::origin,
            )
        };
        SCOPES
            .lock()
            .unwrap()
            .extend([(key, scope.clone()), (other_key, other.clone())]);
        for mode in [Lookup::Open, Lookup::Diff, Lookup::Preview] {
            assert_eq!(select(&other, mode).unwrap().1, "group/other");
            assert_eq!(select(&scope, mode).unwrap_err(), DENIED);
        }
        std::fs::remove_dir_all(dir).unwrap();

        // With an unreadable origin, only the still-authorized project can be inconclusive.
        SCOPES.lock().unwrap().remove(&key);
        assert_eq!(select(&scope, Lookup::Open).unwrap_err(), DENIED);
        assert_eq!(select(&other, Lookup::Open).unwrap_err(), UNCONFIRMED);
        SCOPES.lock().unwrap().remove(&other_key);
    }

    #[test]
    fn investigation_unrecognized_local_origin_is_not_a_gitlab_revocation() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 1,
            project_id: 2,
        };
        let dir = repo_with_origin("team:demo/repo");
        let projects = [json!({"id":"p1","path":dir})];
        let result = select_paths(
            &projects,
            &[json!("p1")],
            &scope,
            "dummy".into(),
            Lookup::Preview,
            crate::review_investigation::origin,
        );
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(result.unwrap_err(), "investigation_unsafe");
        assert_eq!(
            select_paths(
                &projects,
                &[],
                &scope,
                "dummy".into(),
                Lookup::Preview,
                crate::review_investigation::origin
            )
            .unwrap_err(),
            DENIED
        );
    }
    #[test]
    fn investigation_pinned_origin_is_the_only_lookup_and_never_falls_back() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 42,
            project_id: 7,
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        SCOPES.lock().unwrap().insert(key, scope.clone());
        let projects = (0..10)
            .map(|id| json!({"id":id,"path":format!("repo{id}")}))
            .collect::<Vec<_>>();
        let ids = (0..10).map(|id| json!(id)).collect::<Vec<_>>();
        let mode = Lookup::Pinned(std::path::Path::new("repo8"), "group/demo");
        let calls = std::cell::RefCell::new(vec![]);
        let run = |ids: &[Value], token: &str, missing: bool| {
            select_paths(&projects, ids, &scope, token.into(), mode, |p| {
                calls.borrow_mut().push(p.to_owned());
                if missing && p == "repo8" {
                    Err("investigation_unsafe".into())
                } else {
                    Ok("https://example.invalid/group/demo.git".into())
                }
            })
        };
        assert_eq!(run(&ids, &token, false).unwrap().2, LocalPaths::from(["repo8".into()]));
        assert_eq!(calls.take(), ["repo8"]);
        let case = select_paths(&projects, &ids, &scope, token.clone(), mode, |_| {
            Ok("https://example.invalid/Group/Demo.git".into())
        })
        .unwrap();
        assert_eq!(case.1, "group/demo");
        let other = select_paths(&projects, &ids, &scope, token.clone(), mode, |_| {
            Ok("https://example.invalid/group/another.git".into())
        });
        assert_eq!(other.unwrap_err(), DENIED);
        let redirected = select_paths(&projects, &ids, &scope, token.clone(), mode, |p| {
            Ok(if p == "repo8" {
                "https://example.invalid/group/another.git"
            } else {
                "https://example.invalid/group/demo.git"
            }
            .into())
        });
        assert_eq!(redirected.unwrap_err(), "investigation_source");
        assert_eq!(run(&ids, &token, true).unwrap_err(), "investigation_source");
        assert_eq!(calls.take(), ["repo8", "repo0"]);
        assert_eq!(run(&ids, "changed", true).unwrap_err(), DENIED);
        assert_eq!(run(&[], &token, false).unwrap_err(), DENIED);
        assert_eq!(run(&ids[..1], &token, false).unwrap_err(), "investigation_source");
        SCOPES.lock().unwrap().remove(&key);
        assert_eq!(run(&ids, &token, false).unwrap_err(), DENIED);
    }
    #[test]
    fn investigation_unconfirmed_sibling_is_neither_access_nor_revocation() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 11,
            project_id: 2,
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        SCOPES.lock().unwrap().insert(key, scope.clone());
        let projects = [
            json!({"id":1,"path":"fixed"}),
            json!({"id":2,"path":"sibling"}),
            json!({"id":3,"path":"other"}),
        ];
        let mode = Lookup::Pinned(std::path::Path::new("fixed"), "group/demo");
        let check = |ids: &[Value], candidate: Result<&str, &str>| {
            select_paths(&projects, ids, &scope, token.clone(), mode, |p| {
                if p == "sibling" {
                    candidate.map(String::from).map_err(String::from)
                } else {
                    Ok("https://example.invalid/team/other.git".into())
                }
            })
            .unwrap_err()
        };
        for candidate in [
            Err("investigation_owner"),
            Err("investigation_unsafe"),
            Ok("alias:group/demo.git"),
        ] {
            assert_eq!(check(&[json!(2), json!(3)], candidate), "investigation_unconfirmed");
            assert_eq!(check(&[json!(1), json!(2)], candidate), "investigation_unconfirmed");
        }
        assert_eq!(
            check(&[json!(2)], Ok("https://example.invalid/group/demo.git")),
            "investigation_source"
        );
        assert_eq!(check(&[json!(2)], Ok("https://example.invalid/team/other.git")), DENIED);
        assert_eq!(check(&[], Err("investigation_owner")), DENIED);
        SCOPES.lock().unwrap().remove(&key);
        assert_eq!(check(&[json!(2)], Err("investigation_owner")), DENIED);
    }
    #[test]
    fn investigation_unreadable_fixed_origin_needs_a_verified_sibling() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 11,
            project_id: 2,
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        SCOPES.lock().unwrap().insert(key, scope.clone());
        let projects = [json!({"id":1,"path":"fixed"}), json!({"id":2,"path":"sibling"})];
        let mode = Lookup::Pinned(std::path::Path::new("fixed"), "group/demo");
        for fixed in [
            Err("investigation_owner"),
            Err("investigation_unsafe"),
            Ok("alias:group/demo.git"),
        ] {
            let check = |ids: &[Value]| {
                select_paths(&projects, ids, &scope, token.clone(), mode, |p| {
                    if p == "fixed" {
                        fixed.map(String::from).map_err(String::from)
                    } else {
                        Ok("https://example.invalid/group/demo.git".into())
                    }
                })
                .unwrap_err()
            };
            assert_eq!(check(&[json!(1)]), UNCONFIRMED);
            assert_eq!(check(&[json!(1), json!(2)]), "investigation_source");
        }
        SCOPES.lock().unwrap().remove(&key);
    }

    #[test]
    fn investigation_rechecking_an_unreadable_origin_preserves_only_a_valid_scope() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 11,
            project_id: 2,
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        SCOPES.lock().unwrap().insert(key, scope.clone());
        let missing = std::env::temp_dir().join(crate::automation_store::new_id().unwrap());
        let projects = [json!({"id":1,"path":missing})];
        let check = |token: &str, ids: &[Value]| {
            select_paths(&projects, ids, &scope, token.into(), Lookup::Open, |_| unreachable!()).unwrap_err()
        };
        let ids = [json!(1)];
        assert_eq!(check(&token, &ids), UNCONFIRMED);
        assert_eq!(
            select_paths(&projects, &ids, &scope, token.clone(), Lookup::Diff, |_| unreachable!()).unwrap_err(),
            DENIED
        );
        assert_eq!(check("new", &ids), DENIED);
        assert_eq!(check(&token, &[]), DENIED);
        SCOPES.lock().unwrap().remove(&key);
        assert_eq!(check(&token, &ids), DENIED);
    }

    #[test]
    fn investigation_scope_revoked_during_origin_lookup_wins() {
        let scope = Scope {
            edition: "me".into(),
            instance: "https://example.invalid".into(),
            user_id: 11,
            project_id: 2,
        };
        let token = crate::automation_store::new_id().unwrap();
        let key = scope_key("me", &scope.instance, &token, "group/demo");
        let projects = [json!({"id":1,"path":"fixed"}), json!({"id":2,"path":"sibling"})];
        let mode = Lookup::Pinned(std::path::Path::new("fixed"), "group/demo");
        for id in [1, 2] {
            for failure in [false, true] {
                SCOPES.lock().unwrap().insert(key, scope.clone());
                let result = select_paths(&projects, &[json!(id)], &scope, token.clone(), mode, |_| {
                    SCOPES.lock().unwrap().remove(&key);
                    if failure {
                        Err("investigation_owner".into())
                    } else {
                        Ok("https://example.invalid/group/demo.git".into())
                    }
                });
                assert_eq!(result.unwrap_err(), DENIED);
            }
        }
    }
    #[test]
    fn investigation_checks_credentials_and_project_after_the_remote_call() {
        let check = |token: &str, repo: &str, investigating| {
            confirm_connection("original", "group/demo", token, repo, investigating)
        };
        assert!(check("original", "Group/Demo", true).is_ok());
        assert!(check("original", "group/demo", false).is_ok());
        assert_eq!(check("original", "Group/Demo", false).unwrap_err(), DENIED);
        assert_eq!(check("changed", "group/demo", true).unwrap_err(), DENIED);
        assert_eq!(check("original", "group/another", true).unwrap_err(), DENIED);
    }
    #[test]
    fn investigation_preview_retains_only_common_sources_in_original_order() {
        let paths = |names: &[&str]| names.iter().map(std::path::PathBuf::from).collect::<LocalPaths>();
        assert_eq!(
            common_sources(paths(&["a", "b", "c"]), &paths(&["c", "a", "d"])).unwrap(),
            paths(&["a", "c"])
        );
        assert_eq!(
            common_sources(paths(&["a"]), &paths(&["b"])).unwrap_err(),
            "investigation_source"
        );
    }
    #[test]
    fn investigation_network_errors_are_distinct_from_malformed_metadata() {
        assert_eq!(
            read_case("investigation-temporary").unwrap_err(),
            "investigation_temporary"
        );
        assert_eq!(read_case("investigation-limited").unwrap_err(), "limited");
        assert_eq!(message(Failure::Invalid), "incomplete");
    }
    #[test]
    fn investigation_confirms_author_without_downloading_patch() {
        let result = read_case("investigation").unwrap();
        assert_eq!(result["versionId"], 91);
        assert_eq!(result["files"], json!([]));
        assert_eq!(read_case("investigation-author").unwrap_err(), "changed");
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
