import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { reviewCardStatus, type Build, type ChangeRequest } from "./board";
import { decisionQueue, nextDecision, type DecisionInput } from "./decisionQueue";

const tab = (id: string, patch: Partial<Session> = {}): Session =>
  ({ id, projectId: "p", cwd: "work", title: id, status: "idle", branch: "fix", ...patch });
const change: ChangeRequest = {
  provider: "gitlab", gitlab: { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null }, number: 1, title: "", targetBranch: "main", state: "open", headSha: "a".repeat(40),
  ci: "failed", draft: false, review: "pending", approvedBy: [], comments: 0, webUrl: "", conflict: false, blocker: null,
};
const queue = (sessions: Session[], input: Partial<DecisionInput> = {}) => decisionQueue({ sessions, ...input });

describe("fila de decisões", () => {
  it("keeps a single row and independent reasons across proposal, retry and kept opinion", () => {
    const sessions = [tab("A", { status: "finished", unseen: true, deliveryIssue: "failed" })];
    const opinions = new Map([["A", { request: "new", result: "old", waiting: false }]]);
    const rows = queue(sessions, { opinions, requests: new Map([["A", "terminal"]]), mrs: { A: { cr: change } } });
    expect(rows).toHaveLength(1);
    expect(rows[0].reasons.map(r => r.kind)).toEqual(["input", "opinion", "failed", "ci", "opinionResult", "result"]);
    const [row] = queue(sessions, { opinions });
    expect(row).toMatchObject({ group: 0, target: "opinion" });
    opinions.get("A")!.waiting = true;
    expect(queue(sessions, { opinions })[0].reasons[0].key).not.toBe(row.reasons[0].key);
    expect(queue([tab("A")], { opinions: new Map([["A", { result: "old" }]]) })[0]).toMatchObject({ group: 2, target: "opinion" });
  });
  it("keeps the same lane and queue while Claude works, including a conflict already being handled", () => {
    const working = tab("a",{status:"working",feedback:{key:"conflict:1:" + change.headSha,at:1}});
    const baseNotice = {key:"base",label:"2 commits atrás de main"};
    for (const cr of [null, ...[true,false].map(conflict=>({...change,ci:"none" as const,conflict}))]) {
      expect(reviewCardStatus(working,{cr,baseNotice})).toEqual(reviewCardStatus(working,{cr}));
      expect(queue([working],{mrs:{a:{cr,baseNotice}}})).toEqual([]);
      expect(queue([tab("a")],{mrs:{a:{cr,baseNotice}}})[0].target).toBe("base");
    }
  });
  it("keeps an approved MR ready with a separate way to open its summary", () => {
    const cr = {...change,ci:"passed" as const,review:"approved" as const};
    const state = {cr,baseNotice:{key:"base",label:"1 commit atrás de main"}};
    expect(reviewCardStatus(tab("a"),state).lane).toBe("ready");
    expect(queue([tab("a")],{mrs:{a:state}})[0].target).toBe("base");
  });
  it("behind_and_conflict shares one reason, preserves terminal priority and clears on merge", () => {
    const cr = {...change, conflict:true, ci:"none" as const};
    const baseNotice = { key:"base:1", label:"Conflito · 2 commits atrás de main" };
    const mrs = {a:{cr,baseNotice}};
    expect(reviewCardStatus(tab("a"),mrs.a)).toMatchObject({lane:"action",label:baseNotice.label});
    expect(reviewCardStatus(tab("a"),{cr:null,baseNotice}).lane).toBe("action");
    expect(reviewCardStatus(tab("a",{status:"input"}),mrs.a).label).toBe("Precisa de você");
    expect(reviewCardStatus(tab("a"),{cr:{...cr,state:"merged"},baseNotice}).lane).toBe("merged");
    const [row] = queue([tab("a")],{mrs});
    expect(row.reasons).toHaveLength(1);
    expect(row.reasons[0]).toMatchObject({...baseNotice,target:"base"});
    const [urgent] = queue([tab("a",{status:"input"})],{mrs});
    expect(urgent.target).toBe("terminal");
    expect(urgent.reasons).toHaveLength(2);
    expect(queue([tab("a")],{mrs:{a:{cr:{...cr,state:"merged"},baseNotice}}})).toEqual([]);
    expect(queue([tab("a")],{mrs:{a:{cr:null,baseNotice}}})[0].target).toBe("base");
  });
  it("keeps terminal permissions but excludes another author's MR and unverified MRs", () => {
    for (const role of ["other", "unknown", undefined] as const) {
      const cr = { ...change, gitlab: role ? { ...change.gitlab!, role } : undefined, conflict: true };
      const rows = queue([tab("A", { status: "input" })], { mrs: { A: { cr } } });
      expect(rows[0].reasons.map(r => r.kind)).toEqual(["input"]);
    }
  });

  it("leva ao comparativo sem confundir sobreposição com conflito do MR", () => {
    const rows = queue([tab("a"), tab("b"), tab("c")], {
      comparison: { at: 42, pairs: [{ left: "a", right: "b", shared: false, paths: ["file"] }] },
    });
    expect(rows.map(row => [row.sessionId, row.target, row.since])).toEqual([["a", "overlap", 42], ["b", "overlap", 42]]);
    expect(rows[0].reasons[0].kind).toBe("overlap");
  });

  it("prioriza quatro sessões e conserva os motivos ao abrir e fechar abas", () => {
    const a = tab("A", { status: "input" });
    const b = tab("B", { status: "finished", unseen: true });
    const c = tab("C", { opening: { steps: [], error: "Falhou" } });
    const d = tab("D", { deliveryIssue: "uncertain" });
    const rows = queue([b, c, d, a], { mrs: { A: { cr: change } } });
    expect(rows.map(r => r.sessionId)).toEqual(["A", "D", "C", "B"]);
    expect(rows[0].reasons.map(r => r.kind)).toEqual(["input", "ci"]);
    expect(rows[0].target).toBe("terminal");
    expect(queue([{ ...b, unseen: false }, a]).map(r => r.sessionId)).toEqual(["A"]);
    expect(queue([c, d]).map(r => r.sessionId)).toEqual(["D", "C"]);
  });

  it("abre os controles do envio com falha e distingue a ferramenta do motivo", () => {
    const [row] = queue([tab("A", { status: "input", tool: "failed", deliveryIssue: "failed" })]);
    expect(row.reasons.map(r => r.target)).toEqual(["terminal", "feedback"]);
    expect(new Set(row.reasons.map(r => r.key)).size).toBe(2);
  });

  it("reconhece o hook antes do status e distingue cartão e terminal", () => {
    const rows = queue([tab("A"), tab("B")], { requests: new Map([["A", "card"], ["B", "terminal"]]) });
    expect(rows.map(r => r.target)).toEqual(["chat", "terminal"]);
    expect(queue([tab("A", { status: "error", unseen: false })])[0].target).toBe("session");
    expect(queue([tab("A", { status: "paused", deliveryIssue: "uncertain" })])[0].target).toBe("session");
  });

  it("não converte build antigo, erro de consulta ou MR integrado em ação de CI", () => {
    const cr = { ...change, ci: "none" as const };
    const build = { revision: "b".repeat(40), ci: "failed", id: "1", provider: "jenkins" } as Build;
    const rows = queue([tab("A"), tab("B"), tab("C")], {
      mrs: { A: { cr }, B: { error: "offline" }, C: { cr: { ...change, state: "merged" } } },
      builds: { A: { builds: [build], error: null } },
    });
    expect(rows).toEqual([]);
    const current = { ...build, revision: cr.headSha };
    expect(queue([tab("A")], { mrs: { A: { cr } }, builds: { A: { builds: [current], error: null } } })[0].target).toBe("pr");
  });

  it("conserva QA após merge e suprime a correção em andamento para a mesma chave", () => {
    const qa = { key: "P-1", status: "QA", category: null, returns: 1, back: "qa" as const };
    const a = tab("A", { mepro: qa });
    expect(queue([a], { mrs: { A: { cr: { ...change, state: "merged" } } } })[0].target).toBe("task");
    const b = tab("B", { status: "working", feedback: { key: "ci:1:" + change.headSha, at: 1 } });
    expect(queue([b], { mrs: { B: { cr: change } } })).toEqual([]);
  });

  it("preserva a primeira observação por motivo e reinicia a idade ao mudar o commit", () => {
    const a = tab("A");
    const mrs = { A: { cr: { ...change, conflict: true, review: "changes" as const } } };
    const first = queue([a], { mrs, checkedAt: { A: 10 } });
    expect(first[0].reasons.map(r => r.kind)).toEqual(["review", "conflict", "ci"]);
    const again = queue([a], { mrs, checkedAt: { A: 20 }, previous: first });
    expect(again[0].since).toBe(10);
    expect(queue([a], { mrs: { A: { cr: { ...change, headSha: "b".repeat(40) } } }, previous: again, checkedAt: { A: 30 } })[0].since).toBe(30);
  });

  it("desempata por horário, depois ID, e navega em círculo só pela lista recebida", () => {
    const waiting = (id: string, attentionAt?: number) => tab(id, { status: "input", attentionAt });
    const rows = queue([waiting("D"), waiting("C", 4), waiting("A", 3), waiting("B", 4)]);
    expect(rows.map(r => r.sessionId)).toEqual(["A", "B", "C", "D"]);
    expect(nextDecision(rows, "B")?.sessionId).toBe("C");
    expect(nextDecision(rows, "D")?.sessionId).toBe("A");
    expect(nextDecision(rows.slice(1), "A")?.sessionId).toBe("B");
    expect(nextDecision([rows[0]], "A")).toBeNull();
    expect(nextDecision([], null)).toBeNull();
  });
});
