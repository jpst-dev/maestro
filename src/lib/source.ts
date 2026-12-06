import { slugify } from "./projects";

/**
 * De onde a tarefa nasce (campo "Criar a partir de", opcional):
 * - card: chave ou link de um card do ME.PRO (PF-123, MW-91140, PF-MW-91140…)
 * - branch: uma branch que já existe no repositório
 * - issue: #123 (issue do GitHub/GitLab do repositório)
 * - link: qualquer outro endereço (MR, issue, página)
 * - name: texto livre, vira o nome da tarefa
 */
export type Source =
  | { kind: "card"; key: string }
  | { kind: "branch"; branch: string }
  | { kind: "issue"; number: number }
  | { kind: "link"; url: string }
  | { kind: "name"; text: string };

const CARD_KEY = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)?-\d+$/i;

export const DEFAULT_MEPRO_URL = "https://me.pro.mercadoe.rocks";

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
}

export function parseSource(input: string, branches: string[], meproUrl = DEFAULT_MEPRO_URL): Source | null {
  const text = input.trim();
  if (!text) return null;

  if (/^https?:\/\//i.test(text)) {
    const host = hostOf(text);
    const last = text.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() ?? "";
    if (host && host === hostOf(meproUrl) && CARD_KEY.test(last)) return { kind: "card", key: last.toUpperCase() };
    return { kind: "link", url: text };
  }

  const issue = /^#(\d+)$/.exec(text);
  if (issue) return { kind: "issue", number: Number(issue[1]) };

  const branch = branches.find((b) => b === text) ?? branches.find((b) => b === `origin/${text}`);
  if (branch) return { kind: "branch", branch };

  if (CARD_KEY.test(text)) return { kind: "card", key: text.toUpperCase() };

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
  card: { key: string; url: string } | null;
};

export function planTask(title: string, source: Source | null, meproUrl = DEFAULT_MEPRO_URL): TaskPlan {
  const t = title.trim();
  switch (source?.kind) {
    case "card": {
      const key = source.key;
      const suffix = t ? `-${slugify(t)}` : "";
      return {
        title: t ? `${key} · ${t}` : key,
        dirName: `${key}${suffix}`,
        branch: `feature/${key}${suffix}`,
        existingBranch: false,
        prompt:
          `Vamos trabalhar no card ${key} do ME.PRO${t ? ` (${t})` : ""}. ` +
          "Leia o card pelo MCP do ME.PRO (getIssue; vínculos e filhos se ajudarem) e me traga um resumo do que precisa ser feito e um plano curto. " +
          "Não altere código nem o status do card antes de eu confirmar. " +
          `Nos commits, use a mensagem no formato "ME.PRO ${key} - descrição".`,
        card: { key, url: cardUrl(key, meproUrl) },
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
        card: null,
      };
    }
    case "issue":
      return {
        title: t || `Issue #${source.number}`,
        dirName: `issue-${source.number}${t ? `-${slugify(t)}` : ""}`,
        branch: `issue-${source.number}${t ? `-${slugify(t)}` : ""}`,
        existingBranch: false,
        prompt:
          `Vamos trabalhar na issue #${source.number} deste repositório. Leia a issue (gh ou glab, conforme o remoto) ` +
          "e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.",
        card: null,
      };
    case "link":
      return {
        title: t || "Nova tarefa",
        dirName: slugify(t || "tarefa"),
        branch: slugify(t || "tarefa"),
        existingBranch: false,
        prompt: `Vamos trabalhar a partir deste link: ${source.url}. Leia o conteúdo e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.`,
        card: null,
      };
    default: {
      const name = t || (source?.kind === "name" ? source.text : "") || "Nova sessão";
      return { title: name, dirName: slugify(name), branch: slugify(name), existingBranch: false, prompt: null, card: null };
    }
  }
}

export const SOURCE_HINT: Record<Source["kind"], string> = {
  card: "Card do ME.PRO",
  branch: "Branch existente",
  issue: "Issue do repositório",
  link: "Link",
  name: "Nome da tarefa",
};
