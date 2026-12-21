import { describe, expect, it, vi } from "vitest";
import * as diagnostics from "./diagnostics";
import type { MeproCard } from "./mepro";
import type { Session } from "../types";
import { firstMessage, planTask } from "./source";
import { readTaskCard, restoreWork, backgroundMeproApi, classifiedLabel, classifyCard, devDone, storyState, dialogAction, findBugTask, BUG_TASK_TOKEN, bugPlan, bugTaskPlan, findCardTab, findInvestigation, investigationPlan, investigationPrompt, groupByWork, looseByProject, taskLines, whereOf, mergeTrees, workChips, workOf, type MeproApi } from "./work";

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
    expect(await classifyCard("PI-5877", broken)).toEqual({ kind: "plain", card: null, error: "rede" });
    expect(await classifyCard("PI-404", api)).toMatchObject({ kind: "plain", card: null });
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
    // A pessoa fica sabendo por que o card não foi reconhecido.
    expect(classifiedLabel({ kind: "plain", card: null, error: "ME.PRO sem token" })).toBe("Não consegui ler o card no ME.PRO (ME.PRO sem token): abre como card comum");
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

describe("groupByWork", () => {
  const pdd = { key: "PI-5877", kind: "pdd" as const };
  const ses = (id: string, more: Partial<Session>): Session => ({ id, projectId: "p1", title: id, status: "idle", branch: null, cwd: "c", ...more });
  const maestro5877 = ses("m", { projectId: "maestro", kind: "maestro", work: pdd, card: { key: "PI-5877", url: "" } });
  const aba6034 = ses("a6034", { card: { key: "PI-6034", url: "" }, parent: "PI-6023", work: pdd });
  const aba6037 = ses("a6037", { card: { key: "PI-6037", url: "" }, parent: "PI-6023", work: pdd });
  const abaMae5877 = ses("mae", { card: { key: "PI-5877", url: "" }, work: pdd });
  const abaBug = ses("bug", { card: { key: "PF-94532", url: "" }, parent: "PF-94400", work: { key: "PF-94400", kind: "bug" } });
  const abaSolta = ses("solta", {});
  const h6023 = mc("PI-6023", "Tarefa", "tarefa", "PI-5877");
  const h6024 = mc("PI-6024", "Tarefa", "tarefa", "PI-5877");
  const t6034 = mc("PI-6034", "Tarefa", "subtarefa", "PI-6023", { status: "Waiting for Build", statusCategoria: "in_progress" });
  const t6037 = mc("PI-6037", "Tarefa", "subtarefa", "PI-6023", { status: "In Development", statusCategoria: "in_progress" });
  const cards = { "PI-5877": mc("PI-5877", "Iniciativa", "iniciativa", "PI-5302", { titulo: "Obrigatoriedade FRS" }) };

  it("PDD com duas histórias num grupo só, com maestro e progresso", () => {
    const g = groupByWork([maestro5877, aba6034, aba6037, abaMae5877, abaBug, abaSolta], cards, { "PI-5877": [h6023, t6034, t6037, h6024] }, false);
    expect(g.pdds).toHaveLength(1);
    const p = g.pdds[0];
    expect(p.title).toBe("Obrigatoriedade FRS");
    expect(p.maestro?.id).toBe(maestro5877.id);
    expect(p.direct.map((s) => s.id)).toEqual([abaMae5877.id]); // aba mãe antiga
    expect(p.stories.map((s) => [s.key, s.title, s.sessions.length])).toEqual([["PI-6023", "título PI-6023", 2], ["PI-6024", "título PI-6024", 0]]); // 6024 "a abrir"
    expect([p.done, p.total]).toEqual([1, 2]); // t6034 Waiting for Build
    expect(g.bugs.map((b) => [b.work.key, b.direct.length])).toEqual([["PF-94400", 1]]);
    expect(g.loose.map((s) => s.id)).toEqual([abaSolta.id]);
  });

  it("progresso por história: concluída, em andamento ou a abrir", () => {
    const t6040 = mc("PI-6040", "Tarefa", "subtarefa", "PI-6024", { status: "Waiting for Build", statusCategoria: "in_progress" });
    const h6025 = mc("PI-6025", "Tarefa", "tarefa", "PI-5877");
    const g = groupByWork([aba6034, aba6037], cards, { "PI-5877": [h6023, t6034, t6037, h6024, t6040, h6025] }, false);
    const [s23, s24, s25] = g.pdds[0].stories;
    expect([s23.done, s23.total, storyState(s23)]).toEqual([1, 2, "active"]);
    expect([s24.done, s24.total, storyState(s24)]).toEqual([1, 1, "done"]); // sem aba, mas com o dev concluído
    expect([s25.done, s25.total, storyState(s25)]).toEqual([0, 0, "open"]);
  });

  it("história de sessão que ainda não está na árvore também aparece", () => {
    const g = groupByWork([ses("x", { parent: "PI-7000", work: pdd })], {}, {}, false);
    expect(g.pdds[0].stories.map((s) => [s.key, s.title, s.sessions.length])).toEqual([["PI-7000", null, 1]]);
    expect(g.pdds[0].title).toBeNull();
  });

  it("com filtro ou busca, some o que não tem sessão visível", () => {
    const g = groupByWork([aba6037], cards, { "PI-5877": [h6023, t6037, h6024] }, true);
    expect(g.pdds[0].stories.map((s) => s.key)).toEqual(["PI-6023"]);
    expect(g.bugs).toEqual([]);
    expect(g.loose).toEqual([]);
  });

  it("sem work, a sessão fica em Avulsas", () => {
    expect(groupByWork([{ ...aba6034, work: undefined }], {}, {}, false).loose).toHaveLength(1);
  });

  it("grupos e histórias em ordem de chave", () => {
    const g = groupByWork([ses("b", { work: { key: "PI-900", kind: "pdd" } }), ses("a", { work: { key: "PI-10000", kind: "pdd" } })], {}, {}, false);
    expect(g.pdds.map((x) => x.work.key)).toEqual(["PI-900", "PI-10000"]);
  });

  it("aba antiga com a mãe no próprio PDD vai para a história pela árvore do ME.PRO", () => {
    const pelaBranch = ses("b6034", { branch: "feature/PI-6034", parent: "PI-5877", work: pdd });
    const peloCard = ses("c6037", { card: { key: "PI-6037", url: "" }, parent: "PI-5877", work: pdd });
    const g = groupByWork([pelaBranch, peloCard, abaMae5877], {}, { "PI-5877": [h6023, h6024, t6034, t6037] }, false).pdds[0];
    expect(g.direct.map((s) => s.id)).toEqual(["mae"]);
    expect(g.stories.find((h) => h.key === "PI-6023")?.sessions.map((s) => s.id)).toEqual(["b6034", "c6037"]);
  });

  it("aba da própria história fica dentro do grupo da história, não ao lado", () => {
    const abaHistoria = ses("h", { card: { key: "PI-6024", url: "" }, work: pdd });
    const filha = ses("f", { parent: "PI-6024", work: pdd });
    const g = groupByWork([filha, abaHistoria], {}, { "PI-5877": [h6023, h6024] }, false).pdds[0];
    expect(g.direct).toEqual([]);
    // A aba da história vem primeiro, como a mãe do grupo.
    expect(g.stories.find((h) => h.key === "PI-6024")?.sessions.map((s) => s.id)).toEqual(["h", "f"]);
  });

  it("abas soltas ficam no projeto delas, com as subtarefas embaixo da mãe, mesmo de outro projeto", () => {
    const pi = ses("pi", { card: { key: "PI-1", url: "" } });
    const sub = ses("sub", { projectId: "api", parent: "PI-1" });
    const orfa = ses("orfa", { projectId: "api", parent: "PI-9" });
    const solta = ses("solta", { projectId: "api" });
    const g = looseByProject([sub, pi, orfa, solta]);
    expect(g.get("p1")?.map((r) => [r.session.id, r.depth])).toEqual([["pi", 0], ["sub", 1]]);
    expect(g.get("api")?.map((r) => [r.session.id, r.depth])).toEqual([["orfa", 0], ["solta", 0]]);
  });

  it("árvore que falhou agora fica com a anterior; PDD sem aba sai", () => {
    const antes = { "PI-5877": [h6023], "PI-1": [h6024] };
    expect(mergeTrees(antes, {}, ["PI-5877"])).toEqual({ "PI-5877": [h6023] });
    expect(mergeTrees(antes, { "PI-5877": [h6024] }, ["PI-5877", "PI-2"])).toEqual({ "PI-5877": [h6024] });
  });

  it("acha a aba aberta do card, sem contar o maestro", () => {
    expect(findCardTab([maestro5877, aba6034], "PI-6034")).toBe(aba6034);
    expect(findCardTab([maestro5877, aba6034], "PI-5877")).toBeNull();
  });

  it("a tarefa do Bug abre sob o Bug e com o Bug no primeiro pedido", () => {
    const plan = bugPlan(mc("PF-94999", "Tarefa", "tarefa", "PF-94400", { titulo: "[meweb] Flag" }), { key: "PF-94400", title: "Flag Emissor" }, "https://me");
    expect(plan.card?.key).toBe("PF-94999");
    expect(plan.branch).toBe("feature/PF-94999");
    expect(plan.parent).toBe("PF-94400");
    expect(plan.work).toEqual({ key: "PF-94400", kind: "bug" });
    expect(plan.prompt).toContain("getIssue PF-94400");
  });

  it("abertura de Bug: sugestão intocada ganha os dados da tarefa filha; texto editado fica como está", () => {
    const task = mc("PF-94999", "Tarefa", "tarefa", "PF-94400", { titulo: "[meweb] Flag" });
    const bug = { key: "PF-94400", title: "Flag Emissor" };
    const asked = { ...planTask("", { kind: "card", key: "PF-94400" }, "https://me"), bug, launch: { model: "opus" }, request: "foque no emissor", profileInstructions: "Investigue." };
    // Intocada: o plano da filha entra, com o perfil e o pedido da pessoa.
    const untouched = bugTaskPlan(task, asked, "https://me");
    expect(untouched.card?.key).toBe("PF-94999");
    expect(untouched.firstPrompt).toBeUndefined();
    expect(firstMessage(untouched).prompt).toBe(`${bugPlan(task, bug, "https://me").prompt}\n\nInvestigue.\n\nO que eu quero nesta tarefa: foque no emissor`);
    expect(untouched.launch).toEqual({ model: "opus" });
    // Editada: o texto final não é trocado pelo plano da filha.
    const edited = bugTaskPlan(task, { ...asked, firstPrompt: "Olhe só o log do Bug PF-94400." }, "https://me");
    expect(edited.card?.key).toBe("PF-94999");
    expect(edited.branch).toBe("feature/PF-94999");
    expect(firstMessage(edited).prompt).toBe("Olhe só o log do Bug PF-94400.");
    // Tarefa ainda não criada: o editor mostra o pedido da filha com {tarefa}, que vira a chave na abertura,
    // inclusive no texto editado (a chave dos commits é a da filha, não a do Bug).
    const shown = bugPlan({ key: BUG_TASK_TOKEN, titulo: "[meweb] Flag" }, bug, "https://me").prompt!;
    expect(shown).toContain("Vamos trabalhar no card {tarefa} do ME.PRO");
    expect(shown).toContain("ME.PRO {tarefa} - Tempo");
    const opened = firstMessage(bugTaskPlan(task, { ...asked, firstPrompt: `${shown}\n\nFoque no emissor.` }, "https://me")).prompt!;
    expect(opened).toBe(`${bugPlan(task, bug, "https://me").prompt}\n\nFoque no emissor.`);
    expect(opened).not.toContain(BUG_TASK_TOKEN);
    expect(opened).toContain("ME.PRO PF-94999 - Tempo");
    // Instruções de quem pediu a tarefa (a aba de investigação, pela ferramenta do Maestro) seguem no arquivo de contexto.
    const briefed = bugTaskPlan(task, { ...asked, context: "# Instruções\n\nCausa provável: a flag não chega ao emissor." }, "https://me");
    expect(firstMessage(briefed).context).toContain("Causa provável");
    expect(firstMessage(briefed).prompt).toContain("getIssue PF-94400");
    // Apagada: abre sem mensagem; nova tentativa após erro repete a mesma escolha.
    const cleared = bugTaskPlan(task, { ...asked, firstPrompt: null }, "https://me");
    expect(firstMessage(cleared)).toEqual({ prompt: null, context: null });
    expect(firstMessage(bugTaskPlan(task, { ...asked, firstPrompt: null }, "https://me"))).toEqual({ prompt: null, context: null });
  });

  it("filtros do quadro por trabalho, com progresso", () => {
    expect(workChips([aba6034, aba6037, abaBug], { "PI-5877": [h6023, t6034, t6037] })).toEqual([
      { key: "PF-94400", kind: "bug", title: null, label: "PF-94400", count: 1, tip: "Bug PF-94400 · 1 aba", segs: [] },
      { key: "PI-5877", kind: "pdd", title: null, label: "PI-5877 · 1/2", count: 2, tip: "PDD PI-5877 · 1 de 2 tarefas com o dev concluído · 2 abas", segs: ["active"] },
    ]);
  });
});

