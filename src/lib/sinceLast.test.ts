import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest, ChangeState } from "./board";
import { dismiss, newsOf, observe, readSnapshot, roll, sinceLabel, type Snapshot } from "./sinceLast";

const session = (id: string, over: Partial<Session> = {}): Session => ({ id, title: id, projectId: "p", cwd: "x", branch: "b", status: "idle", ...over });
const thread = (lastNote: number) => ({ id: `t${lastNote}`, author: "Marina", path: null, line: null, body: "", replies: 0, lastNote, webUrl: "u" });
const cr = (over: Partial<ChangeRequest> = {}): ChangeState => ({ cr: {
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "master", headSha: "a",
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
} });
const see = (snap: Snapshot | null, day: string, states: Record<string, ChangeState>, sessions = Object.keys(states).map((id) => session(id))) => roll(snap, observe(sessions, states), day);

describe("desde a última visita", () => {
  it("a primeira visita só guarda como estava", () => {
    expect(newsOf(see(null, "2026-12-23", { a: cr({ state: "merged" }) }))).toBeNull();
  });

  it("no dia seguinte, conta o que mudou desde o fim da visita anterior", () => {
    let snap = see(null, "2026-12-23", { a: cr(), b: cr({ threads: [thread(1)] }), c: cr() });
    snap = see(snap, "2026-12-23", { a: cr(), b: cr({ threads: [thread(2)] }), c: cr() });
    expect(newsOf(snap)).toBeNull();
    snap = roll(snap, observe([session("a"), session("b"), session("c", { mepro: { key: "PF-1", status: "Return QA", back: "qa" } as never })],
      { a: cr({ state: "merged" }), b: cr({ threads: [thread(2), thread(3), thread(4)] }), c: cr() }), "2026-12-24");
    expect(newsOf(snap)).toEqual({ from: "2026-12-23", merged: 1, into: "master", back: 1, comments: 2 });
  });

  it("um MR que ainda não foi lido não vira novidade nem apaga o que se sabia", () => {
    let snap = see(null, "2026-12-23", { a: cr({ threads: [thread(1)] }) });
    snap = see(snap, "2026-12-24", { a: { loading: true } });
    expect(newsOf(snap)).toBeNull();
    expect(newsOf(see(snap, "2026-12-24", { a: cr({ threads: [thread(1)] }) }))).toBeNull();
  });

  it("um MR que só foi lido hoje não conta como entrada de hoje", () => {
    const snap = see(null, "2026-12-23", { a: { loading: true } });
    expect(newsOf(see(snap, "2026-12-24", { a: cr({ state: "merged", threads: [thread(1)] }) }))).toBeNull();
  });

  it("tarefa aberta depois da última visita conta inteira", () => {
    const snap = see(null, "2026-12-23", { a: cr() });
    expect(newsOf(see(snap, "2026-12-24", { a: cr(), nova: cr({ state: "merged" }) }))).toMatchObject({ merged: 1 });
  });

  it("MRs em branches diferentes não dizem uma só", () => {
    const snap = see(null, "2026-12-23", { a: cr(), b: cr() });
    expect(newsOf(see(snap, "2026-12-24", { a: cr({ state: "merged" }), b: cr({ state: "merged", targetBranch: "develop" }) }))).toMatchObject({ merged: 2, into: null });
  });

  it("dispensada, só volta com o que mudar em outro dia", () => {
    let snap = dismiss(see(see(null, "2026-12-23", { a: cr() }), "2026-12-24", { a: cr({ state: "merged" }) }));
    expect(newsOf(snap)).toBeNull();
    snap = see(snap, "2026-12-24", { a: cr({ state: "merged", threads: [thread(9)] }) });
    expect(newsOf(snap)).toBeNull();
    expect(newsOf(see(snap, "2026-12-25", { a: cr({ state: "merged" }), b: cr({ threads: [thread(1)] }) }))).toMatchObject({ merged: 0, comments: 1 });
  });

  it("diz desde quando", () => {
    expect(sinceLabel("2026-12-23", "2026-12-24")).toBe("Desde ontem");
    expect(sinceLabel("2026-12-18", "2026-12-21")).toBe("Desde sexta-feira");
    expect(sinceLabel("2026-12-01", "2026-12-24")).toBe("Desde 01/12");
  });

  it("um registro estragado é como nenhum", () => {
    for (const raw of [null, "", "{", "3", '{"day":1}', '{"day":"2026-12-23"}']) expect(readSnapshot(raw)).toBeNull();
    const snap = see(null, "2026-12-23", { a: cr() });
    expect(readSnapshot(JSON.stringify(snap))).toEqual(snap);
  });
});
