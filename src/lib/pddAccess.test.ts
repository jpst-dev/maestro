import { expect, it } from "vitest";
import type { MeproCard } from "./mepro";
import { confirmsStory, pddReads, pddTreeReads, visiblePddCards } from "./pddAccess";

it("a recusa vale para a história até outra leitura boa daquela chave", async () => {
  const scope = pddReads();
  const fail = (reason: string) => scope.read("h", () => Promise.reject(reason)).catch(() => {});
  await fail("Sem acesso ao ME.PRO (403)");
  expect(scope.snapshot()?.has("h")).toBe(true);
  await fail("Sem resposta");
  await scope.read("outra", async () => "ok");
  expect(scope.snapshot()?.has("h")).toBe(true);
  await scope.read("h", async () => "nova");
  expect(scope.snapshot()?.size).toBe(0);
  await fail("Token do ME.PRO inválido ou vencido");
  expect(scope.snapshot()).toBeNull();
  await scope.read("h", async () => "ok");
  expect(scope.snapshot()).toBeNull();
});

it("a resposta da abertura anterior não revoga nem libera a nova", async () => {
  const scope = pddReads();
  let reject!: (error: string) => void;
  let resolve!: (text: string) => void;
  const pending = () => scope.read("h", () => new Promise<string>((ok, no) => { resolve = ok; reject = no; })).catch(() => {});
  const one = pending();
  await scope.read("h", async () => "atual");
  reject("Token do ME.PRO inválido ou vencido");
  await one;
  expect(scope.snapshot()?.size).toBe(0);
  const two = pending();
  await scope.read("h", async () => { throw "Sem acesso ao ME.PRO (403)"; }).catch(() => {});
  resolve("antiga");
  await two;
  expect(scope.snapshot()?.has("h")).toBe(true);
});

const card = (key: string, paiKey: string | null, titulo = key) => ({ key, paiKey, titulo, statusCategoria: "todo" } as MeproCard);

it("atualiza o status da história sem reutilizar a versão em A → B → A nem recuperar uma árvore recusada", () => {
  const reads = pddTreeReads();
  const a = { ...card("h", "p"), status: "To Do" };
  const b = { ...a, status: "Code Review", statusCategoria: "in_progress" };
  reads.begin("p", 1)([a]);
  reads.begin("q", 2)([card("i", "q")]);
  const first = reads.snapshot().trees;
  reads.observe(b, 3);
  const changed = reads.snapshot().trees;
  expect(changed.p[0].status).toBe(b.status);
  expect(changed.q).toBe(first.q);
  reads.observe(b, 4);
  expect(reads.snapshot().trees.p).toBe(changed.p);
  reads.observe(a, 5);
  expect(reads.snapshot().trees.p).toEqual(first.p);
  expect(reads.snapshot().trees.p).not.toBe(first.p);
  reads.begin("p", 7)([a]);
  expect(reads.newer("h", 6)).toBe(true);
  expect(reads.newer("i", 6)).toBe(false);
  expect(reads.confirmed("p", [b])).toBeNull();
  expect(reads.confirmed("p", [a])).toBe(reads.snapshot().trees.p);
  reads.observe(b, 6);
  expect(reads.snapshot().trees.p[0].status).toBe(a.status);
  const pending = reads.begin("p", 8);
  reads.observe(b, 9);
  pending(null);
  reads.observe(a, 10);
  expect(reads.snapshot().trees.p).toBeUndefined();
  expect(reads.snapshot().denied).toContain("p");
});

it("a resposta antiga não substitui a recusa ou a árvore mais nova e uma falha comum não as apaga", () => {
  const reads = pddTreeReads();
  const tree = [card("h", "p"), card("t", "h")];
  reads.begin("p")(tree);
  const first = reads.snapshot().trees.p;
  reads.begin("p")([...tree].reverse());
  expect(reads.snapshot().trees.p).toBe(first);
  const delayed = reads.begin("p");
  reads.begin("p")(null);
  reads.begin("p")(undefined);
  delayed(tree);
  expect(reads.snapshot().trees.p).toBeUndefined();
  expect(reads.snapshot().denied).toContain("p");
  const older = reads.begin("p");
  reads.begin("p")([card("h", "p", "Atual")]);
  older(null);
  expect(reads.snapshot().trees.p[0].titulo).toBe("Atual");
  expect(reads.snapshot().denied).not.toContain("p");
  reads.begin("p")(tree);
  expect(reads.snapshot().trees.p).not.toBe(first);
});

it("mantém recusas por PDD e recupera só a chave lida", async () => {
  const reads = pddReads();
  for (const [key, parent] of [["h", "p"], ["x", "p"], ["p", "p"], ["h2", "q"]]) {
    await reads.read(key, async () => { throw "Sem acesso ao ME.PRO (403)"; }, parent).catch(() => {});
  }
  expect(reads.refusedStories("p")).toEqual(["h", "x"]);
  await reads.read("p", async () => "raiz", "p");
  expect(reads.refusedStories("p")).toEqual(["h", "x"]);
  await reads.read("h", async () => "ok", "p");
  expect(reads.refusedStories("p")).toEqual(["x"]);
  expect(reads.refusedStories("q")).toEqual(["h2"]);
});

it("retira a história e todos os níveis abaixo dela em qualquer ordem", () => {
  const cards = [card("neto", "t"), card("t", "h"), card("outra", "p"), card("h", "p")];
  expect(visiblePddCards(cards, new Set(["h"]))).toEqual([cards[2]]);
  expect(visiblePddCards(cards, new Set(["p"]))).toEqual([]);
});

it("só a história compatível com a árvore atual sai da recusa", () => {
  const story = { ...card("h", "p"), raizKey: "iniciativa", status: "To Do" };
  expect(confirmsStory("p", story, { key: "h" } as MeproCard)).toBe(true);
  expect(confirmsStory("p", undefined, story)).toBe(false);
  for (const other of [{ key: "outro" }, { paiKey: "q" }, { raizKey: "outra" }, { status: "Fazendo" }, { titulo: "Movida" }, { statusCategoria: "done" }]) {
    expect(confirmsStory("p", story, { ...story, ...other })).toBe(false);
  }
});
