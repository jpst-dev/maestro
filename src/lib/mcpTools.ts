import { agentName, isCodex } from "./codex";
import type { Project, Session, TaskTarget, Worktree } from "../types";
import { samePath } from "./projects";
import { crFooter, crOf, observedCr, type BuildState, type ChangeState } from "./board";
import type { ChatItem } from "./chat";
import { commitPrefix, roundedMinutes, workedMs } from "./worktime";
import { lookOf, LOOK_LABEL } from "./attention";
import { EMPTY_RECIPE, recipeFromRepo, recipeToRepo, type Recipe, type RepoConfig } from "./recipe";
import { parseSource, planTask, type SourceOptions, type TaskPlan } from "./source";
import { MAESTRO_PROJECT_ID } from "./maestro";
import { EDITION } from "./edition";
import { originLabel, staleGrant, canTransfer } from "./grant";
import { meproKey } from "./mepro";
import type { Classified } from "./work";

export type CheckCall = (created?: { kind: "clone" | "worktree"; path: string } | { kind: "card"; key: string }) => Promise<void>;

/** O que as ferramentas do MCP precisam do app. */
export type McpContext = {
  /** Conferir a instância após esperas e antes de retomar um efeito. */
  check?: CheckCall;
  /** Sessão que chamou a ferramenta. */
  sessionId: string;
  projects: Project[];
  sessions: Session[];
  meproUrl: string;
  /** Jira e de quem é a chave solta, para "from". */
  sourceOptions?: SourceOptions;
  worktreeTemplate: string;
  /** Põe a pasta como projeto; devolve o novo (null se já existia). */
  addProject: (path: string) => Project | null;
  cloneRepo: (url: string, dest: string) => Promise<string>;
  gitBranch: (path: string) => Promise<string | null>;
  worktrees: (repo: string) => Promise<Worktree[]>;
  /** PR/MR de cada sessão, como o quadro leu (opcional: sem GitHub/GitLab fica vazio). */
  changes?: Record<string, ChangeState>;
  builds?: Record<string, BuildState>;
  /** Conversa de uma sessão, já em itens de chat. */
  transcript?: (id: string) => ChatItem[];
  /** Cola a mensagem de outro agente no Claude da sessão (sempre como colagem) e manda. */
  sendText?: (id: string, text: string, fromId: string) => Promise<void>;
  /** Pede ao usuário, na janela do app, para fechar a sessão; diz o que aconteceu. */
  currentSessions?: () => Session[];
  confirmRead?: (target: Session, count: number) => Promise<boolean>;
  requestClose?: (id: string) => Promise<string>;
  /** Sigla do time nos commits de card (Configurações › Conexões › ME.PRO). */
  teamTag?: string;
  /** Zera a contagem de tempo da sessão depois de um commit. */
  markCommitted?: (id: string) => void;
  readRepoConfig: (repo: string) => Promise<RepoConfig | null>;
  writeRepoConfig: (repo: string, config: RepoConfig) => Promise<void>;
  branches: (repo: string) => Promise<string[]>;
  createTask: (projectId: string, plan: TaskPlan, target: TaskTarget) => Promise<Session>;
  /** Lê o card no ME.PRO e diz o que ele é (PDD, Bug, tarefa…). Sem ME.PRO conectado, ausente. */
  classify?: (key: string) => Promise<Classified>;
  saveProjectRecipe: (projectId: string, recipe: Recipe) => void;
  renameSession: (id: string, title: string) => void;
  /** Mostra o comentário ao usuário e, se ele aprovar, posta no card do ME.PRO; diz o que aconteceu. */
  postComment?: (key: string, body: string) => Promise<string>;
  /** Mostra as respostas aos fios do MR e, se o usuário aprovar, envia ao GitLab; diz o que aconteceu. */
  replyThreads?: (sessionId: string, replies: ThreadReplyInput[]) => Promise<string>;
};

export type ThreadReplyInput = { thread: string; body: string; resolve: boolean };

