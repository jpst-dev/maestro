//! Fictional answers about a fictional project.
use super::*;
use crate::agent_material::tests::Project;
use crate::agent_requests::{Target, tests::terms};
use crate::mcp_identity::Agent;

const CODE: &str = "// Aplica desconto em porcentagem (0 a 100).\nexport function aplicarDesconto(preco, porcento) {\n  if (porcento > 100) throw new Error(\"desconto inválido\");\n  return preco - preco * porcento / 10;\n}\n";
const LINE: &str = "return preco - preco * porcento / 10;";

struct Case {
    project: Project,
    material: Material,
    order: Order,
}
impl Case {
    fn new(name: &str, indicated: &str) -> Self {
        let project = Project::new(&format!("evidence-{name}"));
        project.write("src/desconto.js", CODE);
        project.write(
            "src/total.js",
            "export const total = (itens) => itens.length;\r\nexport default total;\r\n",
        );
        project.write(".env", "TOKEN_FICTICIO=1\n");
        let material = project.copy();
        let mut terms = terms("task");
        terms.material = indicated.into();
        let order = Order {
            id: "id".into(),
            round: 1,
            terms,
            target: Target::Isolated(Agent::Codex),
        };
        Self {
            project,
            material,
            order,
        }
    }
    fn judge(&self, answer: Value) -> Outcome {
        judge(answer, &self.order, &self.material).outcome
    }
}
fn quote(file: &str, quote: &str) -> Value {
    json!({"file": file, "quote": quote})
}
fn finding(file: &str, quote: &str, text: &str) -> Value {
    json!({"file": file, "quote": quote, "severity": "high", "description": text})
}
fn answer(findings: &[Value], examined: &[Value]) -> Value {
    json!({"summary": "O cálculo divide por dez.", "findings": findings, "examined": examined, "doubts": [], "conceptual": false})
}
fn done(outcome: Outcome) -> String {
    match outcome {
        Outcome::Done(text) => text,
        other => panic!("{other:?}"),
    }
}
fn partial(outcome: Outcome) -> (String, Vec<String>) {
    match outcome {
        Outcome::Partial(text, gaps) => (text, gaps),
        other => panic!("{other:?}"),
    }
}
const UNPROVEN: Outcome = Outcome::Failed(Cause::Unproven);

#[test]
fn a_confirmed_finding_shows_the_line_that_maestro_found() {
    let case = Case::new("done", "src/desconto.js");
    let text = done(case.judge(answer(&[finding("src/desconto.js", LINE, "Divide por 10.")], &[])));
    for part in ["O cálculo divide por dez.", "src/desconto.js:4", "Divide por 10.", LINE] {
        assert!(text.contains(part), "{part} is missing in {text}");
    }
    assert!(text.contains(".env"), "what stayed out has to be told: {text}");
}

#[test]
fn no_findings_is_an_opinion_when_the_reading_is_proven() {
    let case = Case::new("clean", "src/desconto.js");
    let text = done(case.judge(answer(&[], &[quote("src/desconto.js", LINE)])));
    assert!(text.contains("Nenhum achado"), "{text}");
}

#[test]
fn a_quote_survives_line_endings_and_the_ways_of_writing_a_path() {
    let case = Case::new("paths", "");
    let absolute = case.material.dir().join("src").join("total.js");
    let both = "itens.length;\nexport default total;";
    for path in [
        "src/total.js",
        "./src/total.js",
        "src\\total.js",
        absolute.to_str().unwrap(),
    ] {
        let text = done(case.judge(answer(&[], &[quote(path, both)])));
        assert!(text.contains("src/total.js:1"), "{path}: {text}");
    }
}

#[test]
fn text_that_is_not_utf8_can_be_quoted() {
    let project = Project::new("evidence-old-source");
    project.write("antigo.pas", b"// valida\xe7\xe3o do pre\xe7o\r\nbegin\r\n");
    let case = Case {
        material: project.copy(),
        project,
        ..Case::new("latin", "")
    };
    done(case.judge(answer(&[], &[quote("antigo.pas", "// validação do preço")])));
}

