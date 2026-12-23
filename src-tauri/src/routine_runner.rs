//! Only the latest complete report can be used. Never cache rows or credentials.
use crate::{mepro, mepro_reports, review_runner};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, atomic::Ordering},
};
use tauri_plugin_store::StoreExt;

fn empty(value: &Value) -> bool {
    value.as_str().is_some_and(|s| s.trim().is_empty())
        || value
            .as_array()
            .is_some_and(|a| a.iter().all(|v| v.as_str().is_some_and(|s| s.trim().is_empty())))
}

// Only built-in labels can cross the boundary, even with grouping by assignee.
pub(crate) fn aggregate(request: &Value, data: &Value) -> Option<Value> {
    let rows = data["rows"].as_array()?;
    if rows.len() as u64 != data["total"].as_u64()? {
        return None;
    }
    let stages: Vec<Vec<String>> = serde_json::from_str(include_str!("../../src/lib/reportStages.json")).ok()?;
    let mut selected = HashMap::new();
    let mut projects = HashSet::new();
    let mut included = HashSet::new();
    let sprint = &request["selection"]["sprint"];
    for row in rows {
        let project = row["project"].as_str()?;
        projects.insert(project);
        if sprint["kind"] == "selected" {
            let expected = sprint["byProject"][project].as_str()?;
            let field = &row["sprint"];
            if field.is_null()
                || field
                    .as_str()
                    .is_some_and(|v| v.trim() == "(vazio)" || v.trim().is_empty())
            {
                if data["sprintCountsVerified"] != true {
                    return None;
                }
                continue;
            }
            if field != expected && !field.as_array().is_some_and(|a| a.iter().any(|v| v == expected)) {
                if !field.is_array() && !field.is_string() {
                    return None;
                }
                continue;
            }
        }
        included.insert(project);
        if selected.insert(row["key"].as_str()?, row).is_some() {
            return None;
        }
    }
    if projects != included || selected.is_empty() {
        return None;
    }
    let mut parents = HashSet::new();
    let mut checked = HashSet::new();
    let mut counts = std::collections::BTreeMap::new();
    let mut add = |name: &str| *counts.entry(name.to_owned()).or_insert(0usize) += 1;
    for (&key, row) in &selected {
        let mut path = HashSet::new();
        let mut at = key;
        while !checked.contains(at) {
            if !path.insert(at) {
                return None;
            }
            let Some(parent) = selected[at]["parent"].as_str().filter(|p| selected.contains_key(*p)) else {
                break;
            };
            parents.insert(parent);
            at = parent;
        }
        checked.extend(path);
        if request["kind"] == "myHygiene" {
            if empty(&row["team"]) {
                add("Sem time");
            }
            if row["category"] == "in_progress" && empty(&row["sprint"]) {
                add("Em andamento sem sprint");
            }
        } else if row["blocked"] == true {
            add("Impedimentos confirmados");
        }
    }
    for (key, row) in selected {
        if parents.contains(key) {
            continue;
        }
        add("Itens de trabalho");
        let status = row["status"].as_str()?.trim().to_lowercase();
        let label = stages
            .iter()
            .find(|s| s[1..].contains(&status))
            .map_or("Sem classificação", |s| s[0].as_str());
        add(label);
    }
    Some(json!(counts))
}

fn stamp(data: &Value, token: &str, connection: u64) -> Vec<u8> {
    let mut rows: Vec<_> = data["rows"].as_array().into_iter().flatten().collect();
    rows.sort_by_key(|row| row["key"].as_str());
    let mut hash = digest::Context::new(&digest::SHA256);
    hash.update(token.as_bytes());
    hash.update(&connection.to_be_bytes());
    hash.update(
        json!([
            data["total"],
            data["localProjectCounts"],
            data["sprintCountsVerified"],
            rows
        ])
        .to_string()
        .as_bytes(),
    );
    hash.finish().as_ref().to_vec()
}

// Antes do envio, conferir a leitura autorizada inteira. Ao entregar, tolerar
// edições que não mudam o recorte, as contagens ou as chaves sob cada linha.
// Novos campos participam da conferência até que sejam avaliados explicitamente.
fn delivery_stamp(data: &Value, token: &str, connection: u64) -> Vec<u8> {
    let mut basis = data.clone();
    if let Some(rows) = basis["rows"].as_array_mut() {
        for row in rows.iter_mut().filter_map(Value::as_object_mut) {
            for key in ["title", "assignee", "version", "updatedAt"] {
                row.remove(key);
            }
        }
    }
    stamp(&basis, token, connection)
}

