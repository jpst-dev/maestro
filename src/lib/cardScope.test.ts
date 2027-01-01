import { expect, it } from "vitest";
import { canWrite, forgetCards, scopeOf, trustCards } from "./cardScope";
import { historyOf, noteStatuses, readHistory } from "./cardHistory";
import { keptStore } from "./kept";
import type { Change, Part } from "./cardPage";

const list = (author: string): Part<Change> => ({ more: false, list: [{ field: "issue", action: "", from: "", to: "", author, at: "" }] });
/** Leituras que só respondem quando o teste manda. */
function reader() {
  const open: { ok: (got: Part<Change>) => void; fail: (why: unknown) => void }[] = [];
  return { open, read: () => new Promise<Part<Change>>((ok, fail) => open.push({ ok, fail })) };
}
const settle = () => new Promise((ok) => setTimeout(ok));
const nobody = () => { throw new Error("não era recusa"); };

it("a recusa leva junto o que foi lido, escrito e pedido, e exige confirmar o acesso", () => {
  const store = keptStore();
  for (const [name, value] of Object.entries({ read: { A: 1 }, drafts: { A: "texto" }, edits: { A: {} }, writes: { A: { failed: "Falha antiga" } }, history: { A: {} }, tab: "late", selected: "A" })) store.set(name, value);
  store.set("moves", new Map([["A", "old"], ["B", "keep"]]));
  const before = scopeOf(store);
  forgetCards(store, { key: "A" });
  const first = (name: string) => store.first<unknown>(name, () => null);
  expect([first("read"), first("drafts"), first("edits"), first("history"), first("writes")]).toEqual([{}, {}, {}, {}, {}]);
  expect(first("moves")).toEqual(new Map([["B", "keep"]]));
  // A seleção e o filtro não são dados da conta.
  expect([first("tab"), first("selected")]).toEqual(["late", "A"]);
  expect(before.refused).toEqual([]);
  expect(scopeOf(store)).toEqual({ epoch: before.epoch + 1, wary: true, lists: [], refused: ["A"], stories: [] });
});

it("cada lista e cada card precisam de confirmação própria e o gesto anterior não volta a valer", () => {
  const store = keptStore();
  const first = scopeOf(store).epoch;
  forgetCards(store, { key: "A" });
  expect(canWrite(store, "C")).toBe(false);
  trustCards(store, { key: "C" });
  expect(canWrite(store, "C")).toBe(true);
  expect(canWrite(store, "A")).toBe(false);
  forgetCards(store, { key: "B" });
  forgetCards(store, { list: "tasks" });
  forgetCards(store, { list: "mine" });
  trustCards(store, { list: "tasks" });
  expect(canWrite(store, "C")).toBe(false);
  trustCards(store, { list: "mine" });
  trustCards(store, { key: "B" });
  expect(canWrite(store, "B")).toBe(true);
  expect(canWrite(store, "A")).toBe(false);
  trustCards(store, { key: "A" });
  expect(canWrite(store, "A")).toBe(true);
  expect(canWrite(store, "A", first)).toBe(false);
});

it("o histórico é lido uma vez por status, mesmo pedido duas vezes antes da resposta", async () => {
  const store = keptStore(), { open, read } = reader();
  void readHistory(store, "A", "To Do", read, nobody);
  void readHistory(store, "A", "To Do", read, nobody);
  expect(open).toHaveLength(1);
  expect(historyOf(store, "A", "To Do")).toMatchObject({ reading: true, got: null });
  open[0].ok(list("um"));
  await settle();
  expect(historyOf(store, "A", "To Do")).toMatchObject({ reading: false, whole: true, got: list("um") });
  // Com outro status, o que foi lido não serve.
  expect(historyOf(store, "A", "Code Review")).toBeNull();
});

it("o status que vai e volta também deixa o histórico para trás", async () => {
  const store = keptStore(), { open, read } = reader();
  noteStatuses(store, [{ key: "A", status: "To Do" }]);
  void readHistory(store, "A", "To Do", read, nobody);
  open[0].ok(list("um"));
  await settle();
  noteStatuses(store, [{ key: "A", status: "To Do" }]);
  expect(historyOf(store, "A", "To Do")).not.toBeNull();
  noteStatuses(store, [{ key: "A", status: "Code Review" }]);
  noteStatuses(store, [{ key: "A", status: "To Do" }]);
  expect(historyOf(store, "A", "To Do")).toBeNull();
});

it("a resposta atrasada de outro status e a de antes da recusa são ignoradas", async () => {
  const store = keptStore(), { open, read } = reader();
  void readHistory(store, "A", "To Do", read, nobody);
  void readHistory(store, "A", "Code Review", read, nobody);
  open[1].ok(list("dois"));
  await settle();
  open[0].ok(list("um"));
  await settle();
  expect(historyOf(store, "A", "Code Review")?.got).toEqual(list("dois"));
  void readHistory(store, "A", "To Do", read, nobody);
  forgetCards(store);
  open[2].ok(list("três"));
  await settle();
  expect(store.first("history", () => null)).toEqual({});
});

it("a falha é dita e pode ser lida de novo; a recusa é avisada, e não vira texto do histórico", async () => {
  const store = keptStore(), { open, read } = reader();
  void readHistory(store, "A", "To Do", read, nobody);
  open[0].fail("O ME.PRO respondeu 503");
  await settle();
  expect(historyOf(store, "A", "To Do")).toMatchObject({ got: "O ME.PRO respondeu 503", whole: false });
  let refused = "";
  void readHistory(store, "A", "To Do", read, (text) => { refused = text; });
  open[1].fail("Sem acesso ao ME.PRO (403)");
  await settle();
  expect(refused).toBe("Sem acesso aos cards. Confira a conexão com o ME.PRO.");
});
