//! Histórico da conversa para a visão de chat.
//!
//! O Claude Code grava cada conversa num arquivo JSONL (`transcript_path`,
//! que chega em todo evento de hook). O app acompanha esse arquivo e manda
//! ao frontend só o que a visão de chat mostra, já enxuto: sem uso de tokens,
//! sem imagens em base64 e com saídas de ferramenta cortadas.
//!
//! O terminal continua sendo o Claude de verdade; o chat só lê e digita nele.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

/// Tamanho máximo de um texto de resultado de ferramenta mandado ao chat.
const MAX_RESULT: usize = 4000;
/// Tamanho máximo de um texto de entrada de ferramenta (ex.: arquivo escrito).
const MAX_INPUT: usize = 20_000;

/// Comandos e skills (`.claude/commands`, `.claude/skills`) para o "/" do chat.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct SlashCommand {
    pub name: String,
    pub description: String,
    /// "projeto" ou "pessoal".
    pub scope: String,
}

fn cut(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n… ({} caracteres a mais)", &text[..end], text.len() - end)
}

/// Conteúdo de um `tool_result`: texto (cortado) ou lista de blocos.
fn compact_result_content(content: &Value) -> Value {
    match content {
        Value::String(s) => Value::String(cut(s, MAX_RESULT)),
        Value::Array(parts) => {
            let text: Vec<String> = parts
                .iter()
                .filter_map(|p| match p.get("type").and_then(Value::as_str) {
                    Some("text") => p.get("text").and_then(Value::as_str).map(String::from),
                    Some("image") => Some("[imagem]".into()),
                    _ => None,
                })
                .collect();
            Value::String(cut(&text.join("\n"), MAX_RESULT))
        }
        _ => Value::Null,
    }
}

