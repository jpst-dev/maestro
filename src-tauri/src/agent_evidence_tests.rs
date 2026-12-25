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
