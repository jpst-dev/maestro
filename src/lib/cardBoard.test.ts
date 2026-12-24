import { describe, expect, it } from "vitest";
import { cardLanes, cardOrigin, cardStages, categoryOf, currentSprint, dropStatus, inScope, plainStatus, stageOfGroup, startNext, unseen } from "./cardBoard";
import type { CardRow } from "./cardList";
import type { MeproCard } from "./mepro";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const card = (key: string, status = "In Development", over: Partial<MeproCard> = {}): MeproCard => ({
  key, titulo: `Título ${key}`, tipo: "Tarefa", status, statusCategoria: categoryOf(status), responsavelNome: "Ana", paiKey: null, macro: key.split("-")[0], profundidade: "tarefa", raizKey: null, ...over,
});
const row = (c: MeproCard, over: Partial<CardRow> = {}): CardRow => ({ key: c.key, card: c, session: null, group: "dev", back: null, late: null, movable: true, here: null, cr: null, ...over });
const known = (...list: MeproCard[]) => (key: string) => list.find((c) => c.key === key) ?? null;

describe("etapas", () => {
  it("o que voltou do QA fica em desenvolvimento e o aprovado, em prontos", () => {
    expect(["ready", "back", "dev", "review", "qa", "released", "done", "other"].map((g) => stageOfGroup(g as CardRow["group"]))).toEqual(["todo", "dev", "dev", "review", "qa", "done", "done", "other"]);
  });

  it("Outras etapas só aparece quando existe card nela", () => {
    expect(cardStages([row(card("PF-1"))])).toEqual(["todo", "dev", "review", "qa", "done"]);
    expect(cardStages([row(card("PF-1"), { group: "other" })])).toEqual(["todo", "dev", "review", "qa", "done", "other"]);
  });
});

describe("dropStatus", () => {
  it("escolhe o status que aquele card aceita na etapa", () => {
    expect(dropStatus(card("PD-1"), "review", ["In Development", "Code Review", "Return QA"])).toBe("Code Review");
    expect(dropStatus(card("TASK-1"), "review", ["Revisão de Código"])).toBe("Revisão de Código");
    expect(dropStatus(card("PF-1"), "todo", ["Tarefas pendentes", "In Development"])).toBe("Tarefas pendentes");
    expect(dropStatus(card("PF-1"), "qa", ["Waiting for Build", "Ready for Testing"])).toBe("Ready for Testing");
    expect(dropStatus(card("CP-1", "A Iniciar"), "dev", ["Em andamento", "Concluído"])).toBe("Em andamento");
    expect(dropStatus(card("PF-1"), "done", ["Concluído", "Cancelado"])).toBe("Concluído");
  });

  it("sem status da etapa na lista, não inventa", () => {
    expect(dropStatus(card("PF-1"), "qa", ["In Development"])).toBeNull();
    expect(dropStatus(card("PF-1"), "other", ["Devolvido N2"])).toBeNull();
  });
});

it("o cartão só diz o status quando ele conta algo além da coluna", () => {
  const plain = (status: string, group: CardRow["group"]) => plainStatus(row(card("PF-1", status), { group }));
  expect([plain("Tarefas pendentes", "ready"), plain("Code Review", "review"), plain("Ready for Testing", "qa"), plain("Return QA", "back"), plain("Concluído", "done")]).toEqual([true, true, true, true, true]);
  expect([plain("Waiting for Build", "qa"), plain("LIBERADO EM STG", "released"), plain("Devolvido N2", "other")]).toEqual([false, false, false]);
});

it("a categoria acompanha o status escolhido", () => {
  expect(["To Do", "Ready for Development", "Code Review", "LIBERADO EM STG", "Concluído", "Cancelado"].map(categoryOf)).toEqual(["todo", "todo", "in_progress", "in_progress", "done", "done"]);
});

describe("sprint atual", () => {
  const s1 = "[OM] Sprint 1 - Q4/2026", s2 = "[OM] Sprint 2 - Q4/2026", s3 = "[OM] Sprint 3 - Q4/2026";
  const of = (sprint: string | null, group: CardRow["group"] = "dev", over: Partial<MeproCard> = {}) => row(card("PF-" + Math.random(), "In Development", { sprint, ...over }), { group });

  it("é a dos cards em andamento, não a planejada nem a antiga", () => {
    expect(currentSprint([of(s2), of(s2, "review"), of(s1), of(s3, "ready"), of(s3, "ready"), of(s3, "ready")])).toBe(s2);
    // Empate: vale a mais nova.
    expect(currentSprint([of(s1), of(s2)])).toBe(s2);
    expect(currentSprint([of("Sprint 4 - Q4/2025"), of("Sprint 1 - Q1/2026")])).toBe("Sprint 1 - Q1/2026");
    expect(currentSprint([of(s3, "ready"), of(null)])).toBe(s3);
    expect(currentSprint([of(null), of(s1, "done")])).toBeNull();
  });

  it("o que voltou do QA aparece mesmo fora da sprint", () => {
    expect(inScope(of(s2), s2, NOW)).toBe(true);
    expect(inScope(of(s1), s2, NOW)).toBe(false);
    expect(inScope(of(null, "back"), s2, NOW)).toBe(true);
  });

  it("em todos, os concluídos são só os recentes", () => {
    expect(inScope(of(s1, "done", { updatedAt: "2026-12-15T12:00:00Z" }), null, NOW)).toBe(true);
    expect(inScope(of(s1, "done", { updatedAt: "2026-11-15T12:00:00Z" }), null, NOW)).toBe(false);
    expect(inScope(of(s1, "done"), null, NOW)).toBe(false);
    expect(inScope(of(s1, "released", { updatedAt: "2026-11-15T12:00:00Z" }), null, NOW)).toBe(true);
    // Issue com tarefa aqui não tem card nem data.
    expect(inScope({ ...of(null, "done"), card: null }, null, NOW)).toBe(true);
  });
});

