import { expect, it } from "vitest";
import type { MeproCard } from "./mepro";
import { EMPTY, withMoves, withSaved } from "./useMyCards";

const card = (key: string, status: string): MeproCard => ({ key, titulo: null, tipo: null, status, statusCategoria: "in_progress", responsavelNome: null, paiKey: null, macro: null, profundidade: null, raizKey: null });

it("a leitura que começou antes da mudança não devolve o card à coluna antiga", () => {
  const moves = new Map([["PF-1", { status: "Code Review", category: "in_progress", at: 100 }]]);
  expect(withMoves([card("PF-1", "In Development"), card("PF-2", "To Do")], moves, 90).map((c) => c.status)).toEqual(["Code Review", "To Do"]);
  // A que começou depois já traz o que o ME.PRO sabe.
  expect(withMoves([card("PF-1", "Return QA")], moves, 110)[0].status).toBe("Return QA");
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
