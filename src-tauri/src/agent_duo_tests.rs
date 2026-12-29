//! Both conversations use the local MCP server. The only processes are the fixture's Git commands.
use super::*;

const ANALYSIS: &str = "Análise: o desconto reduz a fatura para 36.\nConfere?";
const LINE: &str = "after/src/discount.ts:1";
const FIRST: &str = "A regra altera o total em after/src/discount.ts:1. Parecer privado.";
const SECOND: &str = "O total já é inteiro em after/src/discount.ts:1.";

fn reference(text: &str) -> &str {
    text.split_once("reference: ")
        .expect("missing reference")
        .1
        .lines()
        .next()
        .unwrap()
        .trim()
}

fn assess(decision: &str) -> String {
    json!({"decision": decision, "conclusion":"O total confere com a regra da fatura.", "citation": LINE}).to_string()
}

fn pending(tab: &Tab, turn: &str, tool: &str, args: Value) -> Call {
    let (arguments, meta) = tab.announce(turn, None, tool, args);
    let (port, key, id) = (tab.b.port, tab.lease.tools.clone(), tab.id.clone());
    let params = json!({"name":tool, "arguments":arguments, "_meta":meta});
    let body = json!({"jsonrpc":"2.0", "id":71, "method":"tools/call", "params":params});
    Call(std::thread::spawn(move || send(port, "/mcp", &key, &id, &body).1))
}

fn begin(b: &Bench, a: &Tab, dest: Option<&Tab>, reverse: bool) -> (Call, String) {
    a.prompt("origin", "Confira o cálculo.");
    let mut args = invoice_of(&["src/discount.ts"]);
    if reverse {
        args["question"] = ANALYSIS.into();
    }
    let call = pending(a, "origin", TOOL, args);
    let id = b.proposed("tab-a");
    let key = b.staged(&id);
    let opening = dest.map(|tab| b.opening("tab-a", &tab.id).0);
    let auto = dest.is_some_and(|tab| tab.lease.origin.scope.agent == Agent::Claude);
    let click = || {
        b.desk().control.confirm_plan(
            &id,
            "main",
            opening,
            auto,
            Plan {
                key: Some(&key),
                reverse,
                rounds: 2,
            },
        )
    };
    let permit = click().unwrap();
    assert_eq!(click().err(), Some(Refused::Used));
    assert!(b.desk().start(&id, permit).unwrap().started);
    if let Some(dest) = dest {
        if auto {
            let message = b.write(&id).unwrap();
            b.enter(&id).unwrap();
            dest.prompt("review", &message);
        } else {
            dest.prompt("review", PHRASE);
        }
    }
    (call, id)
}

fn reply_later(tab: &Tab, turn: &str, text: &str, answer: &str) -> Call {
    pending(tab, turn, REPLY, json!({"reference":reference(text), "answer":answer}))
}

#[test]
fn a_single_round_cannot_be_authorized_after_the_origin_stops() {
    for agent in AGENTS {
        let b = Bench::new();
        let a = b.talk("tab-a", agent, "a");
        let dest = b.talk("tab-b", Agent::Claude, "b");
        a.prompt("origin", "Confira o cálculo.");
        let call = pending(&a, "origin", TOOL, asking());
        let id = b.proposed("tab-a");
        let opening = b.opening("tab-a", &dest.id).0;
        a.hook("Stop", "origin");
        let click = b.consultations().confirm_calling(&id, "main", opening);
        assert_eq!(click.err(), Some(Refused::OriginTurn));
        assert_eq!(b.seen("tab-a")["stage"], "discarded");
        assert_eq!(b.seen("tab-a")["reason"], "originTurn");
        let (ok, text) = call.answer();
        assert!(!ok && text.contains("turno da aba de origem"), "{text}");
        assert_eq!((b.starts(), b.typed(), b.record()), (0, 0, None));
    }
}

#[test]
fn a_new_origin_turn_without_stop_cannot_approve_an_isolated_proposal() {
    let b = Bench::new();
    let a = b.talk("tab-a", Agent::Claude, "a");
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, asking());
    let id = b.proposed("tab-a");
    a.prompt("next", "Outro pedido.");
    assert_eq!(b.confirm(&id).err(), Some(Refused::OriginTurn));
    assert!(!call.answer().0);
    assert_eq!(b.seen("tab-a")["stage"], "discarded");
    assert_eq!((b.starts(), b.record()), (0, None));
}