describe("whereOf", () => {
  const pdd = { key: "PI-5877", kind: "pdd" as const };
  const ses = (id: string, more: Partial<Session>): Session => ({ id, projectId: "p1", title: id, status: "idle", branch: null, cwd: "c", ...more });
  const trees = { "PI-5877": [mc("PI-6030", "Tarefa", "tarefa", "PI-5877", { titulo: "Configurar por nível" }), mc("PI-6034", "Tarefa", "subtarefa", "PI-6030")] };
  const cards = { "PI-5877": mc("PI-5877", "Iniciativa", "iniciativa", null, { titulo: "Obrigatoriedade FRS" }) };

  it("tarefa: história pela árvore e o PDD", () => {
    expect(whereOf(ses("a", { card: { key: "PI-6034", url: "" }, work: pdd }), cards, trees)).toEqual({
      work: pdd,
      workTitle: "Obrigatoriedade FRS",
      story: { key: "PI-6030", title: "Configurar por nível" },
    });
  });

  it("a aba da própria história aponta para ela mesma", () => {
    expect(whereOf(ses("h", { card: { key: "PI-6030", url: "" }, work: pdd }), cards, trees)?.story?.key).toBe("PI-6030");
  });

  it("sem work ou maestro: nada", () => {
    expect(whereOf(ses("s", {}), cards, trees)).toBeNull();
    expect(whereOf(ses("m", { kind: "maestro", work: pdd }), cards, trees)).toBeNull();
  });

  it("árvore ainda vazia: usa a mãe da sessão", () => {
    expect(whereOf(ses("x", { parent: "PI-6030", work: pdd }), {}, {})).toEqual({ work: pdd, workTitle: null, story: { key: "PI-6030", title: null } });
  });

  it("Bug sem história", () => {
    const bug = { key: "PF-94400", kind: "bug" as const };
    expect(whereOf(ses("b", { card: { key: "PF-94532", url: "" }, parent: "PF-94400", work: bug }), {}, {})).toEqual({ work: bug, workTitle: null, story: null });
  });
});