/** Só devolve um erro ao editor quando ainda é seguro oferecer outro envio. */
export function handleThreadReplyError(
  error: unknown,
  request: { resolve: (text: string) => void; reject: (text: string) => void },
  ui: { close: () => void; refresh: () => void; warn: (text: string) => void },
): string | null {
  const msg = String(error).replace(/^Error: /, "");
  const uncertain = "gitlab_write_uncertain:";
  // A incerteza prevalece mesmo quando parte do lote já foi confirmada.
  if (msg.startsWith(uncertain)) {
    const warning = msg.slice(uncertain.length);
    request.reject(warning);
    ui.close();
    ui.refresh();
    ui.warn(warning);
    return null;
  }
  if (msg.includes("Já saíram")) {
    request.resolve(`Envio parcial: ${msg}`);
    ui.close();
    ui.refresh();
    return null;
  }
  return msg;
}

export type ToolResult = { ok: boolean; text: string };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** Projetos de verdade: sem o projeto interno das abas maestro. */
const repos = (ctx: McpContext) => ctx.projects.filter((p) => p.id !== MAESTRO_PROJECT_ID);

/** Projeto pelo nome ou caminho; sem nome, o da sessão que chamou. */
export function findProject(arg: unknown, ctx: McpContext): Project | null {
  const q = str(arg).toLowerCase();
  if (!q) {
    const session = ctx.sessions.find((s) => s.id === ctx.sessionId);
    return repos(ctx).find((p) => p.id === session?.projectId) ?? null;
  }
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return (
    repos(ctx).find((p) => p.name.toLowerCase() === q) ??
    repos(ctx).find((p) => norm(p.path) === norm(q)) ??
    repos(ctx).find((p) => p.name.toLowerCase().includes(q)) ??
    null
  );
}

/** Nome da pasta do repositório pelo endereço (`.../meweb-api.git` -> `meweb-api`). */
export function repoNameFromUrl(url: string): string {
  return url.trim().replace(/\.git$/, "").replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
}

/** Pasta onde os projetos já ficam (ex.: C:\Projetos), se todos estão na mesma. */
export function commonParent(paths: string[]): string | null {
  const parents = paths.map((p) => p.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, ""));
  if (!parents.length || parents.some((x) => !x || !samePath(x, parents[0]))) return null;
  return parents[0];
}

const joinPath = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${name}`;

const KEY = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+$/i;

/** Tarefa mãe: a informada ou, por padrão, a da sessão que chamou (a mãe dela ou o próprio card). */
export function parentKey(arg: unknown, caller: Session | undefined): string | null {
  const given = str(arg);
  if (given) return KEY.test(given) ? given.toUpperCase() : null;
  return caller?.parent ?? caller?.card?.key ?? null;
}

/** Junta as instruções da tarefa mãe ao texto da origem (vai num arquivo para o Claude). */
export function withInstructions(context: string | null, instructions: string, parent: string | null): string | null {
  if (!instructions) return context;
  const head = `# Instruções${parent ? ` da tarefa mãe ${parent}` : ""}\n\n${instructions}\n`;
  return context ? `${head}\n---\n\n${context}` : head;
}


function matches(arg: unknown, sessions: Session[], exact = false) {
  const query = str(arg);
  if (!query) return [];
  const id = sessions.filter(s => s.id === query);
  if (exact || id.length || /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(query)) return id;
  const q = query.toLowerCase();
  const full = sessions.filter(s => s.card?.key.toLowerCase() === q || s.title.toLowerCase() === q);
  return full.length ? full : sessions.filter(s => s.title.toLowerCase().includes(q));
}

export function findSession(arg: unknown, sessions: Session[]): Session | null {
  const found = matches(arg, sessions);
  return found.length === 1 ? found[0] : null;
}

function visible(ctx: McpContext, send = false) {
  const from = ctx.sessions.find(s => s.id === ctx.sessionId);
  if (!from || (!EDITION.codex && isCodex(from))) return [];
  return ctx.sessions.filter(s => (EDITION.codex || !isCodex(s)) && (
    s.id === from.id ||
    (s.projectId === from.projectId && from.projectId !== MAESTRO_PROJECT_ID && ctx.projects.some(p => p.id === from.projectId)) ||
    (send && canTransfer(from, s, ctx.sessions))
  ));
}

function resolveTarget(args: Record<string, unknown>, ctx: McpContext, send = false): Session | ToolResult {
  const exact = "session_id" in args;
  const found = exact && "session" in args ? [] : matches(exact ? args.session_id : args.session, visible(ctx, send), exact);
  if (found.length === 1) return found[0];
  return { ok: false, text: found.length ? "Sessão ambígua. Informe session_id." : "Sessão indisponível. Confira list_sessions." };
}

