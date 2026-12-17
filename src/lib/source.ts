import type { Launch } from "../types";
import { slugify } from "./projects";
import { EDITION } from "./edition";
import type { Work } from "./work";
import type { TaskTarget, Worktree } from "../types";

/**
 * De onde a tarefa nasce (campo "Criar a partir de", opcional):
 * - card: chave ou link de um card do ME.PRO (PF-123, MW-91140, PF-MW-91140…)
 * - jira: link de issue do Jira (…/browse/APP-7) ou chave solta, se as
 *   Configurações dizem que chaves soltas são do Jira
 * - branch: uma branch que já existe no repositório
 * - issue: #123 ou link de issue do GitHub/GitLab (do repositório do projeto)
 * - link: qualquer outro endereço (MR, issue, página)
 * - name: texto livre, vira o nome da tarefa
 */
export type Source =
  | { kind: "card"; key: string }
  | { kind: "jira"; key: string }
  | { kind: "branch"; branch: string }
  | { kind: "issue"; number: number }
  | { kind: "link"; url: string }
  | { kind: "name"; text: string };

const CARD_KEY = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+$/i;

/** ME.PRO da edição (vazio no Maestro pessoal: sem ME.PRO até a pessoa configurar). */
export const DEFAULT_MEPRO_URL = EDITION.defaults.meproUrl;

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

/** Onde procurar a origem: endereços do ME.PRO e do Jira e de quem é a chave solta. */
export type SourceOptions = {
  meproUrl?: string;
  jiraUrl?: string;
  /** Chave solta (ABC-123) é card do ME.PRO ou issue do Jira. */
  keys?: "mepro" | "jira";
};

const JIRA_KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;

