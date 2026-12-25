//! Builds da branch fora do GitHub/GitLab: TeamCity e Jenkins. O Jenkins pode
//! publicar o resultado no MR (pipeline externo, lido em `gitlab.rs`), mas o
//! TeamCity não publica; por isso o quadro também pergunta direto a eles, pela
//! branch da sessão.
//!
//! Só leitura: TeamCity com token de acesso (Bearer), Jenkins com usuário +
//! API token (Basic). Os dois ficam no cofre do sistema, nunca em arquivo.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::details::log_tail;
use crate::gitlab::{encode, host_of, TokenInfo};
use crate::review::Ci;

const TEAMCITY_SERVICE: &str = "claude-workspace-teamcity";
const JENKINS_SERVICE: &str = "claude-workspace-jenkins";
const LOG_LINES: usize = 60;
/// Quantos builds recentes de um job comum (sem multibranch) olhar atrás da branch.
const JENKINS_SCAN: usize = 30;

/// Último build de uma configuração (TeamCity) ou job (Jenkins) para a branch.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Build {
    /// "teamcity" ou "jenkins"
    pub provider: &'static str,
    /// O que a pessoa configurou no projeto (id da configuração ou caminho do job).
    pub config: String,
    /// Nome para mostrar.
    pub name: String,
    /// Identifica o build: id no TeamCity, URL do build no Jenkins.
    pub id: String,
    pub number: String,
    pub ci: Ci,
    pub web_url: String,
    /// Commit construído, quando o servidor informa.
    pub revision: Option<String>,
    /// Resumo do servidor ("Tests failed: 3 (1 new)").
    pub status_text: Option<String>,
}

/// O que o quadro recebe: os builds achados e o primeiro erro, se houve.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Builds {
    pub builds: Vec<Build>,
    pub error: Option<String>,
}

/// Referência a um build que falhou, para buscar os detalhes.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BuildRef {
    pub provider: String,
    pub id: String,
    pub name: String,
    pub web_url: String,
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())
}

fn base(url: &str) -> &str {
    url.trim().trim_end_matches('/')
}

// ---------- TeamCity ----------

fn tc_send(base_url: &str, token: &str, path: &str) -> Result<reqwest::blocking::Response, String> {
    let resp = client()?
        .get(format!("{}{path}", base(base_url)))
        .bearer_auth(token)
        .header("Accept", "application/json")
        .send()
        .map_err(|e| format!("Não foi possível falar com o TeamCity: {e}"))?;
    match resp.status().as_u16() {
        200 => Ok(resp),
        401 => Err("Token do TeamCity inválido ou vencido".into()),
        403 => Err("O TeamCity recusou: o token não vê este projeto".into()),
        404 => Err("Não encontrado no TeamCity (confira o id da configuração)".into()),
        code => Err(format!("TeamCity respondeu {code}")),
    }
}

fn tc_get(base_url: &str, token: &str, path: &str) -> Result<Value, String> {
    tc_send(base_url, token, path)?.json().map_err(|e| e.to_string())
}

pub fn teamcity_info(base_url: &str, token: &str) -> Result<TokenInfo, String> {
    let me = tc_get(base_url, token, "/app/rest/users/current")?;
    let s = |k: &str| me.get(k).and_then(Value::as_str).map(String::from);
    Ok(TokenInfo { username: s("username"), name: s("name"), scopes: vec![], expires_at: None })
}

/// Estado do build do TeamCity no formato comum.
fn tc_ci(build: &Value) -> Ci {
    let state = build.get("state").and_then(Value::as_str).unwrap_or("");
    if state == "running" || state == "queued" {
        return Ci::Running;
    }
    match build.get("status").and_then(Value::as_str).unwrap_or("") {
        "SUCCESS" => Ci::Passed,
        "FAILURE" | "ERROR" => Ci::Failed,
        _ => Ci::None,
    }
}

const TC_FIELDS: &str = "build(id,number,status,state,webUrl,statusText,buildTypeId,buildType(name),revisions(revision(version)))";

fn tc_find(base_url: &str, token: &str, config: &str, branch: &str) -> Result<Option<Value>, String> {
    let scope = if config.is_empty() { String::new() } else { format!("buildType:(id:{config}),") };
    // O nome lógico depende do branch spec: "feature/x" ou "refs/heads/feature/x".
    for name in [branch.to_string(), format!("refs/heads/{branch}")] {
        let locator = format!("{scope}branch:(name:{name}),defaultFilter:false,running:any,canceled:false,personal:false,count:1");
        let list = tc_get(base_url, token, &format!("/app/rest/builds?locator={}&fields={}", encode(&locator), encode(TC_FIELDS)))?;
        if let Some(b) = list.get("build").and_then(Value::as_array).and_then(|a| a.first()) {
            return Ok(Some(b.clone()));
        }
    }
    Ok(None)
}