#[test]
fn same_turn_message_keeps_the_duo_card_until_stop_even_without_a_click() {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Codex, "a");
    let dest = b.talk("tab-b", Agent::Codex, "b");
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, invoice_of(&["src/discount.ts"]));
    let id = b.proposed("tab-a");
    let key = b.staged(&id);
    let opening = b.opening("tab-a", &dest.id).0;
    a.prompt("origin", "Responda só OK.");
    let card = b.seen("tab-a");
    assert_eq!(card["stage"], "proposed");
    assert_eq!(card["id"], id);
    assert_eq!(card["content"]["review"]["key"], key);
    assert!(call.open());
    a.hook("Stop", "origin");
    let card = b.seen("tab-a");
    assert_eq!(card["stage"], "discarded");
    assert_eq!(card["reason"], "originTurn");
    let plan = Plan { key: Some(&key), rounds: 2, reverse: false };
    let click = b.desk().control.confirm_plan(&id, "main", Some(opening), false, plan);
    assert_eq!(click.err(), Some(Refused::OriginTurn));
    assert!(!call.answer().0);
    assert_eq!((b.starts(), b.typed(), b.record()), (0, 0, None));
}

// Keep the first click waiting, then free the task or both slots before the retry.
fn retry_origin(busy: Refused, to_tab: bool, event: &str) {
    let b = Bench::new();
    let a = b.talk("tab-a", Agent::Codex, "a");
    let dest = to_tab.then(|| b.talk("tab-b", Agent::Codex, "b"));
    let mut occupied = Vec::new();
    for tab in if busy == Refused::Full { &["tab-c", "tab-d"][..] } else { &["tab-c"][..] } {
        let folder = if busy == Refused::Full { b.dir.join(tab) } else { b.folder.clone() };
        fs::create_dir_all(&folder).unwrap();
        let sim = b.another();
        let (call, _) = b.running(&b.tab_in(tab, Agent::Claude, &folder));
        occupied.push((sim, call));
    }
    let next = b.another();
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, asking());
    let id = b.proposed("tab-a");
    let click = match &dest {
        Some(tab) => b.send_to("tab-a", &tab.id).1,
        None => b.confirm(&id),
    }.unwrap();
    assert_eq!((click.started, click.retry, click.reason), (false, true, Some(busy)));
    let used = occupied.len();
    for (sim, other) in occupied {
        sim.says([Line(ANSWER), Exit(true)]);
        assert!(other.answer().0);
    }
    b.over();
    let before = b.record();
    assert_eq!(b.page("tab-a")["used"], used);
    match event {
        "stop" => a.hook("Stop", "origin"),
        "next" => a.prompt("next", "Outro pedido."),
        "same" => a.prompt("origin", "Responda só OK."),
        "checking" => *b.fake.lock().unwrap() = |fake| fake.patient = true,
        _ => unreachable!(),
    }
    let retry = if event == "checking" {
        let checks = || next.steps().iter().filter(|step| **step == "check").count();
        let before = checks();
        std::thread::scope(|s| {
            let retry = s.spawn(|| b.consultations().retry(&id, "main"));
            until("the check before reserving", || checks() > before);
            a.hook("Stop", "origin");
            b.desk().control.phase(&id);
            retry.join().unwrap()
        })
    } else {
        b.consultations().retry(&id, "main")
    };
    if event == "same" {
        assert!(retry.unwrap().started);
        if let Some(dest) = &dest {
            dest.prompt("review", PHRASE);
            let reference = dest.read();
            assert!(dest.reply(&reference, ANSWER).0);
        } else {
            until("the isolated input", || next.heard.load(SeqCst));
            next.says([Line(ANSWER), Exit(true)]);
        }
        let (ok, text) = call.answer();
        assert!(ok, "{busy:?}, tab={to_tab}: {text} / {:?}", b.seen("tab-a")["reason"]);
        assert_eq!(b.page("tab-a")["used"], used + 1);
        return;
    }
    match retry {
        Err(reason) => assert_eq!(reason, Refused::OriginTurn),
        Ok(reply) => assert_eq!(reply, Reply { reason: Some(Refused::OriginTurn), ..Reply::default() }),
    }
    assert_eq!(call.answer(), (false, ORIGIN_TURN.into()));
    assert_eq!(b.seen("tab-a")["reason"], "originTurn");
    assert_eq!(b.seen("tab-a")["stage"], "discarded");
    assert!(!next.steps().contains(&"start") && !next.heard.load(SeqCst));
    if let Some(dest) = dest {
        dest.prompt("review", PHRASE);
        assert!(!dest.call(GET, json!({})).0);
    }
    assert_eq!(b.typed(), 0);
    assert_eq!(b.page("tab-a")["used"], used);
    assert_eq!(b.record(), before);
}

#[test]
fn retry_origin_stop_blocks_an_isolated_agent() {
    for busy in [Refused::TaskBusy, Refused::Full] {
        retry_origin(busy, false, "stop");
    }
}

