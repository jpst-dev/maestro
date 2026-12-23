//! Detalhes do que o PR pede, para o aviso ao Claude levar o conteúdo e não
//! só o endereço: nome dos checks que falharam
//! com o fim do log, ou os comentários de review com autor e arquivo.
//! Tudo é melhor esforço: o que não der para ler fica de fora.

use std::time::Duration;

use serde_json::Value;

use crate::review::{origin, provider_for};
use crate::{github, gitlab};

const LOG_LINES: usize = 60;
const MAX_CHARS: usize = 12_000;

/// Últimas linhas de um log, sem códigos de cor nem o carimbo de hora do Actions.
pub fn log_tail(text: &str, lines: usize) -> String {
    let clean: Vec<String> = text
        .lines()
        .map(|l| {
            let l = strip_ansi(l);
            // "2026-12-06T16:00:00.1234567Z mensagem"
            let b = l.as_bytes();
            if b.len() > 28 && b[4] == b'-' && b[10] == b'T'
                && let Some((_, rest)) = l.split_once(' ')
            {
                return rest.to_string();
            }
            l
        })
        .filter(|l| !l.trim().is_empty())
        .collect();
    clean[clean.len().saturating_sub(lines)..].join("\n")
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    out
}

fn cut(s: String) -> String {
    if s.chars().count() <= MAX_CHARS {
        return s;
    }
    let kept: String = s.chars().take(MAX_CHARS).collect();
    format!("{kept}\n\n(cortado)")
}

fn text_get(url: &str, header: (&str, String)) -> Option<String> {
    let resp = gitlab::client_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .ok()?
        .get(url)
        .header(header.0, header.1)
        .header("User-Agent", "claude-workspace")
        .send()
        .ok()?;
    resp.status().is_success().then(|| resp.text().ok()).flatten()
}

// ---------- GitHub ----------

fn github_pr(base: &str, token: &str, repo: &str, branch: &str) -> Option<Value> {
    let owner = repo.split('/').next().unwrap_or("");
    let list = github::get(base, token, &format!("/repos/{repo}/pulls?head={}&state=open&per_page=1", github::encode(&format!("{owner}:{branch}")))).ok()?;
    list.as_array()?.first().cloned()
}

pub fn github_ci(base: &str, token: &str, repo: &str, branch: &str) -> String {
    let Some(pr) = github_pr(base, token, repo, branch) else { return String::new() };
    let sha = pr.pointer("/head/sha").and_then(Value::as_str).unwrap_or("");
    let runs = github::get(base, token, &format!("/repos/{repo}/commits/{sha}/check-runs?per_page=100")).unwrap_or(Value::Null);
    let mut out = Vec::new();
    for run in runs.get("check_runs").and_then(Value::as_array).into_iter().flatten() {
        let concl = run.get("conclusion").and_then(Value::as_str).unwrap_or("");
        if !matches!(concl, "failure" | "timed_out" | "action_required" | "startup_failure") {
            continue;
        }
        let name = run.get("name").and_then(Value::as_str).unwrap_or("check");
        let mut part = format!("## Check \"{name}\": {concl}");
        if let Some(url) = run.get("html_url").and_then(Value::as_str) {
            part += &format!("\n{url}");
        }
        for k in ["title", "summary"] {
            if let Some(t) = run.pointer(&format!("/output/{k}")).and_then(Value::as_str).filter(|t| !t.trim().is_empty()) {
                part += &format!("\n{}", t.trim());
            }
        }
        // No Actions, o id do check run é o do job: dá para ler o log (precisa de Actions: leitura).
        let id = run.get("id").and_then(Value::as_u64).unwrap_or(0);
        let is_actions = run.pointer("/app/slug").and_then(Value::as_str) == Some("github-actions");
        if is_actions
            && let Ok(resp) = github::send(base, token, &format!("/repos/{repo}/actions/jobs/{id}/logs"))
            && let Ok(text) = resp.text()
        {
            part += &format!("\n\nFim do log:\n```\n{}\n```", log_tail(&text, LOG_LINES));
        }
        out.push(part);
    }
    out.join("\n\n")
}