pub fn teamcity_build(base_url: &str, token: &str, config: &str, branch: &str) -> Result<Option<Build>, String> {
    let Some(b) = tc_find(base_url, token, config.trim(), branch)? else { return Ok(None) };
    let s = |p: &str| b.pointer(p).and_then(Value::as_str).map(String::from);
    let id = b.get("id").map(|v| v.to_string().trim_matches('"').to_string()).unwrap_or_default();
    Ok(Some(Build {
        provider: "teamcity",
        config: config.trim().to_string(),
        name: s("/buildType/name").or_else(|| s("/buildTypeId")).unwrap_or_else(|| config.trim().to_string()),
        id,
        number: s("/number").unwrap_or_default(),
        ci: tc_ci(&b),
        web_url: s("/webUrl").unwrap_or_default(),
        revision: s("/revisions/revision/0/version"),
        status_text: s("/statusText"),
    }))
}

/// Testes que falharam e o fim do log de um build do TeamCity.
pub fn teamcity_details(base_url: &str, token: &str, b: &BuildRef) -> String {
    let mut part = format!("## TeamCity \"{}\" falhou\n{}", b.name, b.web_url);
    let locator = encode(&format!("build:(id:{}),status:FAILURE,count:20", b.id));
    let tests = tc_get(base_url, token, &format!("/app/rest/testOccurrences?locator={locator}&fields=testOccurrence(name,details)")).unwrap_or(Value::Null);
    let failed: Vec<String> = tests
        .get("testOccurrence")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|t| {
            let name = t.get("name").and_then(Value::as_str).unwrap_or("teste");
            let details: String = t.get("details").and_then(Value::as_str).unwrap_or("").lines().take(8).collect::<Vec<_>>().join("\n");
            if details.trim().is_empty() { format!("- {name}") } else { format!("- {name}\n```\n{details}\n```") }
        })
        .collect();
    if !failed.is_empty() {
        part += &format!("\n\nTestes que falharam:\n{}", failed.join("\n"));
    }
    if let Ok(resp) = tc_send(base_url, token, &format!("/downloadBuildLog.html?buildId={}", encode(&b.id)))
        && let Ok(text) = resp.text()
    {
        part += &format!("\n\nFim do log:\n```\n{}\n```", log_tail(&text, LOG_LINES));
    }
    part
}

// ---------- Jenkins ----------

/// Segmentos do job a partir do que a pessoa escreveu: `pasta/job`,
/// `pasta/job/job` ou a URL inteira (`https://jenkins/job/pasta/job/core/`).
pub fn job_segments(input: &str) -> Vec<String> {
    let s = input.trim();
    let s = s.split_once("://").map(|(_, r)| r.split_once('/').map(|(_, p)| p).unwrap_or("")).unwrap_or(s);
    let s = s.trim_matches('/');
    if s.starts_with("job/") || s.contains("/job/") {
        let after = s.split_once("job/").map(|(_, r)| r).unwrap_or(s);
        after.split("/job/").map(|x| x.trim_matches('/').to_string()).filter(|x| !x.is_empty()).collect()
    } else {
        s.split('/').map(String::from).filter(|x| !x.is_empty()).collect()
    }
}

/// Caminho de URL do job: `/job/a/job/b`.
fn job_url(segments: &[String]) -> String {
    segments.iter().map(|s| format!("/job/{}", encode(s))).collect()
}

fn jk_send(base_url: &str, auth: &str, url: &str) -> Result<reqwest::blocking::Response, String> {
    let (user, token) = auth.split_once(':').unwrap_or(("", auth));
    let full = match reqwest::Url::parse(url) {
        // O endereço que o Jenkins dá para um build pode ser de outro servidor: a senha só vai para o configurado.
        Ok(given) => {
            let mut own = reqwest::Url::parse(base(base_url)).map_err(|_| "Endereço do Jenkins inválido")?;
            own.set_path(given.path());
            own.set_query(given.query());
            own.to_string()
        }
        Err(_) => format!("{}{url}", base(base_url)),
    };
    let resp = client()?
        .get(full)
        .basic_auth(user, Some(token))
        .send()
        .map_err(|e| format!("Não foi possível falar com o Jenkins: {e}"))?;
    match resp.status().as_u16() {
        200 => Ok(resp),
        401 => Err("Usuário ou API token do Jenkins inválido".into()),
        403 => Err("O Jenkins recusou: sem permissão de leitura neste job".into()),
        404 => Err("Não encontrado no Jenkins".into()),
        code => Err(format!("Jenkins respondeu {code}")),
    }
}

