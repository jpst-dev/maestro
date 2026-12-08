import { describe, expect, it } from "vitest";
import type { MeproCard } from "./mepro";
import { classifiedLabel, classifyCard, devDone, dialogAction, findBugTask, workOf, type MeproApi } from "./work";

/** Card no formato que a API devolve (só o que importa para a classificação). */
export const mc = (key: string, tipo: string, profundidade: string | null, paiKey: string | null, more: Partial<MeproCard> = {}): MeproCard => ({
  key,
  titulo: `título ${key}`,
  macro: key.split("-")[0],
  tipo,
  profundidade,
  status: "To Do",
  statusCategoria: "todo",
  responsavelNome: null,
  paiKey,
  raizKey: null,
  ...more,
});

const c6034 = mc("PI-6034", "Tarefa", "subtarefa", "PI-6023");
const cards: MeproCard[] = [
  mc("PI-5302", "Ideia", null, null),
  mc("PI-5877", "Iniciativa", "iniciativa", "PI-5302", { raizKey: "PI-5302" }),
  mc("PI-6023", "Tarefa", "tarefa", "PI-5877", { raizKey: "PI-5302" }),
  c6034,
  mc("PI-2388", "Ideia", null, null),
  mc("PI-5621", "Iniciativa", "iniciativa", "PI-2388"),
  mc("PI-1", "Ideia", null, null),
  mc("PI-2", "Ideia", null, null),
  mc("PI-3", "Iniciativa", "iniciativa", "PI-2"),
  mc("PI-4", "Iniciativa", "iniciativa", "PI-2"),
  mc("PD-104382", "Ideia", "subprojeto", "PD-1", { raizKey: "PD-1" }),
  mc("PD-1", "Projeto", "projeto", null),
  mc("PD-89038", "Tarefa", "tarefa", "PD-104382", { raizKey: "PD-1" }),
  mc("PD-89824", "Subtarefa", "subtarefa", "PD-89038", { raizKey: "PD-1" }),
  mc("PF-94400", "Incidente", null, null),
  mc("PF-94532", "Tarefa", "tarefa", "PF-94400"),
  mc("TASK-104070", "Tarefa", null, null, { macro: "TASK" }),
  mc("CP-40018", "Projeto", "projeto", null),
];
const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
const api: MeproApi = {
  issue: async (k) => byKey[k] ?? Promise.reject(`${k} não encontrado`),
  children: async (k) => cards.filter((c) => c.paiKey === k),
};

