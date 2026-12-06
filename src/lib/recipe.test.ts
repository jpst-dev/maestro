import { describe, expect, it } from "vitest";
import { backendRecipe, EMPTY_RECIPE, hasPrepareSteps, MEWEB_DRAFT, recipeEnv, recipeFromRepo, recipeLines, recipeToRepo } from "./recipe";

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
    // Caminhos conferidos no checkout do meweb (2026-12-06).
    expect(r.copy).toContain("dotNET/Common/Flags");
    expect(r.copy).not.toContain("dotNET/Flags");
    expect(r.copy.some((c) => c.endsWith("/BrokerWebService/Model"))).toBe(false);
    expect(r.link).toEqual(["dotNET/packages", "dotNET/Web/packages"]);
    expect(r.setup).toEqual([]);
    expect(hasPrepareSteps(MEWEB_DRAFT)).toBe(true);
    expect(hasPrepareSteps({ ...EMPTY_RECIPE, env: "A=1" })).toBe(false);
  });
  it("comandos recebem os marcadores", () => {
    expect(backendRecipe({ ...EMPTY_RECIPE, setup: "echo {main}" }, vars).setup).toEqual(["echo C:/ME/Sandboxes/MEWeb"]);
  });
});

describe("arquivo .claude-workspace.json", () => {
  it("ida e volta sem os comentários", () => {
    const file = recipeToRepo(MEWEB_DRAFT);
    expect(file.worktree?.link).toEqual(["dotNET/packages", "dotNET/Web/packages"]);
    expect(file.worktree?.env).toEqual({ ME_HOME: "{raiz}", ME_MEWEB: "{worktree}" });
    const back = recipeFromRepo(JSON.parse(JSON.stringify(file)))!;
    expect(back.worktreePath).toBe("C:/wt/{tarefa}/s/meweb");
    expect(recipeEnv(back, vars)).toEqual(recipeEnv(MEWEB_DRAFT, vars));
    expect(backendRecipe(back, vars)).toEqual(backendRecipe(MEWEB_DRAFT, vars));
  });
  it("arquivo sem worktree ou com tipos errados", () => {
    expect(recipeFromRepo(null)).toBeNull();
    expect(recipeFromRepo({})).toBeNull();
    expect(recipeFromRepo({ worktree: { copy: ["a", 3 as unknown as string] } })).toMatchObject({ copy: "a", link: "" });
  });
});