export function parseSource(input: string, branches: string[], opts: SourceOptions = {}): Source | null {
  const { meproUrl = DEFAULT_MEPRO_URL, jiraUrl = "", keys = "mepro" } = opts;
  const text = input.trim();
  if (!text) return null;

  if (/^https?:\/\//i.test(text)) {
    const host = hostOf(text);
    const clean = text.replace(/[?#].*$/, "").replace(/\/+$/, "");
    const last = clean.split("/").pop() ?? "";
    if (host && host === hostOf(meproUrl) && CARD_KEY.test(last)) return { kind: "card", key: last.toUpperCase() };
    if (host && jiraUrl && host === hostOf(jiraUrl)) {
      const key = /\/browse\/([A-Z][A-Z0-9_]*-\d+)/i.exec(clean)?.[1] ?? /[?&]selectedIssue=([A-Z][A-Z0-9_]*-\d+)/i.exec(text)?.[1];
      if (key) return { kind: "jira", key: key.toUpperCase() };
    }
    // Issue do GitHub (/issues/12) ou do GitLab (/-/issues/12).
    const issue = /\/issues\/(\d+)$/.exec(clean);
    if (issue) return { kind: "issue", number: Number(issue[1]) };
    return { kind: "link", url: text };
  }

  const issue = /^#(\d+)$/.exec(text);
  if (issue) return { kind: "issue", number: Number(issue[1]) };

  const branch = branches.find((b) => b === text) ?? branches.find((b) => b === `origin/${text}`);
  if (branch) return { kind: "branch", branch };

  // Chave solta vai para o tracker escolhido; sem ele configurado, para o outro.
  const bare = keys === "jira" ? (jiraUrl ? "jira" : meproUrl ? "card" : null) : meproUrl ? "card" : jiraUrl ? "jira" : null;
  if (bare === "jira" && JIRA_KEY.test(text)) return { kind: "jira", key: text.toUpperCase() };
  if (bare === "card" && CARD_KEY.test(text)) return { kind: "card", key: text.toUpperCase() };

  return { kind: "name", text };
}

export function cardUrl(key: string, meproUrl = DEFAULT_MEPRO_URL): string {
  return `${meproUrl.replace(/\/+$/, "")}/${key.toLowerCase()}`;
}

/** Como a tarefa vai ser aberta a partir do nome e da origem. */
export type TaskPlan = {
  title: string;
  /** Nome da pasta da worktree. */
  dirName: string;
  /** Branch da worktree nova (ou a existente, com `existingBranch`). */
  branch: string;
  existingBranch: boolean;
  /** Primeiro pedido para o Claude, se a origem pede contexto. */
  prompt: string | null;
  /** Texto completo da origem (issue), entregue ao Claude num arquivo. */
  context: string | null;
  card: { key: string; url: string; tracker?: "jira" } | null;
  /** Chave da tarefa mãe (ex.: PI-6024), para agrupar as subtarefas. */
  parent?: string | null;
  /** PDD ou Bug de que a tarefa faz parte. */
  work?: Work | null;
  /** Bug do PF: o app cria (ou reusa) a tarefa do projeto sob ele antes de abrir. */
  bug?: { key: string; title: string } | null;
  /** Aba que só investiga um Bug para descobrir o repositório, antes de existir a tarefa do projeto. */
  investigation?: boolean;
  /** Modelo, esforço e modo escolhidos na Nova tarefa. */
  launch?: Launch | null;
  /** O que a pessoa escreveu no campo de pedido; vai depois do prompt da origem. */
  request?: string | null;
  profileInstructions?: string;
  /**
   * Texto final do editor da Nova tarefa. Ausente: o pedido é montado como
   * sempre (MCP, quadro, ME.PRO). Texto: vai exatamente ele, no lugar de modelo,
   * perfil e pedido. `null`: a sessão abre sem mensagem.
   */
  firstPrompt?: string | null;
};

/**
 * O que a sessão recebe ao abrir. Sem `firstPrompt`, origem + perfil + pedido.
 * Com o texto do editor, só ele. Sem texto, nada: o arquivo da origem também
 * fica de fora, senão o Claude receberia só a referência a ele.
 */
export function firstMessage(plan: TaskPlan): { prompt: string | null; context: string | null } {
  if (plan.firstPrompt === undefined) return { prompt: withRequest(plan.prompt, plan.request ?? "", plan.profileInstructions), context: plan.context };
  const prompt = plan.firstPrompt?.trim() || null;
  return { prompt, context: prompt ? plan.context : null };
}

/**
 * Primeiro pedido sugerido: o da origem (ler o card, a issue…), as instruções
 * do perfil e o que a pessoa escreveu. Sem origem, só o que ela escreveu.
 * É o texto que preenche o editor da Nova tarefa e o caminho de quem abre sem ele.
 */
export function withRequest(prompt: string | null, request: string, instructions = ""): string | null {
  const r = request.trim();
  if ((prompt || r) && instructions.trim()) prompt = [prompt, instructions.trim()].filter(Boolean).join("\n\n");
  if (!r) return prompt;
  return prompt ? `${prompt}\n\nO que eu quero nesta tarefa: ${r}` : r;
}

/** Origens cujo primeiro pedido a pessoa pode trocar por um arquivo em `<dados do app>/modelos/<origem>.md`. */
export const TEMPLATE_ORIGINS = ["card", "jira", "issue", "link"] as const;
export type TemplateOrigin = (typeof TEMPLATE_ORIGINS)[number];

/** Variáveis que cada origem preenche; as outras ficam como texto. */
export const TEMPLATE_VARS: Record<TemplateOrigin, readonly string[]> = {
  card: ["chave", "titulo"],
  jira: ["chave", "titulo"],
  issue: ["numero", "titulo"],
  link: ["url"],
};

/**
 * Padrão do app para cada origem, com variáveis: é o texto que as Configurações
 * mostram e o que `planTask` gera. Para Jira e issue, vale com a issue lida.
 */
export const DEFAULT_TEMPLATES: Record<TemplateOrigin, string> = {
  card:
    "Vamos trabalhar no card {chave} do ME.PRO ({titulo}). " +
    "Leia o card pelo MCP do ME.PRO (getIssue; vínculos e filhos se ajudarem) e me traga um resumo do que precisa ser feito e um plano curto. " +
    "Não altere código nem o status do card antes de eu confirmar. " +
    'Nos commits, use a mensagem no formato "[TIME] ME.PRO {chave} - Tempo HHhMM - descrição": pegue o começo pronto (sigla do time e tempo trabalhado) com a ferramenta commit_info do MCP do Maestro (claude-workspace) e confirme o tempo comigo.\n',
  jira:
    "Vamos trabalhar na issue {chave} do Jira ({titulo}). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto. " +
    "Não altere código antes de eu confirmar. Use a chave {chave} nos commits e no título do PR.\n",
  issue:
    "Vamos trabalhar na issue #{numero} deste repositório ({titulo}). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. " +
    "No PR, referencie a issue (Closes #{numero}).\n",
  link: "Vamos trabalhar a partir deste link: {url}. Leia o conteúdo e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.\n",
};

/**
 * Padrão do app quando a issue não pôde ser lida antes de abrir (Jira
 * desconectado, issue não encontrada): o pedido manda o Claude buscar.
 */
const UNREAD_TEMPLATES: Partial<Record<TemplateOrigin, string>> = {
  jira:
    "Vamos trabalhar na issue {chave} do Jira. Leia a issue (pelo MCP do Jira, se houver) e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. " +
    "Use a chave {chave} nos commits e no título do PR.\n",
  issue:
    "Vamos trabalhar na issue #{numero} deste repositório. Leia a issue (gh ou glab, conforme o remoto) " +
    "e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.\n",
};

/** Padrão do app para a origem; `read: false` é a variante de Jira e issue sem a leitura prévia. */
export function defaultTemplate(origin: TemplateOrigin, read = true): string {
  return (!read && UNREAD_TEMPLATES[origin]) || DEFAULT_TEMPLATES[origin];
}

/** Variáveis do texto que a origem não preenche (sem repetir): ficam como estão no pedido. */
export function unknownVars(origin: TemplateOrigin, text: string): string[] {
  const found = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  return [...new Set(found)].filter((v) => !TEMPLATE_VARS[origin].includes(v));
}

/**
 * Troca `{variável}` pelo valor (as desconhecidas ficam como estão). O
 * parêntese de uma variável vazia some, como em "({titulo})" sem título.
 */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  return text
    .replace(/\s*\(\s*\{(\w+)\}\s*\)/g, (m, k: string) => (vars[k] === "" ? "" : m))
    .replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
    .trim();
}

/** Plano com o primeiro pedido do modelo da pessoa, se ela personalizou essa origem. */
export function withTemplate(plan: TaskPlan, title: string, source: Source | null, templates: Partial<Record<TemplateOrigin, string>>, details: IssueDetails | null = null): TaskPlan {
  if (!source || !(TEMPLATE_ORIGINS as readonly string[]).includes(source.kind)) return plan;
  const text = templates[source.kind as TemplateOrigin]?.trim();
  if (!text) return plan;
  const titulo = title.trim() || details?.title.trim() || "";
  const vars: Record<string, string> =
    source.kind === "card" || source.kind === "jira"
      ? { chave: source.key, titulo }
      : source.kind === "issue"
        ? { numero: String(source.number), titulo }
        : source.kind === "link"
          ? { url: source.url }
          : {};
  return { ...plan, prompt: fillTemplate(text, vars) };
}

/** Issue lida do Jira, GitHub ou GitLab (`jira_issue`/`repo_issue`). */
export type IssueDetails = { key: string; title: string; body: string; url: string; kind: string | null; status: string | null };

/** Markdown com o que foi lido da issue, para o arquivo de contexto. */
export function issueContext(d: IssueDetails, where: string): string {
  const meta = [d.kind, d.status].filter(Boolean).join(" · ");
  return `# ${d.key} · ${d.title}\n\n${where}: ${d.url}${meta ? `\n${meta}` : ""}\n\n${d.body.trim() || "(sem descrição)"}\n`;
}

export function planTask(title: string, source: Source | null, meproUrl = DEFAULT_MEPRO_URL, details: IssueDetails | null = null): TaskPlan {
  // Sem nome digitado, o título da issue lida vira o nome.
  const t = title.trim() || details?.title.trim() || "";
  switch (source?.kind) {
    case "card": {
      // Padrão do time no ME.PRO: branch e pasta só com a chave (feature/PI-6034).
      const key = source.key;
      return {
        title: t ? `${key} · ${t}` : key,
        dirName: key,
        branch: `feature/${key}`,
        existingBranch: false,
        prompt: fillTemplate(defaultTemplate("card"), { chave: key, titulo: t }),
        context: null,
        card: { key, url: cardUrl(key, meproUrl) },
      };
    }
    case "jira": {
      const key = source.key;
      const suffix = t ? `-${slugify(t)}` : "";
      return {
        title: t ? `${key} · ${t}` : key,
        dirName: `${key}${suffix}`,
        branch: `feature/${key}${suffix}`,
        existingBranch: false,
        prompt: fillTemplate(defaultTemplate("jira", !!details), { chave: key, titulo: details?.title ?? "" }),
        context: details ? issueContext(details, "Jira") : null,
        card: details ? { key, url: details.url, tracker: "jira" } : null,
      };
    }
    case "branch": {
      const local = source.branch.replace(/^origin\//, "");
      return {
        title: t || local,
        dirName: slugify(local.split("/").pop() ?? local),
        branch: source.branch,
        existingBranch: true,
        prompt: null,
        context: null,
        card: null,
      };
    }
    case "issue":
      return {
        title: t || `Issue #${source.number}`,
        dirName: `issue-${source.number}${t ? `-${slugify(t)}` : ""}`,
        branch: `issue-${source.number}${t ? `-${slugify(t)}` : ""}`,
        existingBranch: false,
        prompt: fillTemplate(defaultTemplate("issue", !!details), { numero: String(source.number), titulo: details?.title ?? "" }),
        context: details ? issueContext(details, "Issue") : null,
        card: null,
      };
    case "link":
      return {
        title: t || "Nova tarefa",
        dirName: slugify(t || "tarefa"),
        branch: slugify(t || "tarefa"),
        existingBranch: false,
        prompt: fillTemplate(defaultTemplate("link"), { url: source.url }),
        context: null,
        card: null,
      };
    default: {
      const name = t || (source?.kind === "name" ? source.text : "") || "Nova sessão";
      return { title: name, dirName: slugify(name), branch: slugify(name), existingBranch: false, prompt: null, context: null, card: null };
    }
  }
}

export const SOURCE_HINT: Record<Source["kind"], string> = {
  card: "Card do ME.PRO",
  jira: "Issue do Jira",
  branch: "Branch existente",
  issue: "Issue do repositório",
  link: "Link",
  name: "Nome da tarefa",
};

/**
 * Worktree nova de card: reusa o que já existe para a branch, nesta ordem:
 * a worktree que já está nela, a branch local ou a só remota (abre a mesma,
 * sem criar outra). Só cria a branch se ela não existir em lugar nenhum.
 */
export function reuseTarget(target: TaskTarget, branches: string[], worktrees: Worktree[]): TaskTarget {
  if (target.kind !== "new-worktree") return target;
  const wt = worktrees.find((w) => !w.main && w.branch === target.branch);
  if (wt) return { kind: "existing", path: wt.path, branch: wt.branch };
  if (branches.includes(target.branch) || branches.includes(`origin/${target.branch}`)) return { ...target, existing: true };
  return target;
}