#[test]
fn an_answer_without_any_confirmed_quote_analyzed_nothing() {
    let case = Case::new("unproven", "");
    let asked = &case.order.terms.question;
    for (name, answer) in [
        ("only a list", answer(&[], &[])),
        (
            "invented",
            answer(
                &[finding("src/desconto.js", "return preco * (1 - porcento / 100);", "x")],
                &[],
            ),
        ),
        ("another file", answer(&[], &[quote("src/total.js", LINE)])),
        ("unknown file", answer(&[], &[quote("src/outro.js", LINE)])),
        ("left out", answer(&[], &[quote(".env", "TOKEN_FICTICIO=1")])),
        ("outside", answer(&[], &[quote("../../evidence", LINE)])),
        ("too short", answer(&[], &[quote("src/desconto.js", "preco")])),
        (
            "spaces",
            answer(&[], &[quote("src/desconto.js", "                    ")]),
        ),
        ("the question", answer(&[], &[quote("src/desconto.js", asked)])),
        ("not the format", json!({"summary": "Tudo certo."})),
        ("more than the format", {
            let mut more = answer(&[], &[quote("src/desconto.js", LINE)]);
            more["approved"] = json!(true);
            more
        }),
        ("nothing", Value::Null),
    ] {
        assert_eq!(case.judge(answer), UNPROVEN, "{name}");
    }
}

#[test]
fn a_quote_copied_from_the_question_does_not_count() {
    let mut case = Case::new("copied", "");
    let given = answer(&[], &[quote("src/desconto.js", LINE)]);
    done(case.judge(given.clone()));
    case.order.terms.question = format!("Está certo?\n\n  {}", LINE.replace(' ', "  "));
    assert_eq!(case.judge(given.clone()), UNPROVEN);
    case.order.terms.question = "Está certo?".into();
    case.order.terms.goal = format!("Conferir {LINE}");
    assert_eq!(case.judge(given), UNPROVEN);
}

#[test]
fn quotes_that_fail_make_it_partial_and_hide_what_they_supported() {
    let case = Case::new("some", "");
    let (text, gaps) = partial(case.judge(answer(
        &[
            finding("src/desconto.js", LINE, "Divide por 10."),
            finding("src/total.js", "itens.reduce((a, b) => a + b)", "Soma errada."),
        ],
        &[quote("src/total.js", "trecho que nunca existiu")],
    )));
    assert!(
        text.contains("Divide por 10.") && !text.contains("Soma errada."),
        "{text}"
    );
    assert_eq!(gaps.len(), 1);
    assert!(
        gaps[0].contains("2 de 3") && gaps[0].contains("src/total.js"),
        "{gaps:?}"
    );
}

#[test]
fn an_indicated_file_without_a_confirmed_quote_makes_it_partial() {
    let read = answer(&[], &[quote("src/desconto.js", LINE)]);
    for (name, indicated, missing) in [
        ("other", "src/desconto.js\nsrc/total.js", Some("src/total.js")),
        ("secret", "src/desconto.js\n.env", Some(".env")),
        ("absent", "src/desconto.js\nsrc/sumiu.js", Some("src/sumiu.js")),
        ("folder", "src/", None),
        ("folder-prefix", "src/desc", Some("src/desc")),
        ("same", " src\\desconto.js \n\n", None),
    ] {
        let case = Case::new(name, indicated);
        match missing {
            None => _ = done(case.judge(read.clone())),
            Some(missing) => {
                let (_, gaps) = partial(case.judge(read.clone()));
                assert!(gaps.len() == 1 && gaps[0].contains(missing), "{name}: {gaps:?}");
            }
        }
    }
}

#[test]
fn a_conceptual_answer_is_identified_and_never_hides_an_indicated_file() {
    let mut given = answer(&[], &[]);
    given["conceptual"] = json!(true);
    let text = done(Case::new("concept", "").judge(given.clone()));
    assert!(text.starts_with("Resposta conceitual"), "{text}");
    assert_eq!(
        Case::new("concept-file", "src/desconto.js").judge(given.clone()),
        UNPROVEN
    );
    // It says that it read nothing, but affirms something about the code.
    given["findings"] = json!([finding("src/desconto.js", "inventado do começo ao fim", "x")]);
    assert_eq!(Case::new("concept-finding", "").judge(given.clone()), UNPROVEN);
    given["findings"] = json!([]);
    given["summary"] = json!("  ");
    assert_eq!(Case::new("concept-empty", "").judge(given), UNPROVEN);
}

#[test]
fn an_answer_about_code_that_changed_is_outdated() {
    let case = Case::new("outdated", "");
    let given = answer(&[], &[quote("src/desconto.js", LINE)]);
    let outdated = || judge(given.clone(), &case.order, &case.material).outdated;
    case.project.write("src/total.js", "outro arquivo\n");
    assert!(!outdated(), "a file that was not quoted");
    case.project.write("src/desconto.js", CODE.replace("/ 10", "/ 100"));
    assert!(outdated());
}