pub fn github_review(base: &str, token: &str, repo: &str, branch: &str) -> String {
    let Some(pr) = github_pr(base, token, repo, branch) else { return String::new() };
    let n = pr.get("number").and_then(Value::as_u64).unwrap_or(0);
    let mut out = Vec::new();
    let reviews = github::get(base, token, &format!("/repos/{repo}/pulls/{n}/reviews?per_page=100")).unwrap_or(Value::Null);
    for r in reviews.as_array().into_iter().flatten() {
        let body = r.get("body").and_then(Value::as_str).unwrap_or("").trim();
        if r.get("state").and_then(Value::as_str) == Some("CHANGES_REQUESTED") && !body.is_empty() {
            let who = r.pointer("/user/login").and_then(Value::as_str).unwrap_or("?");
            out.push(format!("## Review de @{who} (mudanças pedidas)\n{body}"));
        }
    }
    let comments = github::get(base, token, &format!("/repos/{repo}/pulls/{n}/comments?per_page=100&sort=created&direction=desc")).unwrap_or(Value::Null);
    for c in comments.as_array().into_iter().flatten().take(20) {
        let s = |p: &str| c.pointer(p).and_then(Value::as_str).unwrap_or("");
        let line = c.get("line").and_then(Value::as_u64).map(|l| format!(":{l}")).unwrap_or_default();
        out.push(format!("## @{} em {}{line}\n{}\n{}", s("/user/login"), s("/path"), s("/body").trim(), s("/html_url")));
    }
    out.join("\n\n")
}

// ---------- GitLab ----------

fn gitlab_ci(base: &str, token: &str, project: &str, mr: &Value) -> String {
    let Some(pipeline) = mr.pointer("/head_pipeline/id").and_then(Value::as_u64) else { return String::new() };
    let p = gitlab::encode(project);
    let jobs = gitlab::get(base, token, &format!("/projects/{p}/pipelines/{pipeline}/jobs?scope[]=failed&per_page=50")).unwrap_or(Value::Null);
    let mut out = Vec::new();
    for job in jobs.as_array().into_iter().flatten() {
        let name = job.get("name").and_then(Value::as_str).unwrap_or("job");
        let stage = job.get("stage").and_then(Value::as_str).unwrap_or("");
        let id = job.get("id").and_then(Value::as_u64).unwrap_or(0);
        let mut part = format!("## Job \"{name}\" ({stage}) falhou\n{}", job.get("web_url").and_then(Value::as_str).unwrap_or(""));
        let url = format!("{}/projects/{p}/jobs/{id}/trace", gitlab::api(base));
        if let Some(text) = text_get(&url, ("PRIVATE-TOKEN", token.to_string())) {
            part += &format!("\n\nFim do log:\n```\n{}\n```", log_tail(&text, LOG_LINES));
        }
        out.push(part);
    }
    out.join("\n\n")
}

fn gitlab_review(base: &str, token: &str, project: &str, mr: &Value) -> String {
    let iid = mr.get("iid").and_then(Value::as_u64).unwrap_or(0);
    let discussions = gitlab::get(base, token, &format!("/projects/{}/merge_requests/{iid}/discussions?per_page=100", gitlab::encode(project))).unwrap_or(Value::Null);
    let mut out = Vec::new();
    for d in discussions.as_array().into_iter().flatten() {
        let notes = d.get("notes").and_then(Value::as_array).cloned().unwrap_or_default();
        let Some(first) = notes.first() else { continue };
        // Só discussões que dá para resolver e ainda estão abertas.
        if !first.get("resolvable").and_then(Value::as_bool).unwrap_or(false) || first.get("resolved").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let path = first.pointer("/position/new_path").and_then(Value::as_str).unwrap_or("");
        let line = first.pointer("/position/new_line").and_then(Value::as_u64).map(|l| format!(":{l}")).unwrap_or_default();
        let thread: Vec<String> = notes
            .iter()
            .map(|n| format!("@{}: {}", n.pointer("/author/username").and_then(Value::as_str).unwrap_or("?"), n.get("body").and_then(Value::as_str).unwrap_or("").trim()))
            .collect();
        // O id do fio vai junto: é por ele que o Claude responde (ferramenta mr_reply).
        let id = d.get("id").and_then(Value::as_str).unwrap_or("");
        out.push(format!(
            "## Discussão{} (fio {id})\n{}",
            if path.is_empty() { String::new() } else { format!(" em {path}{line}") },
            thread.join("\n")
        ));
    }
    out.join("\n\n")
}