#[test]
fn retry_origin_new_turn_blocks_an_isolated_agent() {
    for busy in [Refused::Full, Refused::TaskBusy] {
        retry_origin(busy, false, "next");
    }
}

#[test]
fn retry_origin_stop_blocks_an_open_tab() {
    for busy in [Refused::Full, Refused::TaskBusy] {
        retry_origin(busy, true, "stop");
    }
}

#[test]
fn retry_origin_new_turn_blocks_an_open_tab() {
    for busy in [Refused::TaskBusy, Refused::Full] {
        retry_origin(busy, true, "next");
    }
}

#[test]
fn retry_origin_can_still_send_in_the_same_turn() {
    retry_origin(Refused::Full, true, "same");
    retry_origin(Refused::TaskBusy, false, "same");
}

#[test]
fn retry_origin_stop_during_the_isolated_check_keeps_the_reason() {
    retry_origin(Refused::TaskBusy, false, "checking");
}

fn stop_before_first_reservation(rounds: u8, during_write: bool) {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Claude, "a");
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, asking());
    let id = b.proposed("tab-a");
    let key = b.staged(&id);
    let plan = Plan { key: Some(&key), rounds, reverse: false };
    let control = &b.desk().control;
    let permit = control.confirm_plan(&id, "main", None, false, plan).unwrap();
    let result = if during_write {
        let disk = crate::agent_requests::tests::stick(&b.dir.join("data"));
        std::thread::scope(|s| {
            let reserve = s.spawn(|| permit.reserve());
            until("the record", || disk.waiting() > 0);
            a.hook("Stop", "origin");
            drop(disk);
            reserve.join().unwrap()
        })
    } else {
        a.hook("Stop", "origin");
        let phase = control.phase(&id).unwrap();
        let result = permit.reserve();
        assert_eq!((phase.stage, phase.reason), (Stage::Discarded, Some(Refused::OriginTurn)));
        result
    };
    assert_eq!(result.err(), Some(Refused::OriginTurn));
    assert_eq!(permit.reserve().err(), Some(Refused::OriginTurn));
    assert_eq!(call.answer(), (false, ORIGIN_TURN.into()));
    assert_eq!(b.seen("tab-a")["reason"], "originTurn");
    assert_eq!((b.starts(), b.typed(), b.record()), (0, 0, None));
}

#[test]
fn single_stop_before_first_reservation() {
    stop_before_first_reservation(1, false);
}

#[test]
fn duo_stop_before_first_reservation() {
    stop_before_first_reservation(2, false);
}

#[test]
fn stop_before_first_reservation_while_the_record_is_blocked() {
    for rounds in [1, 2] {
        stop_before_first_reservation(rounds, true);
    }
}

#[test]
fn stopping_the_origin_after_the_single_reservation_keeps_the_run() {
    let b = Bench::new();
    let a = b.talk("tab-a", Agent::Claude, "a");
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, asking());
    let id = b.proposed("tab-a");
    assert!(b.confirm(&id).unwrap().started);
    until("the isolated input", || b.sim.heard.load(SeqCst));
    a.hook("Stop", "origin");
    b.sim.says([Line(ANSWER), Exit(true)]);
    let (ok, report) = call.answer();
    assert!(ok && report.contains(ANSWER));
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn assessment_instructions_explain_when_to_request_clarification_before_closing() {
    let b = Bench::new();
    let (_, _, report) = first(&b, Agent::Codex);
    assert!(report.contains("agree, disagree e unclear encerram a consulta"), "{report}");
    assert!(report.contains("Antes de decidir") && report.contains("ponto novo"), "{report}");
    assert!(report.contains("decisão de esclarecimento") && report.contains("rounding"), "{report}");
}

