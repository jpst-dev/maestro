//! O feed `GET /changes`: quais cards mudaram desde a última vez, em uma chamada só.
//! Ele não diz nada sobre desenvolvimento (MR, build, deploy) e não filtra por pessoa nem
//! por chave. O cursor é sempre o que o ME.PRO devolveu: um inventado é aceito e nunca
//! mais traz nada.
use serde::Serialize;
use serde_json::Value;

use crate::mepro_pages::{get, INVALID};

/// Um filtro estreito chega ao fim em poucas páginas, e o cursor do fim vale para o feed
/// inteiro. Sem filtro e sem cursor o ME.PRO passa do tempo limite.
const TO_THE_END: &str = "tipos_card=PI&eventos=vinculo";
const NEWS: &str = "incluir_cards=true&fields=pai_key,responsavel_nome";
const PAGES: usize = 20;

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    key: String,
    /// O próprio card mudou. Falso quando foi só comentário, anexo ou vínculo.
    fields: bool,
    parent: Option<String>,
    owner: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Changes {
    cursor: Option<String>,
    /// Chegou ao fim. Senão, a próxima leitura continua do cursor.
    done: bool,
    items: Vec<Change>,
}

/// `skip`: só quer o cursor do fim do feed, e o que passar no caminho não interessa.
pub fn changes(base: &str, token: &str, cursor: Option<&str>, skip: bool) -> Result<Changes, String> {
    if cursor.is_none() && !skip {
        return Err(INVALID.into());
    }
    let path = format!("/changes?{}", if skip { TO_THE_END } else { NEWS });
    let mut read = Changes { cursor: cursor.map(String::from), done: false, items: vec![] };
    for n in 0..PAGES {
        let page = get(base, token, &path, read.cursor.as_deref()).and_then(|v| page(&v, read.cursor.as_deref()));
        match page {
            Ok((cursor, more, items)) => {
                read.cursor = Some(cursor);
                read.done = !more;
                if !skip {
                    read.items.extend(items);
                }
            }
            // O que já veio não se perde: a próxima leitura continua daqui.
            Err(e) if n == 0 => return Err(e),
            Err(_) => break,
        }
        if read.done {
            break;
        }
    }
    Ok(read)
}

fn page(v: &Value, before: Option<&str>) -> Result<(String, bool, Vec<Change>), String> {
    let cursor = v["cursor"].as_str().filter(|c| !c.is_empty()).ok_or(INVALID)?;
    let more = v["mais"].as_bool().ok_or(INVALID)?;
    if more && before == Some(cursor) {
        return Err(INVALID.into());
    }
    let items = v["itens"].as_array().ok_or(INVALID)?.iter().map(change).collect::<Result<_, _>>()?;
    Ok((cursor.into(), more, items))
}

fn change(item: &Value) -> Result<Change, String> {
    let text = |f: &str| item["card"][f].as_str().map(String::from);
    let around = |t: &Value| matches!(t.as_str(), Some("comentario" | "anexo" | "vinculo" | "mensagem"));
    Ok(Change {
        key: item["key"].as_str().filter(|k| !k.is_empty()).ok_or(INVALID)?.into(),
        // Um tipo que o app não conhece conta como mudança no card.
        fields: !item["tipos"].as_array().is_some_and(|t| !t.is_empty() && t.iter().all(around)),
        parent: text("pai_key"),
        owner: text("responsavel_nome"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mepro::tests::page_server;
    use serde_json::json;

    // Formato medido no ME.PRO, com dados fictícios.
    #[test]
    fn news_come_with_the_parent_and_the_owner() {
        let (base, log) = page_server(|n| (200, match n {
            1 => json!({"cursor":"20-5","mais":true,"itens":[
                {"key":"PF-1","tipo_card":"PF","version":7,"tipos":["comentario","anexo"],"card":{"key":"PF-1","pai_key":"PF-9","responsavel_nome":"Ana Souza"}}
            ]}),
            _ => json!({"cursor":"21-6","mais":false,"itens":[
                {"key":"PF-2","tipos":["comentario","etapa"],"card":{"key":"PF-2","pai_key":null}},
                {"key":"PF-3","tipos":["novidade-futura"]}
            ]}),
        }));
        let read = changes(&base, "tok", Some("10-4"), false).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), json!({"cursor":"21-6","done":true,"items":[
            {"key":"PF-1","fields":false,"parent":"PF-9","owner":"Ana Souza"},
            {"key":"PF-2","fields":true,"parent":null,"owner":null},
            {"key":"PF-3","fields":true,"parent":null,"owner":null}
        ]}));
        let log = log.lock().unwrap();
        assert!(log[0].contains("incluir_cards=true") && log[0].contains("&cursor=10-4") && !log[0].contains("tipos_card"), "{log:?}");
        assert!(log[1].contains("&cursor=20-5"));
    }

    #[test]
    fn the_first_cursor_comes_from_the_narrow_filter() {
        let (base, log) = page_server(|n| (200, json!({"cursor":format!("{n}-1"),"mais":n < 3,"itens":[{"key":"PI-1","tipos":["vinculo"]}]})));
        let read = changes(&base, "tok", None, true).unwrap();
        assert_eq!(read, Changes { cursor: Some("3-1".into()), done: true, items: vec![] });
        let log = log.lock().unwrap();
        assert!(log.iter().all(|l| l.contains("tipos_card=PI&eventos=vinculo")), "{log:?}");
        assert!(!log[0].contains("cursor="));
        // Sem cursor, o feed só pode ser lido com o filtro.
        assert!(changes(&base, "tok", None, false).is_err());
        assert_eq!(log.len(), 3);
    }

    #[test]
    fn an_interrupted_read_continues_from_where_it_stopped() {
        let (base, _) = page_server(|n| if n == 1 { (200, json!({"cursor":"2-1","mais":true,"itens":[{"key":"PF-1","tipos":["campo"]}]})) } else { (504, json!({})) });
        let read = changes(&base, "tok", Some("1-1"), false).unwrap();
        assert_eq!((read.cursor.as_deref(), read.done, read.items.len()), (Some("2-1"), false, 1));
        // Sem nada lido, é falha.
        let (base, _) = page_server(|_| (422, json!({"title":"cursor inválido"})));
        assert_eq!(changes(&base, "tok", Some("1-1"), false).unwrap_err(), "ME.PRO: cursor inválido");
    }

    #[test]
    fn a_strange_answer_never_means_no_news() {
        for bad in [
            json!({}),
            json!({"cursor":"2-1","mais":false}),
            json!({"mais":false,"itens":[]}),
            json!({"cursor":"","mais":false,"itens":[]}),
            json!({"cursor":"2-1","itens":[]}),
            json!({"cursor":"1-1","mais":true,"itens":[]}),
            json!({"cursor":"2-1","mais":false,"itens":[{"tipos":["campo"]}]}),
        ] {
            let (base, _) = page_server({ let bad = bad.clone(); move |_| (200, bad.clone()) });
            assert_eq!(changes(&base, "tok", Some("1-1"), false).unwrap_err(), INVALID, "{bad}");
        }
    }
}
