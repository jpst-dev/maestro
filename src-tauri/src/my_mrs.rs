//! Os MRs que a pessoa abriu no GitLab, para a página de MRs. Só leitura.
use crate::{
    gitlab::{self, change_of, detail, encode, get},
    incoming::review_diff,
    review::{ChangeRequest, Ci},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Um MR aberto sem tarefa neste computador.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LooseMr {
    /// Projeto do app com o mesmo remoto, se houver.
    pub local_project_id: Option<String>,
    pub change: ChangeRequest,
}

#[derive(Serialize, Debug)]
pub struct LooseMrs {
    pub list: Vec<LooseMr>,
    /// Há mais MRs do que o app lê, ou algum não pôde ser lido.
    pub partial: bool,
}

#[derive(Deserialize)]
pub struct LocalProject {
    pub id: String,
    pub path: String,
}

/// Cada MR sem tarefa custa três ou quatro leituras.
const MAX_LOOSE: usize = 20;

/// `https://gitlab/grupo/repo/-/merge_requests/7` vira `grupo/repo`.
fn project_of<'a>(base: &str, item: &'a Value) -> Option<&'a str> {
    let rest = item["web_url"].as_str()?.strip_prefix(base.trim_end_matches('/'))?.strip_prefix('/')?;
    rest.split_once("/-/merge_requests/").map(|(project, _)| project).filter(|p| !p.is_empty())
}