describe("taskLines", () => {
  const pdd = { key: "PI-5877", kind: "pdd" as const };
  const bug = { key: "PF-94400", kind: "bug" as const };
  const ses = (more: Partial<Session>): Session => ({ id: "s", projectId: "p1", title: "t", status: "idle", branch: null, cwd: "c", ...more });
  const card = (key: string, status: string) => mc(key, "Tarefa", "tarefa", null, { status });

  it("tarefa: título limpo, status do card e a história", () => {
    const s = ses({ title: "PI-6034 · [meweb] [Backend] FRS", card: { key: "PI-6034", url: "" }, work: pdd });
    expect(taskLines(s, "meweb", card("PI-6034", "To Do"), { work: pdd, workTitle: "Obrigatoriedade FRS", story: { key: "PI-6030", title: "[meweb] Configurar por nível" } })).toEqual({
      title: "[Backend] FRS",
      status: "To Do",
      place: "História: Configurar por nível · PDD PI-5877",
    });
  });

  it("aba da própria história mostra o PDD, não a história de novo", () => {
    const s = ses({ title: "PI-6030 · Configurar por nível", card: { key: "PI-6030", url: "" }, work: pdd });
    expect(taskLines(s, "meweb", undefined, { work: pdd, workTitle: "Obrigatoriedade FRS", story: { key: "PI-6030", title: "Configurar por nível" } }).place).toBe("PDD PI-5877 · Obrigatoriedade FRS");
  });

  it("aba do próprio Bug não repete o Bug", () => {
    const s = ses({ title: "PF-94400 · Flag Emissor", card: { key: "PF-94400", url: "" }, work: bug });
    expect(taskLines(s, "meweb", undefined, { work: bug, workTitle: "Flag Emissor", story: null }).place).toBeNull();
  });

  it("maestro: sem a chave repetida, status do PDD e a pasta", () => {
    const s = ses({ title: "PI-5877 · Maestro", kind: "maestro", card: { key: "PI-5877", url: "" }, work: pdd });
    expect(taskLines(s, "Maestro", card("PI-5877", "Em andamento"), null)).toEqual({ title: "Maestro", status: "Em andamento", place: "Pasta do PDD (PDD.md e contrato.md)" });
  });

  it("aba solta: sem linha de lugar", () => {
    expect(taskLines(ses({ title: "Retomar conversas" }), "claude-workspace", undefined, null)).toEqual({ title: "Retomar conversas", status: null, place: null });
  });
});