fn jk_get(base_url: &str, auth: &str, url: &str) -> Result<Value, String> {
    jk_send(base_url, auth, url)?.json().map_err(|e| e.to_string())
}

pub fn jenkins_info(base_url: &str, auth: &str) -> Result<TokenInfo, String> {
    let me = jk_get(base_url, auth, "/whoAmI/api/json")?;
    if me.get("anonymous").and_then(Value::as_bool).unwrap_or(false) || me.get("authenticated").and_then(Value::as_bool) == Some(false) {
        return Err("O Jenkins não reconheceu o usuário e o token".into());
    }
    let name = me.get("name").and_then(Value::as_str).map(String::from);
    Ok(TokenInfo { username: name.clone(), name, scopes: vec![], expires_at: None })
}

fn jk_ci(build: &Value) -> Ci {
    if build.get("building").and_then(Value::as_bool).unwrap_or(false) {
        return Ci::Running;
    }
    match build.get("result").and_then(Value::as_str).unwrap_or("") {
        "SUCCESS" => Ci::Passed,
        // UNSTABLE no Jenkins quase sempre é teste falhando.
        "FAILURE" | "UNSTABLE" => Ci::Failed,
        _ => Ci::None,
    }
}

/// O build foi da branch? Olha o git (`origin/feature/x`) e os parâmetros (BRANCH=feature/x).
fn jk_built_branch(build: &Value, branch: &str) -> bool {
    let matches = |v: &str| {
        let v = v.trim();
        v == branch || v.ends_with(&format!("/{branch}")) && (v.starts_with("origin/") || v.starts_with("refs/"))
    };
    for action in build.get("actions").and_then(Value::as_array).into_iter().flatten() {
        for b in action.pointer("/lastBuiltRevision/branch").and_then(Value::as_array).into_iter().flatten() {
            if b.get("name").and_then(Value::as_str).is_some_and(matches) {
                return true;
            }
        }
        for p in action.get("parameters").and_then(Value::as_array).into_iter().flatten() {
            if p.get("value").and_then(Value::as_str).is_some_and(matches) {
                return true;
            }
        }
    }
    false
}

fn jk_revision(build: &Value) -> Option<String> {
    build
        .get("actions")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|a| a.pointer("/lastBuiltRevision/SHA1").and_then(Value::as_str).map(String::from))
}

const JK_TREE: &str = "number,result,building,url,fullDisplayName,description,actions[parameters[name,value],lastBuiltRevision[SHA1,branch[name]]]";

pub fn jenkins_build(base_url: &str, auth: &str, job: &str, branch: &str) -> Result<Option<Build>, String> {
    let segs = job_segments(job);
    if segs.is_empty() {
        return Ok(None);
    }
    let path = job_url(&segs);
    // Multibranch: cada branch é um job filho, com "/" virando %2F no nome.
    let child = format!("{path}/job/{}/lastBuild/api/json?tree={}", encode(&encode(branch)), encode(JK_TREE));
    let build = match jk_get(base_url, auth, &child) {
        Ok(b) => Some(b),
        Err(e) if e.starts_with("Não encontrado") => {
            // Job comum: procura entre os últimos builds o que foi desta branch.
            let tree = format!("builds[{JK_TREE}]{{0,{JENKINS_SCAN}}}");
            let list = jk_get(base_url, auth, &format!("{path}/api/json?tree={}", encode(&tree)))?;
            list.get("builds").and_then(Value::as_array).and_then(|a| a.iter().find(|b| jk_built_branch(b, branch)).cloned())
        }
        Err(e) => return Err(e),
    };
    let Some(b) = build else { return Ok(None) };
    let url = b.get("url").and_then(Value::as_str).unwrap_or("").to_string();
    Ok(Some(Build {
        provider: "jenkins",
        config: job.trim().to_string(),
        name: segs.join("/"),
        id: url.clone(),
        number: b.get("number").map(|n| n.to_string()).unwrap_or_default(),
        ci: jk_ci(&b),
        web_url: url,
        revision: jk_revision(&b),
        status_text: b.get("description").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(String::from),
    }))
}

