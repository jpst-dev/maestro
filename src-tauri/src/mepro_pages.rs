//! Coleção completa ou erro. Nunca publicar o prefixo lido como se fosse o conjunto.
use crate::mepro::{call, valid_key};
use reqwest::Method;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub const INVALID: &str = "Não foi possível confirmar a lista completa de cards do ME.PRO.";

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
        let Some((n, total)) = text
            .strip_prefix("esta página traz ")
            .and_then(|s| s.split_once(" de "))
        else {
            return Err(INVALID.into());
        };
        // N descreve só esta página. M deve conferir com todas as páginas juntas.
        let size = n.parse::<usize>().map_err(|_| INVALID)?;
        let total = total.parse::<u64>().map_err(|_| INVALID)?;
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
