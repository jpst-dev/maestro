import { expect, it } from "vitest";
import type { MeproCard } from "./mepro";
import { EMPTY, latestStatuses, seenStatus, withMoves, withNews, withSaved } from "./useMyCards";

const card = (key: string, status: string): MeproCard => ({ key, titulo: null, tipo: null, status, statusCategoria: "in_progress", responsavelNome: null, paiKey: null, macro: null, profundidade: null, raizKey: null });

it("a leitura que começou antes da mudança não devolve o card à coluna antiga", () => {
  const moves = new Map([["PF-1", { status: "Code Review", category: "in_progress", at: 100 }]]);
  expect(withMoves([card("PF-1", "In Development"), card("PF-2", "To Do")], moves, 90).map((c) => c.status)).toEqual(["Code Review", "To Do"]);
  // A que começou depois já traz o que o ME.PRO sabe.
  expect(withMoves([card("PF-1", "Return QA")], moves, 110)[0].status).toBe("Return QA");
});

it("shares only status for existing keys, including a newer confirmation of the same value", () => {
  const cards = { A: card("A", "To Do"), B: card("B", "Code Review") };
  const moves = new Map([["A", { status: "Done", category: "done", at: 42 }], ["C", { status: "To Do", category: "todo", at: 47 }]]);
  const shown = latestStatuses(cards, moves);
  expect(shown).toEqual({ A: { ...cards.A, status: "Done", statusCategoria: "done" }, B: cards.B });
  expect(latestStatuses(shown, moves)).toBe(shown);
  expect(withMoves([shown.A], moves, 1)[0]).toBe(shown.A);
  expect(seenStatus(moves, shown.A, 43, 0)?.at).toBe(43);
});

it("o que veio do disco aparece até a primeira leitura, e nunca por cima dela", () => {
  const saved = { at: 50, cards: [{ key: "PF-1", titulo: "Frete", status: "Code Review", sprint: "Sprint 2", paiKey: "PF-9" }, { key: "PF-2", titulo: null, status: "To Do", sprint: null, paiKey: null }] };
  const shown = withSaved(EMPTY, saved);
  // Sem conexão confirmada e sem hora de leitura: a tela lê assim que puder.
  expect([shown.at, shown.connection, shown.savedAt]).toEqual([0, 0, 50]);
  expect(shown.cards[0]).toMatchObject({ key: "PF-1", titulo: "Frete", status: "Code Review", statusCategoria: "in_progress", sprint: "Sprint 2", paiKey: "PF-9", responsavelNome: null, tipo: null });
  expect(shown.cards[1].statusCategoria).toBe("todo");
  const read = { ...EMPTY, at: 90, cards: [card("PF-3", "To Do")] };
  expect(withSaved(read, saved)).toBe(read);
  expect(withSaved(EMPTY, null)).toBe(EMPTY);
});

it("só os comentários relidos mudam; o card que fechou ou ficou sem nada sai", () => {
  const news = (key: string, body: string) => ({ key, author: "Ana", at: "2026-12-24T10:00:00Z", body, comments: { n: 1, more: false }, files: { n: 0, more: false } });
  const was = { "PF-1": news("PF-1", "antes"), "PF-2": news("PF-2", "igual"), "PF-3": news("PF-3", "fechou"), "PF-4": news("PF-4", "sumiu") };
  const next = withNews(was, ["PF-1", "PF-2", "PF-4"], ["PF-1", "PF-4"], [news("PF-1", "depois")]);
  expect(Object.values(next).map((n) => [n.key, n.body])).toEqual([["PF-1", "depois"], ["PF-2", "igual"]]);
});

it("a leitura do card aberto vale se for mais nova que a da lista e que a última mudança", () => {
  const moves = new Map([["PF-1", { status: "Code Review", category: "in_progress", at: 100 }]]);
  expect(seenStatus(moves, card("PF-1", "Return QA"), 110, 90)).toEqual({ status: "Return QA", category: "in_progress", at: 110 });
  expect(seenStatus(moves, card("PF-1", "In Development"), 95, 90)).toBeNull();
  expect(seenStatus(moves, card("PF-1", "Return QA"), 110, 120)).toBeNull();
  expect(seenStatus(new Map(), card("PF-2", "To Do"), 10, 10)).toMatchObject({ status: "To Do" });
});