enum Check {
    BeforeSend,
    AfterReply,
}

#[derive(Clone)]
struct Grant {
    revision: String,
    request: Value,
    connection: u64,
    stamp: Vec<u8>,
    delivery_stamp: Vec<u8>,
    facts: Value,
}
impl Grant {
    fn check_snapshot(&self, fresh: Result<Value, String>, token: &str, check: Check) -> Result<(), String> {
        let data = fresh.map_err(report_code)?;
        let matches = match check {
            Check::BeforeSend => stamp(&data, token, self.connection) == self.stamp,
            Check::AfterReply => {
                delivery_stamp(&data, token, self.connection) == self.delivery_stamp
                    && aggregate(&self.request, &data).as_ref() == Some(&self.facts)
            }
        };
        if !matches {
            return Err("changed".into());
        }
        Ok(())
    }
}

pub(crate) fn confirm_schedule(revision: &str, request: &Value, token: &str) -> Result<(), String> {
    let latest = LATEST.lock().map_err(|_| "changed")?;
    let grant = latest
        .as_ref()
        .filter(|g| g.revision == revision && &g.request == request)
        .ok_or("changed")?;
    if mepro::token_for(grant.connection).map_err(report_code)? != token {
        return Err("denied".into());
    }
    Ok(())
}
pub(crate) fn same_delivery(a: &Value, b: &Value, token: &str, connection: u64) -> bool {
    delivery_stamp(a, token, connection) == delivery_stamp(b, token, connection)
}

static LATEST: Mutex<Option<Grant>> = Mutex::new(None);

