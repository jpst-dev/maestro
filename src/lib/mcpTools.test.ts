import { EDITION } from "./edition";
import { describe, expect, it, vi } from "vitest";
import type { Project, Session } from "../types";
import { findProject, handleThreadReplyError, runTool, type McpContext } from "./mcpTools";
import { grantFor, grantStamp } from "./grant";
import { MEWEB_DRAFT, type RepoConfig } from "./recipe";
import { MAESTRO_PROJECT, MAESTRO_PROJECT_ID } from "./maestro";
import type { MeproCard } from "./mepro";
import type { Classified } from "./work";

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
    addProject: vi.fn((path: string) => ({ id: "p3", name: path.split(/[\\/]/).pop()!, path, color: "#123", mono: "XX" })),
    cloneRepo: vi.fn(async (_url: string, dest: string) => dest),
    gitBranch: async () => "develop",
    worktrees: async () => [
      { path: "C:\\ME\\Sandboxes\\MEWeb", branch: "develop", main: true },
      { path: "C:\\orca\\meweb\\PI-9", branch: "feature/PI-9", main: false },
    ],
    ...over,
  };
}

describe("MCP request ownership", () => {
  it("warns once about the bug task returned before the request expired", async () => {
    const { handleCall } = await import("./mcpCalls");
    const request = { sessionId: "s1", requestId: 8, instance: "a", launch: "one",
      tool: "create_task", args: { project: "meweb", bug: "PF-123" } };
    let valid = true;
    const warn = vi.fn();
    const open = vi.fn();
    await handleCall(request, (check) => ctx({
      classify: async (key) => ({ kind: "bug", work: { key, kind: "bug" }, card: { key, titulo: "sample" } as MeproCard }),
      createTask: async () => {
        valid = false;
        await check({ kind: "card", key: "PF-456" });
        return open();
      },
    }), () => "one", async () => valid, vi.fn(), warn);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("PF-456"));
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps a completed clone visible to the user when the origin closes", async () => {
    const { handleCall } = await import("./mcpCalls");
    let launch = "one";
    const request = { sessionId: "s1", requestId: 9, instance: "a", launch, tool: "add_project",
      args: { clone_url: "https://example.invalid/demo.git", folder: "C:/work" } };
    const c = ctx({ cloneRepo: vi.fn(async (_url, path) => { launch = "new"; return path; }) });
    const warn = vi.fn();
    const respond = vi.fn();
    await handleCall(request, () => c, () => launch, async () => true, respond, warn);
    expect(c.cloneRepo).toHaveBeenCalledTimes(1);
    expect(c.addProject).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("C:/work/demo"));
  });

  it("drops an event delivered after the tab reopened", async () => {
    const { handleCall } = await import("./mcpCalls");
    const request = { sessionId: "s1", requestId: 9, instance: "a", launch: "old", tool: "rename_session", args: { title: "x" } };
    const c = ctx();
    const respond = vi.fn();
    await handleCall(request, () => c, () => "new", async () => true, respond);
    expect(c.renameSession).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
  });

  it("only the window that claims the call can perform the effect and respond", async () => {
    const { handleCall } = await import("./mcpCalls");
    const request = { sessionId: "s1", requestId: 9, instance: "a", launch: "one", tool: "rename_session", args: { title: "x" } };
    const c = ctx();
    const respond = vi.fn();
    await handleCall(request, () => c, () => "one", async () => false, respond);
    expect(c.renameSession).not.toHaveBeenCalled();
    await handleCall(request, () => c, () => "one", async () => true, respond);
    expect(c.renameSession).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledTimes(1);
  });
});