fn compact_input(input: &Value) -> Value {
    match input {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| {
                    let v = match v {
                        Value::String(s) => Value::String(cut(s, MAX_INPUT)),
                        other => other.clone(),
                    };
                    (k.clone(), v)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

/// One conversation, including all batches of a resumed file. Only results of known public calls
/// can leave the reader. A later duplicate id cannot make a private call public.
#[derive(Default)]
pub struct Transcript {
    pub offset: u64,
    public: HashMap<String, bool>,
    /// One-time codes of the messages that Maestro wrote there, which the agent may repeat.
    codes: HashSet<String>,
}
impl Transcript {
    pub fn read(&mut self, path: &Path) -> Vec<Value> {
        let lines = crate::activity::read_lines(path, &mut self.offset, || {
            self.public.clear();
            self.codes.clear();
        });
        lines.iter().filter_map(|line| compact(line, &mut self.public, &mut self.codes)).collect()
    }
}

fn compact_block(block: &Value, public: &mut HashMap<String, bool>) -> Option<Value> {
    let kind = block.get("type").and_then(Value::as_str)?;
    let identifier = |key: &str| block.get(key)?.as_str().filter(|s| !s.trim().is_empty());
    Some(match kind {
        "text" => json!({ "type": "text", "text": block.get("text")?.as_str()? }),
        "thinking" => {
            let text = block.get("thinking").and_then(Value::as_str).unwrap_or("");
            if text.trim().is_empty() {
                return None;
            }
            json!({ "type": "thinking", "text": cut(text, MAX_INPUT) })
        }
        "tool_use" => {
            let id = identifier("id")?;
            let name = identifier("name")?;
            let visible = public.entry(id.to_owned()).or_insert(true);
            *visible &= !crate::agent_consult::own(name, block) && block["input"].is_object();
            if !*visible {
                return None;
            }
            json!({ "type": "tool_use", "id": id, "name": name, "input": compact_input(&block["input"]) })
        }
        "tool_result" => {
            let id = identifier("tool_use_id")?;
            if public.get(id) != Some(&true) {
                return None;
            }
            json!({
                "type": "tool_result",
                "tool_use_id": id,
                "content": compact_result_content(block.get("content").unwrap_or(&Value::Null)),
                "is_error": block.get("is_error").and_then(Value::as_bool).unwrap_or(false),
            })
        }
        "image" => json!({ "type": "image" }),
        _ => return None,
    })
}

/// Conteúdo de uma mensagem: texto ou lista de blocos.
fn compact_content(content: &Value, public: &mut HashMap<String, bool>) -> Option<Value> {
    Some(match content {
        Value::String(s) => Value::String(cut(s, MAX_INPUT)),
        Value::Array(blocks) => Value::Array(blocks.iter().filter_map(|b| compact_block(b, public)).collect()),
        _ => return None,
    })
}

/// Uma linha do JSONL do Claude Code, só com o que o chat usa.
/// `None` para o que o chat não mostra (subagentes, uso, instantâneos...).
fn compact(line: &str, public: &mut HashMap<String, bool>, codes: &mut HashSet<String>) -> Option<Value> {
    let mut v: Value = serde_json::from_str(line).ok()?;
    // Before any cut, which could leave a part of one.
    crate::agent_requests::conceal(&mut v, codes);
    let kind = v.get("type").and_then(Value::as_str)?;
    if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let mut out = Map::new();
    out.insert("type".into(), json!(kind));
    for key in ["uuid", "timestamp"] {
        if let Some(x) = v.get(key) {
            out.insert(key.into(), x.clone());
        }
    }
    for key in ["isMeta", "isCompactSummary"] {
        if v.get(key).and_then(Value::as_bool) == Some(true) {
            out.insert(key.into(), json!(true));
        }
    }
    match kind {
        "user" | "assistant" => {
            let msg = v.get("message")?;
            let mut m = Map::new();
            m.insert("content".into(), compact_content(msg.get("content")?, public)?);
            if let Some(id) = msg.get("id") {
                m.insert("id".into(), id.clone());
            }
            out.insert("message".into(), Value::Object(m));
        }
        "system" => {
            let sub = v.get("subtype").and_then(Value::as_str)?;
            // Só o que vira divisória na conversa.
            if sub != "compact_boundary" {
                return None;
            }
            out.insert("subtype".into(), json!(sub));
        }
        // Mensagem mandada com o Claude trabalhando: entra e sai da fila.
        "queue-operation" => {
            out.insert("type".into(), json!("queue"));
            out.insert("operation".into(), json!(v.get("operation")?.as_str()?));
            if let Some(text) = v.get("content").and_then(Value::as_str) {
                out.insert("text".into(), json!(cut(text, MAX_INPUT)));
            }
        }
        // Lida no meio da rodada, ela não vira uma linha "user": só este anexo.
        "attachment" => {
            let a = v.get("attachment")?;
            let field = |key: &str| a.get(key).and_then(Value::as_str);
            let human = a.pointer("/origin/kind").and_then(Value::as_str).is_none_or(|k| k == "human");
            if field("type") != Some("queued_command") || field("commandMode") != Some("prompt") || !human {
                return None;
            }
            out.insert("type".into(), json!("user"));
            out.insert("message".into(), json!({ "content": compact_content(a.get("prompt")?, public)? }));
        }
        _ => return None,
    }
    Some(Value::Object(out))
}

/// Caminho do histórico informado pelo evento de hook, se houver.
pub fn transcript_path(ev: &Value) -> Option<PathBuf> {
    ev.get("transcript_path").and_then(Value::as_str).filter(|p| !p.is_empty()).map(PathBuf::from)
}

/// Descrição do front matter (`description: ...`) de um arquivo markdown.
fn front_matter_description(text: &str) -> String {
    let mut lines = text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#')).unwrap_or("").chars().take(120).collect();
    }
    for line in lines {
        let line = line.trim();
        if line == "---" {
            break;
        }
        if let Some(rest) = line.strip_prefix("description:") {
            return rest.trim().trim_matches('"').trim_matches('\'').chars().take(160).collect();
        }
    }
    String::new()
}

fn collect_commands(dir: &Path, prefix: &str, scope: &str, out: &mut Vec<SlashCommand>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            // Subpastas viram "pasta:comando", como no Claude Code.
            collect_commands(&path, &format!("{prefix}{name}:"), scope, out);
        } else if let Some(stem) = name.strip_suffix(".md") {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            out.push(SlashCommand { name: format!("{prefix}{stem}"), description: front_matter_description(&text), scope: scope.into() });
        }
    }
}

fn collect_skills(dir: &Path, scope: &str, out: &mut Vec<SlashCommand>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let skill = e.path().join("SKILL.md");
        if let Ok(text) = std::fs::read_to_string(&skill) {
            let name = e.file_name().to_string_lossy().into_owned();
            out.push(SlashCommand { name, description: front_matter_description(&text), scope: scope.into() });
        }
    }
}