#[test]
fn same_turn_over_mcp_in_all_four_pairs_without_another_paste_or_enter() {
    for from in AGENTS {
        for to in AGENTS {
            let b = Bench::new();
            b.invoice();
            let a = b.talk("tab-a", from, "a");
            let dest = b.talk("tab-b", to, "b");
            let reverse = from == to;
            let (call, id) = begin(&b, &a, Some(&dest), reverse);
            let (ok, question) = dest.call(GET, json!({}));
            assert!(
                ok && question.contains("total = 36") && !question.contains("total = 42"),
                "{question}"
            );
            assert!(question.contains(if reverse {
                "Sua função é Avaliar a revisão"
            } else {
                "Sua função é Revisar"
            }));
            let waiting = reply_later(&dest, "review", &question, FIRST);
            let (ok, report) = call.answer();
            assert!(ok && report.contains(FIRST), "{report}");
            assert!(waiting.open());
            assert!(!dest.reply(reference(&question), "repeat").0);
            assert!(!dest.reply(reference(&report), &assess("rounding")).0);
            let follow = reply_later(&a, "origin", &report, &assess("rounding"));
            let (ok, next) = waiting.answer();
            assert!(ok && next.contains("arredondamento") && next.contains(LINE), "{next}");
            assert!(next.contains("total = 36") && !next.contains("total = 42") && !next.contains("Parecer privado"));
            assert_ne!(reference(&next), reference(&question));
            assert!(b.write(&id).is_err() && b.enter(&id).is_err());
            assert!(!a.reply(reference(&report), &assess("rounding")).0);
            assert!(!dest.call(GET, json!({})).0);
            assert!(dest.reply(reference(&next), SECOND).0);
            let (ok, last) = follow.answer();
            assert!(ok && last.contains(SECOND), "{last}");
            assert_ne!(reference(&last), reference(&report));
            assert!(a.reply(reference(&last), &assess("agree")).0);
            assert!(!a.reply(reference(&last), &assess("rounding")).0);
            until("the second slot", || !b.seen("tab-a")["running"].as_bool().unwrap());
            assert_eq!(b.typed(), if to == Agent::Claude { 2 } else { 0 });
            assert_eq!(b.page("tab-a")["used"], 2);
            assert_eq!(b.starts(), 0);
        }
    }
}

#[test]
fn a_second_round_needs_an_exact_review_and_inversion_needs_analysis() {
    let b = Bench::new();
    let a = b.tab("tab-a");
    let call = b.ask(&a);
    let id = b.proposed("tab-a");
    for (rounds, reverse) in [(0, false), (3, false), (2, false), (1, true)] {
        let plan = Plan {
            key: None,
            reverse,
            rounds,
        };
        assert_eq!(
            b.desk().control.confirm_plan(&id, "main", None, false, plan).err(),
            Some(Refused::Invalid)
        );
    }
    b.consultations().cancel(&id, "main").unwrap();
    assert!(!call.answer().0);
    assert_eq!((b.starts(), b.record()), (0, None));
}

fn first(b: &Bench, from: Agent) -> (Tab<'_>, String, String) {
    b.invoice();
    let a = b.talk("tab-a", from, "a");
    let (call, id) = begin(b, &a, None, false);
    until("first isolated input", || b.sim.heard.load(SeqCst));
    b.sim.says([Line(FIRST), Exit(true)]);
    let (ok, report) = call.answer();
    assert!(ok && report.contains(FIRST), "{report}");
    (a, id, report)
}

#[test]
fn isolated_waits_for_termination_and_preserves_both_reports_without_a_summary() {
    for from in AGENTS {
        let b = Bench::new();
        b.sim.stuck.store(true, SeqCst);
        let (a, _, report) = first(&b, from);
        let next = b.another();
        let follow = reply_later(&a, "origin", &report, &assess("rounding"));
        until("assessment", || {
            b.seen("tab-a")["content"]["timeline"][0]["assessment"]["decision"] == "rounding"
        });
        assert!(follow.open() && next.steps().is_empty());
        assert_eq!(b.page("tab-a")["used"], 1);
        b.sim.stuck.store(false, SeqCst);
        until("second input", || next.heard.load(SeqCst));
        assert!(next.written().contains(LINE) && !next.written().contains(QUESTION) && !next.written().contains(FIRST));
        next.says([Line(SECOND), Exit(true)]);
        let (ok, text) = follow.answer();
        assert!(ok && text.contains(SECOND), "{text}");
        assert!(a.reply(reference(&text), &assess("agree")).0);
        b.over();
        let page = b.page("tab-a");
        let timeline = &page["requests"][0]["content"]["timeline"];
        assert_eq!(timeline[0]["answer"], FIRST);
        assert_eq!(timeline[1]["answer"], SECOND);
        for i in 0..2 {
            assert_eq!(timeline[i]["delivery"], "returned");
            assert_eq!(timeline[i]["ended"], true);
        }
        assert_eq!(page["used"], 2);
        assert_eq!(next.steps().iter().filter(|s| **s == "start").count(), 1);
        for private in [LINE, FIRST, "arredondamento", "regra da fatura", reference(&text)] {
            assert!(!b.record().unwrap().contains(private));
            assert!(!page["history"].to_string().contains(private));
            assert!(
                !fs::read_to_string(crate::activity::events_file(&a.lease.origin.instance))
                    .unwrap()
                    .contains(private),
                "{private}"
            );
        }
    }
}

