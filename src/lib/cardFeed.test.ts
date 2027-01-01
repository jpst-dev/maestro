import { expect, it } from "vitest";
import { cardFeed, keptAnd, touchesMine, touchesTree, type Changes } from "./cardFeed";
import type { MeproCard } from "./mepro";

const MIN = 60_000;
const news = (items: Partial<Changes["items"][number]>[] = [], more: Partial<Changes> = {}): Changes =>
  ({ connection: 1, cursor: "9-9", done: true, items: items.map((i) => ({ key: "PF-1", fields: true, parent: null, owner: null, ...i })), ...more });

/** O feed com um relógio de mentira e as respostas na ordem. Um `Error` ou texto vira falha. */
function setup(...answers: (Changes | string)[]) {
  const calls: { cursor: string | null; skip: boolean }[] = [];
  const clock = { now: 1_000 * MIN };
  const feed = cardFeed((cursor, skip) => {
    calls.push({ cursor, skip });
    const next = answers.shift() ?? news();
    return typeof next === "string" ? Promise.reject(next) : Promise.resolve(next);
  }, () => clock.now);
  const cycle = async () => { await feed.check(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); clock.now += 2 * MIN; };
  return { feed, calls, clock, cycle };
}

it("avisa uma conexão nova mesmo sem terminar o cursor e não volta à antiga", async () => {
  const { feed, cycle } = setup(news([], { connection: 2, done: false }), news());
  const seen: number[] = [];
  const stop = feed.subscribe(() => seen.push(feed.connection()));
  await cycle();
  expect(seen).toEqual([2]);
  expect(feed.live()).toBe(false);
  await cycle();
  expect(feed.connection()).toBe(2);
  expect(feed.live()).toBe(false);
  stop();
});

it("primeiro acha o fim do feed, e só vale para o que foi lido depois disso", async () => {
  const { feed, calls, clock, cycle } = setup();
  const before = clock.now - 1;
  await cycle();
  expect(calls).toEqual([{ cursor: null, skip: true }]);
  await cycle();
  expect(calls[1]).toEqual({ cursor: "9-9", skip: false });
  expect(feed.live()).toBe(true);
  // Lido antes de haver cursor: uma mudança no meio não apareceria.
  expect(feed.fresh("PF-1", before)).toBe(false);
  expect(feed.fresh("PF-1", clock.now)).toBe(true);
});

it("um card só é relido quando aparece no feed, e continua pendente até ser lido", async () => {
  const { feed, clock, cycle } = setup(news(), news(), news([{ key: "PF-1" }, { key: "PF-2", fields: false }]), news());
  await cycle(); await cycle();
  const read = clock.now - 1;
  await cycle();
  expect([feed.fresh("PF-1", read), feed.fresh("PF-3", read)]).toEqual([false, true]);
  // Comentário não muda o card, só o que se conta dele.
  expect([feed.fresh("PF-2", read), feed.fresh("PF-2", read, true)]).toEqual([true, false]);
  // A releitura foi adiada: no ciclo seguinte, sem novidade, ainda falta ler.
  await cycle();
  expect(feed.fresh("PF-1", read)).toBe(false);
  expect(feed.fresh("PF-1", clock.now)).toBe(true);
});

it("diz se algo mudou em um conjunto de cards, com os filhos novos e os que passaram a ser meus", async () => {
  const { feed, clock, cycle } = setup(news(), news(), news([{ key: "PF-7", parent: "PI-1", owner: "Ana" }, { key: "PF-8", parent: "PI-2", fields: false }]));
  await cycle(); await cycle();
  const read = clock.now - 1;
  await cycle();
  expect(feed.settled(read, (c) => c.parent === "PI-1")).toBe(false);
  expect(feed.settled(read, (c) => c.owner === "Ana")).toBe(false);
  expect(feed.settled(read, (c) => c.parent === "PI-2")).toBe(true);
  expect(feed.settled(read, (c) => c.key === "PF-9")).toBe(true);
});

it("quando o feed falha, vale a leitura de sempre", async () => {
  const { feed, calls, clock, cycle } = setup(news(), news(), "MEPRO_READ_DEFERRED", news(), "ME.PRO: cursor inválido");
  await cycle(); await cycle();
  const read = clock.now - 1;
  await cycle();
  expect([feed.live(), feed.fresh("PF-1", read)]).toEqual([false, false]);
  // Adiada: continua do mesmo cursor, sem perder nada.
  await cycle();
  expect([feed.live(), feed.fresh("PF-1", read)]).toEqual([true, true]);
  // Recusada: larga o cursor e deixa de insistir por meia hora.
  await cycle(); await cycle();
  expect(feed.live()).toBe(false);
  expect(calls).toHaveLength(5);
  clock.now += 30 * MIN;
  await cycle();
  expect(calls[5]).toEqual({ cursor: null, skip: true });
});

