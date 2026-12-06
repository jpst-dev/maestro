import type { Project, Session, TaskTarget } from "../types";
import { lookOf, LOOK_LABEL } from "./attention";
import { EMPTY_RECIPE, recipeFromRepo, recipeToRepo, type Recipe, type RepoConfig } from "./recipe";
import { parseSource, planTask, type SourceOptions, type TaskPlan } from "./source";

/** O que as ferramentas do MCP precisam do app. */
export type McpContext = {
  /** Sessão que chamou a ferramenta. */
  sessionId: string;
  projects: Project[];
  sessions: Session[];
  meproUrl: string;
  /** Jira e de quem é a chave solta, para "from". */
  sourceOptions?: SourceOptions;
  worktreeTemplate: string;
  readRepoConfig: (repo: string) => Promise<RepoConfig | null>;
  writeRepoConfig: (repo: string, config: RepoConfig) => Promise<void>;
  branches: (repo: string) => Promise<string[]>;
  createTask: (projectId: string, plan: TaskPlan, target: TaskTarget) => Promise<Session>;
  saveProjectRecipe: (projectId: string, recipe: Recipe) => void;
  renameSession: (id: string, title: string) => void;
};

export type ToolResult = { ok: boolean; text: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** Projeto pelo nome ou caminho; sem nome, o da sessão que chamou. */
export function findProject(arg: unknown, ctx: McpContext): Project | null {
  const q = str(arg).toLowerCase();
  if (!q) {
    const session = ctx.sessions.find((s) => s.id === ctx.sessionId);
    return ctx.projects.find((p) => p.id === session?.projectId) ?? null;
  }
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return (
    ctx.projects.find((p) => p.name.toLowerCase() === q) ??
    ctx.projects.find((p) => norm(p.path) === norm(q)) ??
    ctx.projects.find((p) => p.name.toLowerCase().includes(q)) ??
    null
  );
}

const notFound = (arg: unknown, ctx: McpContext): ToolResult => ({
  ok: false,
  text: `Projeto "${str(arg) || "(desta sessão)"}" não encontrado. Projetos: ${ctx.projects.map((p) => p.name).join(", ") || "nenhum"}.`,
});

async function currentRecipe(project: Project, ctx: McpContext): Promise<{ recipe: Recipe | null; source: "repo" | "app" | null }> {
  const fromRepo = recipeFromRepo(await ctx.readRepoConfig(project.path));
  if (fromRepo) return { recipe: fromRepo, source: "repo" };
  if (project.recipe) return { recipe: project.recipe, source: "app" };
  return { recipe: null, source: null };
}

export async function runTool(name: string, args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  switch (name) {
    case "list_projects":
      return {
        ok: true,
        text: json(ctx.projects.map((p) => ({ name: p.name, path: p.path, hasRecipe: !!p.recipe }))),
      };

    case "list_sessions":
      return {
        ok: true,
        text: json(
          ctx.sessions.map((s) => ({
            project: ctx.projects.find((p) => p.id === s.projectId)?.name,
            title: s.title,
            status: LOOK_LABEL[lookOf(s)],
            summary: s.summary ?? null,
            branch: s.branch,
            folder: s.cwd,
            card: s.card?.key ?? null,
            thisSession: s.id === ctx.sessionId || undefined,
          })),
        ),
      };

    case "create_task": {
      const project = findProject(args.project, ctx);
      if (!project) return notFound(args.project, ctx);
      const branches = await ctx.branches(project.path).catch(() => []);
      const source = parseSource(str(args.from), branches, ctx.sourceOptions ?? { meproUrl: ctx.meproUrl });
      const plan = planTask(str(args.name), source, ctx.meproUrl);
      const target: TaskTarget =
        str(args.where) === "main"
          ? { kind: "main" }
          : { kind: "new-worktree", dirName: plan.dirName, branch: plan.branch, existing: plan.existingBranch };
      try {
        const s = await ctx.createTask(project.id, plan, target);
        return {
          ok: true,
          text:
            `Tarefa aberta numa aba nova do Claude Workspace: "${s.title}" em ${s.cwd} (branch ${s.branch ?? "?"}).` +
            (s.prep ? " A receita de preparo está rodando em segundo plano." : "") +
            (plan.prompt ? " O Claude dessa aba já começa lendo a origem da tarefa." : ""),
        };
      } catch (e) {
        return { ok: false, text: `Não foi possível abrir a tarefa: ${String(e)}` };
      }
    }

    case "get_recipe": {
      const project = findProject(args.project, ctx);
      if (!project) return notFound(args.project, ctx);
      const { recipe, source } = await currentRecipe(project, ctx);
      return {
        ok: true,
        text: json({
          project: project.name,
          source: source === "repo" ? ".claude-workspace.json do repositório" : source === "app" ? "configuração do app" : "nenhuma",
          defaultPath: ctx.worktreeTemplate,
          recipe: recipe ? recipeToRepo(recipe).worktree : null,
        }),
      };
    }

    case "save_recipe": {
      const project = findProject(args.project, ctx);
      if (!project) return notFound(args.project, ctx);
      const { recipe } = await currentRecipe(project, ctx);
      const merged = { ...recipeToRepo(recipe ?? EMPTY_RECIPE).worktree };
      for (const k of ["path", "copy", "link", "env", "setup"] as const) {
        if (args[k] !== undefined) (merged as Record<string, unknown>)[k] = args[k];
      }
      const next = recipeFromRepo({ worktree: merged }) ?? EMPTY_RECIPE;
      const inRepo = args.in_repo !== false;
      try {
        if (inRepo) {
          const current = (await ctx.readRepoConfig(project.path)) ?? {};
          await ctx.writeRepoConfig(project.path, { ...current, ...recipeToRepo(next) });
        }
        ctx.saveProjectRecipe(project.id, next);
      } catch (e) {
        return { ok: false, text: `Não foi possível salvar: ${String(e)}` };
      }
      return {
        ok: true,
        text: `Receita de ${project.name} salva${inRepo ? " em .claude-workspace.json (lembre de commitar)" : " no app"}:\n${json(recipeToRepo(next).worktree)}`,
      };
    }

    case "rename_session": {
      const title = str(args.title);
      if (!title) return { ok: false, text: "Informe o título." };
      if (!ctx.sessions.some((s) => s.id === ctx.sessionId)) return { ok: false, text: "Sessão não encontrada." };
      ctx.renameSession(ctx.sessionId, title);
      return { ok: true, text: `Aba renomeada para "${title}".` };
    }

    default:
      return { ok: false, text: `Ferramenta desconhecida: ${name}` };
  }
}
