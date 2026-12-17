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
  /** Modelo, esforço e modo escolhidos na Nova tarefa. */
  launch?: Launch | null;
  /** O que a pessoa escreveu no campo de pedido; vai depois do prompt da origem. */
  request?: string | null;
  profileInstructions?: string;
};

/**
 * Primeiro pedido: o da origem (ler o card, a issue…) seguido do que a pessoa
 * escreveu na Nova tarefa. Sem origem, só o que ela escreveu.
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

/** Texto com que o arquivo nasce ao clicar em Editar: o padrão do app, com variáveis. */
export const DEFAULT_TEMPLATES: Record<TemplateOrigin, string> = {
  card:
    "Vamos trabalhar no card {chave} do ME.PRO ({titulo}). " +
    "Leia o card pelo MCP do ME.PRO (getIssue; vínculos e filhos se ajudarem) e me traga um resumo do que precisa ser feito e um plano curto. " +
    "Não altere código nem o status do card antes de eu confirmar. " +
    'Nos commits, use a mensagem no formato "[TIME] ME.PRO {chave} - Tempo HHhMM - descrição": pegue o começo pronto (sigla do time e tempo trabalhado) com a ferramenta commit_info do MCP do Maestro (claude-workspace) e confirme o tempo comigo.\n',
  jira:
    "Vamos trabalhar na issue {chave} do Jira ({titulo}). Leia a issue e me traga um resumo do que precisa ser feito e um plano curto. " +
    "Não altere código antes de eu confirmar. Use a chave {chave} nos commits e no título do PR.\n",
  issue:
    "Vamos trabalhar na issue #{numero} deste repositório ({titulo}). Leia a issue e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. " +
    "No PR, referencie a issue (Closes #{numero}).\n",
  link: "Vamos trabalhar a partir deste link: {url}. Leia o conteúdo e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.\n",
};

/** Troca `{variável}` pelo valor (as desconhecidas ficam como estão) e tira o "()" de um título vazio. */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  return text
    .replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
    .replace(/\s*\(\s*\)/g, "")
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
        prompt:
          `Vamos trabalhar no card ${key} do ME.PRO${t ? ` (${t})` : ""}. ` +
          "Leia o card pelo MCP do ME.PRO (getIssue; vínculos e filhos se ajudarem) e me traga um resumo do que precisa ser feito e um plano curto. " +
          "Não altere código nem o status do card antes de eu confirmar. " +
          `Nos commits, use a mensagem no formato "[TIME] ME.PRO ${key} - Tempo HHhMM - descrição": pegue o começo pronto (sigla do time e tempo trabalhado) com a ferramenta commit_info do MCP do Maestro (claude-workspace) e confirme o tempo comigo.`,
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
        prompt: details
          ? `Vamos trabalhar na issue ${key} do Jira (${details.title}). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto. ` +
            "Não altere código antes de eu confirmar. " +
            `Use a chave ${key} nos commits e no título do PR.`
          : `Vamos trabalhar na issue ${key} do Jira. Leia a issue (pelo MCP do Jira, se houver) e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. ` +
            `Use a chave ${key} nos commits e no título do PR.`,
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
        prompt: details
          ? `Vamos trabalhar na issue #${source.number} deste repositório (${details.title}). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. ` +
            `No PR, referencie a issue (Closes #${source.number}).`
          : `Vamos trabalhar na issue #${source.number} deste repositório. Leia a issue (gh ou glab, conforme o remoto) ` +
            "e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.",
        context: details ? issueContext(details, "Issue") : null,
        card: null,
      };
    case "link":
      return {
        title: t || "Nova tarefa",
        dirName: slugify(t || "tarefa"),
        branch: slugify(t || "tarefa"),
        existingBranch: false,
        prompt: `Vamos trabalhar a partir deste link: ${source.url}. Leia o conteúdo e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.`,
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
