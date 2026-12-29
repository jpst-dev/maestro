import { expect, it } from "vitest";
import type { Project, Session } from "../types";
import { revealPath, sidebarSummary, sidebarTree } from "./sidebar";
import { taskState, type TaskState } from "./taskState";

const now = 500_000_000;
const work = { kind: "pdd" as const, key: "PI-5877" };
const bug = { kind: "bug" as const, key: "PF-94400" };
const session = (id: string, more: Partial<Session> = {}): Session => ({
  id, title: id, projectId: "a", branch: null, cwd: "/a", status: "idle", statusAt: now, ...more,
});
const sessions = [
  session("m", { kind: "maestro", projectId: "maestro", work, statusAt: 1 }),
  ...["1","2","3","4","5","6"].map((id) => session(id, { work, parent: +id < 3 ? "PI-6023" : "PI-6024" })),
  session("7", { work: bug, kind: "investigation" }), session("8", { work: bug, projectId: "b" }),
  session("9", { card: { key: "TASK-9", url: "" } }), session("10", { projectId: "b", parent: "TASK-9" }),
];
const input = {
  sessions, selectedId: "2", cards: {}, trees: {},
  projects: ["a", "b", "empty"].map((id) => ({ id, name: id } as Project)),
  stateOf: (s: Session) => taskState({ session: s, steps: [] }),
};

it("mantém as mesmas 11 sessões, inclusive a coordenadora e uma subtarefa de outro projeto", () => {
  for (const mode of ["work", "project"] as const) {
    const tree = sidebarTree(input, now, mode);
    expect(tree.groups.flatMap(g => g.sessions.map(s => s.id)).sort()).toEqual(sessions.map(s => s.id).sort());
    expect(tree.parked).toEqual([]);
    if (mode === "work") expect(tree.groups.map(g => g.sessions.length)).toEqual([7, 2, 2]);
    else expect(tree.groups.find(g => g.key === "p:b")?.sessions.map(s => s.id)).toEqual(["8", "10"]);
  }
});

it("separa paradas, conserva a selecionada e não perde projeto indisponível", () => {
  const old = ["2", "3"].map(id => session(id, { statusAt: 1, projectId: "missing" }));
  for (const mode of ["work", "project"] as const) {
    const tree = sidebarTree({ ...input, sessions: old }, now, mode);
    expect(tree.parked).toEqual([old[1]]);
    expect(tree.groups.flatMap(g => g.sessions)).toEqual([old[0]]);
  }
});

it("abre apenas o caminho da seleção na visão escolhida", () => {
  const closed = new Set(["w:PI-5877", "h:PI-6023", "h:PI-6024", "p:a", "open:projects"]);
  expect([...revealPath(sidebarTree(input, now, "work"), "2", closed)]).toEqual(["h:PI-6024", "p:a", "open:projects"]);
  expect([...revealPath(sidebarTree(input, now, "project"), "2", closed)]).toEqual(["w:PI-5877", "h:PI-6023", "h:PI-6024", "open:projects"]);
  expect(closed.size).toBe(5);
});

it("distingue falha e pedido e conta cada sessão uma vez", () => {
  const stateOf = (s: Session): TaskState => s.id === "1"
    ? { situation: "you", tone: "danger", icon: "failed", label: "CI falhou", brief: "CI falhou" }
    : s.id === "2" ? { situation: "you", tone: "attention", icon: "question", label: "Pede resposta", brief: "Pede resposta" } : input.stateOf(s);
  expect(sidebarSummary(sessions, "2", stateOf)).toEqual({ total: 11, holds: true, errors: 1, pending: 1, attention: true });
  expect(sidebarSummary([], null, stateOf)).toEqual({ total: 0, holds: false, errors: 0, pending: 0, attention: false });
});
