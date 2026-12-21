//! Coleção completa ou erro. Nunca publicar o prefixo lido como se fosse o conjunto.
use crate::mepro::{call, valid_key};
use reqwest::Method;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const INVALID: &str = "Não foi possível confirmar a lista completa de cards do ME.PRO.";

// O texto de orientação depois do diagnóstico varia entre versões do servidor.
pub(crate) fn empty_notice(text: &str) -> bool {
    text.starts_with("os filtros existem, mas nenhum card visível para você atende a todos ao mesmo tempo")
}

fn pagination(text: &str) -> Option<(usize, u64)> {
    let (size, rest) = text.strip_prefix("esta página traz ")?.split_once(" de ")?;
    let (number, suffix) = rest.split_once(' ').unwrap_or((rest, ""));
    let total = number.parse::<u64>().ok()?;
    if !suffix.is_empty() {
        let tail = suffix.strip_prefix("cards").or_else(|| suffix.strip_prefix("card"))?;
        if !tail.is_empty() && !tail.starts_with(". ") {
            return None;
        }
        if let Some((_, exact)) = tail.split_once(". o total exato é ") {
            let (repeat, _) = exact.split_once(". ").unwrap_or((exact, ""));
            if repeat.parse::<u64>().ok()? != total {
                return None;
            }
        }
    }
    Some((size.parse().ok()?, total))
}

/// O total pode vir no campo, no aviso de página ou em ambos.
pub fn page_total(page: &Value) -> Result<Option<u64>, String> {
    // Estes leitores não enviam filtros salvos. Um preset aplicado mudaria o escopo.
    if !page["preset"].is_null() {
        return Err(INVALID.into());
    }
    let mut expected = match &page["total"] {
        Value::Null => None,
        n => Some(n.as_u64().ok_or(INVALID)?),
    };
    if page["avisos"].is_null() {
        return Ok(expected);
    }
    for notice in page["avisos"].as_array().ok_or(INVALID)? {
        let lower = notice.as_str().ok_or(INVALID)?.trim().to_lowercase();
        let text = lower.trim_end_matches('.');
        if expected == Some(0) && empty_notice(text) {
            continue;
        }
        // O tamanho descreve esta página. O total deve conferir com todas as páginas juntas.
        let (size, total) = pagination(text).ok_or(INVALID)?;
        if page["items"].as_array().map(Vec::len) != Some(size)
            || size as u64 > total
            || expected.replace(total).is_some_and(|prior| prior != total)
        {
            return Err(INVALID.into());
        }
    }
    Ok(expected)
}

pub fn collect(
    mut read: impl FnMut(Option<&str>) -> Result<Value, String>,
    mut total: Option<u64>,
    deduplicate: bool,
) -> Result<Vec<Value>, String> {
    let mut rows = Vec::<Value>::new();
    let mut keys = HashMap::<String, usize>::new();
    let mut cursors = HashSet::new();
    let mut cursor = None;
    for _ in 0..1000 {
        let mut page = read(cursor.as_deref())?;
        if let Some(count) = page_total(&page)?
            && total.replace(count).is_some_and(|n| n != count)
        {
            return Err(INVALID.into());
        }
        let entries = page.get_mut("items").and_then(Value::as_array_mut).ok_or(INVALID)?;
        if entries.len() > 100 {
            return Err(INVALID.into());
        }
        let count = entries.len();
        for item in entries.drain(..) {
            let key = valid_key(item["key"].as_str().ok_or(INVALID)?)?;
            if let Some(&i) = keys.get(key) {
                if !deduplicate || rows[i] != item {
                    return Err(INVALID.into());
                }
                continue;
            }
            keys.insert(key.to_owned(), rows.len());
            rows.push(item);
        }
        match &page["next_cursor"] {
            Value::String(next) if !next.trim().is_empty() && count > 0 && cursors.insert(next.clone()) => {
                cursor = Some(next.clone())
            }
            Value::Null
                if page["mais"] != true
                    && page["has_more"] != true
                    && (count < 100 || page.get("next_cursor").is_some() || total.is_some())
                    && total.is_none_or(|n| n == rows.len() as u64) =>
            {
                return Ok(rows);
            }
            _ => return Err(INVALID.into()),
        }
    }
    Err(INVALID.into())
}

pub fn get(base: &str, token: &str, path: &str, cursor: Option<&str>) -> Result<Value, String> {
    let mut url = reqwest::Url::parse(&format!("{base}{path}")).map_err(|_| INVALID)?;
    if let Some(c) = cursor {
        url.query_pairs_mut().append_pair("cursor", c);
    }
    let endpoint = url.as_str().strip_prefix(base).ok_or(INVALID)?;
    call(base, token, Method::GET, endpoint, None)
}

