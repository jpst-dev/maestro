import { describe, expect, it } from "vitest";
import { backendRecipe, EMPTY_RECIPE, hasPrepareSteps, MEWEB_DRAFT, recipeEnv, recipeLines } from "./recipe";

const vars = { worktree: "C:/wt/PF-1/s/meweb", main: "C:/ME/Sandboxes/MEWeb", raiz: "C:/wt/PF-1", tarefa: "PF-1" };

describe("receita", () => {
  it("linhas ignoram vazias e comentários", () => {
    expect(recipeLines("a\n  # nota\n\r\n b ")).toEqual(["a", "b"]);
  });
  it("variáveis com marcadores", () => {
    expect(recipeEnv(MEWEB_DRAFT, vars)).toEqual({ ME_HOME: "C:/wt/PF-1", ME_MEWEB: "C:/wt/PF-1/s/meweb" });
    expect(recipeEnv({ ...EMPTY_RECIPE, env: "SEM_IGUAL\nA=1=2\nPORTA=5{tarefa}" }, vars)).toEqual({ A: "1=2", PORTA: "5PF-1" });
    expect(recipeEnv(undefined, vars)).toEqual({});
  });
  it("rascunho do meweb copia, liga e não roda nada por padrão", () => {
    const r = backendRecipe(MEWEB_DRAFT, vars);
    expect(r.copy).toContain("dotNET/Data");
    expect(r.link).toEqual(["dotNET/packages", "dotNET/Web/packages"]);
    expect(r.setup).toEqual([]);
    expect(hasPrepareSteps(MEWEB_DRAFT)).toBe(true);
    expect(hasPrepareSteps({ ...EMPTY_RECIPE, env: "A=1" })).toBe(false);
  });
  it("comandos recebem os marcadores", () => {
    expect(backendRecipe({ ...EMPTY_RECIPE, setup: "echo {main}" }, vars).setup).toEqual(["echo C:/ME/Sandboxes/MEWeb"]);
  });
});