#[test]
fn stops_without_another_reservation_on_agreement_divergence_missing_proof_and_loss() {
    for case in [
        "agree", "disagree", "unclear", "line", "missing", "repeat", "pause", "cancel", "expired", "changed", "turn",
        "access",
    ] {
        let b = Bench::new();
        let (a, id, report) = first(&b, Agent::Claude);
        b.over();
        let mut response = assess("rounding");
        match case {
            "agree" | "disagree" | "unclear" => response = assess(case),
            "line" => response = response.replace(LINE, "before/src/discount.ts:1"),
            "missing" => response = "{}".into(),
            "repeat" => response = response.replace("O total confere com a regra da fatura.", FIRST),
            "pause" => {
                b.pause(true);
                b.pause(false);
            }
            "cancel" => b.consultations().cancel(&id, "main").unwrap(),
            "expired" => b.wait(300),
            "changed" => b.total(50, true),
            "turn" => a.prompt("different", "Outro pedido"),
            "access" => b.save(|saved| saved["projects"] = json!([])),
            _ => unreachable!(),
        }
        let next = b.another();
        let reply = reply_later(&a, "origin", &report, &response);
        until("a decision", || !reply.open() || next.heard.load(SeqCst));
        assert!(next.steps().is_empty(), "{case}");
        assert_eq!(
            reply.answer().0,
            matches!(case, "agree" | "disagree" | "unclear"),
            "{case}"
        );
        assert!(!a.reply(reference(&report), &assess("rounding")).0);
        assert_eq!(b.page("tab-a")["used"], 1, "{case}");
        let item = b.seen("tab-a");
        if case == "changed" {
            assert_eq!(item["content"]["current"], false);
        }
        if case == "access" {
            assert!(item["content"].is_null());
        }
    }
}

#[test]
fn a_second_failure_keeps_the_first_and_does_not_spend_a_third_reservation() {
    let b = Bench::new();
    let (a, _, report) = first(&b, Agent::Codex);
    let next = b.another();
    let follow = reply_later(&a, "origin", &report, &assess("boundary"));
    until("second input", || next.heard.load(SeqCst));
    b.wait(600);
    next.says([Line(SECOND), Exit(true)]);
    assert!(!follow.answer().0);
    b.over();
    let page = b.page("tab-a");
    let timeline = &page["requests"][0]["content"]["timeline"];
    assert_eq!(timeline[0]["answer"], FIRST);
    assert!(timeline[1]["answer"].is_null());
    assert_eq!(timeline[1]["reason"], "expired");
    assert_eq!(page["used"], 2);
}

#[test]
fn losing_the_waiting_mcp_call_stops_the_clarification() {
    for changed_turn in [true, false] {
        let b = Bench::new();
        b.invoice();
        let a = b.talk("tab-a", Agent::Claude, "a");
        let dest = b.talk("tab-b", Agent::Codex, "b");
        let (call, _) = begin(&b, &a, Some(&dest), false);
        let waiting = reply_later(&dest, "review", &dest.call(GET, json!({})).1, FIRST);
        let report = call.answer().1;
        if changed_turn {
            dest.prompt("later", PHRASE);
        } else {
            give_up(&dest, 71);
        }
        assert!(!a.reply(reference(&report), &assess("rounding")).0);
        assert!(!waiting.answer().1.contains("total = 36"));
        assert_eq!(b.page("tab-a")["used"], 1);
    }
}

#[test]
fn second_reservation_checks_again_after_the_record_wakes_up() {
    for case in ["cancel", "pause", "version", "call"] {
        let b = Bench::new();
        let (a, id, report) = first(&b, Agent::Codex);
        b.over();
        let disk = crate::agent_requests::tests::stick(&b.dir.join("data"));
        let next = b.another();
        let follow = reply_later(&a, "origin", &report, &assess("rounding"));
        until("the record", || disk.waiting() > 0);
        match case {
            "cancel" => b.consultations().cancel(&id, "main").unwrap(),
            "pause" => {
                b.pause(true);
                b.pause(false);
            }
            "version" => b.total(50, true),
            "call" => give_up(&a, 71),
            _ => unreachable!(),
        }
        drop(disk);
        until("the refusal", || !follow.open() || next.heard.load(SeqCst));
        assert!(!next.heard.load(SeqCst), "{case}");
        assert!(!follow.answer().0, "{case}");
        b.over();
        assert_eq!(b.page("tab-a")["used"], 1, "{case}");
    }
}

