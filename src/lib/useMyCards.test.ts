import { expect, it } from "vitest";
import type { MeproCard } from "./mepro";
import { withMoves } from "./useMyCards";

const card = (key: string, status: string): MeproCard => ({ key, titulo: null, tipo: null, status, statusCategoria: "in_progress", responsavelNome: null, paiKey: null, macro: null, profundidade: null, raizKey: null });

it("a leitura que começou antes da mudança não devolve o card à coluna antiga", () => {
  const moves = new Map([["PF-1", { status: "Code Review", category: "in_progress", at: 100 }]]);
  expect(withMoves([card("PF-1", "In Development"), card("PF-2", "To Do")], moves, 90).map((c) => c.status)).toEqual(["Code Review", "To Do"]);
  // A que começou depois já traz o que o ME.PRO sabe.
  expect(withMoves([card("PF-1", "Return QA")], moves, 110)[0].status).toBe("Return QA");
});