describe("classifyCard", () => {
  it.each([
    ["PI-5877", { kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: null }],
    ["PI-2388", { kind: "pdd", work: { key: "PI-5621", kind: "pdd" }, focus: null }],
    ["PI-6023", { kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: "PI-6023" }],
    ["PI-6034", { kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023" }],
    ["PD-104382", { kind: "pdd", work: { key: "PD-104382", kind: "pdd" }, focus: null }],
    ["PD-89038", { kind: "pdd", work: { key: "PD-104382", kind: "pdd" }, focus: "PD-89038" }],
    ["PD-89824", { kind: "repo-task", work: { key: "PD-104382", kind: "pdd" }, parent: "PD-89038" }],
    ["PF-94400", { kind: "bug", work: { key: "PF-94400", kind: "bug" } }],
    ["PF-94532", { kind: "bug-task", work: { key: "PF-94400", kind: "bug" }, parent: "PF-94400" }],
    ["TASK-104070", { kind: "standalone" }],
    ["CP-40018", { kind: "plain" }],
    ["PI-1", { kind: "no-planning" }],
  ])("classifica %s", async (key, expected) => {
    expect(await classifyCard(key, api)).toMatchObject(expected);
  });

  it("Ideia com uma Iniciativa traz o card da Iniciativa", async () => {
    const c = await classifyCard("PI-2388", api);
    expect(c.card?.key).toBe("PI-5621");
  });

  it("história do PD sem subprojeto acima usa a raiz", async () => {
    const solta: MeproApi = { ...api, issue: async (k) => (k === "PD-7" ? mc("PD-7", "Tarefa", "tarefa", "PD-1", { raizKey: "PD-1" }) : api.issue(k)) };
    expect(await classifyCard("PD-7", solta)).toMatchObject({ kind: "pdd", work: { key: "PD-1" }, focus: "PD-7" });
  });

  it("Ideia com várias Iniciativas pede para escolher", async () => {
    const c = await classifyCard("PI-2", api);
    expect(c.kind).toBe("pick-initiative");
    expect(c.kind === "pick-initiative" && c.options.map((o) => o.key)).toEqual(["PI-3", "PI-4"]);
  });

  it("erro do ME.PRO vira card comum, sem lançar", async () => {
    const broken: MeproApi = { issue: () => Promise.reject("rede"), children: () => Promise.reject("rede") };
    expect(await classifyCard("PI-5877", broken)).toEqual({ kind: "plain", card: null });
    expect(await classifyCard("PI-404", api)).toEqual({ kind: "plain", card: null });
  });

  it("dev concluído", () => {
    expect(devDone({ status: "Waiting for Build", statusCategoria: "in_progress" })).toBe(true);
    expect(devDone({ status: "Concluído", statusCategoria: "done" })).toBe(true);
    expect(devDone({ status: "Revisão de Código", statusCategoria: "in_progress" })).toBe(false);
  });

  it("rótulo do diálogo", () => {
    expect(classifiedLabel({ kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card: c6034 })).toBe("Tarefa de PI-6023 · PDD PI-5877");
    expect(classifiedLabel({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: null, card: byKey["PI-5877"] })).toBe("PDD PI-5877 · título PI-5877");
    expect(classifiedLabel({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: "PI-6023", card: byKey["PI-6023"] })).toBe("História PI-6023 · PDD PI-5877");
    expect(classifiedLabel({ kind: "bug", work: { key: "PF-94400", kind: "bug" }, card: byKey["PF-94400"] })).toBe("Bug PF-94400 · título PF-94400");
    expect(classifiedLabel({ kind: "bug-task", work: { key: "PF-94400", kind: "bug" }, parent: "PF-94400", card: byKey["PF-94532"] })).toBe("Tarefa do Bug PF-94400");
    expect(classifiedLabel({ kind: "standalone", card: c6034 })).toBe("Tarefa avulsa");
    expect(classifiedLabel({ kind: "no-planning", card: c6034 })).toBe("Ideia sem Iniciativa: a planning ainda não criou o PDD");
    expect(classifiedLabel({ kind: "pick-initiative", options: [], card: c6034 })).toBe("Ideia com várias Iniciativas: escolha o PDD");
    expect(classifiedLabel({ kind: "plain", card: null })).toBe("");
  });

  it("ação do diálogo por tipo", () => {
    const card = c6034;
    expect(dialogAction(null)).toBe("task");
    expect(dialogAction({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: null, card })).toBe("maestro");
    expect(dialogAction({ kind: "pick-initiative", options: [card], card })).toBe("maestro");
    expect(dialogAction({ kind: "bug", work: { key: "PF-1", kind: "bug" }, card })).toBe("bug");
    expect(dialogAction({ kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card })).toBe("task");
    expect(dialogAction({ kind: "plain", card: null })).toBe("task");
  });

  it("acha a tarefa do projeto sob o Bug, sem ligar para caixa e acento", () => {
    const kids = [mc("PF-2", "Tarefa", null, "PF-1", { titulo: "[Méweb] Correção" }), mc("PF-3", "Tarefa", null, "PF-1", { titulo: "[flag] x" })];
    expect(findBugTask(kids, "meweb")?.key).toBe("PF-2");
    expect(findBugTask(kids, "prefs")).toBeNull();
  });

  it("work vindo da classificação", () => {
    const card = c6034;
    expect(workOf({ kind: "pdd", work: { key: "PI-5877", kind: "pdd" }, focus: "PI-6023", card })).toEqual({ key: "PI-5877", kind: "pdd" });
    expect(workOf({ kind: "repo-task", work: { key: "PI-5877", kind: "pdd" }, parent: "PI-6023", card })).toEqual({ key: "PI-5877", kind: "pdd" });
    expect(workOf({ kind: "bug-task", work: { key: "PF-1", kind: "bug" }, parent: "PF-1", card })).toEqual({ key: "PF-1", kind: "bug" });
    expect(workOf({ kind: "standalone", card })).toBeNull();
    expect(workOf({ kind: "pick-initiative", options: [], card })).toBeNull();
    expect(workOf({ kind: "plain", card: null })).toBeNull();
  });
});