#[test]
fn partial_tab_answer_is_private_and_never_opens_a_clarification() {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Codex, "a");
    let dest = b.talk("tab-b", Agent::Claude, "b");
    let (call, _) = begin(&b, &a, Some(&dest), false);
    let waiting = reply_later(
        &dest,
        "review",
        &dest.call(GET, json!({})).1,
        &format!("Parcial: {FIRST}"),
    );
    let (ok, text) = call.answer();
    assert!(!ok && !text.contains(FIRST));
    assert!(waiting.answer().0);
    let item = b.seen("tab-a");
    assert_eq!(item["delivery"]["kept"], "partial");
    assert_eq!(item["content"]["timeline"][0]["gaps"].as_array().unwrap().len(), 1);
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn a_missing_assessment_expires_without_mentioning_an_old_version() {
    let b = Bench::new();
    let (_a, _, _) = first(&b, Agent::Codex);
    b.over();
    assert_eq!(b.seen("tab-a")["pending"], true);
    b.wait(300);
    let item = b.seen("tab-a");
    assert_eq!(item["pending"], false);
    assert_eq!(item["reason"], "expired");
    assert_eq!(item["content"]["current"], true);
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn the_last_origin_call_leaving_stops_the_pair_before_the_first_read() {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Claude, "a");
    let dest = b.talk("tab-b", Agent::Codex, "b");
    let (call, _) = begin(&b, &a, Some(&dest), false);
    give_up(&a, 71);
    assert!(!call.answer().0);
    assert!(!dest.call(GET, json!({})).0);
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn one_round_reports_a_literal_assessment_but_never_continues() {
    for reverse in [false, true] {
        let b = Bench::new();
        let a = b.talk("tab-a", Agent::Claude, "a");
        a.prompt("origin", "Confira o cálculo.");
        let mut args = invoice_of(&["src/discount.ts"]);
        if reverse {
            args["question"] = ANALYSIS.into();
        }
        let call = pending(&a, "origin", TOOL, args);
        let id = b.proposed("tab-a");
        let plan = Plan {
            key: None,
            reverse,
            rounds: 1,
        };
        let permit = b.desk().control.confirm_plan(&id, "main", None, false, plan).unwrap();
        assert!(b.desk().start(&id, permit).unwrap().started);
        until("first input", || b.sim.heard.load(SeqCst));
        b.sim.says([Line(FIRST), Exit(true)]);
        let (ok, report) = call.answer();
        assert!(
            ok && report.contains(if reverse {
                "Sua função é Revisar"
            } else {
                "Sua função é Avaliar a revisão"
            })
        );
        assert!(a.reply(reference(&report), &assess("rounding")).0);
        b.over();
        let item = b.seen("tab-a");
        assert_eq!(item["reason"], "rounds");
        assert_eq!(item["content"]["timeline"][0]["assessment"]["citation"], LINE);
        assert_eq!((b.starts(), b.page("tab-a")["used"].as_u64()), (1, Some(1)));
    }
}

#[test]
fn a_repeated_excerpt_does_not_count_as_an_independent_conclusion() {
    let b = Bench::new();
    let (a, _, report) = first(&b, Agent::Codex);
    let answer = assess("rounding").replace("O total confere com a regra da fatura.", "A regra altera o total");
    let next = b.another();
    let call = reply_later(&a, "origin", &report, &answer);
    until("a decision", || !call.open() || next.heard.load(SeqCst));
    assert!(next.steps().is_empty());
    assert!(!call.answer().0);
    assert_eq!(b.page("tab-a")["used"], 1);
}

fn repeat_invoice(a: &Tab, turn: &str, expected: &str) {
    let again = pending(a, turn, TOOL, invoice_of(&["src/discount.ts"]));
    until("cached opinion or another proposal", || {
        !again.open() || a.b.seen("tab-a")["stage"] == "proposed"
    });
    if again.open() {
        let id = a.b.proposed("tab-a");
        a.b.consultations().cancel(&id, "main").unwrap();
        panic!("asked for another click on {id}");
    }
    let (ok, text) = again.answer();
    assert!(ok && text.contains("parecer guardado") && text.contains(expected), "{text}");
    assert!(!text.contains("reference: "), "{text}");
}

#[test]
fn replay_after_two_rounds_returns_the_last_report_in_this_turn_or_another() {
    let b = Bench::new();
    let (a, id, report) = first(&b, Agent::Codex);
    let next = b.another();
    let follow = reply_later(&a, "origin", &report, &assess("rounding"));
    until("second input", || next.heard.load(SeqCst));
    next.says([Line(SECOND), Exit(true)]);
    let (ok, last) = follow.answer();
    assert!(ok && last.contains(SECOND));
    assert!(report.contains("cinco minutos") && last.contains("cinco minutos"));
    assert!(last.contains("agree, disagree e unclear encerram a consulta"));
    assert!(!last.contains("rounding"));
    assert!(a.reply(reference(&last), &assess("agree")).0);
    b.over();
    repeat_invoice(&a, "origin", SECOND);
    a.prompt("later", "Confira novamente.");
    repeat_invoice(&a, "later", SECOND);
    assert_eq!(b.seen("tab-a")["id"], id);
    assert_eq!(b.page("tab-a")["used"], 2);

    b.total(39, true);
    let changed = pending(&a, "later", TOOL, invoice_of(&["src/discount.ts"]));
    let proposal = b.proposed("tab-a");
    assert_ne!(proposal, id);
    b.consultations().cancel(&proposal, "main").unwrap();
    assert!(!changed.answer().0);
}

#[test]
fn replay_after_agreement_in_the_first_round_does_not_require_the_same_turn() {
    let b = Bench::new();
    let (a, id, report) = first(&b, Agent::Claude);
    assert!(a.reply(reference(&report), &assess("agree")).0);
    b.over();
    a.prompt("later", "Confira novamente.");
    repeat_invoice(&a, "later", FIRST);
    assert!(!a.reply(reference(&report), &assess("rounding")).0);
    b.pause(true);
    let (ok, text) = pending(&a, "later", TOOL, invoice_of(&["src/discount.ts"])).answer();
    assert!(!ok && !text.contains(FIRST), "{text}");
    assert_eq!(b.seen("tab-a")["id"], id);
    assert_eq!(b.page("tab-a")["used"], 1);
}

fn single_review<'a>(b: &'a Bench, answer: &'static str) -> (Tab<'a>, String) {
    b.invoice();
    let a = b.talk("tab-a", Agent::Claude, "a");
    a.prompt("origin", "Confira o cálculo.");
    let call = pending(&a, "origin", TOOL, invoice_of(&["src/discount.ts"]));
    let id = b.proposed("tab-a");
    let key = b.staged(&id);
    assert!(b.consultations().authorize(&id, "main", None, false, Some(&key)).unwrap().started);
    until("single input", || b.sim.heard.load(SeqCst));
    b.sim.says([Line(answer), Exit(true)]);
    let (ok, report) = call.answer();
    assert!(ok && report.contains(answer), "{report}");
    b.over();
    (a, report)
}

