//! O card do ME.PRO por inteiro, lido só ao abrir: campos, anexos, cards
//! ligados, desenvolvimento e histórico. O que o ME.PRO não entregar volta
//! como `None`, sem derrubar o resto.
use crate::mepro::{call, cards, carry, report_connection, run, stored, uuid_v4, valid_key, Card, API};
use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{LazyLock, Mutex}, time::{Duration, Instant}};

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Fields {
    pub reporter: Option<String>,
    pub sprint: Option<String>,
    pub team: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct File {
    pub id: String,
    pub name: String,
    pub author: String,
    pub at: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Comment {
    pub author: String,
    /// Data e hora ISO 8601.
    pub at: String,
    pub body: String,
}

/// `more`: há mais no ME.PRO do que o app leu.
#[derive(Serialize, Debug, PartialEq)]
pub struct Part<T> {
    pub list: Vec<T>,
    pub more: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Linked {
    pub key: String,
    pub title: String,
    /// Tipo e status; ausente quando a leitura do outro card falha.
    pub card: Option<Card>,
}

/// Um item da aba Desenvolvimento: MR, branch ou deploy.
#[derive(Serialize, Debug, PartialEq)]
pub struct Dev {
    pub kind: String,
    pub project: String,
    pub state: String,
    pub title: String,
    pub url: String,
    pub at: String,
    /// Número do MR.
    pub iid: Option<u64>,
    /// Ambiente do deploy.
    pub place: Option<String>,
}

/// O que a pessoa pode mudar neste card.
#[derive(Serialize, Debug, PartialEq)]
pub struct Can {
    pub title: bool,
    pub description: bool,
    pub assignee: bool,
    pub sprint: bool,
    pub files: bool,
}

/// Pessoa ou card citado na descrição: `token` é como vem no texto.
#[derive(Serialize, Debug, PartialEq)]
pub struct Mention {
    pub token: String,
    pub name: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CardPage {
    pub card: Card,
    /// Vai de volta em cada edição: o ME.PRO recusa se alguém mudou o card antes.
    pub version: Option<i64>,
    /// `None` quando não deu para saber; aí quem responde é o ME.PRO, ao salvar.
    pub can: Option<Can>,
    pub mentions: Vec<Mention>,
    pub fields: Option<Fields>,
    /// Os mais recentes primeiro.
    pub comments: Option<Part<Comment>>,
    pub files: Option<Part<File>>,
    pub links: Option<Vec<Linked>>,
    pub dev: Option<Part<Dev>>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    pub field: String,
    pub action: String,
    pub from: String,
    pub to: String,
    pub author: String,
    pub at: String,
}

fn text(v: &Value, field: &str) -> String {
    v[field].as_str().unwrap_or("").trim().to_string()
}

/// Página de uma aba. Sem a lista, é erro: vazio diria que não há nada.
fn part<T>(tab: &Value, item: impl Fn(&Value) -> Option<T>) -> Option<Part<T>> {
    let list = tab["itens"].as_array()?;
    let more = tab["mais"] == true || tab["next_cursor"].as_str().is_some_and(|c| !c.is_empty());
    Some(Part { list: list.iter().filter_map(item).collect(), more })
}

fn fields(list: &[Value]) -> Fields {
    let of = |ids: &[&str]| {
        let found = list.iter().find(|c| ids.iter().any(|id| c["field_id"] == *id))?;
        let value = found["valor"].as_array().map_or(&found["valor"], |a| a.last().unwrap_or(&Value::Null));
        value.as_str().map(str::trim).filter(|s| !s.is_empty() && *s != "(vazio)").map(String::from)
    };
    // Alguns campos vêm com o identificador no lugar do nome.
    let named = |s: &String| s.chars().any(char::is_alphabetic) && !(s.len() == 36 && s.matches('-').count() == 4);
    Fields { reporter: of(&["relator", "relator_nome", "reporter"]).filter(named), sprint: of(&["sprint"]), team: of(&["team_id", "team"]).filter(named) }
}

fn dev(item: &Value) -> Option<Dev> {
    let detail = &item["detalhe"];
    let kind = text(item, "tipo");
    // Só citar o card na descrição não faz do MR o trabalho dele.
    if !matches!(kind.as_str(), "mr" | "branch" | "deploy") || detail["so_citado_na_descricao"] == true {
        return None;
    }
    Some(Dev {
        project: text(item, "projeto"), state: text(item, "estado"), title: text(item, "titulo"),
        url: Some(text(item, "url")).filter(|u| u.starts_with("https://")).unwrap_or_default(),
        at: text(item, "quando"), iid: detail["iid"].as_u64(), place: detail["ambiente"].as_str().map(String::from), kind,
    })
}

fn links(base: &str, token: &str, key: &str) -> Option<Vec<Linked>> {
    let v = call(base, token, Method::GET, &format!("/issues/{key}/links"), None).ok()?;
    let mut found: Vec<(String, String)> = vec![];
    for l in v["items"].as_array()? {
        let side = |name: &str| (text(l, &format!("{name}_key")), text(l, &format!("{name}_titulo")));
        let other = if l["origem_key"] == key { side("destino") } else { side("origem") };
        if valid_key(&other.0).is_ok() && other.0 != key && !found.iter().any(|(k, _)| *k == other.0) {
            found.push(other);
        }
    }
    let keys: Vec<String> = found.iter().map(|(k, _)| k.clone()).collect();
    let mut known = if keys.is_empty() { vec![] } else { cards(base, token, &keys).unwrap_or_default() };
    Some(found.into_iter().map(|(key, title)| {
        let card = known.iter().position(|c| c.key == key).map(|i| known.swap_remove(i));
        Linked { key, title, card }
    }).collect())
}

/// `who` é `/me/permissions`. Card sem projeto (`macro`) segue a regra de Tarefa.
fn can(who: &Value, macro_: Option<&str>) -> Option<Can> {
    let all = |yes| Can { title: yes, description: yes, assignee: yes, sprint: yes, files: yes };
    if who["admin"] == true {
        return Some(all(true));
    }
    let kind = who["tipos"].as_array()?.iter().find(|t| t["tipo"].as_str().is_some_and(|t| t.eq_ignore_ascii_case(macro_.unwrap_or("Tarefa"))))?;
    if kind["editar"].as_bool()? {
        return Some(all(true));
    }
    let only: Vec<&str> = kind["campos_editaveis"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let has = |name: &str| only.contains(&name);
    Some(Can { title: has("summary"), description: has("descricao"), assignee: has("responsavel"), sprint: has("sprint"), files: has("anexos") })
}

fn mentions(v: &Value) -> Vec<Mention> {
    let list = v["mencoes"].as_array().into_iter().flatten();
    list.filter_map(|m| {
        let of = |field: &str| Some(text(m, field)).filter(|t| !t.is_empty());
        let name = if m["tipo"] == "pessoa" { of("nome").map(|n| format!("@{n}")) } else { of("chave").or_else(|| of("nome")) };
        Some(Mention { token: of("token")?, name: name? })
    })
    .collect()
}

/// As permissões mudam pouco e só decidem o que a tela oferece: quem deixa ou não
/// gravar é o ME.PRO. Ficam na memória, por conexão.
static WHO: LazyLock<Mutex<Permissions>> = LazyLock::new(Default::default);
type Permissions = HashMap<(String, u64), (Instant, Value)>;
const WHO_FOR: Duration = Duration::from_secs(3600);

/// A conta mudou: nada dela fica guardado.
pub(crate) fn forget() {
    if let Ok(mut kept) = WHO.lock() {
        kept.clear();
    }
}

fn who(base: &str, token: &str, fresh: bool) -> Option<Value> {
    let id = (base.to_string(), report_connection());
    let kept = WHO.lock().ok()?.get(&id).filter(|(at, _)| !fresh && at.elapsed() < WHO_FOR).map(|(_, v)| v.clone());
    if kept.is_some() {
        return kept;
    }
    let v = call(base, token, Method::GET, "/me/permissions", None).ok()?;
    WHO.lock().ok()?.insert(id, (Instant::now(), v.clone()));
    Some(v)
}

/// Uma aba do card. Vazia, ela vem sem a lista e com o motivo; sem um nem outro, não deu para ler.
fn tab(v: &Value, name: &str) -> Value {
    let empty = || v["abas"].as_array().into_iter().flatten().any(|a| a["aba"] == name && a["disponivel"] == false && (a["motivo"] == "vazia" || a["motivo"] == "nao_existe_neste_tipo"));
    if v[name].is_null() && empty() { json!([]) } else { v[name].clone() }
}

fn tab_part<T>(v: &Value, name: &str, item: impl Fn(&Value) -> Option<T>) -> Option<Part<T>> {
    let tab = tab(v, name);
    if tab.is_array() { part(&json!({ "itens": tab }), item) } else { part(&tab, item) }
}

fn comments(v: &Value) -> Option<Part<Comment>> {
    let found = tab_part(v, "comentarios", |c| Some(c["corpo"].as_str().map(|_| Comment { author: text(c, "autor"), at: text(c, "criado_em"), body: text(c, "corpo") })))?;
    // Um comentário sem texto diria que a conversa está inteira.
    Some(Part { list: found.list.into_iter().collect::<Option<_>>()?, more: found.more })
}

/// O card e as abas vêm em uma leitura; os vínculos, em outra, ao mesmo tempo.
/// `fresh`: a pessoa pediu para atualizar, e as permissões também são lidas.
pub fn page(base: &str, token: &str, key: &str, fresh: bool) -> Result<CardPage, String> {
    let key = valid_key(key)?;
    let (v, links, who) = std::thread::scope(|all| {
        let links = all.spawn(carry(|| links(base, token, key)));
        let who = all.spawn(carry(|| who(base, token, fresh)));
        let v = call(base, token, Method::GET, &format!("/issues/{key}?abas=campos,comentarios,anexos,desenvolvimento"), None);
        (v, links.join().ok().flatten(), who.join().ok().flatten())
    });
    let v = v?;
    let card: Card = serde_json::from_value(v.clone()).map_err(|e| format!("Resposta inesperada do ME.PRO: {e}"))?;
    if card.key != key {
        return Err("O ME.PRO devolveu outro card.".into());
    }
    Ok(CardPage {
        version: v["version"].as_i64(),
        can: who.and_then(|who| can(&who, card.macro_.as_deref())),
        mentions: mentions(&v),
        fields: tab(&v, "campos").as_array().map(|list| fields(list)),
        comments: comments(&v),
        files: tab_part(&v, "anexos", |f| Some(File { id: text(f, "id"), name: Some(text(f, "nome")).filter(|n| !n.is_empty())?, author: text(f, "autor"), at: text(f, "criado_em") })),
        links,
        dev: tab_part(&v, "desenvolvimento", dev),
        card,
    })
}

/// As mudanças do card, da mais nova para a mais antiga.
pub fn history(base: &str, token: &str, key: &str) -> Result<Part<Change>, String> {
    let v = call(base, token, Method::GET, &format!("/issues/{}/history?limit=50", valid_key(key)?), None)?;
    part(&v["historico"], |h| Some(Change {
        field: text(h, "campo"), action: text(h, "acao"), from: text(h, "de"), to: text(h, "para"), author: text(h, "autor"), at: text(h, "em"),
    }))
    .ok_or_else(|| "O ME.PRO não devolveu o histórico.".into())
}

/// Endereço para baixar um anexo; vale por poucos minutos. O nome do campo não
/// é documentado: serve o único endereço da resposta.
pub fn file_url(base: &str, token: &str, key: &str, id: &str) -> Result<String, String> {
    let v = call(base, token, Method::GET, &format!("/issues/{}/attachments/{}/download", valid_key(key)?, valid_key(id)?), None)?;
    let urls: Vec<&str> = v.as_object().into_iter().flat_map(|o| o.values()).filter_map(Value::as_str).filter(|s| s.starts_with("https://")).collect();
    match urls[..] {
        [url] => Ok(url.into()),
        _ => Err("O ME.PRO não devolveu o endereço do anexo. Abra o card no ME.PRO para vê-lo.".into()),
    }
}

/// Liga dois cards. Pela API, a ligação não pode ser desfeita.
pub fn link(base: &str, token: &str, key: &str, other: &str) -> Result<(), String> {
    let (key, other) = (valid_key(key)?, valid_key(other)?);
    if key == other {
        return Err("Um card não pode ser ligado a ele mesmo.".into());
    }
    let body = json!({ "source_key": key, "target_key": other, "link_type": "relates", "idempotency_key": uuid_v4() });
    call(base, token, Method::POST, "/issues/link", Some(body)).map(|_| ())
}

#[tauri::command]
pub async fn mepro_card_page(key: String, fresh: Option<bool>) -> Result<CardPage, String> {
    run(false, move || page(API, &stored()?, &key, fresh.unwrap_or(false))).await
}

#[tauri::command]
pub async fn mepro_card_history(key: String) -> Result<Part<Change>, String> {
    run(false, move || history(API, &stored()?, &key)).await
}

#[tauri::command]
pub async fn mepro_file_url(key: String, id: String) -> Result<String, String> {
    run(false, move || file_url(API, &stored()?, &key, &id)).await
}

#[tauri::command]
pub async fn mepro_link(key: String, other: String) -> Result<(), String> {
    run(false, move || link(API, &stored()?, &key, &other)).await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// ME.PRO simulado: o que não estiver em `reply` responde 422.
    fn server(reply: impl Fn(&str) -> Option<Value> + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
        answering(move |url| reply(url).map_or((422, json!({})), |v| (200, v)))
    }

    pub(crate) fn answering(reply: impl Fn(&str) -> (u16, Value) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let log = Arc::new(Mutex::new(vec![]));
        let seen = log.clone();
        std::thread::spawn(move || {
            for mut req in server.incoming_requests() {
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let url = req.url().to_string();
                seen.lock().unwrap().push(format!("{} {url} {body}", req.method()));
                let (code, answer) = reply(&url);
                let _ = req.respond(tiny_http::Response::from_string(answer.to_string()).with_status_code(code));
            }
        });
        (base, log)
    }

    const TABS: &str = "/issues/PF-2?abas=campos,comentarios,anexos,desenvolvimento";

    fn whole() -> Value {
        json!({"key":"PF-2","titulo":"Total","descricao":"Texto [~pessoa:7] e [~card:PF-9]","version":7,"macro":"PF","mencoes":[
            {"token":"[~pessoa:7]","tipo":"pessoa","nome":"Ana"},{"token":"[~card:PF-9]","tipo":"card","chave":"PF-9","nome":"Nove"},{"tipo":"card"}
        ],"campos":[
            {"field_id":"relator","nome":"Relator","valor":"Carla"},
            {"field_id":"sprint","valor":["Sprint 1","Sprint 2"]},
            {"field_id":"team_id","valor":"(vazio)"}
        ],
        "comentarios":{"itens":[{"autor":"Caio","corpo":" Retorno QA ","criado_em":"y"}],"next_cursor":"c"},
        "anexos":{"itens":[{"id":"a1","nome":"tela.png","autor":"Ana","criado_em":"x"},{"id":"a2"}],"next_cursor":"b"},
        "desenvolvimento":{"itens":[
            {"tipo":"mr","estado":"merged","projeto":"g/web","titulo":"t","url":"https://git/7","quando":"q","detalhe":{"iid":7,"so_citado_na_descricao":false}},
            {"tipo":"mr","estado":"opened","detalhe":{"iid":8,"so_citado_na_descricao":true}},
            {"tipo":"commit","titulo":"c"},
            {"tipo":"deploy","estado":"successful","url":"javascript:x","detalhe":{"ambiente":"trunk"}}
        ]},
        "abas":[{"aba":"campos","disponivel":true},{"aba":"comentarios","disponivel":true},{"aba":"anexos","disponivel":true},{"aba":"desenvolvimento","disponivel":true}]})
    }

    fn opened(url: &str) -> Option<Value> {
        match url {
            TABS => Some(whole()),
            "/me/permissions" => Some(json!({"admin":false,"tipos":[{"tipo":"PF","editar":true}]})),
            "/issues/PF-2/links" => Some(json!({"items":[
                {"origem_key":"PF-2","destino_key":"PF-3","destino_titulo":"Três"},
                {"origem_key":"PF-4","origem_titulo":"Quatro","destino_key":"PF-2"},
                {"origem_key":"PF-2","destino_key":"PF-3","destino_titulo":"Três"}
            ]})),
            "/search" => Some(json!({"items":[{"key":"PF-4","titulo":"Quatro","status":"Code Review"}]})),
            _ => None,
        }
    }

    #[test]
    fn reads_the_whole_card() {
        let (base, log) = server(opened);
        let page = page(&base, "tok", "PF-2", false).unwrap();
        assert_eq!(page.card.descricao.as_deref(), Some("Texto [~pessoa:7] e [~card:PF-9]"));
        assert_eq!((page.version, page.can), (Some(7), Some(Can { title: true, description: true, assignee: true, sprint: true, files: true })));
        assert_eq!(page.mentions.iter().map(|m| (m.token.as_str(), m.name.as_str())).collect::<Vec<_>>(), [("[~pessoa:7]", "@Ana"), ("[~card:PF-9]", "PF-9")]);
        assert_eq!(page.fields.unwrap(), Fields { reporter: Some("Carla".into()), sprint: Some("Sprint 2".into()), team: None });
        let comments = page.comments.unwrap();
        assert_eq!((comments.list, comments.more), (vec![Comment { author: "Caio".into(), at: "y".into(), body: "Retorno QA".into() }], true));
        let files = page.files.unwrap();
        assert_eq!((files.list.len(), files.list[0].name.as_str(), files.more), (1, "tela.png", true));
        let links = page.links.unwrap();
        assert_eq!(links.iter().map(|l| (l.key.as_str(), l.title.as_str(), l.card.is_some())).collect::<Vec<_>>(), [("PF-3", "Três", false), ("PF-4", "Quatro", true)]);
        let dev = page.dev.unwrap();
        assert_eq!(dev.list.iter().map(|d| (d.kind.as_str(), d.iid, d.place.as_deref(), d.url.as_str())).collect::<Vec<_>>(), [("mr", Some(7), None, "https://git/7"), ("deploy", None, Some("trunk"), "")]);
        // O card, os vínculos, os cards ligados e as permissões.
        assert_eq!(log.lock().unwrap().len(), 4);
    }

    #[test]
    fn permissions_are_read_once_until_the_person_refreshes() {
        let (base, log) = server(opened);
        let asked = |fresh| {
            assert!(page(&base, "tok", "PF-2", fresh).unwrap().can.is_some());
            log.lock().unwrap().iter().filter(|l| l.contains("/me/permissions")).count()
        };
        assert_eq!([asked(false), asked(false), asked(true)], [1, 1, 2]);
    }

    #[test]
    fn a_failed_permission_read_is_not_kept() {
        let (base, log) = server(|url| if url == "/me/permissions" { None } else { opened(url) });
        for _ in 0..2 {
            assert!(page(&base, "tok", "PF-2", false).unwrap().can.is_none());
        }
        assert_eq!(log.lock().unwrap().iter().filter(|l| l.contains("/me/permissions")).count(), 2);
    }

    // A aba vazia não traz a lista, só o motivo. A que falhou também não: as duas não podem parecer iguais.
    #[test]
    fn an_empty_tab_is_not_a_missing_one() {
        let of = |reason: &str| {
            let tabs: Vec<Value> = ["campos", "comentarios", "anexos", "desenvolvimento"].iter().map(|t| json!({"aba":t,"disponivel":false,"motivo":reason})).collect();
            let (base, _) = server(move |url| (url == TABS).then(|| json!({"key":"PF-2","abas":tabs})));
            let p = page(&base, "tok", "PF-2", false).unwrap();
            [p.fields.is_some(), p.comments.is_some_and(|c| c.list.is_empty()), p.files.is_some_and(|f| f.list.is_empty()), p.dev.is_some_and(|d| d.list.is_empty())]
        };
        assert_eq!(of("vazia"), [true; 4]);
        assert_eq!(of("nao_existe_neste_tipo"), [true; 4]);
        assert_eq!(of("indisponivel"), [false; 4]);
        assert_eq!(of("sem_permissao"), [false; 4]);
    }

    #[test]
    fn a_comment_without_text_is_not_shown_as_complete() {
        let (base, _) = server(|url| (url == TABS).then(|| json!({"key":"PF-2","comentarios":{"itens":[{"autor":"Ana"}]}})));
        assert!(page(&base, "tok", "PF-2", false).unwrap().comments.is_none());
    }

    #[test]
    fn says_what_the_person_can_change() {
        let who = json!({"admin":false,"tipos":[
            {"tipo":"PI","editar":false,"campos_editaveis":["responsavel","anexos"]},
            {"tipo":"CP","editar":false,"campos_editaveis":["summary","nome","responsavel"]},
            {"tipo":"PD","editar":false},
            {"tipo":"Tarefa","editar":true}
        ]});
        let of = |macro_: Option<&str>| can(&who, macro_).map(|c| [c.title, c.description, c.assignee, c.sprint, c.files]);
        assert_eq!(of(Some("PI")), Some([false, false, true, false, true]));
        assert_eq!(of(Some("CP")), Some([true, false, true, false, false]));
        assert_eq!(of(Some("PD")), Some([false; 5]));
        assert_eq!(of(None), Some([true; 5]));
        // Tipo que as permissões não citam: não dá para dizer que não pode.
        assert_eq!(of(Some("XX")), None);
        assert_eq!(can(&json!({"admin":true,"tipos":[]}), Some("PI")).map(|c| c.description), Some(true));
        assert!(can(&json!({}), None).is_none());
    }

    #[test]
    fn an_identifier_is_not_shown_as_a_name() {
        let team = |v: &str| fields(&[json!({"field_id":"team_id","valor":v})]).team;
        assert_eq!(team("Compras"), Some("Compras".into()));
        assert_eq!((team("4021"), team("0b0e1f6a-1c2d-4e3f-8a9b-0c1d2e3f4a5b")), (None, None));
    }

    #[test]
    fn a_missing_part_does_not_hide_the_card() {
        // Resposta sem a lista não é lista vazia.
        let (base, _) = server(|url| (url == TABS).then(|| json!({"key":"PF-2","campos":null,"desenvolvimento":{}})));
        let page = page(&base, "tok", "PF-2", false).unwrap();
        assert!(page.fields.is_none() && page.comments.is_none() && page.files.is_none() && page.links.is_none() && page.dev.is_none() && page.can.is_none() && page.version.is_none());
        let (base, _) = server(|_| Some(json!({"key":"PF-9","descricao":"x"})));
        assert!(super::page(&base, "tok", "PF-2", false).is_err());
        assert!(super::page(&base, "tok", "PF-2/../x", false).is_err());
    }

    #[test]
    fn history_comes_in_order_and_an_incomplete_answer_is_an_error() {
        let (base, _) = server(|_| Some(json!({"historico":{"itens":[{"campo":"status","acao":"update","de":"To Do","para":"In Development","autor":"Ana","em":"x"}],"next_cursor":null}})));
        let found = history(&base, "tok", "PF-2").unwrap();
        assert_eq!((found.list[0].from.as_str(), found.list[0].to.as_str(), found.more), ("To Do", "In Development", false));
        let (base, _) = server(|_| Some(json!({})));
        assert!(history(&base, "tok", "PF-2").is_err());
    }

    #[test]
    fn a_file_opens_only_at_the_one_safe_address() {
        for (answer, ok) in [
            (json!({"link":"https://arquivos/1","expira_em":"x"}), true),
            (json!({"url":"file:///etc/passwd"}), false),
            (json!({"url":"https://a","outro":"https://b"}), false),
        ] {
            let (base, _) = server(move |_| Some(answer.clone()));
            assert_eq!(file_url(&base, "tok", "PF-2", "a-1").is_ok(), ok);
        }
        assert!(file_url("http://127.0.0.1:1", "tok", "PF-2", "../x").is_err());
    }

    #[test]
    fn links_two_cards_once() {
        let (base, log) = server(|_| Some(json!({})));
        link(&base, "tok", "PF-2", "PF-3").unwrap();
        assert!(link(&base, "tok", "PF-2", "PF-2").is_err());
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 1);
        assert!(log[0].starts_with("POST /issues/link ") && log[0].contains(r#""target_key":"PF-3""#) && log[0].contains("idempotency_key"));
    }
}