describe("investigar o Bug antes de escolher o projeto", () => {
  const bug = { key: "PF-95129", title: "Usuário substituto não vê as faturas" };

  it("o pedido manda ler o Bug, procurar nos projetos e só abrir a tarefa depois do ok", () => {
    const p = investigationPrompt(bug, "meweb");
    for (const s of ["PF-95129", "Usuário substituto não vê as faturas", "getIssue PF-95129", "list_projects", "meweb", "Não altere código", "create_task", "bug = PF-95129"]) expect(p).toContain(s);
    // Nada é criado nem movido antes da confirmação.
    expect(p).toMatch(/não crie branch nem card/i);
    expect(p).toMatch(/Quando eu confirmar/);
  });

  it("o plano abre agrupado no Bug, sem card, sem tarefa filha e sem arquivo de contexto", () => {
    const plan = investigationPlan(bug, "meweb");
    expect(plan).toMatchObject({ title: "Investigar PF-95129", card: null, parent: "PF-95129", work: { key: "PF-95129", kind: "bug" }, context: null, investigation: true });
    expect(plan.bug).toBeUndefined();
    expect(plan.prompt).toBe(investigationPrompt(bug, "meweb"));
    // Sem passar pelo editor, o pedido é o da investigação; com ele, o texto da pessoa.
    expect(firstMessage(plan).prompt).toBe(plan.prompt);
    expect(firstMessage({ ...plan, firstPrompt: "Só olhe o meweb." }).prompt).toBe("Só olhe o meweb.");
  });

  it("acha a aba de investigação do Bug, sem confundir com a tarefa filha, outro Bug ou aba sem card", () => {
    const base = { projectId: "p1", status: "idle" as const, branch: "develop", cwd: "C:/repos/meweb" };
    const inv: Session = { ...base, id: "i1", title: "Investigar PF-95129", kind: "investigation", work: { key: "PF-95129", kind: "bug" }, parent: "PF-95129" };
    const child: Session = { ...base, id: "c1", title: "[meweb] Faturas", card: { key: "PF-95200", url: "u" }, work: { key: "PF-95129", kind: "bug" }, parent: "PF-95129" };
    const loose: Session = { ...base, id: "l1", title: "feature/x", work: { key: "PF-95129", kind: "bug" } };
    const other: Session = { ...inv, id: "i2", work: { key: "PF-1", kind: "bug" } };
    expect(findInvestigation([child, loose, other, inv], "PF-95129")).toBe(inv);
    expect(findInvestigation([child, loose, other], "PF-95129")).toBeNull();
  });
});

