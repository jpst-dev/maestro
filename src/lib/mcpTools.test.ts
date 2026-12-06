import { describe, expect, it, vi } from "vitest";
import type { Project, Session } from "../types";
import { findProject, runTool, type McpContext } from "./mcpTools";
import { MEWEB_DRAFT, type RepoConfig } from "./recipe";

const projects: Project[] = [
  { id: "p1", name: "meweb", path: "C:\\ME\\Sandboxes\\MEWeb", color: "#fff", mono: "ME" },
  { id: "p2", name: "service-sheet-api", path: "C:/dev/service-sheet-api", color: "#000", mono: "SS" },
];
const sessions: Session[] = [{ id: "s1", projectId: "p2", title: "API", status: "working", branch: "develop", cwd: "C:/dev/service-sheet-api" }];

function ctx(over: Partial<McpContext> = {}): McpContext & { files: Record<string, RepoConfig> } {
  const files: Record<string, RepoConfig> = {};
  return {
    files,
    sessionId: "s1",
    projects,
    sessions,
    meproUrl: "https://me.pro.mercadoe.rocks",
    worktreeTemplate: "C:/wt/{tarefa}/{repo}",
    readRepoConfig: async (repo) => files[repo] ?? null,
    writeRepoConfig: async (repo, cfg) => {
      files[repo] = cfg;
    },
    branches: async () => ["develop", "origin/feature/PI-9"],
    createTask: vi.fn(async (projectId, plan) => ({
      id: "n",
      projectId,
      title: plan.title,
      status: "idle" as const,
      branch: plan.branch,
      cwd: `C:/wt/${plan.card?.key ?? plan.dirName}/x`,
    })),
    saveProjectRecipe: vi.fn(),
    renameSession: vi.fn(),
    ...over,
  };
}

describe("findProject", () => {
  it("sem nome usa o projeto da sessão; aceita nome, caminho e parte do nome", () => {
    const c = ctx();
    expect(findProject(undefined, c)?.id).toBe("p2");
    expect(findProject("MEWEB", c)?.id).toBe("p1");
    expect(findProject("C:/ME/Sandboxes/MEWeb/", c)?.id).toBe("p1");
    expect(findProject("sheet", c)?.id).toBe("p2");
    expect(findProject("nada", c)).toBeNull();
  });
});

describe("ferramentas", () => {
  it("create_task a partir de card abre worktree com a branch da empresa", async () => {
    const c = ctx();
    const r = await runTool("create_task", { project: "meweb", from: "PF-123", name: "Login" }, c);
    expect(r.ok).toBe(true);
    const [projectId, plan, target] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(projectId).toBe("p1");
    expect(plan.card.key).toBe("PF-123");
    expect(target).toEqual({ kind: "new-worktree", dirName: "PF-123-login", branch: "feature/PF-123-login", existing: false });
    expect(r.text).toContain("PF-123 · Login");
  });

  it("create_task na pasta principal e erro do git vira erro da ferramenta", async () => {
    const c = ctx({ createTask: async () => Promise.reject("fatal: não é um repositório") });
    const r = await runTool("create_task", { where: "main" }, c);
    expect(r).toEqual({ ok: false, text: "Não foi possível abrir a tarefa: fatal: não é um repositório" });
  });

  it("projeto inexistente lista os disponíveis", async () => {
    const r = await runTool("get_recipe", { project: "xyz" }, ctx());
    expect(r.ok).toBe(false);
    expect(r.text).toContain("meweb, service-sheet-api");
  });

  it("save_recipe junta com a receita atual e grava no repositório", async () => {
    const c = ctx({ projects: [{ ...projects[0], recipe: MEWEB_DRAFT }, projects[1]] });
    const r = await runTool("save_recipe", { project: "meweb", setup: ["msbuild schema.MEProd.proj"] }, c);
    expect(r.ok).toBe(true);
    const saved = c.files["C:\\ME\\Sandboxes\\MEWeb"].worktree!;
    expect(saved.setup).toEqual(["msbuild schema.MEProd.proj"]);
    expect(saved.link).toEqual(["dotNET/packages", "dotNET/Web/packages"]);
    expect(saved.path).toBe("C:/wt/{tarefa}/s/meweb");
    expect(c.saveProjectRecipe).toHaveBeenCalled();

    const got = await runTool("get_recipe", { project: "meweb" }, c);
    expect(JSON.parse(got.text).source).toBe(".claude-workspace.json do repositório");
  });

  it("save_recipe só no app quando in_repo é false", async () => {
    const c = ctx();
    await runTool("save_recipe", { link: ["node_modules"], in_repo: false }, c);
    expect(c.files).toEqual({});
    expect(c.saveProjectRecipe).toHaveBeenCalledWith("p2", expect.objectContaining({ link: "node_modules" }));
  });

  it("list_sessions marca a sessão que chamou e rename_session renomeia", async () => {
    const c = ctx();
    const list = JSON.parse((await runTool("list_sessions", {}, c)).text);
    expect(list[0]).toMatchObject({ project: "service-sheet-api", title: "API", status: "Trabalhando", thisSession: true });
    expect((await runTool("rename_session", { title: " Nova " }, c)).ok).toBe(true);
    expect(c.renameSession).toHaveBeenCalledWith("s1", "Nova");
    expect((await runTool("outra", {}, c)).ok).toBe(false);
  });
});
