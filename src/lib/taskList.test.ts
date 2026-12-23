import { describe, expect, it } from "vitest";
import type { Project, Session } from "../types";
import { feedbackKey, type Build, type BuildState, type ChangeRequest, type ChangeState } from "./board";
import { decisionQueue } from "./decisionQueue";
import { deliverySteps } from "./deliverySteps";
import type { MeproCard } from "./mepro";
import { stagesFor, taskGroups, taskItems, taskSaid, type TaskItem } from "./taskList";
import { taskState } from "./taskState";

const SHA = "a".repeat(40);
const NOW = 1_000_000;
const projects: Project[] = [{ id: "p", name: "loja-web", path: "/p", color: "#88f", mono: "LW" }, { id: "q", name: "api", path: "/q", color: "#f88", mono: "AP" }];
const session = (id: string, over: Partial<Session> = {}): Session => ({ id, title: id, projectId: "p", cwd: "x", branch: "feature/" + id, status: "idle", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: SHA,
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
const thread = { id: "t", author: "Marina", path: "a/B.cs", line: 3, body: "Falta um\nteste aqui.", replies: 0, lastNote: 1, webUrl: "u" };
const card = (key: string, over: Partial<MeproCard> = {}) => ({ key, tipo: "Tarefa", profundidade: "subtarefa", titulo: `Título ${key}`, status: "To Do", statusCategoria: "todo", paiKey: null, ...over }) as MeproCard;

type World = { mrs?: Record<string, ChangeRequest>; states?: Record<string, ChangeState>; builds?: Record<string, BuildState>; cards?: Record<string, MeproCard>; qa?: boolean };
function items(sessions: Session[], { mrs = {}, states, builds = {}, cards = {}, qa = false }: World = {}): TaskItem[] {
  const seen = states ?? Object.fromEntries(Object.entries(mrs).map(([id, x]) => [id, { cr: x }]));
  const decisions = decisionQueue({ sessions, mrs: seen, builds, now: NOW });
  const stepsOf = (s: Session) => (s.branch ? deliverySteps({ session: s, state: seen[s.id], builds: builds[s.id], card: cards[s.card?.key ?? ""], qa }) : []);
  return taskItems({ sessions, projects, cards, states: seen, decisions, stepsOf, stateOf: (s) => taskState({ session: s, steps: stepsOf(s), decision: decisions.find((d) => d.sessionId === s.id) }) });
}
const one = (s: Session, world?: World) => items([s], world)[0];

describe("etapa da tarefa", () => {
  it("segue o MR: sem MR, aberto, aprovado, com o QA e concluída", () => {
    const at = (mr: Partial<ChangeRequest> | null, more: World = {}) => one(session("a", { card: { key: "PF-1", url: "u" } }), { ...more, mrs: mr ? { a: cr(mr) } : {} }).stage;
    expect(at(null)).toBe("code");
    expect(at({ state: "closed" })).toBe("code");
    expect(at({})).toBe("review");
    expect(at({ review: "approved" })).toBe("ready");
    expect(at({ state: "merged" })).toBe("done");
    expect(at({ state: "merged" }, { qa: true })).toBe("qa");
    expect(at({ state: "merged" }, { qa: true, cards: { "PF-1": card("PF-1", { statusCategoria: "done" }) } })).toBe("done");
  });

  it("aprovada com conflito ou CI quebrado ainda está em revisão", () => {
    expect(one(session("a"), { mrs: { a: cr({ review: "approved", conflict: true }) } }).stage).toBe("review");
    expect(one(session("a"), { mrs: { a: cr({ review: "approved", ci: "failed" }) } }).stage).toBe("review");
  });

  it("um pedido do agente não tira a tarefa aprovada da etapa dela", () => {
    expect(one(session("a", { status: "input" }), { mrs: { a: cr({ review: "approved" }) } })).toMatchObject({ stage: "ready", state: { situation: "you" } });
  });

  it("a coluna do QA só existe onde há QA", () => {
    expect(stagesFor(true)).toEqual(["code", "review", "ready", "qa", "done"]);
    expect(stagesFor(false)).toEqual(["code", "review", "ready", "done"]);
  });
});

describe("ordem e ação", () => {
  it("quem precisa de você vem na ordem da fila; parada fica no fim", () => {
    const list = items([
      session("parada", { statusAt: 1 }), session("nova", { status: "working", workingSince: 50 }), session("antiga", { status: "working", workingSince: 10 }),
      session("terminou", { status: "finished", unseen: true, attentionAt: 1 }), session("pede", { status: "input", attentionAt: 90 }),
    ]);
    expect(list.map((t) => t.id)).toEqual(["pede", "terminou", "antiga", "nova", "parada"]);
    expect(list.map((t) => t.since)).toEqual([90, 1, 10, 50, 1]);
  });

  it("cada motivo tem um botão só, com o verbo do que fazer", () => {
    const label = (s: Partial<Session>, world?: World) => one(session("a", s), world).action;
    expect(label({ status: "error" })).toEqual({ kind: "ask", label: "Ver o erro" });
    expect(label({ status: "finished", unseen: true })).toEqual({ kind: "ask", label: "Ver resultado" });
    expect(label({ mepro: { back: "qa" } as never }, { qa: true })).toEqual({ kind: "ask", label: "Ver retorno" });
    expect(label({}, { mrs: { a: cr({ threads: [thread] }) } })).toEqual({ kind: "ask", label: "Ver comentários" });
    expect(label({}, { mrs: { a: cr({ ci: "failed" }) } })).toEqual({ kind: "ask", label: "Ver o erro" });
    expect(label({}, { mrs: { a: cr({ review: "approved" }) } })).toEqual({ kind: "merge", label: "Fazer merge" });
    expect(label({}, { mrs: { a: cr({ state: "merged" }) } })).toEqual({ kind: "archive", label: "Arquivar" });
    expect(label({ status: "paused" })).toEqual({ kind: "open", label: "Retomar" });
    expect(label({ status: "working" })).toBeNull();
    expect(label({})).toBeNull();
  });

  it("pedido que só o terminal responde leva até ele, sem caixa no cartão", () => {
    // Sem pedido estruturado na fila, a única resposta é no terminal.
    expect(one(session("a", { status: "input", tool: "Bash" })).action).toEqual({ kind: "go", label: "Responder" });
  });

  it("MR de outra pessoa não oferece merge nem arquivar", () => {
    const other = { gitlab: { role: "other" } as never };
    expect(one(session("a"), { mrs: { a: cr({ review: "approved", ...other }) } }).action).toBeNull();
    expect(one(session("a"), { mrs: { a: cr({ state: "merged", ...other }) } }).action).toBeNull();
  });

  it("título, card e origem da tarefa", () => {
    const t = one(session("a", { title: "feature/a", card: { key: "PF-2", url: "u" }, work: { key: "PF-1", kind: "bug" } }), { cards: { "PF-1": card("PF-1", { titulo: "Frete errado" }), "PF-2": card("PF-2", { titulo: "[loja-web] Corrigir frete" }) } });
    expect(t).toMatchObject({ key: "PF-2", title: "Corrigir frete", origin: { key: "PF-1", kind: "bug", title: "Frete errado" } });
  });
});

describe("o motivo em uma frase", () => {
  const said = (s: Session, world: World = {}) => taskSaid(one(s, world), world.mrs?.[s.id] ? { cr: world.mrs[s.id] } : undefined, world.builds?.[s.id]);
  const build: Build = { provider: "jenkins", config: "j", name: "Core", id: "1", number: "984", ci: "failed", webUrl: "b", revision: SHA, statusText: "2 testes" };
  it("vem de onde o problema está", () => {
    expect(said(session("a", { status: "error", error: "API\n sobrecarregada" }))).toBe("API sobrecarregada");
    expect(said(session("a", { status: "finished", unseen: true, summary: "Pronto, 3 arquivos" }))).toBe("Pronto, 3 arquivos");
    expect(said(session("a"), { mrs: { a: cr({ threads: [thread] }) } })).toBe("Marina: Falta um teste aqui.");
    expect(said(session("a"), { mrs: { a: cr() }, builds: { a: { builds: [build], error: null } } })).toBe("Core #984: 2 testes");
    expect(said(session("a"), { mrs: { a: cr({ conflict: true }) } })).toBe("Conflito com develop");
  });
  it("trabalhando, diz em que passo está; parada, nada", () => {
    expect(said(session("a", { status: "working", summary: "Editando frete.ts", todos: { done: 2, total: 5 } }))).toBe("2/5 · Editando frete.ts");
    expect(said(session("a", { summary: "antigo" }))).toBe("");
    const conflict = cr({ conflict: true });
    const fixing = { status: "working", feedback: { key: feedbackKey("conflict", conflict), at: 1 } } as Partial<Session>;
    expect(said(session("a", fixing), { mrs: { a: conflict } })).toBe("Resolvendo conflito");
    expect(said(session("a", { status: "working" }), { mrs: { a: cr({ ci: "running" }) } })).toBe("");
  });
});

describe("agrupar", () => {
  const pdd = { key: "PI-1", kind: "pdd" as const };
  const trees = { "PI-1": [card("PI-2", { paiKey: "PI-1", profundidade: "tarefa" }), card("PI-3", { paiKey: "PI-2" }), card("PI-4", { paiKey: "PI-2" }), card("PI-5", { paiKey: "PI-1", profundidade: "tarefa" }), card("PI-6", { paiKey: "PI-5" })] };
  const cards = { "PI-1": card("PI-1", { titulo: "Alçada" }) };
  const list = items([
    session("a", { work: pdd, parent: "PI-2", card: { key: "PI-3", url: "u" } }),
    session("b", { work: { key: "PF-1", kind: "bug" }, projectId: "q" }), session("c"),
  ], { cards });
  const by = (group: "stage" | "work" | "project", narrowed = false, maestros: Session[] = []) => taskGroups(list, group, { cards, trees, projects, stages: stagesFor(true), narrowed, maestros });

  it("por PDD e história, com o que falta abrir", () => {
    const [first, bug, loose] = by("work");
    expect(first).toMatchObject({ kind: "pdd", key: "PI-1", name: "Alçada", toOpen: 2 });
    expect(first.kids!.map((k) => [k.kind, k.key, k.items.map((t) => t.id), k.toOpen, k.work])).toEqual([["story", "PI-2", ["a"], 1, "PI-1"], ["story", "PI-5", [], 1, "PI-1"]]);
    expect(bug).toMatchObject({ kind: "bug", key: "PF-1", name: "Bug", items: [{ id: "b" }] });
    expect(loose).toMatchObject({ kind: "loose", items: [{ id: "c" }] });
  });

  it("filtrado, só o que tem tarefa à vista", () => {
    const [first] = by("work", true);
    expect(first.toOpen).toBe(0);
    expect(first.kids!.map((k) => [k.key, k.toOpen])).toEqual([["PI-2", 0]]);
  });

  it("PDD só com o maestro aberto mostra o que falta abrir", () => {
    const m = session("m", { kind: "maestro", work: pdd });
    const groups = taskGroups([], "work", { cards, trees, projects, stages: stagesFor(true), narrowed: false, maestros: [m] });
    expect(groups).toMatchObject([{ key: "PI-1", items: [], toOpen: 3 }]);
  });

  it("tarefa do PDD fora das histórias aparece antes delas", () => {
    const direct = items([session("d", { work: pdd })], { cards });
    const [g] = taskGroups(direct, "work", { cards, trees, projects, stages: stagesFor(true), narrowed: true, maestros: [] });
    expect(g.kids).toEqual([]);
    expect(g.direct!.map((t) => t.id)).toEqual(["d"]);
  });

  it("por projeto e por etapa, sem grupo vazio", () => {
    expect(by("project").map((g) => [g.name, g.items.length])).toEqual([["loja-web", 2], ["api", 1]]);
    expect(by("stage").map((g) => [g.name, g.items.length])).toEqual([["Desenvolvendo", 3]]);
  });
});