pub(crate) fn register(request: Value, data: &Value, token: &str) -> Option<Value> {
    let mut latest = LATEST.lock().ok()?;
    *latest = None;
    let facts = aggregate(&request, data)?;
    let mut bytes = [0u8; 16];
    SystemRandom::new().fill(&mut bytes).ok()?;
    let revision = format!("{:032x}", u128::from_be_bytes(bytes));
    let connection = mepro::report_connection();
    let receipt = json!({"revision":revision,"facts":facts});
    *latest = Some(Grant {
        revision,
        request,
        connection,
        stamp: stamp(data, token, connection),
        delivery_stamp: delivery_stamp(data, token, connection),
        facts,
    });
    Some(receipt)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Line {
    source: String,
    text: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Output {
    lines: Vec<Line>,
}

// O modelo não determina o número de omissões. Só o texto validado sai do Rust.
#[derive(Serialize)]
pub struct Brief {
    lines: Vec<Line>,
    omitted: usize,
}

fn written_quantity(text: &str) -> bool {
    const QUANTITIES: &str = "zero dois duas três tres quatro cinco seis sete oito nove dez onze
        doze treze quatorze catorze quinze dezesseis dezasseis dezessete dezassete dezoito dezanove
        dezenove vinte trinta quarenta cinquenta sessenta setenta oitenta noventa cem cento duzentos
        duzentas trezentos trezentas quatrocentos quatrocentas quinhentos quinhentas seiscentos
        seiscentas setecentos setecentas oitocentos oitocentas novecentos novecentas mil milhão
        milhões dezena dezenas centena centenas milhares dúzia dúzias metade dobro triplo maioria
        minoria terço terços one two three four five six seven eight nine ten eleven twelve thirteen
        fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy
        eighty ninety hundred thousand million";
    const COUNTED: &str = "item itens card cards tarefa tarefas impedimento impedimentos bloqueio bloqueios
        registro registros chamado chamados pendência pendências história histórias bug bugs subtarefa
        subtarefas demanda demandas ticket tickets revisão revisões entrega entregas validação validações
        mudança mudanças teste testes retorno retornos";
    const QUALIFIERS: &str = "um uma todos todas ambos ambas nenhum nenhuma muitos muitas poucos poucas vários várias";
    let lower = text.to_lowercase();
    let words: Vec<_> = lower
        .split(|c: char| !c.is_alphabetic())
        .filter(|w| !w.is_empty())
        .collect();
    let contains = |list: &str, word: &str| list.split_whitespace().any(|term| term == word);
    for (index, &word) in words.iter().enumerate() {
        let tail = &words[index + 1..];
        if contains(QUANTITIES, word) || word == "maior" && tail.first() == Some(&"parte") {
            return true;
        }
        if !contains(QUALIFIERS, word) {
            continue;
        }
        // "Todos concordam?" e "uma das prioridades" são naturais na daily.
        // "Todos os cards" e "uma das tarefas" contam itens do relatório.
        let context = match tail {
            ["o" | "a" | "os" | "as" | "de" | "das" | "dos" | "já", rest @ ..] => rest,
            _ => tail,
        };
        if context.first().is_some_and(|noun| contains(COUNTED, noun)) {
            return true;
        }
        if matches!(word, "um" | "uma")
            && matches!(
                context,
                [] | ["único" | "única" | "em" | "na" | "no" | "nas" | "nos", ..]
            )
        {
            return true;
        }
        // Distinguir "todos estão em QA" de "todos estão de acordo".
        let state = match context {
            ["estão" | "está", rest @ ..] => rest,
            _ => context,
        };
        if matches!(
            state,
            [
                "passaram" | "passou" | "pendentes" | "bloqueados" | "bloqueadas" | "parados" | "paradas",
                ..
            ] | [
                "em" | "na" | "no",
                "qa" | "stg"
                    | "revisão"
                    | "desenvolvimento"
                    | "produção"
                    | "refinamento"
                    | "teste"
                    | "testes"
                    | "andamento"
                    | "fila"
                    | "validação",
                ..
            ]
        ) {
            return true;
        }
    }
    false
}

fn valid_suggestion(text: &str) -> bool {
    text.chars().count() <= 240
        && text.chars().any(char::is_alphabetic)
        && text
            .chars()
            .all(|c| !c.is_numeric() && (c.is_alphabetic() || " ,.:;?–—!-()'…“”‘’\"".contains(c)))
        && !written_quantity(text)
        && !text.split_whitespace().any(|word| {
            word.split('.')
                .filter(|part| part.chars().any(char::is_alphabetic))
                .count()
                > 1
        })
}

pub(crate) fn validate(value: &Value, facts: &Value) -> Result<Brief, String> {
    if value["type"] != "result" || value["subtype"] != "success" || value["is_error"] != false {
        return Err("invalid".into());
    }
    let Output { mut lines } = serde_json::from_value(value["structured_output"].clone()).map_err(|_| "format")?;
    let total = lines.len();
    let mut seen = HashSet::new();
    if !(1..=6).contains(&total)
        || lines
            .iter()
            .any(|line| !facts[&line.source].is_u64() || !seen.insert(&line.source))
    {
        return Err("format".into());
    }
    lines.retain(|line| valid_suggestion(&line.text));
    if lines.is_empty() {
        return Err("format".into());
    }
    Ok(Brief {
        omitted: total - lines.len(),
        lines,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Consent {
    revision: String,
    instructions: String,
    model: String,
    effort: String,
}

impl Consent {
    fn confirm(&self, app: &tauri::AppHandle) -> Result<Grant, String> {
        let settings = app
            .store("workspace.json")
            .map_err(|_| "changed")?
            .get("settings")
            .ok_or("changed")?;
        if settings["model"].as_str().unwrap_or_default() != self.model
            || settings["effort"].as_str().unwrap_or_default() != self.effort
        {
            return Err("changed".into());
        }
        LATEST
            .lock()
            .map_err(|_| "changed")?
            .as_ref()
            .filter(|g| g.revision == self.revision)
            .cloned()
            .ok_or("changed".into())
    }
}

fn report_code(reason: String) -> String {
    mepro_reports::report_error(reason).code.into()
}

#[tauri::command]
pub async fn compose_report(app: tauri::AppHandle, run_id: String, consent: Consent) -> Result<Brief, String> {
    if app.config().identifier != "com.maestro.me" {
        return Err("denied".into());
    }
    if consent.instructions.trim().is_empty()
        || consent.instructions.chars().count() > 1200
        || consent.instructions.contains('\0')
    {
        return Err("invalid".into());
    }
    mepro::run(false, move || {
        let reservation = review_runner::Reservation::take(&run_id)?;
        let stop = &reservation.0;
        let grant = consent.confirm(&app)?;
        let token = mepro::token_for(grant.connection).map_err(report_code)?;
        let verify = || -> Result<(), String> {
            if stop.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            if mepro::token_for(grant.connection).map_err(report_code)? != token {
                return Err("denied".into());
            }
            consent.confirm(&app)?;
            Ok(())
        };
        let recheck = |check: Check| -> Result<(), String> {
            verify()?;
            let fresh = mepro::with_report_cancel(stop.clone(), || {
                mepro_reports::recheck(grant.request.clone(), &token, stop)
            });
            grant.check_snapshot(fresh, &token, check)?;
            verify()
        };
        let result = review_runner::write_brief(
            consent.model.clone(),
            consent.effort.clone(),
            stop,
            || {
                recheck(Check::BeforeSend)?;
                Ok(json!({"sources":grant.facts,"writingPreferences":consent.instructions})
                    .to_string()
                    .into_bytes())
            },
            verify,
        )?;
        let brief = validate(&result, &grant.facts)?;
        recheck(Check::AfterReply)?;
        Ok(brief)
    })
    .await
    .map_err(|e| match e.as_str() {
        "format" | "changed" | "denied" | "busy" | "cancelled" | "limited" | "timeout" | "incomplete" => e,
        other if other.starts_with("unsafe") => "unsafe".into(),
        _ => "invalid".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routine_revalidates_project_access_and_version_before_send() {
        let data = snapshot();
        let grant = Grant {
            revision: "v".into(),
            request: selection(),
            connection: 1,
            stamp: stamp(&data, "a", 1),
            delivery_stamp: delivery_stamp(&data, "a", 1),
            facts: aggregate(&selection(), &data).unwrap(),
        };
        let denied = Err("Sem acesso ao ME.PRO (403)".to_owned());
        assert_eq!(
            grant.check_snapshot(denied, "a", Check::BeforeSend),
            Err("denied".into())
        );
        let mut changed = data.clone();
        changed["rows"][0]["version"] = json!(33);
        assert_eq!(
            grant.check_snapshot(Ok(changed), "a", Check::BeforeSend),
            Err("changed".into())
        );
        assert!(grant.check_snapshot(Ok(data), "a", Check::BeforeSend).is_ok());
    }
    #[test]
    fn routine_after_reply_ignores_only_metadata_not_used_in_the_brief() {
        let data = snapshot();
        let grant = Grant {
            revision: "v".into(),
            request: selection(),
            connection: 1,
            stamp: stamp(&data, "a", 1),
            delivery_stamp: delivery_stamp(&data, "a", 1),
            facts: aggregate(&selection(), &data).unwrap(),
        };
        let mut fresh = data.clone();
        let row = &mut fresh["rows"][1];
        row["title"] = json!("Editado");
        row["assignee"] = json!("Outra pessoa");
        row["version"] = json!(42);
        row["updatedAt"] = json!("2026-12-21T10:00:00Z");
        assert_eq!(
            grant.check_snapshot(Ok(fresh.clone()), "a", Check::BeforeSend),
            Err("changed".into())
        );
        assert_eq!(
            grant.check_snapshot(Ok(fresh.clone()), "a", Check::AfterReply),
            Ok(()),
            "after reply"
        );
        assert_eq!(
            grant.check_snapshot(Ok(fresh.clone()), "b", Check::AfterReply),
            Err("changed".into())
        );
        assert_eq!(
            grant.check_snapshot(Err("Sem acesso ao ME.PRO (403)".into()), "a", Check::AfterReply),
            Err("denied".into())
        );
        for (key, value) in [
            ("status", json!("Testing")), // outro status da mesma etapa, com totais idênticos
            ("key", json!("X-4")),
            ("blocked", json!(true)),
            ("parent", Value::Null),
            ("sprint", json!("Outra")),
            ("project", json!("Y")),
            ("category", json!("todo")),
            ("team", json!("Outro time")),
            ("type", json!("Bug")),
        ] {
            let mut changed = fresh.clone();
            changed["rows"][1][key] = value;
            assert_eq!(
                grant.check_snapshot(Ok(changed), "a", Check::AfterReply),
                Err("changed".into()),
                "{key}"
            );
        }
    }

    fn snapshot() -> Value {
        json!({"total":3,"rows":[
            {"key":"X-1","project":"X","sprint":"Sprint secreta","status":"To Do","blocked":true},
            {"key":"X-2","project":"X","sprint":["Sprint secreta"],"status":"QA","parent":"X-1","title":"Segredo","assignee":"Ana"},
            {"key":"X-3","project":"X","sprint":"Outra","status":"Privado"}
        ]})
    }
    fn selection() -> Value {
        json!({"kind":"sprint","selection":{"sprint":{"kind":"selected","byProject":{"X":"Sprint secreta"}}}})
    }
    #[test]
    fn routine_no_names_in_prompt_and_scope_cannot_expand() {
        let facts = aggregate(&selection(), &snapshot()).unwrap();
        assert_eq!(
            facts,
            json!({"Itens de trabalho":1,"QA":1,"Impedimentos confirmados":1})
        );
        let mut data = snapshot();
        data["rows"][1]["status"] = json!("Privado");
        assert_eq!(aggregate(&selection(), &data).unwrap()["Sem classificação"], 1);
        data["rows"][1]["parent"] = json!("X-2");
        assert!(aggregate(&selection(), &data).is_none());
    }
    #[test]
    fn routine_partial_no_composition() {
        let mut data = snapshot();
        data["total"] = json!(4);
        assert!(aggregate(&selection(), &data).is_none());
        data["total"] = json!(3);
        data["rows"][1]["sprint"] = Value::Null;
        assert!(aggregate(&selection(), &data).is_none());
        data["rows"] = json!([]);
        data["total"] = json!(0);
        assert!(aggregate(&selection(), &data).is_none());
    }
    #[test]
    fn routine_revision_ignores_order_but_not_account_or_versions() {
        let mut data = snapshot();
        let original = stamp(&data, "a", 1);
        data["rows"].as_array_mut().unwrap().reverse();
        data["checkedAt"] = json!(1000);
        assert_eq!(stamp(&data, "a", 1), original);
        assert_ne!(stamp(&data, "b", 1), original);
        assert_ne!(stamp(&data, "a", 2), original);
        data["rows"][0]["version"] = json!(2);
        assert_ne!(stamp(&data, "a", 1), original);
    }
    fn reply(text: &str) -> Value {
        json!({"type":"result","subtype":"success","is_error":false,
            "structured_output":{"lines":[{"source":"QA","text":text}]}})
    }

    #[test]
    fn routine_rejects_written_quantities_instead_of_contradicting_local_counts() {
        for text in [
            "Faltam cinco itens em QA",
            "Dois cards",
            "CINCO",
            "vinte e três",
            "metade",
            "duas",
            "Todos já passaram?",
            "Há uma tarefa pendente",
            "Um item em teste",
            "Dobro da previsão",
            "Nenhum impedimento",
            "centenas de cards",
            "Cinquenta e cinco",
            "Falta apenas um.",
            "Ainda há um em QA.",
            "Uma na fila de revisão.",
        ] {
            assert!(validate(&reply(text), &json!({"QA":2})).is_err(), "{text}");
        }
    }

    #[test]
    fn routine_accepts_daily_questions_that_do_not_count_report_items() {
        for text in [
            "Todos concordam com o próximo passo?",
            "Todos estão de acordo com a prioridade?",
            "Todos já estão alinhados?",
            "Como manter todos na mesma página?",
            "O que todos precisam saber hoje?",
            "Há algum risco que nenhum de nós viu?",
            "Qual é uma das prioridades?",
            "Ambos os lados concordam?",
            "Como dividir o trabalho entre todas as pessoas?",
            "Quem pode revisar um dos pedidos?",
            "Como uma pessoa pode ajudar outra?",
        ] {
            assert!(validate(&reply(text), &json!({"QA":2})).is_ok(), "{text}");
        }
    }

    #[test]
    fn routine_rejects_counts_and_proportions_about_report_items() {
        for text in [
            "Todos os cards estão em QA",
            "Todos estão em QA.",
            "Ambos os itens estão em revisão.",
            "Nenhum dos cards foi aprovado.",
            "As tarefas estão todas em QA.",
            "Nenhum impedimento",
            "Ambas as tarefas estão em QA.",
            "Uma revisão está parada?",
            "Há uma entrega em QA?",
            "Há muitos itens em QA?",
            "Poucos itens em QA?",
            "Vários impedimentos seguem abertos?",
            "A maior parte está em QA?",
            "Um terço está parado?",
            "There are two items",
            "Uma das tarefas está em QA.",
        ] {
            assert!(validate(&reply(text), &json!({"QA":2})).is_err(), "{text}");
        }
    }

    #[test]
    fn routine_keeps_valid_suggestions_in_order_and_returns_only_the_omission_count() {
        let facts = json!({"QA":2,"Revisão":1,"Desenvolvimento":3,"Pendentes":2});
        let mut result = reply("");
        result["structured_output"]["lines"] = json!([
            {"source":"Revisão","text":"O que precisamos validar?"},
            {"source":"QA","text":"Faltam cinco itens em QA"},
            {"source":"Pendentes","text":"https://exemplo.invalid"},
            {"source":"Desenvolvimento","text":"Onde podemos ajudar?"}
        ]);
        let brief = validate(&result, &facts).unwrap();
        assert_eq!(
            serde_json::to_value(brief).unwrap(),
            json!({
                "omitted":2, "lines":[
                    {"source":"Revisão","text":"O que precisamos validar?"},
                    {"source":"Desenvolvimento","text":"Onde podemos ajudar?"}
                ]
            })
        );
    }

    #[test]
    fn routine_calculates_omissions_locally_even_for_a_complete_result() {
        let mut good = reply("Como ajudar?");
        let facts = json!({"QA":2});
        let brief = validate(&good, &facts).unwrap();
        assert_eq!(brief.omitted, 0);
        good["structured_output"]["omitted"] = json!(10);
        assert_eq!(validate(&good, &facts).err().as_deref(), Some("format"));
    }

    #[test]
    fn routine_never_salvages_invalid_envelopes_or_ambiguous_sources() {
        let facts = json!({"QA":2,"Revisão":1});
        let good = json!({"source":"QA","text":"Como ajudar?"});
        for bad in [
            json!([good,{"source":"Outra","text":"Teste"}]),
            json!([good,{"source":"QA","text":"Faltam cinco"}]),
            json!([good,{"source":"Revisão","text":"Teste","extra":true}]),
            json!([{"source":"QA","text":"dois"},{"source":"Revisão","text":"3"}]),
        ] {
            let mut value = reply("");
            value["structured_output"]["lines"] = bad;
            assert_eq!(validate(&value, &facts).err().as_deref(), Some("format"));
        }
    }

    #[test]
    fn routine_accepts_normal_punctuation_but_not_links_markup_or_counts() {
        for text in [
            "Decisão: revisar a entrega; combinar o próximo passo.",
            "Como validar a “entrega” sem atrasar o teste…?",
            "Podemos tomar uma decisão hoje?",
            "Quem pode ajudar a equipe?",
        ] {
            assert!(validate(&reply(text), &json!({"QA":2})).is_ok(), "{text}");
        }
        for text in [
            "site.exemplo",
            "https://teste",
            "Teste\nQA",
            "<b>oi</b>",
            "10%",
            "   ",
            "A:B 5",
        ] {
            assert!(validate(&reply(text), &json!({"QA":2})).is_err(), "{text}");
        }
    }

    #[test]
    fn routine_format_errors_are_distinct_from_failed_execution() {
        let facts = json!({"QA":2});
        let mut result = reply("Faltam 8");
        assert_eq!(validate(&result, &facts).err().as_deref(), Some("format"));
        result["is_error"] = json!(true);
        assert_eq!(validate(&result, &facts).err().as_deref(), Some("invalid"));
    }

    #[test]
    fn routine_only_valid_unique_references_and_no_invented_counts() {
        let facts = json!({"QA":2});
        let mut v = json!({"type":"result","subtype":"success","is_error":false,"structured_output":{"lines":[{"source":"QA","text":"O que precisa de validação?"}]}});
        assert!(validate(&v, &facts).is_ok());
        for bad in [
            json!([]),
            json!([{"source":"Privado","text":"Teste"}]),
            json!([{"source":"QA","text":"Faltam 55"}]),
            json!([{"source":"QA","text":"https://teste"}]),
            json!([{"source":"QA","text":"A"},{"source":"QA","text":"B"}]),
        ] {
            v["structured_output"]["lines"] = bad;
            assert!(validate(&v, &facts).is_err());
        }
    }
}
