import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "./mepro";
import type { Step } from "./deliverySteps";
import { columnsFor, pddPage, storyRequest, trackOf } from "./pddPage";
import { taskItems } from "./taskList";
import { taskState } from "./taskState";
import { groupByWork } from "./work";

const card = (key: string, paiKey: string | null, titulo: string, statusCategoria = "todo") => ({ key, paiKey, titulo, status: statusCategoria === "done" ? "Done" : "To Do", statusCategoria }) as MeproCard;
const tree = [
  card("PI-2", "PI-1", "Configurar os níveis", "in_progress"), card("PI-21", "PI-2", "[loja] Tela de níveis", "in_progress"), card("PI-22", "PI-2", "[api] Cadastro"),
  card("PI-3", "PI-1", "Replicar para as filiais"), card("PI-4", "PI-1", "Relatório antigo", "done"), card("PI-41", "PI-4", "[api] Relatório", "done"),
];
const tab = (id: string, key: string | null, over: Partial<Session> = {}): Session => ({
  id, projectId: "p", title: id, status: "idle", branch: `feature/${id}`, cwd: "x", card: key ? { key, url: "" } : null, parent: "PI-1", work: { key: "PI-1", kind: "pdd" }, ...over,
});
const steps = (at: number, state: Step["state"], ids: Step["id"][] = ["code", "mr", "ci", "review", "merge", "qa"]): Step[] =>
  ids.map((id, i) => ({ id, label: id, state: i < at ? "done" : i === at ? state : "todo" }));

function page(sessions: Session[], track: Record<string, Step[]> = {}) {
  const stepsOf = (s: Session) => track[s.id] ?? [];
  const group = groupByWork(sessions, {}, { "PI-1": tree }, false).pdds[0] ?? null;
  return pddPage(group, taskItems({ sessions: sessions.filter((s) => s.kind !== "maestro"), projects: [], cards: {}, states: {}, decisions: [], stepsOf, stateOf: (s) => taskState({ session: s, steps: stepsOf(s) }) }));
}
const maestro = tab("m", null, { kind: "maestro" });

describe("página do PDD", () => {
  it("mostra todas as histórias, com o que está aberto e o que falta abrir", () => {
    const p = page([maestro, tab("a", "PI-21", { status: "working" })]);
    expect(p.stories.map((h) => [h.key, h.title, h.items.map((t) => t.id), h.todo.map((c) => c.key), `${h.done}/${h.total}`])).toEqual([
      ["PI-2", "Configurar os níveis", ["a"], ["PI-22"], "0/2"],
      ["PI-3", "Replicar para as filiais", [], [], "0/0"],
      ["PI-4", "Relatório antigo", [], [], "1/1"],
    ]);
    // História sem nenhuma tarefa: falta dividir, não abrir.
    expect(p.stories.map((h) => h.split)).toEqual([false, true, false]);
    expect(p).toMatchObject({ tasks: 1, open: 1, work: 1, you: 0 });
  });

  it("tarefa do PDD sem história fica no fim, sem sumir", () => {
    const p = page([maestro, tab("solta", null)]);
    expect(p.stories[p.stories.length - 1]).toMatchObject({ key: null, title: "Fora das histórias", items: [{ id: "solta" }] });
    expect(p.tasks).toBe(1);
  });

  it("sem a leitura do ME.PRO ainda mostra as tarefas abertas", () => {
    expect(pddPage(null, []).stories).toEqual([]);
  });

  it("o pedido ao maestro diz a história e as tarefas", () => {
    const [levels, branches] = page([maestro, tab("a", "PI-21")]).stories;
    expect(storyRequest(levels)).toBe("Abra a tarefa que falta da história PI-2 (Configurar os níveis): PI-22 [api] Cadastro.");
    expect(storyRequest(branches)).toBe("Divida a história PI-3 (Replicar para as filiais) em tarefas. Mostre a tabela antes de criar os cards.");
    expect(storyRequest({ ...levels, todo: [{ key: "PI-8", title: "Um" }, { key: "PI-9", title: "Dois" }] })).toBe("Abra as tarefas que faltam da história PI-2 (Configurar os níveis): PI-8 Um; PI-9 Dois.");
  });
});

describe("andamento", () => {
  it("as colunas seguem a entrega da edição", () => {
    expect(columnsFor(true, "MR").map((c) => c.label)).toEqual(["Código", "MR", "CI", "Revisão", "Merge", "QA"]);
    expect(columnsFor(false, "PR").map((c) => c.label)).toEqual(["Código", "PR", "CI", "Revisão", "Merge"]);
  });

  it("a nota fica na etapa em que a tarefa está, e o texto troca de lado depois do meio", () => {
    const p = page([maestro, tab("a", "PI-21"), tab("b", null), tab("c", null)], { a: steps(2, "run"), b: steps(4, "now"), c: steps(6, "done") });
    const all = p.stories.flatMap((h) => h.items);
    const of = (id: string) => trackOf(all.find((t) => t.id === id)!, 6);
    expect(of("a")).toMatchObject({ at: 2, left: false, state: "run" });
    expect(of("b")).toMatchObject({ at: 4, left: true });
    // Tudo entregue: a nota fica na última coluna.
    expect(of("c")).toMatchObject({ at: 5, left: true, state: "done" });
  });

  it("com dois motivos, a nota fica na etapa do que está escrito", () => {
    const both = steps(2, "you");
    both[3] = { ...both[3], state: "you", tone: "talk" };
    const [item] = page([maestro, tab("a", null)], { a: both }).stories.flatMap((h) => h.items);
    const row = (kind: string) => ({ ...item, row: { reasons: [{ kind }] } }) as unknown as typeof item;
    expect(trackOf(row("review"), 6).at).toBe(3);
    expect(trackOf(row("ci"), 6).at).toBe(2);
    expect(trackOf(row("conflict"), 6).at).toBe(4);
    // O pedido do agente não é de uma etapa: fica onde a tarefa está.
    expect(trackOf(row("input"), 6).at).toBe(2);
  });

  it("sem branch ainda, a tarefa está no Código", () => {
    const [item] = page([maestro, tab("a", null, { branch: null })]).stories.flatMap((h) => h.items);
    expect(trackOf(item, 6)).toMatchObject({ at: 0, left: false });
  });

  it("trabalhando, o texto é o que o agente está fazendo", () => {
    const [item] = page([maestro, tab("a", null, { status: "working", summary: "Escrevendo o teste do rateio" })]).stories.flatMap((h) => h.items);
    expect(trackOf(item, 6).said).toBe("Escrevendo o teste do rateio");
  });
});