/// Comandos e skills do projeto (subindo as pastas até achar `.claude`) e do usuário.
pub fn list_commands(cwd: &Path, home: Option<&Path>) -> Vec<SlashCommand> {
    let mut out = Vec::new();
    let mut dir = Some(cwd);
    while let Some(d) = dir {
        let claude = d.join(".claude");
        if claude.is_dir() && Some(d) != home {
            collect_commands(&claude.join("commands"), "", "projeto", &mut out);
            collect_skills(&claude.join("skills"), "projeto", &mut out);
            break;
        }
        dir = d.parent();
    }
    if let Some(home) = home {
        collect_commands(&home.join(".claude/commands"), "", "pessoal", &mut out);
        collect_skills(&home.join(".claude/skills"), "pessoal", &mut out);
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|c| seen.insert(c.name.clone()));
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[tauri::command]
pub async fn chat_commands(cwd: String) -> Result<Vec<SlashCommand>, String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    Ok(list_commands(Path::new(&cwd), home.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compact_line(line: &str) -> Option<Value> {
        compact(line, &mut HashMap::new(), &mut HashSet::new())
    }

    #[test]
    fn compatibility_consultation_is_private_across_transcript_batches() {
        let fixture: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let path = std::env::temp_dir().join(format!("maestro-history-{}", crate::mcp_identity::random_id().unwrap()));
        let mut reader = Transcript::default();
        let mut history = String::new();
        for line in fixture["consultationTranscript"].as_array().unwrap() {
            history.push_str(&format!("{line}\n"));
            std::fs::write(&path, &history).unwrap();
            let out = json!(reader.read(&path)).to_string();
            assert!(out.contains("visible"));
            assert!(!out.contains("private") && !out.contains("unknown"));
        }
        // A new file with an orphan result must not inherit the previous tool id.
        std::fs::write(&path, format!("{}\n", fixture["consultationTranscript"][1])).unwrap();
        let out = json!(reader.read(&path)).to_string();
        std::fs::remove_file(&path).unwrap();
        assert!(!out.contains("visible") && !out.contains("private") && !out.contains("unknown"));
    }

    #[test]
    fn every_consultation_tool_is_private_in_the_conversation() {
        for tool in crate::agent_consult::TOOLS {
            let mut public = HashMap::new();
            let block = json!({ "type": "tool_use", "id": "t-1", "name": crate::agent_consult::full_name(tool), "input": { "answer": "private" } });
            let call = json!({ "type": "assistant", "uuid": "a", "message": { "role": "assistant", "content": [block] } });
            let block = json!({ "type": "tool_result", "tool_use_id": "t-1", "content": "private" });
            let result = json!({ "type": "user", "uuid": "b", "message": { "role": "user", "content": [block] } });
            for line in [call, result] {
                assert!(!json!(compact(&line.to_string(), &mut public, &mut HashSet::new())).to_string().contains("private"), "{tool}");
            }
        }
    }

    #[test]
    fn a_name_that_may_be_a_consultation_stays_private_in_the_conversation() {
        let ours = crate::mcp::SERVER_NAME;
        let read = |name: &str, server: Value| {
            let mut public = HashMap::new();
            let block = json!({ "type": "tool_use", "id": "t-1", "name": name, "server_name": server, "input": { "ticket": "private" } });
            let call = json!({ "type": "assistant", "uuid": "a", "message": { "role": "assistant", "content": [block] } });
            let block = json!({ "type": "tool_result", "tool_use_id": "t-1", "content": "private" });
            let result = json!({ "type": "user", "uuid": "b", "message": { "role": "user", "content": [block] } });
            json!([call, result].map(|line| compact(&line.to_string(), &mut public, &mut HashSet::new()))).to_string()
        };
        for tool in crate::agent_consult::TOOLS {
            for server in [json!(ours), json!(format!("{ours} ")), json!(""), json!(7), Value::Null] {
                assert!(!read(tool, server.clone()).contains("private"), "{tool} {server}");
            }
            assert!(!read(&format!("{} ", crate::agent_consult::full_name(tool)), Value::Null).contains("private"));
            // The same name, from another server, is not a consultation.
            assert_eq!(read(tool, json!("other")).matches("private").count(), 2);
            assert_eq!(read(&format!("mcp__other__{tool}"), Value::Null).matches("private").count(), 2);
        }
    }

    #[test]
    fn compatibility_skips_bad_blocks_and_keeps_interruptions() {
        let cases: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let history = &cases["history"];
        let line = compact_line(&history.to_string()).unwrap();
        assert_eq!(line["message"]["content"], json!([history["message"]["content"][0], {"type":"text","text":"Retomado"}]));
        let interrupted = &cases["interruptedLine"];
        assert_eq!(compact_line(&interrupted.to_string()).unwrap(), *interrupted);
    }

    #[test]
    fn compatibility_queued_messages_reach_the_chat() {
        let cases: Value = serde_json::from_str(include_str!("../../dev/fixtures/claude-code.json")).unwrap();
        let sent: Vec<Value> = cases["queued"]["lines"].as_array().unwrap().iter().filter_map(|l| compact_line(&l.to_string())).collect();
        assert_eq!(json!(sent), cases["queued"]["entries"]);
    }

    #[test]
    fn pergunta_do_usuario_em_texto() {
        let line = r#"{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"Corrige o total"},"uuid":"u1","timestamp":"2026-10-29T11:38:03.161Z","cwd":"/x","version":"2.1.310"}"#;
        let v = compact_line(line).unwrap();
        assert_eq!(v, json!({ "type": "user", "uuid": "u1", "timestamp": "2026-10-29T11:38:03.161Z", "message": { "content": "Corrige o total" } }));
    }

    #[test]
    fn resposta_sem_uso_e_sem_assinatura() {
        let line = r#"{"isSidechain":false,"type":"assistant","uuid":"a1","message":{"model":"claude-opus-5-5","id":"m1","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"sig"},{"type":"text","text":"Pronto."},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}],"usage":{"input_tokens":2}}}"#;
        let v = compact_line(line).unwrap();
        assert_eq!(
            v["message"],
            json!({ "id": "m1", "content": [{ "type": "text", "text": "Pronto." }, { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "ls" } }] })
        );
    }

    #[test]
    fn resultado_de_ferramenta_cortado_e_sem_imagem() {
        let big = "x".repeat(MAX_RESULT + 10);
        let line = json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "tool_use_id": "t1", "content": big },
            { "type": "tool_result", "tool_use_id": "t2", "content": [{ "type": "text", "text": "ok" }, { "type": "image", "source": { "data": "AAAA" } }], "is_error": true },
        ] } })
        .to_string();
        let mut public = HashMap::from([("t1".into(), true), ("t2".into(), true)]);
        let v = compact(&line, &mut public, &mut HashSet::new()).unwrap();
        let blocks = v["message"]["content"].as_array().unwrap();
        assert!(blocks[0]["content"].as_str().unwrap().contains("10 caracteres a mais"));
        assert_eq!(blocks[1]["content"], json!("ok\n[imagem]"));
        assert_eq!(blocks[1]["is_error"], json!(true));
    }

    #[test]
    fn ignora_subagente_e_linhas_de_controle() {
        assert!(compact_line(r#"{"type":"user","isSidechain":true,"message":{"content":"oi"}}"#).is_none());
        assert!(compact_line(r#"{"type":"file-history-snapshot"}"#).is_none());
        assert!(compact_line(r#"{"type":"system","subtype":"turn_duration"}"#).is_none());
        assert!(compact_line("não é json").is_none());
        let compact = compact_line(r#"{"type":"system","subtype":"compact_boundary","uuid":"s"}"#).unwrap();
        assert_eq!(compact["subtype"], json!("compact_boundary"));
    }

    #[test]
    fn marca_meta_e_resumo_de_compactacao() {
        let v = compact_line(r#"{"type":"user","isMeta":true,"message":{"content":"<local-command-caveat>x</local-command-caveat>"}}"#).unwrap();
        assert_eq!(v["isMeta"], json!(true));
    }

    #[test]
    fn corta_sem_quebrar_acento() {
        let s = "ã".repeat(10);
        let c = cut(&s, 5);
        assert!(c.starts_with("ãã"));
    }

    #[test]
    fn comandos_do_projeto_e_do_usuario() {
        let base = std::env::temp_dir().join(format!("cw-cmds-{}", std::process::id()));
        let repo = base.join("repo");
        let home = base.join("home");
        std::fs::create_dir_all(repo.join(".claude/commands/git")).unwrap();
        std::fs::create_dir_all(repo.join(".claude/skills/meweb-setup")).unwrap();
        std::fs::create_dir_all(home.join(".claude/commands")).unwrap();
        std::fs::create_dir_all(repo.join("src")).unwrap();
        std::fs::write(repo.join(".claude/commands/review-pr.md"), "---\ndescription: Revisa o PR\n---\nCorpo").unwrap();
        std::fs::write(repo.join(".claude/commands/git/sync.md"), "# Título\nSincroniza a branch").unwrap();
        std::fs::write(repo.join(".claude/skills/meweb-setup/SKILL.md"), "---\nname: meweb-setup\ndescription: \"Prepara a worktree\"\n---\n").unwrap();
        std::fs::write(home.join(".claude/commands/review-pr.md"), "---\ndescription: pessoal\n---").unwrap();
        std::fs::write(home.join(".claude/commands/diario.md"), "Escreve o diário").unwrap();
        let list = list_commands(&repo.join("src"), Some(&home));
        let names: Vec<_> = list.iter().map(|c| (c.name.as_str(), c.description.as_str(), c.scope.as_str())).collect();
        assert_eq!(
            names,
            [
                ("diario", "Escreve o diário", "pessoal"),
                ("git:sync", "Sincroniza a branch", "projeto"),
                ("meweb-setup", "Prepara a worktree", "projeto"),
                ("review-pr", "Revisa o PR", "projeto"),
            ]
        );
        let _ = std::fs::remove_dir_all(base);
    }
}