/// Os MRs abertos da pessoa, menos os que já têm tarefa (`skip`: "grupo/repo!7").
fn loose(base: &str, token: &str, skip: &[String], locals: &[(String, String)]) -> Result<LooseMrs, String> {
    let rows = match get(base, token, "/merge_requests?scope=created_by_me&state=opened&order_by=updated_at&sort=desc&per_page=100")? {
        Value::Array(rows) => rows,
        _ => return Err("Lista de MRs inválida".into()),
    };
    let known = |project: &str, item: &Value| {
        skip.iter().any(|s| s.eq_ignore_ascii_case(&format!("{project}!{}", item["iid"])))
    };
    let pending: Vec<_> = rows.iter()
        .filter_map(|item| project_of(base, item).map(|project| (project, item)))
        .filter(|(project, item)| !known(project, item))
        .collect();
    let mut partial = rows.len() == 100 || pending.len() > MAX_LOOSE;
    let mut list = Vec::new();
    for chunk in pending[..pending.len().min(MAX_LOOSE)].chunks(4) {
        let read: Vec<_> = std::thread::scope(|scope| {
            let jobs: Vec<_> = chunk.iter().map(|(project, item)| {
                scope.spawn(move || {
                    let branch = item["source_branch"].as_str().unwrap_or("");
                    detail(base, token, project, item, branch, true, false).map(|found| change_of(base, token, project, found))
                })
            }).collect();
            jobs.into_iter().map(|job| job.join().unwrap_or_else(|_| Err("Leitura interrompida".into()))).collect()
        });
        for ((project, _), change) in chunk.iter().zip(read) {
            match change {
                // Fechado ou mergeado entre a lista e a leitura: não é mais um MR aberto.
                Ok(change) if change.state == "open" => list.push(LooseMr {
                    local_project_id: locals.iter().find(|(_, repo)| repo.eq_ignore_ascii_case(project)).map(|(id, _)| id.clone()),
                    change,
                }),
                Ok(_) => {}
                Err(_) => partial = true,
            }
        }
    }
    Ok(LooseMrs { list, partial })
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Reviewer {
    pub name: String,
    /// "approved", "requested_changes", "reviewed"… `None` quando o GitLab não diz.
    pub state: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Note {
    pub id: u64,
    pub author: String,
    pub mine: bool,
    pub body: String,
    pub at: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Talk {
    pub id: String,
    pub path: Option<String>,
    pub line: Option<u64>,
    /// "new" ou "old": de que lado do diff é a linha.
    pub side: &'static str,
    /// Comentário solto não se resolve.
    pub resolvable: bool,
    pub resolved: bool,
    pub notes: Vec<Note>,
    pub last_note_version: Option<String>,
    pub web_url: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pipeline {
    pub id: u64,
    pub ci: Ci,
    pub sha: String,
    pub at: String,
    pub web_url: String,
}

/// O MR por inteiro. `None` na parte que o GitLab não entregou.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MrPage {
    pub head_sha: String,
    pub title: String,
    pub description: String,
    pub author: String,
    pub source_branch: String,
    pub target_branch: String,
    pub created_at: String,
    pub updated_at: String,
    pub reviewers: Vec<Reviewer>,
    /// Até 100: acima disso, `100` quer dizer "100 ou mais".
    pub commits: Option<usize>,
    pub talks: Option<Vec<Talk>>,
    pub pipelines: Option<Vec<Pipeline>>,
    pub diff: Option<review_diff::Diff>,
}

/// As conversas do MR, sem os avisos do sistema, com as abertas primeiro.
fn talks(discussions: &[Value], me: u64, mr_url: &str) -> Vec<Talk> {
    let mut out: Vec<Talk> = discussions.iter().filter_map(|d| {
        let notes: Vec<&Value> = d["notes"].as_array()?.iter().filter(|n| n["system"] != true).collect();
        let first = *notes.first()?;
        let pos = &first["position"];
        let text = |v: &Value| v.as_str().filter(|t| !t.is_empty()).map(String::from);
        let new_line = pos["new_line"].as_u64();
        Some(Talk {
            id: d["id"].as_str().unwrap_or("").into(),
            path: text(&pos["new_path"]).or_else(|| text(&pos["old_path"])),
            line: new_line.or_else(|| pos["old_line"].as_u64()),
            side: if new_line.is_some() { "new" } else { "old" },
            resolvable: notes.iter().any(|n| n["resolvable"] == true),
            resolved: !notes.iter().any(|n| n["resolvable"] == true && n["resolved"] != true),
            last_note_version: gitlab::note_version(notes.last()?),
            web_url: first["id"].as_u64().map_or_else(|| mr_url.into(), |id| format!("{mr_url}#note_{id}")),
            notes: notes.iter().map(|n| Note {
                id: n["id"].as_u64().unwrap_or(0),
                author: gitlab::person(&n["author"]).unwrap_or_default(),
                mine: me > 0 && n["author"]["id"].as_u64() == Some(me),
                body: n["body"].as_str().unwrap_or("").trim().into(),
                at: n["created_at"].as_str().unwrap_or("").into(),
            }).collect(),
        })
    }).collect();
    out.sort_by_key(|t| !t.resolvable || t.resolved);
    out
}

fn page(base: &str, token: &str, project: &str, iid: u64) -> Result<MrPage, String> {
    let root = format!("/projects/{}/merge_requests/{iid}", encode(project));
    let mr = get(base, token, &root)?;
    let (me, _) = gitlab::account(base, token, false);
    // O MR de um colega abre na revisão, que tem as próprias regras de acesso.
    if me == 0 || mr["author"]["id"].as_u64() != Some(me) {
        return Err("Este MR não é da conta conectada no GitLab".into());
    }
    let s = |k: &str| mr[k].as_str().unwrap_or("").to_string();
    let (head_sha, web_url) = (s("sha"), s("web_url"));
    let read = |path: &str| get(base, token, &format!("{root}{path}")).ok();
    let list = |path: &str| read(path).and_then(|v| v.as_array().cloned());
    let diff = || {
        let versions = list("/versions?per_page=1")?;
        // O diff de outra versão mostraria linhas que não existem mais.
        let version = versions.first().filter(|v| !head_sha.is_empty() && v["head_commit_sha"] == head_sha)?;
        review_diff::project(&read(&format!("/versions/{}", version["id"].as_u64()?))?).ok()
    };
    let (reviewers, commits, talks, pipelines, diff) = std::thread::scope(|scope| {
        let reviewers = scope.spawn(|| list("/reviewers"));
        let commits = scope.spawn(|| list("/commits?per_page=100"));
        let threads = scope.spawn(|| gitlab::discussions(base, token, project, iid).ok());
        let pipelines = scope.spawn(|| list("/pipelines?per_page=20"));
        let diff = scope.spawn(diff);
        (
            reviewers.join().unwrap_or(None), commits.join().unwrap_or(None), threads.join().unwrap_or(None),
            pipelines.join().unwrap_or(None), diff.join().unwrap_or(None),
        )
    });
    let named = |user: &Value, state: Option<&str>| gitlab::person(user).map(|name| Reviewer { name, state: state.map(String::from) });
    Ok(MrPage {
        reviewers: match reviewers {
            Some(list) => list.iter().filter_map(|r| named(&r["user"], r["state"].as_str())).collect(),
            None => mr["reviewers"].as_array().map(|a| a.iter().filter_map(|r| named(r, None)).collect()).unwrap_or_default(),
        },
        title: s("title"),
        description: s("description"),
        author: gitlab::person(&mr["author"]).unwrap_or_default(),
        source_branch: s("source_branch"),
        target_branch: s("target_branch"),
        created_at: s("created_at"),
        updated_at: s("updated_at"),
        commits: commits.map(|c| c.len()),
        talks: talks.map(|d| self::talks(&d, me, &web_url)),
        pipelines: pipelines.map(|p| p.iter().map(|x| Pipeline {
            id: x["id"].as_u64().unwrap_or(0),
            ci: gitlab::ci_of(x["status"].as_str().unwrap_or("")),
            sha: x["sha"].as_str().unwrap_or("").into(),
            at: x["created_at"].as_str().unwrap_or("").into(),
            web_url: x["web_url"].as_str().unwrap_or("").into(),
        }).collect()),
        diff,
        head_sha,
    })
}

/// MRs abertos da conta conectada que ainda não têm tarefa aqui.
#[tauri::command]
pub async fn my_loose_mrs(gitlab_url: String, projects: Vec<LocalProject>, skip: Vec<String>) -> Result<LooseMrs, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let locals: Vec<_> = projects.into_iter().filter_map(|p| {
            let remote = crate::review::origin(&p.path).filter(|r| gitlab::matches_instance(r, &gitlab_url))?;
            gitlab::parse_remote(&remote).map(|(_, repo)| (p.id, repo))
        }).collect();
        loose(&gitlab_url, &gitlab::stored_token(&gitlab_url)?, &skip, &locals)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Um MR da própria pessoa: descrição, conversas, diff, commits e pipelines.
#[tauri::command]
pub async fn my_mr_page(gitlab_url: String, project: String, iid: u64) -> Result<MrPage, String> {
    tauri::async_runtime::spawn_blocking(move || page(&gitlab_url, &gitlab::stored_token(&gitlab_url)?, &project, iid))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitlab::MrRole;
    use serde_json::json;

    /// GitLab simulado: o que não estiver em `routes` responde 404.
    fn server(routes: impl Fn(&str, &str) -> Option<Value> + Send + 'static) -> String {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let url = base.clone();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let path = req.url().trim_start_matches("/api/v4").to_string();
                let (code, body) = routes(&path, &url).map_or((404, "{}".into()), |v| (200, v.to_string()));
                let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code));
            }
        });
        base
    }

    fn mr(base: &str, project: &str, iid: u64) -> Value {
        json!({"iid":iid, "title":"Ajuste no log", "state":"opened", "draft":false, "has_conflicts":false,
            "web_url":format!("{base}/{project}/-/merge_requests/{iid}"), "description":"O **porquê**.",
            "source_branch":"ajuste-log", "target_branch":"develop", "author":{"id":7,"name":"Ana"},
            "project_id":17, "source_project_id":17, "target_project_id":17, "user_notes_count":0,
            "detailed_merge_status":"mergeable", "sha":"a".repeat(40), "created_at":"c", "updated_at":"u",
            "reviewers":[{"name":"Paula"}], "head_pipeline":{"sha":"a".repeat(40),"status":"success"}})
    }

    #[test]
    fn lists_only_open_mrs_without_a_task() {
        let base = server(|path, base| match path {
            "/user" => Some(json!({"id":7,"username":"ana"})),
            p if p.starts_with("/merge_requests?scope=created_by_me&state=opened") =>
                Some(json!([mr(base, "g/api", 1), mr(base, "g/web", 2), mr(base, "g/api", 3), mr(base, "g/api", 4)])),
            "/projects/g%2Fapi/merge_requests/3" => Some(mr(base, "g/api", 3)),
            // Entrou entre a lista e a leitura.
            "/projects/g%2Fapi/merge_requests/4" => {
                let mut merged = mr(base, "g/api", 4);
                merged["state"] = "merged".into();
                Some(merged)
            }
            _ => None,
        });
        let locals = [("p1".to_string(), "G/api".to_string())];
        let found = loose(&base, "tok", &["g/API!1".into()], &locals).unwrap();
        assert_eq!(found.list.len(), 1);
        let one = &found.list[0];
        assert_eq!((one.change.number, one.local_project_id.as_deref()), (3, Some("p1")));
        assert_eq!(one.change.gitlab.as_ref().unwrap().role, MrRole::Own);
        assert_eq!((one.change.ci, one.change.reviewers.as_slice()), (Ci::Passed, ["Paula".to_string()].as_slice()));
        // O MR 2 não respondeu: a lista diz que está incompleta em vez de escondê-lo.
        assert!(found.partial);
    }

    #[test]
    fn page_and_board_bind_replies_to_the_same_complete_last_note() {
        let version = |body: Value, updated: &str| {
            let discussions = [json!({"id":"d1","notes":[
                {"id":1,"body":"Primeira fala","resolvable":true,"resolved":false},
                {"id":2,"body":body,"updated_at":updated,"author":{"id":8,"username":"marina"}},
                {"id":3,"body":"Registro do sistema","system":true}
            ]})];
            let page = serde_json::to_value(&talks(&discussions, 7, "")[0]).unwrap();
            let board = serde_json::to_value(&gitlab::open_threads(&discussions, Some("ana"), "")[0]).unwrap();
            assert_eq!(board["lastNote"], 2);
            assert_eq!(page["lastNoteVersion"], board["lastNoteVersion"]);
            page["lastNoteVersion"].clone()
        };
        let long = "x".repeat(700);
        let before = version(json!(long), "t1");
        assert!(before.is_string());
        assert_ne!(before, version(json!(format!("{long} editado")), "t1"));
        assert_ne!(before, version(json!(format!("{long} ")), "t1"));
        assert_ne!(before, version(json!(long), "t2"));
        assert_eq!(version(Value::Null, "t1"), Value::Null);
    }

    #[test]
    fn reads_the_whole_mr_and_keeps_going_without_a_part() {
        let base = server(|path, base| {
            let rest = path.strip_prefix("/projects/g%2Fapi/merge_requests/3");
            match (path, rest) {
                ("/user", _) => Some(json!({"id":7})),
                (_, Some("")) => Some(mr(base, "g/api", 3)),
                (_, Some("/reviewers")) => Some(json!([{"user":{"name":"Paula"},"state":"approved"}])),
                (_, Some("/commits?per_page=100")) => Some(json!([{}, {}])),
                (_, Some("/versions?per_page=1")) => Some(json!([{"id":5,"head_commit_sha":"a".repeat(40)}])),
                (_, Some("/versions/5")) => Some(json!({"id":5,"state":"collected","real_size":"1","diffs":[
                    {"old_path":"a.cs","new_path":"a.cs","diff":"@@ -1,2 +1,2 @@\n um\n-dois\n+três\n"}]})),
                (_, Some("/discussions?per_page=100&page=1")) => Some(json!([
                    {"id":"sys","notes":[{"id":1,"system":true,"body":"mudou"}]},
                    {"id":"solto","notes":[{"id":2,"body":"Bom","author":{"name":"Rafa"},"resolvable":false}]},
                    {"id":"feito","notes":[{"id":3,"body":"ok","resolvable":true,"resolved":true}]},
                    {"id":"aberto","notes":[
                        {"id":4,"body":" Trate o nulo ","author":{"id":9,"name":"Marina"},"created_at":"x","resolvable":true,"resolved":false,"position":{"new_path":"a.cs","new_line":2}},
                        {"id":5,"body":"Feito","author":{"id":7,"name":"Ana"},"resolvable":true,"resolved":false}]},
                ])),
                _ => None,
            }
        });
        let page = page(&base, "tok", "g/api", 3).unwrap();
        assert_eq!((page.author.as_str(), page.description.as_str(), page.commits), ("Ana", "O **porquê**.", Some(2)));
        assert_eq!(page.reviewers, [Reviewer { name: "Paula".into(), state: Some("approved".into()) }]);
        assert_eq!(page.diff.unwrap().files[0].lines.len(), 3);
        assert!(page.pipelines.is_none());
        let talks = page.talks.unwrap();
        assert_eq!(talks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["aberto", "solto", "feito"]);
        let open = &talks[0];
        assert_eq!((open.path.as_deref(), open.line, open.side, open.resolved), (Some("a.cs"), Some(2), "new", false));
        assert_eq!((open.notes[0].body.as_str(), open.notes[0].mine, open.notes[1].mine), ("Trate o nulo", false, true));
        assert!(open.web_url.ends_with("/g/api/-/merge_requests/3#note_4"));
    }

    #[test]
    fn a_colleagues_mr_or_an_old_diff_is_not_shown() {
        let base = server(|path, base| {
            let mut found = mr(base, "g/api", 3);
            match path {
                "/user" => Some(json!({"id":7})),
                "/projects/g%2Fapi/merge_requests/3" => Some(found),
                "/projects/g%2Fapi/merge_requests/3/versions?per_page=1" => Some(json!([{"id":5,"head_commit_sha":"b".repeat(40)}])),
                "/projects/g%2Fapi/merge_requests/9" => {
                    found["author"]["id"] = 9.into();
                    Some(found)
                }
                _ => None,
            }
        });
        let own = page(&base, "tok", "g/api", 3).unwrap();
        assert!(own.diff.is_none());
        // Sem a rota de revisores, valem os nomes do próprio MR.
        assert_eq!(own.reviewers, [Reviewer { name: "Paula".into(), state: None }]);
        assert!(page(&base, "tok", "g/api", 9).unwrap_err().contains("não é da conta"));
    }
}