it("uses the polling budget for old sessions and cancels child reads after an account switch", async () => {
  let active = true;
  const transport = vi.spyOn(diagnostics, "invoke").mockResolvedValue({});
  try {
    const api = backgroundMeproApi(() => active);
    await api.issue("PI-1");
    expect(transport).toHaveBeenCalledWith("mepro_issue", { key: "PI-1", polling: true });
    active = false;
    await expect(api.children("PI-1")).rejects.toThrow();
    expect(transport).toHaveBeenCalledOnce();
  } finally { transport.mockRestore(); }
});

it("restores work on the next poll after a deferred read", async () => {
  const issue = vi.fn(async () => mc("PI-1", "Tarefa", "tarefa", "PI-10")).mockRejectedValueOnce("MEPRO_READ_DEFERRED");
  const api = { issue, children: async () => [] };
  const tried = new Map<string, number>();
  expect(await restoreWork("PI-1", api, tried, 0)).toBeNull();
  expect(await restoreWork("PI-1", api, tried, 0)).toBeNull();
  expect(issue).toHaveBeenCalledTimes(1);
  expect(await restoreWork("PI-1", api, tried, 1)).toEqual({ kind: "pdd", key: "PI-10" });
  expect(await restoreWork("PI-1", api, tried, 2)).toBeNull();
  expect(issue).toHaveBeenCalledTimes(2);
});

it("does not keep retrying an ordinary card or a denied lookup", async () => {
  const tried = new Map<string, number>();
  const issue = vi.fn(async () => mc("CP-1", "Card", null, null)).mockRejectedValueOnce("Sem acesso");
  for (const key of ["PI-1", "CP-1"]) {
    for (const cycle of [0, 1]) expect(await restoreWork(key, { issue, children: async () => [] }, tried, cycle)).toBeNull();
  }
  expect(issue).toHaveBeenCalledTimes(2);
});

it("a failed lookup cannot suggest creating a duplicate bug task", async () => {
  const broken = { ...api, children: async () => { throw "page 2"; } };
  await expect(readTaskCard("PF-94400", broken)).rejects.toBe("page 2");
  await expect(readTaskCard("PF-94400", api)).resolves.toMatchObject({ c: { kind: "bug" }, bugChildren: [{ key: "PF-94532" }] });
});