describe("session boundaries", () => {
  const target = { ...sessions[0], id: "target", title: "Review API", status: "idle" as const };
  const secret = { ...target, id: "secret", projectId: "p1", title: "Private", summary: "hidden" };
  it("lists minimal local identities and does not enumerate inaccessible tabs", async () => {
    const c = ctx({ sessions: [...sessions, secret] });
    expect(JSON.parse((await runTool("list_sessions", {}, c)).text)).toEqual([
      { id: "s1", title: "API", agent: "Claude", status: "Trabalhando", thisSession: true },
    ]);
    expect((await runTool("read_session", { session: "absent" }, c)).text).not.toContain("Private");
  });

  it("does not read before approval or across projects", async () => {
    const transcript = vi.fn(() => []);
    const c = ctx({ sessions: [...sessions, target, secret], transcript });
    for (const session of ["Review API", "Private"]) expect((await runTool("read_session", { session }, c)).ok).toBe(false);
    expect(transcript).not.toHaveBeenCalled();
  });

  it("reads the current tool in the same turn after confirmation", async () => {
    const working: Session = { ...target, status: "working", tool: "Read", claudeSession: "c1" };
    const c = ctx({ sessions: [...sessions, working] });
    c.confirmRead = async () => {
      c.sessions = [...sessions, { ...working, tool: "Grep" }];
      return true;
    };
    const result = await runTool("read_session", { session_id: target.id }, c);
    expect(result.ok).toBe(true);
    expect(result.text).toContain("Grep");
  });

  it.each([{turnId:"b"}, {claudeSession:"other"}, {restarts:1}, {projectId:"hidden"}])("blocks changed read scope %o", async change => {
    const working = { ...target, status: "working" as const, summary: "same", claudeSession: "c1", turnId: "a" };
    const c = ctx({ sessions: [...sessions, working], transcript: vi.fn(() => []) });
    c.confirmRead = async () => {
      c.sessions = [...sessions, { ...working, ...change }];
      return true;
    };
    expect((await runTool("read_session", {session_id: target.id}, c)).ok).toBe(false);
    expect(c.transcript).not.toHaveBeenCalled();
  });

  it("does not mix an approved snapshot with the next turn", async () => {
    const transcript = vi.fn(() => []);
    const c = ctx({ sessions: [...sessions, target], transcript });
    c.confirmRead = async () => {
      c.sessions = [...sessions, { ...target, summary: "new", status: "working" }];
      return true;
    };
    expect((await runTool("read_session", { session_id: target.id }, c)).ok).toBe(false);
    expect(transcript).not.toHaveBeenCalled();
  });

  it.each(["close_task", "read_session", "send_to_session"])("%s rejects ambiguous and expired targets", async (tool) => {
    const expired = "61111111-1111-4111-8111-111111111111";
    const c = ctx({ sessions: [...sessions, target, { ...target, id: "b", title: "Review UI" }, { ...target, id: "c", title: expired }],
      requestClose: vi.fn(), transcript: vi.fn(), sendText: vi.fn() });
    for (const args of [{ session: "Review" }, { session: expired }, { session_id: "gone", session: "Review API" }])
      expect((await runTool(tool, { ...args, message: "test" }, c)).ok).toBe(false);
    expect(c.requestClose).not.toHaveBeenCalled();
    expect(c.transcript).not.toHaveBeenCalled();
    expect(c.sendText).not.toHaveBeenCalled();
  });

  it("accepts an exact explicit ID for close", async () => {
    const c = ctx({ sessions: [...sessions, target], requestClose: async () => "done" });
    expect((await runTool("close_task", { session_id: "target" }, c)).ok).toBe(true);
  });
});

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
  it("a revoked tab cannot register a project after an asynchronous read", async () => {
    let active = true;
    const c = ctx({
      check: async () => { if (!active) throw new Error("revoked"); },
      gitBranch: async () => { active = false; return "develop"; },
    });
    await expect(runTool("add_project", { path: "C:/sample" }, c)).rejects.toThrow("revoked");
    expect(c.addProject).not.toHaveBeenCalled();
  });

  it("a revoked caller cannot open a task after branch lookup", async () => {
    let active = true;
    const c = ctx({
      check: async () => { if (!active) throw new Error("revoked"); },
      branches: async () => { active = false; return []; },
    });
    const result = await runTool("create_task", { project: "meweb", name: "Demo" }, c);
    expect(c.createTask).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
  });

  it("create_task a partir de card abre worktree com a branch da empresa", async () => {
    const c = ctx();
    const r = await runTool("create_task", { project: "meweb", from: "PF-123", name: "Login", profileInstructions: "Editar", launch: { mode: "auto" } }, c);
    expect(r.ok).toBe(true);
    const [projectId, plan, target] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(projectId).toBe("p1");
    expect(plan.card.key).toBe("PF-123");
    expect(plan.profileInstructions).toBeUndefined();
    expect(plan.launch).toBeUndefined();
    expect(target).toEqual({ kind: "new-worktree", dirName: "PF-123", branch: "feature/PF-123", existing: false });
    expect(r.text).toContain("PF-123 · Login");
  });

  it("create_task na pasta principal e erro do git vira erro da ferramenta", async () => {
    const c = ctx({ createTask: async () => Promise.reject("fatal: não é um repositório") });
    const r = await runTool("create_task", { project: "meweb", where: "main" }, c);
    expect(r).toEqual({ ok: false, text: "Não foi possível abrir a tarefa: fatal: não é um repositório" });
  });

  it("create_task com bug: abre a tarefa do projeto sob o Bug (criada na abertura), com as instruções da investigação", async () => {
    const card = (key: string, titulo: string) => ({ key, titulo }) as MeproCard;
    const classify = vi.fn(async (key: string): Promise<Classified> => ({ kind: "bug", work: { key, kind: "bug" }, card: card(key, "Faturas do substituto") }));
    const c = ctx({ classify });
    const r = await runTool("create_task", { project: "meweb", bug: " pf-95129 ", instructions: "Causa provável: filtro por usuário." }, c);
    expect(r.ok).toBe(true);
    expect(classify).toHaveBeenCalledWith("PF-95129");
    const [projectId, plan, target] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(projectId).toBe("p1");
    // O app cria (ou reusa) a tarefa do projeto e abre nela: o plano leva o Bug, não o card dele como tarefa.
    expect(plan.bug).toEqual({ key: "PF-95129", title: "Faturas do substituto" });
    expect(plan.work).toEqual({ key: "PF-95129", kind: "bug" });
    expect(plan.parent).toBe("PF-95129");
    expect(plan.context).toContain("Causa provável: filtro por usuário.");
    expect(plan.firstPrompt).toBeUndefined();
    expect(target.kind).toBe("new-worktree");
    // Card que não é Bug, ME.PRO fora do ar ou sem ME.PRO: erro claro, nada é aberto.
    const notBug = ctx({ classify: vi.fn(async (key: string): Promise<Classified> => ({ kind: "plain", card: card(key, "Preferências") })) });
    const bad = await runTool("create_task", { project: "meweb", bug: "PI-6024" }, notBug);
    expect(bad).toMatchObject({ ok: false });
    expect(bad.text).toContain("não é um Bug");
    expect(notBug.createTask).not.toHaveBeenCalled();
    expect((await runTool("create_task", { project: "meweb", bug: "PF-95129" }, ctx())).text).toContain("ME.PRO");
    expect((await runTool("create_task", { project: "meweb", bug: "isto não é chave" }, c)).ok).toBe(false);
    const down = ctx({ classify: vi.fn(async (): Promise<Classified> => ({ kind: "plain", card: null, error: "ME.PRO: sem resposta" })) });
    expect((await runTool("create_task", { project: "meweb", bug: "PF-95129" }, down)).text).toContain("sem resposta");
  });

  it("create_task de subtarefa: mãe, instruções e worktree existente", async () => {
    // A sessão que chama é a da PI: as tarefas que ela abre ficam como filhas.
    const pi: Session = { id: "pi", projectId: "p1", title: "PI", status: "idle", branch: "develop", cwd: "C:\\ME\\Sandboxes\\MEWeb", card: { key: "PI-6024", url: "u" } };
    const c = ctx({ sessionId: "pi", sessions: [...sessions, pi] });
    const r = await runTool("create_task", { project: "meweb", from: "PF-1", instructions: "Só o endpoint." }, c);
    expect(r.text).toContain("subtarefa de PI-6024");
    const [, plan] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(plan.parent).toBe("PI-6024");
    expect(plan.context).toContain("# Instruções da tarefa mãe PI-6024\n\nSó o endpoint.");
    expect(plan.prompt).toContain("PF-1");

    // Worktree que já existe (ex.: do Orca), pela branch; mãe explícita.
    await runTool("create_task", { project: "meweb", where: "feature/PI-9", parent: "pi-77" }, c);
    const [, plan2, target2] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[1];
    expect(target2).toEqual({ kind: "existing", path: "C:\\orca\\meweb\\PI-9", branch: "feature/PI-9" });
    expect(plan2.parent).toBe("PI-77");

    expect((await runTool("create_task", { project: "meweb", where: "C:/nada" }, c)).text).toContain("feature/PI-9 em C:\\orca");
    expect((await runTool("create_task", { project: "meweb", parent: "não é chave" }, c)).ok).toBe(false);
    // Abrir a própria PI (de dentro de uma subtarefa dela) não a faz mãe de si mesma.
    const sub: Session = { id: "sub", projectId: "p1", title: "PF-1", status: "idle", branch: "feature/PF-1", cwd: "c", card: { key: "PF-1", url: "u" }, parent: "PI-6024" };
    const c3 = ctx({ sessionId: "sub", sessions: [...sessions, sub] });
    await runTool("create_task", { project: "meweb", from: "PI-6024" }, c3);
    expect((c3.createTask as ReturnType<typeof vi.fn>).mock.calls[0][1].parent).toBeNull();
  });

  it("create_task herda o work de quem chama e repassa a base", async () => {
    const maestro: Session = { id: "m", projectId: "maestro", title: "PI-5877 · Maestro", status: "idle", branch: null, cwd: "C:/pdd/PI-5877", card: { key: "PI-5877", url: "u" }, kind: "maestro", work: { key: "PI-5877", kind: "pdd" } };
    const c = ctx({ sessionId: "m", sessions: [...sessions, maestro] });
    const r = await runTool("create_task", { project: "meweb", from: "PI-6034", parent: "PI-6023", base: "feature/PI-6038" }, c);
    expect(r.ok).toBe(true);
    const [, plan, target] = (c.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(plan.work).toEqual({ key: "PI-5877", kind: "pdd" });
    expect(plan.parent).toBe("PI-6023");
    expect(target).toEqual({ kind: "new-worktree", dirName: "PI-6034", branch: "feature/PI-6034", existing: false, base: "feature/PI-6038" });

    // Quem chama sem work: a aba nova também fica sem.
    const c2 = ctx();
    await runTool("create_task", { project: "meweb", from: "PI-6035" }, c2);
    const [, plan2, target2] = (c2.createTask as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(plan2.work).toBeNull();
    expect(target2.base).toBeUndefined();
  });

  it("create_task recusa um card que já tem aba", async () => {
    const aba: Session = { id: "s9", projectId: "p1", title: "PI-6034 · backend", status: "idle", branch: "feature/PI-6034", cwd: "c", worktreePath: "c", card: { key: "PI-6034", url: "u" } };
    const c = ctx({ sessions: [...sessions, aba] });
    const r = await runTool("create_task", { project: "meweb", from: "pi-6034" }, c);
    expect(r.ok).toBe(false);
    expect(r.text).not.toContain("s9");
    expect(r.text).not.toContain("PI-6034 · backend");
    expect(c.createTask).not.toHaveBeenCalled();
  });

  it("create_task recusa a pasta principal ocupada", async () => {
    const local: Session = { id: "l", projectId: "p1", title: "ajuste local", status: "idle", branch: "develop", cwd: "C:\\ME\\Sandboxes\\MEWeb" };
    const wt: Session = { id: "w", projectId: "p1", title: "numa worktree", status: "idle", branch: "x", cwd: "c", worktreePath: "c" };
    const c = ctx({ sessions: [...sessions, local, wt] });
    const r = await runTool("create_task", { project: "meweb", where: "main" }, c);
    expect(r.ok).toBe(false);
    expect(r.text).not.toContain("ajuste local");
    expect(c.createTask).not.toHaveBeenCalled();
    // Aba em worktree não ocupa a pasta principal.
    const c2 = ctx({ sessions: [...sessions, wt] });
    expect((await runTool("create_task", { project: "meweb", where: "main" }, c2)).ok).toBe(true);
  });

  it("only an approved read includes task details", async () => {
    const m: Session = { id: "m", projectId: "p2", title: "PI-5877 · Maestro", status: "idle", branch: null, cwd: "c", kind: "maestro", work: { key: "PI-5877", kind: "pdd" } };
    const c = ctx({ sessions: [...sessions, m], confirmRead: async () => true });
    const list = JSON.parse((await runTool("list_sessions", {}, c)).text);
    expect(list[1]).not.toHaveProperty("work");
    expect(list[0]).not.toHaveProperty("kind");
    expect((await runTool("read_session", { session: "m" }, c)).text).toContain('"kind": "maestro"');
  });

  it("projeto interno do maestro fica fora do list_projects e do findProject", async () => {
    const m: Session = { id: "m", projectId: MAESTRO_PROJECT_ID, title: "PI-5877 · Maestro", status: "idle", branch: null, cwd: "d", kind: "maestro", work: { key: "PI-5877", kind: "pdd" } };
    const c = ctx({ sessionId: "m", projects: [...projects, MAESTRO_PROJECT], sessions: [...sessions, m] });
    expect(JSON.parse((await runTool("list_projects", {}, c)).text).map((p: { name: string }) => p.name)).toEqual(["meweb", "service-sheet-api"]);
    expect(findProject(undefined, c)).toBeNull();
    expect(findProject("maestro", c)).toBeNull();
    // Do maestro, create_task precisa dizer o projeto.
    const r = await runTool("create_task", { from: "PI-6034" }, c);
    expect(r).toEqual({ ok: false, text: 'Projeto "(desta sessão)" não encontrado. Projetos: meweb, service-sheet-api.' });
    expect(JSON.parse((await runTool("list_sessions", {}, c)).text).map((x: Session) => x.id)).toEqual(["m"]);
  });

  it.each([90, 360])("add_project termina uma vez se o cliente desistir durante um clone de %i s", async (seconds) => {
    vi.useFakeTimers();
    try {
      const c = ctx({
        cloneRepo: vi.fn((_url: string, dest: string) => new Promise<string>((resolve) => {
          setTimeout(() => resolve(dest), seconds * 1000);
        })),
      });
      const call = runTool("add_project", { clone_url: "https://example.invalid/demo.git", folder: "C:/work" }, c);
      const client = Promise.race([call, new Promise((resolve) => setTimeout(() => resolve("timeout"), 60_000))]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(await client).toBe("timeout");
      expect(c.addProject).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync((seconds - 60) * 1000);
      expect(await call).toMatchObject({ ok: true });
      expect(c.cloneRepo).toHaveBeenCalledTimes(1);
      expect(c.addProject).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("add_project por pasta ou clonando na pasta dos projetos", async () => {
    const same = [
      { id: "a", name: "meweb", path: "C:\\Projetos\\meweb", color: "", mono: "" },
      { id: "b", name: "flag", path: "C:\\Projetos\\flag", color: "", mono: "" },
    ];
    const c = ctx({ projects: same });
    const r = await runTool("add_project", { clone_url: "https://gitlab.miisy.me/meweb/meweb-preferences-api.git" }, c);
    expect(c.cloneRepo).toHaveBeenCalledWith("https://gitlab.miisy.me/meweb/meweb-preferences-api.git", "C:\\Projetos\\meweb-preferences-api");
    expect(r).toMatchObject({ ok: true });
    expect(r.text).toContain("meweb-preferences-api adicionado");

    expect((await runTool("add_project", { path: "C:/projetos/MEWEB" }, c)).text).toContain("já está no Maestro");
    // Projetos espalhados: precisa dizer onde clonar.
    expect((await runTool("add_project", { clone_url: "git@x:y/z.git" }, ctx())).text).toContain("folder");
    expect((await runTool("add_project", { path: "C:/x" }, ctx({ gitBranch: async () => null }))).ok).toBe(false);
  });

  it("read_session traz estado, PR e as últimas mensagens; list_sessions omite o PR", async () => {
    const sub: Session = { id: "sub", projectId: "p2", title: "PF-1 · Endpoint", status: "finished", branch: "feature/PF-1", cwd: "c", card: { key: "PF-1", url: "u" }, parent: "PI-6024" };
    const cr = { provider: "gitlab" as const, gitlab: { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null }, number: 7, title: "PF-1", state: "open" as const, draft: false, webUrl: "https://gl/mr/7", targetBranch: "develop", headSha: "a", conflict: false, blocker: null, review: "pending" as const, approvedBy: [], comments: 2, ci: "failed" as const };
    const c = ctx({
      sessions: [...sessions, sub],
      changes: { sub: { cr } }, confirmRead: async () => true,
      transcript: () => [
        { kind: "user", key: "1", text: "faz o endpoint", images: 0 },
        { kind: "tools", key: "2", tools: [{ id: "t", name: "Edit", input: {} }] },
        { kind: "assistant", key: "3", text: "Pronto, MR aberto." },
      ],
    });
    const r = await runTool("read_session", { session: "pf-1" }, c);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('"ci": "failed"');
    expect(r.text).toContain("Usuário: faz o endpoint\n\n(ferramentas: Edit)\n\nClaude: Pronto, MR aberto.");
    const list = JSON.parse((await runTool("list_sessions", {}, c)).text);
    expect(list[1]).not.toHaveProperty("pr");
    expect((await runTool("read_session", { session: "nada" }, c)).text).not.toContain("PF-1 (PF-1 · Endpoint)");
  });

  it("aba do Codex: read_session traz o último pedido e a última resposta; send_to_session fala com o Codex", async () => {
    const codex: Session = { id: "cx", projectId: "p2", title: "Plano no Codex", status: "finished", branch: "feature/x", cwd: "c", agent: "codex", summary: "Escreva o plano", lastMessage: "Plano em docs/plano.md" };
    const sendText = vi.fn(async () => {});
    const c = ctx({ sessions: [...sessions, codex], sendText, confirmRead: async () => true, transcript: () => [] });
    const r = await runTool("read_session", { session: "codex" }, c);
    if (!EDITION.codex) {
      expect(r.ok).toBe(false);
      expect((await runTool("send_to_session", { session_id: "cx", message: "test" }, c)).ok).toBe(false);
      expect(sendText).not.toHaveBeenCalled();
      return;
    }
    expect(r.text).toContain('"agent": "Codex"');
    expect(r.text).toContain("Último pedido: Escreva o plano\n\nÚltima resposta do Codex:\nPlano em docs/plano.md");
    const list = JSON.parse((await runTool("list_sessions", {}, c)).text);
    expect(list.map((x: { agent: string }) => x.agent)).toEqual(["Claude", "Codex"]);
    const sent = await runTool("send_to_session", { session: "codex", message: "revisei: 2 ajustes" }, c);
    expect(sent.text).toBe('Mensagem enviada ao Codex da sessão "Plano no Codex". Acompanhe com read_session.');
    expect(sendText).toHaveBeenCalledWith("cx", expect.stringContaining("revisei: 2 ajustes"), "s1");
  });

  it("send_to_session só com a sessão parada, marcando a origem", async () => {
    const sendText = vi.fn(async () => {});
    const mk = (status: Session["status"]): Session => ({ id: "alvo", projectId: "p2", title: "Alvo", status, branch: null, cwd: "c" });
    const c = (status: Session["status"]) => ctx({ sessions: [...sessions, mk(status)], sendText });
    expect((await runTool("send_to_session", { session: "Alvo", message: "contrato mudou" }, c("finished"))).ok).toBe(true);
    expect(sendText).toHaveBeenCalledWith("alvo", "[Mensagem da aba API, pelo Maestro]\ncontrato mudou", "s1");
    for (const st of ["working", "input", "paused", "exited"] as const) {
      expect((await runTool("send_to_session", { session: "Alvo", message: "x" }, c(st))).ok).toBe(false);
    }
    expect((await runTool("send_to_session", { session: "API", message: "x" }, c("idle"))).text).toContain("própria sessão");
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("send_to_session recusa aba que ainda segue uma concessão revogada", async () => {
    const sendText = vi.fn(async () => {});
    const work = { key: "PI-5877", kind: "pdd" as const };
    const coord: Session = { id: "co", projectId: "p1", title: "Coordena", status: "idle", branch: null, cwd: "c", work };
    const grant = { coordinator: "co", items: ["code" as const], at: 0 };
    const maestro: Session = { id: "m", projectId: "p1", title: "Maestro", kind: "maestro", status: "idle", branch: null, cwd: "c", work, grant };
    const tab: Session = { id: "t", projectId: "p1", title: "Aba", status: "finished", branch: null, cwd: "c", work };
    const applied = grantStamp(grantFor(tab, [coord, maestro, tab]));
    const old = { ...tab, grantApplied: applied };
    const revoked = { ...maestro, grant: null };
    const r = await runTool("send_to_session", { session: "Aba", message: "x" }, ctx({ sessionId: "co", sessions: [coord, revoked, old], sendText }));
    expect(r.ok).toBe(false);
    expect(r.text).toContain("concessão do PDD que não vale mais");
    expect(sendText).not.toHaveBeenCalled();
    // Reaberta sem concessão: volta a aceitar mensagem comum.
    const fresh = { ...tab, grantApplied: "" };
    const staleSource = { ...coord, grantApplied: grantStamp(grantFor(coord, [coord, maestro, tab])) };
    for (const pair of [[staleSource, fresh], [coord, { ...fresh, grantOpening: applied }]]) {
      const result = await runTool("send_to_session", { session: "Aba", message: "x" }, ctx({ sessionId: "co", sessions: [revoked, ...pair], sendText }));
      expect(result.ok).toBe(false);
    }
    expect(sendText).not.toHaveBeenCalled();
    expect((await runTool("send_to_session", { session: "Aba", message: "x" }, ctx({ sessionId: "co", sessions: [coord, revoked, fresh], sendText }))).ok).toBe(true);
    // As duas pontas precisam ter aplicado a autorização.
    expect((await runTool("send_to_session", { session: "Aba", message: "x" }, ctx({ sessionId: "co", sessions: [coord, maestro, old], sendText }))).ok).toBe(false);
    expect((await runTool("send_to_session", { session: "Aba", message: "x" }, ctx({ sessionId: "co", sessions: [staleSource, maestro, old], sendText }))).ok).toBe(true);
  });

  it("commit_info dá o começo do commit com a sigla e o tempo, e zera depois do commit", async () => {
    const markCommitted = vi.fn();
    const card: Session = { id: "c", projectId: "p1", title: "PI-6034", status: "idle", branch: "feature/PI-6034", cwd: "c", card: { key: "PI-6034", url: "u" }, workedMs: 100 * 60_000 };
    const c = ctx({ sessionId: "c", sessions: [card], teamTag: "APIA", markCommitted });
    const r = JSON.parse((await runTool("commit_info", {}, c)).text);
    expect(r.prefix).toBe("[APIA] ME.PRO PI-6034 - Tempo 01h45 - ");
    expect(r.worked).toContain("100 min");
    await runTool("commit_info", { committed: true }, c);
    expect(markCommitted).toHaveBeenCalledWith("c");
    // Sem card não há padrão de commit a seguir.
    expect((await runTool("commit_info", {}, ctx())).ok).toBe(false);
  });

  it("close_task pede ao usuário e não fecha a própria sessão", async () => {
    const requestClose = vi.fn(async () => "Sessão fechada.");
    const c = ctx({ sessions: [...sessions, { id: "x", projectId: "p2", title: "Velha", status: "idle", branch: null, cwd: "c" }], requestClose });
    expect(await runTool("close_task", { session: "velha" }, c)).toEqual({ ok: true, text: "Sessão fechada." });
    expect((await runTool("close_task", { session: "API" }, c)).ok).toBe(false);
    expect(requestClose).toHaveBeenCalledTimes(1);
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
    expect(list[0]).toMatchObject({ id: "s1", title: "API", status: "Trabalhando", thisSession: true });
    expect((await runTool("rename_session", { title: " Nova " }, c)).ok).toBe(true);
    expect(c.renameSession).toHaveBeenCalledWith("s1", "Nova");
    expect((await runTool("outra", {}, c)).ok).toBe(false);
  });
});

describe("mepro_comment", () => {
  const card: Session = { id: "c", projectId: "p2", title: "Bug", status: "finished", branch: "feature/PF-9", cwd: "C:/wt/PF-9/x", card: { key: "PF-9", url: "" } };

  it("posta no card da sessão, passando pelo usuário", async () => {
    const postComment = vi.fn(async (key: string) => `Comentário enviado ao card ${key}.`);
    const c = ctx({ sessionId: "c", sessions: [...sessions, card], postComment });
    expect(await runTool("mepro_comment", { body: " *Evidência* " }, c)).toEqual({ ok: true, text: "Comentário enviado ao card PF-9." });
    expect(postComment).toHaveBeenCalledWith("PF-9", "*Evidência*");
    await runTool("mepro_comment", { body: "x", key: "pd-10" }, c);
    expect(postComment).toHaveBeenLastCalledWith("PD-10", "x");
  });

  it("recusa sem card, sem texto ou sem ME.PRO", async () => {
    expect((await runTool("mepro_comment", { body: "x" }, ctx({ postComment: vi.fn() }))).ok).toBe(false);
    expect((await runTool("mepro_comment", { body: "  " }, ctx({ sessionId: "c", sessions: [card], postComment: vi.fn() }))).text).toBe("Comentário vazio.");
    expect((await runTool("mepro_comment", { body: "x", key: "../x" }, ctx({ postComment: vi.fn() }))).ok).toBe(false);
    expect((await runTool("mepro_comment", { body: "x" }, ctx({ sessionId: "c", sessions: [card] }))).text).toContain("não está conectado");
  });
});

describe("mr_reply", () => {
  const tab: Session = { id: "c", projectId: "p2", title: "PI-6034", status: "finished", branch: "feature/PI-6034", cwd: "C:/wt/PI-6034/meweb" };

  const cr = {
    provider: "gitlab" as const, gitlab: { ...{ role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null }, branch: tab.branch!, iid: 418 },
    number: 418, title: "", state: "open" as const, draft: false, webUrl: "", targetBranch: "main", headSha: "a".repeat(40),
    conflict: false, blocker: null, review: "pending" as const, approvedBy: [], comments: 2, ci: "none" as const,
  };
  it("blocks replies before the poll and when the MR belongs to someone else", async () => {
    const replyThreads = vi.fn();
    for (const changes of [undefined, { c: { cr: { ...cr, gitlab: { ...cr.gitlab, role: "other" as const } } } }]) {
      const c = ctx({ sessionId: "c", sessions: [tab], changes, replyThreads });
      expect((await runTool("mr_reply", { replies: [{ thread: "d1", body: "x" }] }, c)).ok).toBe(false);
    }
    expect(replyThreads).not.toHaveBeenCalled();
  });

  const effects = () => ({ close: vi.fn(), refresh: vi.fn(), warn: vi.fn() });

  it.each(["Nenhuma resposta confirmada.", "Já saíram: d1."])("rejects an uncertain write once and refreshes the board (%s)", async (sent) => {
    const warning = "Confira o MR antes de tentar novamente. " + sent;
    const ui = effects();
    let result: string | null | undefined;
    const replyThreads = vi.fn(() => new Promise<string>((resolve, reject) => {
      result = handleThreadReplyError(new Error("gitlab_write_uncertain:" + warning), { resolve, reject }, ui);
    }));
    const c = ctx({ sessionId: "c", sessions: [tab], changes: { c: { cr } }, replyThreads });
    await expect(runTool("mr_reply", { replies: [{ thread: "d1", body: "x" }] }, c)).rejects.toBe(warning);
    expect(result).toBeNull();
    expect(replyThreads).toHaveBeenCalledTimes(1);
    expect(ui.warn).toHaveBeenCalledExactlyOnceWith(warning);
    expect(ui.close).toHaveBeenCalledTimes(1);
    expect(ui.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps an explicit refusal editable and settles only a confirmed partial batch", () => {
    const request = { resolve: vi.fn(), reject: vi.fn() };
    const ui = effects();
    expect(handleThreadReplyError("GitLab respondeu 429", request, ui)).toBe("GitLab respondeu 429");
    expect(request.resolve).not.toHaveBeenCalled();
    expect(ui.refresh).not.toHaveBeenCalled();
    expect(ui.close).not.toHaveBeenCalled();
    const partial = "GitLab respondeu 429. Já saíram: d1.";
    expect(handleThreadReplyError(partial, request, ui)).toBeNull();
    expect(request.resolve).toHaveBeenCalledExactlyOnceWith("Envio parcial: " + partial);
    expect(request.reject).not.toHaveBeenCalled();
    expect(ui.warn).not.toHaveBeenCalled();
    expect(ui.close).toHaveBeenCalledTimes(1);
    expect(ui.refresh).toHaveBeenCalledTimes(1);
  });

  it("manda as respostas da sessão para a janela de confirmação", async () => {
    const replyThreads = vi.fn(async () => "Respostas enviadas no MR !418: d1 (resolvido).");
    const c = ctx({ sessionId: "c", sessions: [...sessions, tab], changes: { c: { cr } }, replyThreads });
    const r = await runTool("mr_reply", { replies: [{ thread: " d1 ", body: " Feito ", resolve: true }, { thread: "d2", body: "Mantive porque…" }] }, c);
    expect(r).toEqual({ ok: true, text: "Respostas enviadas no MR !418: d1 (resolvido)." });
    expect(replyThreads).toHaveBeenCalledWith("c", [{ thread: "d1", body: "Feito", resolve: true }, { thread: "d2", body: "Mantive porque…", resolve: false }]);
  });

  it("recusa sem branch, sem respostas completas ou sem GitLab", async () => {
    const replyThreads = vi.fn();
    expect((await runTool("mr_reply", { replies: [{ thread: "d1", body: "x" }] }, ctx({ sessionId: "c", sessions: [{ ...tab, branch: null }], replyThreads }))).ok).toBe(false);
    expect((await runTool("mr_reply", { replies: [] }, ctx({ sessionId: "c", sessions: [tab], replyThreads }))).ok).toBe(false);
    expect((await runTool("mr_reply", { replies: [{ thread: "d1", body: "x" }, { thread: "", body: "y" }] }, ctx({ sessionId: "c", sessions: [tab], replyThreads }))).text).toContain("precisa de thread");
    expect((await runTool("mr_reply", { replies: [{ thread: "d1", body: "x" }] }, ctx({ sessionId: "c", sessions: [tab] }))).text).toContain("não está conectado");
    expect(replyThreads).not.toHaveBeenCalled();
  });
});