/// Fim do log de um build do Jenkins (o console inteiro tem pouca coisa útil no começo).
pub fn jenkins_details(base_url: &str, auth: &str, b: &BuildRef) -> String {
    let mut part = format!("## Jenkins \"{}\" falhou\n{}", b.name, b.web_url);
    let url = format!("{}/consoleText", b.id.trim_end_matches('/'));
    if let Ok(resp) = jk_send(base_url, auth, &url)
        && let Ok(text) = resp.text()
    {
        part += &format!("\n\nFim do log:\n```\n{}\n```", log_tail(&text, LOG_LINES));
    }
    part
}

// ---------- Cofre e comandos ----------

fn entry(service: &str, base_url: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, &host_of(base_url)).map_err(|e| e.to_string())
}

fn stored(service: &str, base_url: &str, name: &str) -> Result<String, String> {
    if base(base_url).is_empty() {
        return Err(format!("Conecte o {name} nas Configurações"));
    }
    entry(service, base_url)?.get_password().map_err(|_| format!("Conecte o {name} nas Configurações"))
}

fn forget(service: &str, base_url: &str) -> Result<(), String> {
    match entry(service, base_url)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Builds da branch nas configurações (TeamCity) e jobs (Jenkins) do projeto.
pub fn collect(teamcity_url: &str, jenkins_url: &str, teamcity: &[String], jenkins: &[String], branch: &str) -> Builds {
    let mut out = Builds { builds: vec![], error: None };
    let mut fail = |e: String| {
        if out.error.is_none() {
            out.error = Some(e);
        }
    };
    let teamcity: Vec<&String> = teamcity.iter().filter(|c| !c.trim().is_empty()).collect();
    let jenkins: Vec<&String> = jenkins.iter().filter(|c| !c.trim().is_empty()).collect();
    if !teamcity.is_empty() {
        match stored(TEAMCITY_SERVICE, teamcity_url, "TeamCity") {
            Ok(token) => {
                for c in teamcity {
                    match teamcity_build(teamcity_url, &token, c, branch) {
                        Ok(Some(b)) => out.builds.push(b),
                        Ok(None) => {}
                        Err(e) => fail(e),
                    }
                }
            }
            Err(e) => fail(e),
        }
    }
    if !jenkins.is_empty() {
        match stored(JENKINS_SERVICE, jenkins_url, "Jenkins") {
            Ok(auth) => {
                for j in jenkins {
                    match jenkins_build(jenkins_url, &auth, j, branch) {
                        Ok(Some(b)) => out.builds.push(b),
                        Ok(None) => {}
                        Err(e) => fail(e),
                    }
                }
            }
            Err(e) => fail(e),
        }
    }
    out
}

#[tauri::command]
pub async fn build_status(teamcity_url: String, jenkins_url: String, teamcity: Vec<String>, jenkins: Vec<String>, branch: String) -> Result<Builds, String> {
    tauri::async_runtime::spawn_blocking(move || collect(&teamcity_url, &jenkins_url, &teamcity, &jenkins, &branch))
        .await
        .map_err(|e| e.to_string())
}

/// Testes e fim do log dos builds que falharam, em Markdown.
#[tauri::command]
pub async fn build_details(teamcity_url: String, jenkins_url: String, builds: Vec<BuildRef>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let parts: Vec<String> = builds
            .iter()
            .filter_map(|b| match b.provider.as_str() {
                "teamcity" => stored(TEAMCITY_SERVICE, &teamcity_url, "TeamCity").ok().map(|t| teamcity_details(&teamcity_url, &t, b)),
                "jenkins" => stored(JENKINS_SERVICE, &jenkins_url, "Jenkins").ok().map(|a| jenkins_details(&jenkins_url, &a, b)),
                _ => None,
            })
            .collect();
        Ok(parts.join("\n\n"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn teamcity_connect(base_url: String, token: String) -> Result<TokenInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = teamcity_info(&base_url, token.trim())?;
        entry(TEAMCITY_SERVICE, &base_url)?.set_password(token.trim()).map_err(|e| e.to_string())?;
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn teamcity_disconnect(base_url: String) -> Result<(), String> {
    forget(TEAMCITY_SERVICE, &base_url)
}

#[tauri::command]
pub async fn teamcity_status(base_url: String) -> Result<Option<TokenInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(token) = stored(TEAMCITY_SERVICE, &base_url, "TeamCity") else { return Ok(None) };
        teamcity_info(&base_url, &token).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Jenkins: guarda `usuário:token` (o Basic precisa dos dois).
#[tauri::command]
pub async fn jenkins_connect(base_url: String, user: String, token: String) -> Result<TokenInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let auth = format!("{}:{}", user.trim(), token.trim());
        let info = jenkins_info(&base_url, &auth)?;
        entry(JENKINS_SERVICE, &base_url)?.set_password(&auth).map_err(|e| e.to_string())?;
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn jenkins_disconnect(base_url: String) -> Result<(), String> {
    forget(JENKINS_SERVICE, &base_url)
}

#[tauri::command]
pub async fn jenkins_status(base_url: String) -> Result<Option<TokenInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(auth) = stored(JENKINS_SERVICE, &base_url, "Jenkins") else { return Ok(None) };
        jenkins_info(&base_url, &auth).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    //! Sem servidor real: TeamCity e Jenkins simulados com respostas no
    //! formato da documentação da API REST de cada um.
    use super::*;
    use std::sync::Arc;

    fn header(req: &tiny_http::Request, name: &str) -> String {
        req.headers()
            .iter()
            .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
            .map(|h| h.value.as_str().to_string())
            .unwrap_or_default()
    }

    fn serve(handler: impl Fn(&str, &str) -> (u16, String) + Send + 'static) -> String {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            for req in server.incoming_requests() {
                let (code, body) = handler(req.url(), &header(&req, "Authorization"));
                let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code));
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn caminhos_de_job() {
        assert_eq!(job_segments("grpc/core-deploy"), ["grpc", "core-deploy"]);
        assert_eq!(job_segments("https://jenkins.miisy.me/job/grpc/job/core/"), ["grpc", "core"]);
        assert_eq!(job_segments("job/meweb/job/pipeline"), ["meweb", "pipeline"]);
        assert_eq!(job_url(&job_segments("grpc/core deploy")), "/job/grpc/job/core%20deploy");
    }

    #[test]
    fn teamcity_simulado() {
        let base = serve(|url, auth| {
            if auth != "Bearer tok" {
                return (401, "{}".into());
            }
            let body = if url == "/app/rest/users/current" {
                r#"{"username":"joao","name":"João"}"#.to_string()
            } else if url.starts_with("/app/rest/builds?locator=buildType%3A%28id%3AMeWeb_Build%29%2Cbranch%3A%28name%3Arefs%2Fheads%2Ffeature%2FPF-1%29") {
                // Branch spec sem parênteses: só o nome completo acha.
                r#"{"count":1,"build":[{"id":981,"number":"5120","status":"FAILURE","state":"finished","webUrl":"https://tc/viewLog.html?buildId=981","statusText":"Tests failed: 2","buildTypeId":"MeWeb_Build","buildType":{"name":"MeWeb Build"},"revisions":{"revision":[{"version":"abc123"}]}}]}"#.into()
            } else if url.starts_with("/app/rest/builds?locator=buildType%3A%28id%3AMeWeb_Build%29%2Cbranch%3A%28name%3Adevelop%29") {
                r#"{"count":1,"build":[{"id":990,"number":"5121","status":"SUCCESS","state":"running","webUrl":"https://tc/990"}]}"#.into()
            } else if url.starts_with("/app/rest/builds?") {
                r#"{"count":0}"#.into()
            } else if url.starts_with("/app/rest/testOccurrences?locator=build%3A%28id%3A981%29") {
                r#"{"testOccurrence":[{"name":"LoginTests.Sso","details":"Expected 200\nbut was 500"}]}"#.into()
            } else if url == "/downloadBuildLog.html?buildId=981" {
                "[10:00:00] Step 1\n[10:00:05] error CS1002: ; expected".into()
            } else {
                return (404, "{}".into());
            };
            (200, body)
        });
        assert_eq!(teamcity_info(&base, "tok").unwrap().username.as_deref(), Some("joao"));
        assert_eq!(teamcity_info(&base, "x").unwrap_err(), "Token do TeamCity inválido ou vencido");

        let b = teamcity_build(&base, "tok", "MeWeb_Build", "feature/PF-1").unwrap().unwrap();
        assert_eq!((b.id.as_str(), b.number.as_str(), b.ci), ("981", "5120", Ci::Failed));
        assert_eq!(b.name, "MeWeb Build");
        assert_eq!(b.revision.as_deref(), Some("abc123"));
        assert_eq!(b.status_text.as_deref(), Some("Tests failed: 2"));
        // Rodando vale mais que o status parcial.
        assert_eq!(teamcity_build(&base, "tok", "MeWeb_Build", "develop").unwrap().unwrap().ci, Ci::Running);
        assert_eq!(teamcity_build(&base, "tok", "MeWeb_Build", "sem-build").unwrap(), None);

        let r = BuildRef { provider: "teamcity".into(), id: "981".into(), name: b.name.clone(), web_url: b.web_url.clone() };
        let text = teamcity_details(&base, "tok", &r);
        assert!(text.contains("TeamCity \"MeWeb Build\" falhou"), "{text}");
        assert!(text.contains("- LoginTests.Sso\n```\nExpected 200\nbut was 500"));
        assert!(text.contains("error CS1002"));
    }

    #[test]
    fn jenkins_simulado() {
        // "joao:tok" em base64
        let base = serve(move |url, auth| {
            if auth != "Basic am9hbzp0b2s=" {
                return (401, "".into());
            }
            let body = if url == "/whoAmI/api/json" {
                r#"{"name":"joao","authenticated":true,"anonymous":false}"#.to_string()
            } else if url.starts_with("/job/meweb/job/pipeline/job/feature%252FPF-1/lastBuild/api/json") {
                r#"{"number":12,"result":"UNSTABLE","building":false,"url":"URL/job/meweb/job/pipeline/job/feature%252FPF-1/12/"}"#.into()
            } else if url.starts_with("/job/grpc/job/core-deploy/job/") {
                return (404, "".into());
            } else if url.starts_with("/job/grpc/job/core-deploy/api/json?tree=builds") {
                r#"{"builds":[
                    {"number":7,"result":null,"building":true,"url":"URL/job/grpc/job/core-deploy/7/","actions":[{"parameters":[{"name":"BRANCH","value":"develop"}]}]},
                    {"number":6,"result":"FAILURE","building":false,"url":"URL/job/grpc/job/core-deploy/6/","actions":[{},{"lastBuiltRevision":{"SHA1":"def456","branch":[{"name":"origin/feature/PF-1"}]}}]}
                ]}"#.into()
            } else if url == "/job/grpc/job/core-deploy/6/consoleText" {
                "Started by user\n\u{1b}[31mERROR\u{1b}[0m: deploy failed".into()
            } else {
                return (404, "".into());
            };
            (200, body)
        });
        let fix = |s: String| s.replace("URL", &base);
        assert_eq!(jenkins_info(&base, "joao:tok").unwrap().username.as_deref(), Some("joao"));
        assert!(jenkins_info(&base, "joao:x").is_err());

        // Multibranch: o job filho da branch.
        let mb = jenkins_build(&base, "joao:tok", "meweb/pipeline", "feature/PF-1").unwrap().unwrap();
        assert_eq!((mb.number.as_str(), mb.ci), ("12", Ci::Failed));

        // Job comum: acha o build da branch entre os últimos.
        let b = jenkins_build(&base, "joao:tok", "grpc/core-deploy", "feature/PF-1").unwrap().unwrap();
        assert_eq!((b.number.as_str(), b.ci), ("6", Ci::Failed));
        assert_eq!(b.revision.as_deref(), Some("def456"));
        assert_eq!(jenkins_build(&base, "joao:tok", "grpc/core-deploy", "develop").unwrap().unwrap().ci, Ci::Running);
        assert_eq!(jenkins_build(&base, "joao:tok", "grpc/core-deploy", "outra").unwrap(), None);

        let r = BuildRef { provider: "jenkins".into(), id: fix("URL/job/grpc/job/core-deploy/6/".into()), name: b.name.clone(), web_url: b.web_url.clone() };
        let text = jenkins_details(&base, "joao:tok", &r);
        assert!(text.contains("Jenkins \"grpc/core-deploy\" falhou"));
        assert!(text.contains("ERROR: deploy failed"), "{text}");
        // O Jenkins pode dizer outro endereço para ele mesmo. A senha só vai para o configurado.
        let r = BuildRef { id: "http://jenkins.invalid:1/job/grpc/job/core-deploy/6/".into(), ..r };
        assert!(jenkins_details(&base, "joao:tok", &r).contains("ERROR: deploy failed"));
    }

    #[test]
    fn sem_token_avisa_para_conectar() {
        let r = collect("", "", &["MeWeb_Build".into()], &[], "feature/x");
        assert!(r.builds.is_empty());
        assert_eq!(r.error.as_deref(), Some("Conecte o TeamCity nas Configurações"));
        assert_eq!(collect("", "", &[" ".into()], &[], "x"), Builds { builds: vec![], error: None });
    }
}
