import { describe, expect, it } from "vitest";
import type { Project, Session } from "../types";
import { fold, matchesSearch } from "./search";

const project = { id: "p1", name: "meweb", path: "/r/meweb", mono: "ME", color: "#fff" } as Project;
const session = {
  id: "s1",
  projectId: "p1",
  title: "Ajustar pedidos",
  summary: "Corrigir desconto no total",
  branch: "PF-123-ajustar-pedidos",
  cwd: "/wt",
  status: "idle",
  card: { key: "PF-123", url: "", tracker: "mepro" },
} as unknown as Session;

describe("busca da barra lateral", () => {
  it("ignora acento e caixa", () => {
    expect(fold("Paginação")).toBe("paginacao");
    expect(matchesSearch({ ...session, title: "Paginação" }, project, "PAGINACAO")).toBe(true);
  });
  it("acha por título, resumo, branch, chave e projeto", () => {
    for (const q of ["ajustar", "desconto", "pf-123-ajustar", "pf-123", "meweb"]) expect(matchesSearch(session, project, q)).toBe(true);
  });
  it("exige todas as palavras", () => {
    expect(matchesSearch(session, project, "meweb desconto")).toBe(true);
    expect(matchesSearch(session, project, "meweb login")).toBe(false);
  });
  it("busca vazia mostra tudo", () => {
    expect(matchesSearch(session, project, "  ")).toBe(true);
  });
});