fn refused_assessment(reason: &str, prepare: impl FnOnce(&Bench, String) -> String) {
    let b = Bench::new();
    let (a, report) = single_review(&b, FIRST);
    let answer = prepare(&b, assess("agree"));
    assert!(!a.reply(reference(&report), &answer).0);
    let item = b.seen("tab-a");
    let step = &item["content"]["timeline"][0];
    assert_eq!(step["reason"], reason);
    assert!(step["assessment"].is_null());
    assert_eq!(step["delivery"], "returned");
    repeat_invoice(&a, "origin", FIRST);
    assert!(!a.reply(reference(&report), &assess("rounding")).0);
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn single_review_survives_fenced_json() {
    refused_assessment("invalid", |_, json| format!("```json\n{json}\n```"));
}

#[test]
fn single_review_survives_late_assessment() {
    refused_assessment("expired", |b, json| {
        b.wait(301);
        json
    });
}

#[test]
fn single_review_survives_pause_before_assessment() {
    refused_assessment("paused", |b, json| {
        b.pause(true);
        b.pause(false);
        json
    });
}

#[test]
fn single_review_survives_a_conclusion_copied_from_the_question() {
    refused_assessment("invalid", |_, json| {
        json.replace("O total confere com a regra da fatura.", "O desconto está")
    });
}

#[test]
fn single_review_mentions_the_assessment_deadline() {
    let b = Bench::new();
    let (_, report) = single_review(&b, FIRST);
    assert!(report.contains("cinco minutos"), "{report}");
    assert!(report.contains("agree, disagree e unclear encerram a consulta"));
    assert!(!report.contains("rounding"));
}

fn check_citation(answer: &'static str, accepted: bool) {
    let b = Bench::new();
    let (a, report) = single_review(&b, answer);
    assert_eq!(a.reply(reference(&report), &assess("agree")).0, accepted, "{answer}");
    let item = b.seen("tab-a");
    let step = &item["content"]["timeline"][0];
    if accepted {
        assert_eq!(step["assessment"]["citation"], LINE);
    } else {
        assert_eq!(step["reason"], "invalid");
    }
}

#[test]
fn citation_before_a_colon() {
    check_citation("after/src/discount.ts:1: a regra confere.", true);
}

#[test]
fn citation_at_the_start_of_a_line_range() {
    check_citation("A regra consta em after/src/discount.ts:1-1.", true);
}

#[test]
fn citation_inside_quotes() {
    check_citation("Confira \"after/src/discount.ts:1\".", true);
}

#[test]
fn citation_must_match_the_whole_line_number_and_path() {
    for answer in [
        "Confira after/src/discount.ts:12.",
        "Confira other/after/src/discount.ts:1.",
        "Confira other-after/src/discount.ts:1.",
    ] {
        check_citation(answer, false);
    }
}

fn completed_before_pause(two: bool) {
    let b = Bench::new();
    let (a, id, report) = first(&b, Agent::Codex);
    let (last, expected, used) = if two {
        let next = b.another();
        let follow = reply_later(&a, "origin", &report, &assess("rounding"));
        until("second input", || next.heard.load(SeqCst));
        next.says([Line(SECOND), Exit(true)]);
        let (ok, last) = follow.answer();
        assert!(ok && last.contains(SECOND));
        (last, SECOND, 2)
    } else {
        (report, FIRST, 1)
    };
    assert!(a.reply(reference(&last), &assess("agree")).0);
    b.over();
    b.pause(true);
    let (ok, text) = pending(&a, "origin", TOOL, invoice_of(&["src/discount.ts"])).answer();
    assert!(!ok && !text.contains(expected), "{text}");
    b.pause(false);
    repeat_invoice(&a, "origin", expected);
    a.prompt("later", "Confira novamente.");
    repeat_invoice(&a, "later", expected);
    assert_eq!(b.seen("tab-a")["id"], id);
    assert_eq!(b.page("tab-a")["used"], used);
}

#[test]
fn resumed_isolated_replay_after_agreement() {
    completed_before_pause(false);
}

#[test]
fn resumed_isolated_replay_after_clarification() {
    completed_before_pause(true);
}

#[test]
fn resumed_tab_request_needs_a_new_click() {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Claude, "a");
    let dest = b.talk("tab-b", Agent::Codex, "b");
    let (call, id) = begin(&b, &a, Some(&dest), false);
    let waiting = reply_later(&dest, "review", &dest.call(GET, json!({})).1, FIRST);
    let (ok, report) = call.answer();
    assert!(ok && report.contains(FIRST));
    assert!(a.reply(reference(&report), &assess("agree")).0);
    assert!(waiting.answer().0);
    b.pause(true);
    b.pause(false);
    let again = pending(&a, "origin", TOOL, invoice_of(&["src/discount.ts"]));
    let next = b.proposed("tab-a");
    assert_ne!(next, id);
    assert!(again.open());
    b.consultations().cancel(&next, "main").unwrap();
    assert!(!again.answer().0);
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn pause_before_first_delivery_remains_final_after_resume() {
    let b = Bench::new();
    b.invoice();
    let a = b.talk("tab-a", Agent::Codex, "a");
    let (call, id) = begin(&b, &a, None, false);
    until("first isolated input", || b.sim.heard.load(SeqCst));
    let desk = b.desk();
    let calls = desk.calls.lock().unwrap();
    b.sim.says([Line(FIRST), Exit(true)]);
    b.over();
    assert_eq!(desk.control.phase(&id).unwrap().stage, Stage::Closed(Status::Done));
    b.pause(true);
    b.pause(false);
    drop(calls);
    let (ok, text) = call.answer();
    assert!(!ok && !text.contains(FIRST), "{text}");
    assert_eq!(b.seen("tab-a")["reason"], "paused");
    assert!(desk.control.collect(&id, &a.lease.origin).is_err());
}

fn lapse_without_assessment(reason: &str) {
    let b = Bench::new();
    let (a, id, report) = first(&b, Agent::Claude);
    b.over();
    assert_eq!(b.seen("tab-a")["pending"], true);
    let mut turn = "origin";
    match reason {
        "originTurn" => {
            turn = "later";
            a.prompt(turn, "Confira novamente.");
        }
        "expired" => b.wait(301),
        "paused" => {
            b.pause(true);
            b.pause(false);
        }
        _ => unreachable!(),
    }
    let item = b.seen("tab-a");
    assert_eq!(item["pending"], false);
    assert_eq!(item["content"]["timeline"][0]["reason"], reason);
    repeat_invoice(&a, turn, FIRST);
    assert!(!a.reply(reference(&report), &assess("agree")).0);
    assert!(!a.reply(reference(&report), &assess("rounding")).0);
    let item = b.seen("tab-a");
    assert_eq!(item["id"], id);
    assert_eq!(item["reason"], reason);
    assert!(item["content"]["timeline"][0]["assessment"].is_null());
    assert_eq!(b.page("tab-a")["used"], 1);
}

#[test]
fn unassessed_report_survives_a_turn_change() {
    lapse_without_assessment("originTurn");
}

#[test]
fn unassessed_report_survives_the_deadline() {
    lapse_without_assessment("expired");
}

#[test]
fn unassessed_report_survives_a_pause() {
    lapse_without_assessment("paused");
}