describe("de onde o card vem", () => {
  const pdd = card("PI-1", "Em Andamento", { profundidade: "iniciativa", tipo: "Iniciativa", titulo: "Alçada", paiKey: "PI-0" });
  const story = card("PI-2", "In Development", { paiKey: "PI-1", titulo: "Replicar" });
  const bug = card("PF-7", "In Development", { tipo: "Bug", titulo: "Frete" });

  it("sobe até o PDD ou o Bug, com a história", () => {
    const at = known(pdd, story, bug, card("PI-0", "To Do", { tipo: "Ideia", profundidade: null }));
    expect(cardOrigin(card("PI-3", "To Do", { paiKey: "PI-2", profundidade: "subtarefa" }), at)).toEqual({ work: { key: "PI-1", kind: "pdd" }, title: "Alçada", story: { key: "PI-2", title: "Replicar" } });
    expect(cardOrigin(story, at)).toEqual({ work: { key: "PI-1", kind: "pdd" }, title: "Alçada", story: null });
    expect(cardOrigin(card("PF-8", "To Do", { paiKey: "PF-7" }), at)).toEqual({ work: { key: "PF-7", kind: "bug" }, title: "Frete", story: null });
    expect(cardOrigin(bug, at)).toEqual({ work: { key: "PF-7", kind: "bug" }, title: "Frete", story: null });
  });

  it("no PD, o primeiro subprojeto acima", () => {
    const at = known(card("PD-1", "To Do", { profundidade: "projeto" }), card("PD-2", "To Do", { profundidade: "subprojeto", paiKey: "PD-1", titulo: "Portal" }));
    expect(cardOrigin(card("PD-3", "To Do", { paiKey: "PD-2" }), at)?.work.key).toBe("PD-2");
  });

  it("avulso, pai não lido ou volta em círculo: nada", () => {
    expect(cardOrigin(card("TASK-1"), known())).toBeNull();
    expect(cardOrigin(card("PI-3", "To Do", { paiKey: "PI-2" }), known())).toBeNull();
    const a = card("PI-8", "To Do", { paiKey: "PI-9" }), b = card("PI-9", "To Do", { paiKey: "PI-8" });
    expect(cardOrigin(a, known(a, b))).toBeNull();
  });

  it("faixas: PDDs, Bugs e no fim os avulsos, com os prontos; Bug sem outra tarefa não vira faixa", () => {
    const at = known(pdd, story, bug);
    const rows = [row(card("PF-9", "To Do", { tipo: "Bug" })), row(card("TASK-1")), row(card("PF-8", "To Do", { paiKey: "PF-7" })), row(story), row(card("PI-3", "Concluído", { paiKey: "PI-2" }), { group: "done" })];
    expect(cardLanes(rows, (r) => cardOrigin(r.card!, at)).map((l) => [l.work?.key ?? null, l.title, l.done, l.rows.map((r) => r.key)])).toEqual([
      ["PI-1", "Alçada", 1, ["PI-2", "PI-3"]], ["PF-7", "Frete", 0, ["PF-8"]], [null, "Cards avulsos", 0, ["PF-9", "TASK-1"]],
    ]);
  });
});

it("novidade é comentário de outra pessoa depois da última vez que o card foi aberto", () => {
  const n = { key: "PF-1", author: "Paula", at: "2026-12-23T10:00:00Z", comments: { n: 1, more: false }, files: { n: 0, more: false } };
  expect(unseen(n, "Ana", { from: "2026-12-23T09:00:00Z", cards: {} }, NOW)).toBe(true);
  // Depois de uma semana deixa de ser novidade, mesmo sem abrir.
  expect(unseen(n, "Ana", { from: "2026-12-01T09:00:00Z", cards: {} }, NOW + 8 * 86_400_000)).toBe(false);
  expect(unseen(n, "Paula", { from: "2026-12-23T09:00:00Z", cards: {} }, NOW)).toBe(false);
  expect(unseen(n, "Ana", { from: "2026-12-23T11:00:00Z", cards: {} }, NOW)).toBe(false);
  expect(unseen(n, "Ana", { from: "2026-12-23T09:00:00Z", cards: { "PF-1": "2026-12-23T10:30:00Z" } }, NOW)).toBe(false);
  expect(unseen(undefined, "Ana", { from: "", cards: {} }, NOW)).toBe(false);
});

it("para começar: cards da sprint sem tarefa aqui, o que voltou do QA primeiro", () => {
  const S = "Sprint 2 - Q4/2026", in_ = (key: string, status: string, group: CardRow["group"], over: Partial<CardRow> = {}, sprint: string | null = S) => row(card(key, status, { sprint } as Partial<MeproCard>), { group, ...over });
  const rows = [
    in_("PF-1", "In Development", "dev", { session: { id: "a" } as never }), in_("PF-2", "In Development", "dev"), in_("PF-3", "To Do", "ready"),
    in_("PF-4", "To Do", "ready", {}, "Sprint 1 - Q4/2026"), in_("PF-5", "Return QA", "back", {}, null), in_("PF-6", "Ready for Testing", "qa"), in_("PF-7", "Concluído", "done"),
  ];
  expect(startNext(rows, 0).map((r) => r.key)).toEqual(["PF-5", "PF-3", "PF-2"]);
});