/** PR/MR da sessão em poucas palavras, para o Claude acompanhar sem abrir o quadro. */
function prOf(s: Session, ctx: McpContext) {
  const state = ctx.changes?.[s.id];
  const cr = observedCr(state);
  if (cr && !crOf(state)) return { ref: crFooter(cr), title: cr.title, url: cr.webUrl, readOnly: true, role: cr.gitlab?.role ?? "unknown" };
  if (!cr) return state && "error" in state ? { error: state.error } : null;
  return { ref: crFooter(cr), title: cr.title, url: cr.webUrl, ci: cr.ci, review: cr.review, conflict: cr.conflict || undefined, comments: cr.comments, blocker: cr.blocker ?? undefined };
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

/** Últimos itens da conversa em texto: pedidos, respostas e ferramentas usadas. */
export function conversationText(items: ChatItem[], last: number): string {
  const lines: string[] = [];
  for (const it of items.slice(-last)) {
    if (it.kind === "user") lines.push(`Usuário: ${clip(it.text, 1500)}`);
    else if (it.kind === "assistant") lines.push(`Claude: ${clip(it.text, 2500)}`);
    else if (it.kind === "tools") lines.push(`(ferramentas: ${it.tools.map((t) => t.name).join(", ")})`);
    else if (it.kind === "command") lines.push(`(comando /${it.name}${it.args ? ` ${it.args}` : ""})`);
    else if (it.kind === "notice") lines.push(`(${it.text})`);
  }
  return lines.join("\n\n");
}

const notFound = (arg: unknown, ctx: McpContext): ToolResult => ({
  ok: false,
  text: `Projeto "${str(arg) || "(desta sessão)"}" não encontrado. Projetos: ${repos(ctx).map((p) => p.name).join(", ") || "nenhum"}.`,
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
        text: json(repos(ctx).map((p) => ({ name: p.name, path: p.path, hasRecipe: !!p.recipe }))),
      };

    case "list_sessions":
      return { ok: true, text: json(visible(ctx).map(s => ({
        id: s.id, title: s.title, status: LOOK_LABEL[lookOf(s)], agent: agentName(s),
        thisSession: s.id === ctx.sessionId || undefined,
      }))) };

    case "read_session": {
      let s = resolveTarget(args, ctx);
      if ("ok" in s) return s;
      const last = Math.min(Math.max(Number(args.last) || 12, 1), 60);
      if (s.id !== ctx.sessionId) {
        if (!await ctx.confirmRead?.(s, last)) return { ok: false, text: "Leitura não autorizada." };
        const current = ctx.currentSessions?.() ?? ctx.sessions;
        const approved = s;
        const now = current.find(tab => tab.id === approved.id);
        if (!now || now.projectId !== s.projectId || now.restarts !== s.restarts || now.cwd !== s.cwd ||
            now.agent !== s.agent || now.claudeSession !== s.claudeSession || now.turnId !== s.turnId ||
            now.summary !== s.summary || now.work?.key !== s.work?.key || now.work?.kind !== s.work?.kind)
          return { ok: false, text: "A sessão mudou. Confirme novamente a leitura." };
        s = now;
      }
      const items = isCodex(s) ? [] : ctx.transcript?.(s.id) ?? [];
      const projectId = s.projectId;
      const head = json({
        title: s.title,
        project: ctx.projects.find((p) => p.id === projectId)?.name,
        status: LOOK_LABEL[lookOf(s)],
        summary: s.summary ?? null,
        tool: s.tool ?? null,
        branch: s.branch,
        folder: s.cwd,
        card: s.card?.key ?? null,
        parent: s.parent ?? null,
        work: s.work ?? null,
        kind: s.kind ?? null,
        agent: agentName(s),
        pr: prOf(s, ctx),
      });
      // Aba do Codex: o app não lê o histórico dele; vale o último pedido e a última resposta (hooks).
      const codexTalk = isCodex(s) && (s.summary || s.lastMessage)
        ? [s.summary && `Último pedido: ${s.summary}`, s.lastMessage && `Última resposta do Codex:\n${s.lastMessage}`].filter(Boolean).slice(-last).join("\n\n")
        : null;
      const talk = items.length
        ? conversationText(items, last)
        : codexTalk
          ? codexTalk
          : s.status === "paused"
          ? "(aba pausada: a conversa só é lida quando o usuário abre a aba)"
          : "(sem conversa ainda)";
      return { ok: true, text: `${head}\n\nÚltimas mensagens:\n\n${talk}` };
    }

    case "send_to_session": {
      const s = resolveTarget(args, ctx, true);
      if ("ok" in s) return s;
      const message = str(args.message);
      if (!message) return { ok: false, text: "Informe a mensagem." };
      if (s.id === ctx.sessionId) return { ok: false, text: "Essa é a própria sessão." };
      const why: Partial<Record<Session["status"], string>> = {
        working: "está trabalhando agora; mande quando ela terminar (veja o estado em list_sessions)",
        input: "está esperando uma resposta do usuário (aprovação ou pergunta); digitar agora responderia por ele",
        paused: "está pausada; o usuário precisa abrir a aba para o Claude dela voltar",
        exited: `está com o ${agentName(s)} encerrado`,
      };
      if (why[s.status]) return { ok: false, text: `A sessão "${s.title}" ${why[s.status]}.` };
      const from = ctx.sessions.find((x) => x.id === ctx.sessionId);
      if (!from || !ctx.sendText) return { ok: false, text: "Sessão de origem indisponível." };
      const stale = [from, s].find((tab) => staleGrant(tab, ctx.sessions));
      if (stale)
        return { ok: false, text: `A sessão "${stale.title}" ainda está com uma concessão do PDD que não vale mais. Confira a aplicação em Permissões, na conversa do maestro.` };
      if (!canTransfer(from, s, ctx.sessions)) return { ok: false, text: "Repasse fora do escopo autorizado." };
      const origin = originLabel(from).replace(/[\r\n\x1b]/g, " ");
      try {
        // A marca em linha própria deixa o texto sempre com várias linhas: o
        // Claude Code o mostra como colagem, nunca como digitado pelo usuário.
        await ctx.sendText(s.id, `[Mensagem da aba ${origin}, pelo Maestro]\n${message}`, from.id);
      } catch (e) {
        return { ok: false, text: `Não foi possível mandar: ${String(e)}` };
      }
      return { ok: true, text: `Mensagem enviada ao ${agentName(s)} da sessão "${s.title}". Acompanhe com read_session.` };
    }

    case "commit_info": {
      const s = ctx.sessions.find((x) => x.id === ctx.sessionId);
      if (!s) return { ok: false, text: "Sessão não encontrada." };
      if (!s.card) return { ok: false, text: "Esta sessão não nasceu de um card; use a mensagem de commit que o usuário preferir." };
      if (args.committed === true) {
        ctx.markCommitted?.(s.id);
        return { ok: true, text: "Contagem de tempo zerada a partir deste commit." };
      }
      const ms = workedMs(s, Date.now());
      const minutes = roundedMinutes(ms);
      return {
        ok: true,
        text: json({
          prefix: commitPrefix(ctx.teamTag ?? "", s.card.key, minutes),
          worked: `${Math.round(ms / 60_000)} min de trabalho do Claude nesta aba desde o último commit (arredondado para cima em 15 min)`,
          next: "Mostre a mensagem completa ao usuário e deixe ele ajustar o tempo antes de commitar; o tempo dele (revisão, testes) também conta. Depois do commit, chame commit_info com committed: true.",
        }),
      };
    }

    case "mepro_comment": {
      const s = ctx.sessions.find((x) => x.id === ctx.sessionId);
      const given = str(args.key).toUpperCase();
      const key = given || (s ? meproKey(s) : null);
      if (!key || !KEY.test(key)) return { ok: false, text: given ? `Chave inválida: ${given}.` : "Esta sessão não tem card do ME.PRO; informe key." };
      const body = typeof args.body === "string" ? args.body.trim() : "";
      if (!body) return { ok: false, text: "Comentário vazio." };
      if (!ctx.postComment) return { ok: false, text: "O ME.PRO não está conectado no Maestro (Configurações › Conexões)." };
      return { ok: true, text: await ctx.postComment(key, body) };
    }

    case "mr_reply": {
      const s = ctx.sessions.find((x) => x.id === ctx.sessionId);
      if (!s?.branch) return { ok: false, text: "Esta sessão não está numa branch com MR." };
      const list = Array.isArray(args.replies) ? args.replies : [];
      const replies = list
        .map((r: Record<string, unknown>) => ({ thread: str(r?.thread), body: str(r?.body), resolve: r?.resolve === true }))
        .filter((r) => r.thread && r.body);
      if (!replies.length) return { ok: false, text: "Nenhuma resposta: informe replies com thread e body." };
      if (replies.length !== list.length) return { ok: false, text: "Toda resposta precisa de thread (id do fio) e body." };
      if (!ctx.replyThreads) return { ok: false, text: "O GitLab não está conectado no Maestro (Configurações › Conexões)." };
      const cr = crOf(ctx.changes?.[s.id]);
      if (cr?.provider !== "gitlab" || cr.state !== "open" || cr.gitlab?.branch !== s.branch || s.kind === "investigation") {
        return { ok: false, text: "Esta sessão não tem um MR aberto com autoria confirmada. Atualize as tarefas." };
      }
      return { ok: true, text: await ctx.replyThreads(s.id, replies) };
    }

    case "close_task": {
      const s = resolveTarget(args, ctx);
      if ("ok" in s) return s;
      if (s.id === ctx.sessionId) return { ok: false, text: "Não dá para fechar a própria sessão por aqui; o usuário fecha pela aba." };
      if (!ctx.requestClose) return { ok: false, text: "Não disponível." };
      return { ok: true, text: await ctx.requestClose(s.id) };
    }

    case "add_project": {
      const url = str(args.clone_url);
      let path = str(args.path);
      let cloned = false;
      if (!url && !path) return { ok: false, text: "Informe path (pasta local) ou clone_url." };
      if (url) {
        const name = repoNameFromUrl(url);
        const folder = str(args.folder) || commonParent(repos(ctx).map((p) => p.path));
        if (!name) return { ok: false, text: `Não consegui tirar o nome do repositório de ${url}.` };
        if (!folder) return { ok: false, text: "Os projetos estão em pastas diferentes: informe folder (onde clonar)." };
        path = joinPath(folder, name);
        if (!repos(ctx).some((p) => samePath(p.path, path))) {
          try {
            await ctx.cloneRepo(url, path);
            cloned = true;
          } catch (e) {
            return { ok: false, text: `Não foi possível clonar: ${String(e)}` };
          }
        }
      }
      const existing = repos(ctx).find((p) => samePath(p.path, path));
      if (existing) return { ok: true, text: `O projeto ${existing.name} já está no Maestro (${existing.path}).` };
      const branch = await ctx.gitBranch(path);
      await ctx.check?.(cloned ? { kind: "clone", path } : undefined);
      if (!branch) return { ok: false, text: `${path} não existe ou não é um repositório git.` };
      const added = ctx.addProject(path);
      return added
        ? { ok: true, text: `Projeto ${added.name} adicionado ao Maestro (${added.path})${url ? ", clonado de " + url : ""}.` }
        : { ok: false, text: `Não foi possível adicionar ${path}.` };
    }

    case "create_task": {
      const project = findProject(args.project, ctx);
      if (!project) return notFound(args.project, ctx);
      const caller = ctx.sessions.find((s) => s.id === ctx.sessionId);
      if (str(args.parent) && !parentKey(args.parent, caller)) return { ok: false, text: `parent deve ser a chave de um card (ex.: PI-6024), não "${str(args.parent)}".` };
      const parent = parentKey(args.parent, caller);
      const instructions = str(args.instructions);
      // Bug do ME.PRO: a tarefa do projeto é criada (ou reusada) sob ele na abertura, como na Nova tarefa.
      const bugKey = str(args.bug).toUpperCase();
      if (bugKey) {
        if (!/^[A-Z][A-Z0-9]*-\d+$/.test(bugKey)) return { ok: false, text: `bug deve ser a chave de um Bug do ME.PRO (ex.: PF-95129), não "${str(args.bug)}".` };
        if (!ctx.classify) return { ok: false, text: "O ME.PRO não está conectado no Maestro: não dá para criar a tarefa do Bug." };
        const c = await ctx.classify(bugKey).catch((e): Classified => ({ kind: "plain", card: null, error: String(e) }));
        if (c.kind !== "bug") return { ok: false, text: c.kind === "plain" && c.error ? `Não foi possível ler ${bugKey} no ME.PRO: ${c.error}` : `${bugKey} não é um Bug do ME.PRO. Para outros cards, use from.` };
        const bugBase = planTask(str(args.name), { kind: "card", key: bugKey }, ctx.meproUrl);
        const bugPlan: TaskPlan = { ...bugBase, bug: { key: bugKey, title: c.card.titulo ?? bugKey }, parent: bugKey, work: c.work, context: withInstructions(bugBase.context, instructions, bugKey) };
        const where = str(args.where) || "worktree";
        if (where !== "worktree" && where !== "main") return { ok: false, text: 'Com bug, where é "worktree" (padrão) ou "main".' };
        const target: TaskTarget =
          where === "main" ? { kind: "main" } : { kind: "new-worktree", dirName: bugBase.dirName, branch: bugBase.branch, existing: false, base: str(args.base) || undefined };
        try {
          await ctx.check?.();
          const s = await ctx.createTask(project.id, bugPlan, target);
          return { ok: true, text: `Tarefa do Bug ${bugKey} aberta numa aba nova do Maestro: "${s.title}" em ${s.cwd} (branch ${s.branch ?? "?"}). O Claude dessa aba começa lendo o Bug e as instruções.` };
        } catch (e) {
          return { ok: false, text: `Não foi possível abrir a tarefa do Bug: ${String(e)}` };
        }
      }
      const branches = await ctx.branches(project.path).catch(() => []);
      const source = parseSource(str(args.from), branches, ctx.sourceOptions ?? { meproUrl: ctx.meproUrl });
      const base = planTask(str(args.name), source, ctx.meproUrl);
      // A própria mãe não é mãe de si mesma (ex.: abrir a PI de dentro de uma subtarefa).
      const own = parent && parent !== base.card?.key ? parent : null;
      // Uma aba por card: a que já existe recebe o pedido por send_to_session.
      const dup = base.card && ctx.sessions.find((s) => s.card?.key === base.card!.key);
      if (dup && !visible(ctx).includes(dup)) return { ok: false, text: "Não foi possível abrir a tarefa neste escopo." };
      if (dup) return { ok: false, text: `Já existe uma aba para ${dup.card!.key}: "${dup.title}" (id ${dup.id}). Use send_to_session.` };
      const plan: TaskPlan = {
        ...base,
        parent: own,
        // As abas que o maestro abre herdam o PDD dele.
        work: caller?.work ?? null,
        context: withInstructions(base.context, instructions, own),
        prompt: base.prompt ?? (instructions ? "Leia as instruções desta tarefa e me traga um plano curto antes de mudar código." : null),
      };
      const where = str(args.where) || "worktree";
      let target: TaskTarget;
      if (where === "main") {
        const busy = ctx.sessions.find((s) => s.projectId === project.id && !s.worktreePath && s.kind !== "maestro");
        if (busy && !visible(ctx).includes(busy)) return { ok: false, text: "Pasta principal indisponível." };
        if (busy) return { ok: false, text: `A pasta principal de ${project.name} já está em uso pela aba "${busy.title}". Use where: "worktree".` };
        target = { kind: "main" };
      } else if (where === "worktree")
        target = { kind: "new-worktree", dirName: plan.dirName, branch: plan.branch, existing: plan.existingBranch, base: str(args.base) || undefined };
      else {
        const list = await ctx.worktrees(project.path).catch(() => []);
        const wt = list.find((w) => !w.main && (samePath(w.path, where) || w.branch === where));
        if (!wt) {
          const known = list.filter((w) => !w.main).map((w) => `${w.branch ?? "(sem branch)"} em ${w.path}`);
          return { ok: false, text: `Worktree "${where}" não encontrada em ${project.name}. Existentes: ${known.join("; ") || "nenhuma"}.` };
        }
        target = { kind: "existing", path: wt.path, branch: wt.branch };
      }
      try {
        await ctx.check?.();
        const s = await ctx.createTask(project.id, plan, target);
        return {
          ok: true,
          text:
            `Tarefa aberta numa aba nova do Maestro: "${s.title}" em ${s.cwd} (branch ${s.branch ?? "?"})` +
            (own ? `, como subtarefa de ${own}.` : ".") +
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
          await ctx.check?.();
          await ctx.writeRepoConfig(project.path, { ...current, ...recipeToRepo(next) });
        }
        await ctx.check?.();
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