it("a leitura interrompida anota o que veio e continua de onde parou", async () => {
  const { feed, calls, clock, cycle } = setup(news([], { cursor: "3-1", done: false }), news(), news([{ key: "PF-1" }], { cursor: "10-1", done: false }), news([], { cursor: "11-1" }));
  await cycle();
  expect(feed.live()).toBe(false);
  await cycle();
  expect(calls[1]).toEqual({ cursor: "3-1", skip: true });
  const read = clock.now - 1;
  await cycle();
  expect(feed.live()).toBe(false);
  await cycle();
  expect(calls[3]).toEqual({ cursor: "10-1", skip: false });
  expect([feed.live(), feed.fresh("PF-1", read), feed.fresh("PF-2", read)]).toEqual([true, false, true]);
});

it("depois de meia hora tudo é relido, e o computador que dormiu pula para o fim do feed", async () => {
  const { feed, calls, clock, cycle } = setup();
  await cycle(); await cycle();
  const read = clock.now - 1;
  for (let i = 0; i < 16; i++) await cycle();
  expect(feed.live()).toBe(true);
  expect(feed.fresh("PF-1", read)).toBe(false);
  clock.now += 10 * 60 * MIN;
  expect(feed.live()).toBe(false);
  await cycle();
  expect(calls[calls.length - 1]).toEqual({ cursor: "9-9", skip: true });
  expect(feed.fresh("PF-1", clock.now - 5 * MIN)).toBe(false);
});

it("telas que conferem juntas usam a mesma chamada", async () => {
  const { feed, calls, cycle } = setup();
  await cycle();
  await Promise.all([feed.check(), feed.check(), feed.check()]);
  await feed.check();
  expect(calls).toHaveLength(2);
});

it("outra conexão não aproveita nada da anterior", async () => {
  const { feed, clock, cycle } = setup(news(), news(), news([], { connection: 2 }));
  await cycle(); await cycle();
  const read = clock.now - 1;
  expect(feed.fresh("PF-1", read)).toBe(true);
  await cycle();
  expect(feed.fresh("PF-1", read)).toBe(false);
});

const card = (key: string, status = "To Do", responsavelNome: string | null = null) => ({ key, status, responsavelNome }) as MeproCard;
const change = (key: string, parent: string | null = null, owner: string | null = null) => ({ key, fields: true, parent, owner });

it("a leitura de alguns cards não mexe nos outros", () => {
  const prev = { "PF-1": card("PF-1"), "PF-2": card("PF-2"), "PF-3": card("PF-3"), "PF-4": card("PF-4") };
  const next = keptAnd(prev, ["PF-1", "PF-2", "PF-3"], ["PF-2", "PF-3"], { "PF-2": card("PF-2", "Return QA") });
  // O PF-3 não voltou do ME.PRO, e o PF-4 não tem mais tarefa aqui.
  expect(Object.keys(next)).toEqual(["PF-1", "PF-2"]);
  expect(next["PF-1"]).toBe(prev["PF-1"]);
  expect(next["PF-2"].status).toBe("Return QA");
  // Nada a mudar: a tela não é redesenhada.
  expect(keptAnd(prev, Object.keys(prev), [], {})).toBe(prev);
});

it("uma tarefa nova entra na árvore pelo pai, e um card novo entra na minha lista pelo responsável", () => {
  const tree = touchesTree("PI-1", [card("PI-2")]);
  expect([change("PI-1"), change("PI-2"), change("PI-9", "PI-2"), change("PI-9", "PI-5")].map(tree)).toEqual([true, true, true, false]);
  const mine = touchesMine([card("PF-1"), card("PF-2", "To Do", "Ana")])!;
  expect([change("PF-1", null, "Bia"), change("PF-7", null, "Ana"), change("PF-7", null, "Bia"), change("PF-7")].map(mine)).toEqual([true, true, false, false]);
  expect(touchesMine([card("PF-1")])).toBeNull();
  expect(touchesMine([])).toBeNull();
});