pub fn post(base: &str, token: &str, body: &Value, cursor: Option<&str>) -> Result<Value, String> {
    let mut request = body.clone();
    if let Some(c) = cursor {
        request["cursor"] = Value::String(c.to_owned());
    }
    call(base, token, Method::POST, "/search", Some(request))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn full_rest_notices_reconcile_each_page_and_the_last_page_needs_no_cursor() {
        let notice = "Esta página traz 100 de 250 cards. O total exato é 250. Para listar todos, repita com next_cursor até ele não vir; para contar por cliente, status ou campo, use agrupar_por (ou countIssues).";
        let rows = |start, end| {
            (start..end)
                .map(|n| json!({"key":format!("X-{n}")}))
                .collect::<Vec<_>>()
        };
        let first = json!({"items":rows(0,100),"total":250,"avisos":[notice],"next_cursor":"p2"});
        let result = collect(
            |cursor| {
                Ok(match cursor {
                    None => first.clone(),
                    Some("p2") => json!({"items":rows(100,200),"total":250,"avisos":[notice],"next_cursor":"p3"}),
                    Some("p3") => json!({"items":rows(200,250),"total":250}),
                    _ => panic!("unexpected cursor"),
                })
            },
            None,
            true,
        )
        .unwrap();
        assert_eq!(result.len(), 250);
        let mut changed_help = first.clone();
        changed_help["avisos"] = json!(["Esta página traz 100 de 250 cards. Para continuar, use next_cursor."]);
        assert_eq!(page_total(&changed_help).unwrap(), Some(250));
        for bad in [
            notice.replace("100 de", "99 de"),
            notice.replace("é 250", "é 300"),
            notice.replace("de 250", "de 200"),
            notice.replace("250 cards", "250x cards"),
        ] {
            let mut page = first.clone();
            page["avisos"] = json!([bad]);
            assert!(page_total(&page).is_err());
        }
        let mut cut = first;
        cut.as_object_mut().unwrap().remove("next_cursor");
        assert!(collect(|_| Ok(cut.clone()), None, false).is_err());
    }

    #[test]
    fn an_empty_notice_needs_confirmed_zero() {
        let notice = "Os filtros existem, mas nenhum card visível para você atende a todos ao mesmo tempo. Tire um filtro de cada vez (ou use contar) para ver qual zera o resultado.";
        let empty = json!({"total":0,"items":[],"avisos":[notice]});
        assert!(collect(|_| Ok(empty.clone()), None, false).unwrap().is_empty());
        for page in [
            json!({"items":[],"avisos":[notice]}),
            json!({"total":1,"items":[],"avisos":[notice]}),
            json!({"total":0,"items":[],"avisos":[notice,"Filtro ignorado"]}),
        ] {
            assert!(page_total(&page).is_err());
        }
    }

    #[test]
    fn notice_rejects_a_truncated_list_with_or_without_cursor() {
        let items: Vec<_> = (0..100).map(|n| json!({"key":format!("PI-{n}")})).collect();
        let mut page = json!({"items":items, "avisos":["Esta página traz 100 de 250."]});
        for deduplicate in [false, true] {
            assert!(collect(|_| Ok(page.clone()), None, deduplicate).is_err());
            page["next_cursor"] = Value::Null;
            assert!(collect(|_| Ok(page.clone()), None, deduplicate).is_err());
            page.as_object_mut().unwrap().remove("next_cursor");
        }
    }

    #[test]
    fn notice_checks_page_size_and_expected_total_across_cursors() {
        let mut first =
            json!({"items":[{"key":"PI-1"},{"key":"PI-2"}], "avisos":["Esta página traz 2 de 3."], "total":2});
        assert!(collect(|_| Ok(first.clone()), None, false).is_err());
        first["total"] = Value::Null;
        first["next_cursor"] = json!("second");
        let last = json!({"items":[{"key":"PI-3"}],"avisos":["Esta página traz 1 de 3."]});
        let run = |page: Value| {
            collect(
                |cursor| Ok(if cursor.is_none() { first.clone() } else { page.clone() }),
                None,
                false,
            )
        };
        assert_eq!(run(last.clone()).unwrap().len(), 3);
        assert!(run(json!({"items":[]})).is_err());
        let mut bad = last.clone();
        bad["avisos"] = json!(["Esta página traz 1 de 4."]);
        assert!(run(bad).is_err());
        let mut bad = last.clone();
        bad["avisos"] = json!(["Esta página traz 2 de 3."]);
        assert!(run(bad).is_err());
        let single = json!({"items":[{"key":"PI-1"}],"avisos":["Esta página traz 1 de 1."]});
        assert_eq!(collect(|_| Ok(single.clone()), None, true).unwrap().len(), 1);
    }
}