/// Detalhes do que o PR da branch pede (`kind` = "ci" ou "changes"), em Markdown.
/// Vazio se não houver o que trazer.
#[tauri::command]
pub async fn review_details(github_url: String, gitlab_url: String, path: String, branch: String, kind: String, expected: Option<gitlab::MrIdentity>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(remote) = origin(&path) else { return Ok(String::new()) };
        let text = match provider_for(&remote, &github_url, &gitlab_url) {
            Some(("github", repo)) => {
                let token = github::stored_token(&github_url)?;
                if kind == "ci" { github_ci(&github_url, &token, &repo, &branch) } else { github_review(&github_url, &token, &repo, &branch) }
            }
            Some((_, project)) => {
                let token = gitlab::stored_token(&gitlab_url)?;
                let expected = expected.ok_or("MR ainda não verificado")?;
                let mr = gitlab::own_open_mr(&gitlab_url, &token, &project, &branch, &expected)?;
                if kind == "ci" { gitlab_ci(&gitlab_url, &token, &project, &mr) } else { gitlab_review(&gitlab_url, &token, &project, &mr) }
            }
            None => String::new(),
        };
        Ok(cut(text))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Grava um texto ao lado dos arquivos da sessão e devolve o caminho, para o
/// Claude ler (o terminal só recebe uma linha).
#[tauri::command]
pub fn session_note(id: String, name: String, text: String) -> Result<String, String> {
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let dir = std::env::temp_dir().join("claude-workspace");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let f = dir.join(format!("{id}.{safe}.md"));
    std::fs::write(&f, text).map_err(|e| e.to_string())?;
    Ok(crate::pty::hook_path(&f, cfg!(windows)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn gitlab_trace_redirect_does_not_read_the_destination() {
        for code in [301, 302, 303, 307, 308] {
            for other_origin in [false, true] {
                let text = gitlab::redirect_probe(code, other_origin, "GET", |base| {
                    text_get(&format!("{base}/jobs/1/trace"), ("PRIVATE-TOKEN", "tok".into()))
                });
                assert!(text.is_none());
            }
        }
    }

    #[test]
    fn fim_do_log_sem_cor_nem_hora() {
        let log = "2026-12-06T16:00:00.1234567Z \u{1b}[31merro\u{1b}[0m: falhou\r\n\n2026-12-06T16:00:01.0000000Z linha 2\nlinha 3";
        assert_eq!(log_tail(log, 2), "linha 2\nlinha 3");
        assert_eq!(log_tail(log, 10), "erro: falhou\nlinha 2\nlinha 3");
        assert!(cut("x".repeat(MAX_CHARS + 5)).ends_with("(cortado)"));
    }

    #[test]
    fn checks_e_comentarios_do_github_simulado() {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let url = req.url().to_string();
                let body = if url.starts_with("/api/v3/repos/jp/app/pulls?head=") {
                    r#"[{"number":7,"head":{"sha":"abc"}}]"#
                } else if url.starts_with("/api/v3/repos/jp/app/commits/abc/check-runs") {
                    r#"{"check_runs":[{"id":99,"name":"test","conclusion":"failure","html_url":"https://gh/run/99","app":{"slug":"github-actions"},"output":{"title":"1 teste falhou","summary":""}},{"id":5,"name":"lint","conclusion":"success"}]}"#
                } else if url == "/api/v3/repos/jp/app/actions/jobs/99/logs" {
                    "2026-12-06T16:00:00.0000000Z npm test\n2026-12-06T16:00:01.0000000Z FAIL src/a.test.ts"
                } else if url.starts_with("/api/v3/repos/jp/app/pulls/7/reviews") {
                    r#"[{"user":{"login":"ana"},"state":"CHANGES_REQUESTED","body":"Faltam testes"}]"#
                } else if url.starts_with("/api/v3/repos/jp/app/pulls/7/comments") {
                    r#"[{"user":{"login":"ana"},"path":"src/a.ts","line":12,"body":"Use const","html_url":"https://gh/c/1"}]"#
                } else {
                    "{}"
                };
                let _ = req.respond(tiny_http::Response::from_string(body));
            }
        });
        let base = format!("http://127.0.0.1:{port}");
        let ci = github_ci(&base, "tok", "jp/app", "feat/x");
        assert!(ci.contains("Check \"test\": failure"), "{ci}");
        assert!(ci.contains("1 teste falhou"));
        assert!(ci.contains("FAIL src/a.test.ts"));
        assert!(!ci.contains("lint"));
        let review = github_review(&base, "tok", "jp/app", "feat/x");
        assert!(review.contains("Review de @ana (mudanças pedidas)\nFaltam testes"));
        assert!(review.contains("@ana em src/a.ts:12\nUse const"));
    }
}