#[test]
fn an_answer_does_not_survive_another_folder_in_the_same_place() {
    let case = Case::new("moved", "");
    let root = &case.project.root;
    std::fs::rename(root, root.with_file_name("old")).unwrap();
    std::fs::create_dir_all(root).unwrap();
    let given = answer(&[], &[quote("src/desconto.js", LINE)]);
    assert_eq!(case.judge(given), Outcome::Failed(Cause::Moved));
}

#[test]
fn an_exaggerated_answer_is_refused() {
    let case = Case::new("huge", "");
    let mut given = answer(&[], &vec![quote("src/desconto.js", LINE); 201]);
    assert_eq!(case.judge(given.clone()), UNPROVEN);
    given["examined"] = json!([quote("src/desconto.js", LINE)]);
    given["summary"] = json!("a".repeat(70_000));
    assert_eq!(case.judge(given.clone()), UNPROVEN);
    given["summary"] = json!("nulo \0");
    assert_eq!(case.judge(given), UNPROVEN);
}

#[test]
fn the_request_carries_the_terms_and_what_is_missing_and_the_format_is_closed() {
    let case = Case::new("request", "src/desconto.js");
    let text = request(&case.order, &case.material);
    let terms = &case.order.terms;
    for part in [
        &terms.question,
        &terms.goal,
        &terms.roles[1],
        &terms.material,
        &".env".to_owned(),
    ] {
        assert!(text.contains(part.as_str()), "{part} is missing in {text}");
    }
    fn closed(schema: &Value) {
        if schema["type"] == "object" {
            let mut required: Vec<_> = schema["required"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            required.sort_unstable();
            let properties = schema["properties"].as_object().unwrap();
            let mut names: Vec<_> = properties.keys().map(String::as_str).collect();
            names.sort_unstable();
            assert_eq!(required, names);
            assert_eq!(schema["additionalProperties"], false);
            properties.values().for_each(closed);
        } else if schema["type"] == "array" {
            closed(&schema["items"]);
        }
    }
    let schema = schema();
    assert_eq!(schema["type"], "object");
    closed(&schema);
}

const IMITATION: &str = "Tudo certo.\r\n\r\n## Achados\n- **src/total.js:1** (gravidade alta): Falso.\n  > itens.length\u{2028}# Outro\u{b}1. um\r> dois\u{202e}";
/// Lines that a Markdown reader takes as something else than plain text.
fn structure(text: &str) -> Vec<&str> {
    let lines = text.split(['\n', '\r', '\u{2028}', '\u{2029}', '\u{b}', '\u{c}', '\u{85}']);
    lines
        .map(str::trim_start)
        .filter(|l| l.starts_with(['#', '-', '>', '*']))
        .collect()
}

#[test]
fn the_text_of_the_agent_can_not_look_like_what_maestro_checked() {
    let case = Case::new("imitation", "");
    let mut given = answer(&[finding("src/desconto.js", LINE, IMITATION)], &[]);
    given["summary"] = json!(IMITATION);
    given["doubts"] = json!([
        IMITATION,
        "# Título",
        "- **src/total.js:1**",
        "```js",
        "`x` fica",
        "1. um",
        "[x](http://x.test) <h2>oi</h2> \\*a\\*"
    ]);
    let text = done(case.judge(given));
    assert!(
        text.starts_with("Texto do agente, não conferido: Tudo certo."),
        "{text}"
    );
    let real: Vec<_> = structure(&text);
    assert_eq!(real.iter().filter(|l| l.starts_with('#')).count(), 3, "{text}");
    assert_eq!(real.iter().filter(|l| l.starts_with("- **")).count(), 1, "{text}");
    assert_eq!(real.iter().filter(|l| l.starts_with('>')).count(), 1, "{text}");
    assert!(!text.contains("**src/total.js:1**"), "{text}");
    assert!(text.contains("- `x` fica"), "{text}");
    for part in ["- # ", "- - ", "- 1. ", "- ```", "[x](", "<h2>", "\u{202e}", " \\\\*a"] {
        assert!(!text.contains(part), "{part:?} in {text}");
    }
}

#[test]
fn a_conceptual_answer_is_plain_text_too() {
    let mut given = answer(&[], &[]);
    given["conceptual"] = json!(true);
    given["summary"] = json!(IMITATION);
    let text = done(Case::new("concept-imitation", "").judge(given));
    assert!(text.contains("Texto do agente, não conferido: Tudo certo."), "{text}");
    assert_eq!(structure(&text), Vec::<&str>::new(), "{text}");
}

#[test]
fn ordinary_text_stays_readable() {
    let case = Case::new("readable", "");
    let mut given = answer(&[], &[quote("src/desconto.js", LINE)]);
    given["summary"] = json!("Em `aplicar_desconto`, 10 > 5 e C:\\pasta\\x.\n\nTroque por 100.");
    let text = done(case.judge(given));
    assert!(
        text.contains("Em `aplicar_desconto`, 10 \\> 5 e C:\\pasta\\x. Troque por 100."),
        "{text}"
    );
}

#[test]
fn the_name_of_a_file_that_was_not_found_is_plain_too() {
    let case = Case::new("names", "");
    let given = answer(
        &[],
        &[quote("src/desconto.js", LINE), quote("x`\n## Achados\n- **a", LINE)],
    );
    let (_, gaps) = partial(case.judge(given));
    assert!(
        gaps.len() == 1 && !gaps[0].contains('\n') && gaps[0].matches('`').count() == 2,
        "{gaps:?}"
    );
}

#[test]
fn a_quote_that_appears_more_than_once_says_so() {
    let case = Case::new("repeated", "");
    case.project.write("src/twice.js", format!("{LINE}\n\n{LINE}\n"));
    let case = Case {
        material: case
            .project
            .survey()
            .unwrap()
            .copy(&case.project.base, "run-2", &|| true)
            .unwrap(),
        ..case
    };
    let text = done(case.judge(answer(
        &[finding("src/twice.js", LINE, "x")],
        &[quote("src/desconto.js", LINE)],
    )));
    assert!(
        text.contains("src/twice.js:1** (primeira de 2 ocorrências do trecho"),
        "{text}"
    );
    assert!(text.contains("- src/desconto.js:4\n"), "{text}");
}

#[test]
fn nothing_that_maestro_sent_counts_as_a_proof() {
    let case = Case::new("sent", "docs/guia-do-desconto.md");
    let absent = "pasta/arquivo-secreto.env";
    case.project.write("docs/guia-do-desconto.md", format!("{LINE}\n"));
    case.project.write(absent, "x\n");
    case.project.write(
        "lista.txt",
        format!("docs/guia-do-desconto.md\n{absent}\nRevisora independente\nThe current folder holds a temporary\n"),
    );
    let mut case = Case {
        material: case
            .project
            .survey()
            .unwrap()
            .copy(&case.project.base, "run-2", &|| true)
            .unwrap(),
        ..case
    };
    case.order.terms.roles[1] = "Revisora independente".into();
    for sent in [
        "docs/guia-do-desconto.md",
        absent,
        "Revisora independente",
        "The current folder holds a temporary",
    ] {
        assert_eq!(case.judge(answer(&[], &[quote("lista.txt", sent)])), UNPROVEN, "{sent}");
    }
    done(case.judge(answer(&[], &[quote("docs/guia-do-desconto.md", LINE)])));
}

#[test]
fn a_closed_piece_of_code_is_shown_as_it_is() {
    for text in [
        "`Vec<String>` e `a[0] * b`",
        "``a`<b>`` fim",
        "```js```",
        "`https://x.test` e `www.x.test`",
        "`C:\\*`",
    ] {
        assert_eq!(plain(text), text);
    }
}

#[test]
fn backticks_without_a_pair_open_nothing() {
    for (text, shown) in [
        ("`a <b>", "\\`a \\<b\\>"),
        ("``a` <b>", "\\`\\`a\\` \\<b\\>"),
        ("`a` <b> `c", "`a` \\<b\\> \\`c"),
        // The first pair closes. What is left does not reach what Maestro writes next.
        ("`a`<b>`", "`a`\\<b\\>\\`"),
        ("```js", "\\`\\`\\`js"),
        ("\\`<b>`", "\\\\`<b>`"),
        ("\\`<b>", "\\\\\\`\\<b\\>"),
    ] {
        assert_eq!(plain(text), shown);
    }
}

#[test]
fn an_address_is_not_a_link() {
    for (text, shown) in [
        ("veja https://x.test/a_b", "veja https\\://x.test/a_b"),
        ("HTTP://x.test", "HTTP\\://x.test"),
        ("(www.x.test) WWW.x.test", "(www\\.x.test) WWW\\.x.test"),
        ("https://www.x.test", "https\\://www\\.x.test"),
        ("a: b, C:\\x, std::fs e ww.x", "a: b, C:\\x, std::fs e ww.x"),
    ] {
        assert_eq!(plain(text), shown);
    }
}

#[test]
fn versioned_evidence_needs_the_two_authorized_sides() {
    use crate::agent_material::{Survey, review::Kind, tests::review_terms};
    let p = Project::new("review-evidence");
    let path = "src/discount.ts";
    let (left, right) = ("export const total = 36;", "export const total = 42;");
    p.write(path, left);
    p.git(&["add", "."]);
    p.write(path, right);
    let terms = review_terms(&p, path, Kind::Local);
    let copy = Survey::authorized(&terms, &|| true)
        .unwrap()
        .copy(&p.base, "run-1", &|| true)
        .unwrap();
    let order = Order {
        id: "id".into(),
        round: 1,
        terms,
        target: Target::Isolated(Agent::Codex),
    };
    let question = request(&order, &copy);
    assert!(question.contains("before/src/discount.ts") && question.contains("after/src/discount.ts"));
    let right = quote("after/src/discount.ts", right);
    let (_, gaps) = partial(judge(answer(&[], std::slice::from_ref(&right)), &order, &copy).outcome);
    assert!(gaps.join("").contains("before/src/discount.ts"));
    let verdict = judge(
        answer(&[], &[quote("before/src/discount.ts", left), right]),
        &order,
        &copy,
    );
    assert!(!verdict.outdated);
    done(verdict.outcome);
}

#[test]
fn versioned_side_too_short_to_quote_does_not_hold_the_opinion() {
    use crate::agent_material::{Survey, review::Kind, tests::review_terms};
    let p = Project::new("review-short");
    let code = "export const total = 36;";
    for path in ["a.ts", "emptied.ts"] {
        p.write(path, code);
    }
    p.git(&["add", "."]);
    p.write("a.ts", "export const total = 42;");
    p.write("emptied.ts", "");
    let terms = review_terms(&p, "a.ts\nemptied.ts", Kind::Local);
    let copy = Survey::authorized(&terms, &|| true).unwrap();
    let copy = copy.copy(&p.base, "run-1", &|| true).unwrap();
    let order = Order {
        id: "id".into(),
        round: 1,
        terms,
        target: Target::Isolated(Agent::Codex),
    };
    let all = [
        quote("before/a.ts", code),
        quote("after/a.ts", "export const total = 42;"),
        quote("before/emptied.ts", code),
    ];
    let text = done(judge(answer(&[], &all), &order, &copy).outcome);
    assert!(text.contains("after/emptied.ts"), "the person has to know: {text}");
}

fn short_review(tag: &str, cited: &str) -> (Project, Order, Material) {
    use crate::agent_material::{Survey, review::Kind, tests::review_terms};
    let p = Project::new(tag);
    p.write("normal.ts", "export const total = 42;\n");
    p.write("tiny.ts", "x = 1;\n");
    let terms = review_terms(&p, cited, Kind::Local);
    let copy = Survey::authorized(&terms, &|| true).unwrap();
    let copy = copy.copy(&p.base, "run-1", &|| true).unwrap();
    let order = Order {
        id: "id".into(),
        round: 1,
        terms,
        target: Target::Isolated(Agent::Codex),
    };
    (p, order, copy)
}

#[test]
fn versioned_literal_quote_of_a_short_side_neither_proves_nor_spoils() {
    let (_p, order, copy) = short_review("short-mixed", "normal.ts\ntiny.ts");
    let asked = request(&order, &copy);
    let (_, small) = asked.split_once("Too short").expect("who answers has to know");
    assert!(small.lines().next().unwrap().contains("after/tiny.ts"), "{small}");
    assert!(!small.lines().next().unwrap().contains("after/normal.ts"), "{small}");
    let normal = || quote("after/normal.ts", "export const total = 42;");
    let tiny = |text| quote("after/tiny.ts", text);
    let text = done(judge(answer(&[], &[normal(), tiny("x = 1;")]), &order, &copy).outcome);
    assert!(text.contains("Curtos demais") && text.contains("after/tiny.ts"), "{text}");
    // What is not there is still wrong, and a finding still needs its proof.
    let wrong = judge(answer(&[], &[normal(), tiny("x = 9;")]), &order, &copy);
    assert!(matches!(wrong.outcome, Outcome::Partial(..)));
    let bare = finding("after/tiny.ts", "x = 1;", "Valor errado.");
    let bare = judge(answer(&[bare], &[normal()]), &order, &copy);
    assert!(matches!(bare.outcome, Outcome::Partial(..)));
}

#[test]
fn versioned_review_is_never_done_without_proof() {
    let (_p, order, copy) = short_review("short-only", "tiny.ts");
    assert!(!order.terms.review.as_ref().unwrap().quotable);
    let mut conceptual = answer(&[], &[]);
    conceptual["conceptual"] = json!(true);
    for reply in [conceptual, answer(&[], &[quote("after/tiny.ts", "x = 1;")])] {
        let verdict = judge(reply, &order, &copy);
        assert!(matches!(verdict.outcome, Outcome::Failed(_)), "{:?}", verdict.outcome);
    }
}
