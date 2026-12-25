/**
 * Arquivar e limpar: depois que o PR/MR de uma sessão entra, um clique fecha a
 * sessão, remove a worktree e apaga a branch local, sem apagar nada que ainda
 * não esteja em outro lugar. Fica um registro simples para consultar depois.
 */
import type { Session } from "../types";
import { crKind, crRef, type ChangeRequest } from "./board";
import { isLossy, safetyLines, type Safety, type SafetyLine } from "./safety";

export type ArchiveDecision = "retry" | "skip";
export class ArchiveScriptError extends Error {
  constructor(readonly outcome: "failed" | "timeout", message: string) {
    super(message);
  }
}

/** Resultado de `branch_check`: o que a branch local tem fora do PR. */
export type BranchCheck = { exists: boolean; extra: number; commits: string[] };

/** Sessão arquivada, como fica guardada (só o que serve para consultar). */
export type ArchivedSession = {
  id: string;
  projectId: string;
  /** Nome do projeto na hora, para a lista não depender dele existir. */
  projectName: string;
  title: string;
  branch: string | null;
  card: Session["card"];
  pr: { kind: "PR" | "MR"; ref: string; url: string; title: string } | null;
  summary: string | null;
  /** Tempo trabalhado pelo Claude (ms). */
  workedMs: number | null;
  /** Conversa do Claude Code, para achar o histórico depois. */
  claudeSession: string | null;
  archivedAt: number;
  /** O que a limpeza fez com a worktree e a branch. */
  worktree: "removed" | "kept" | "none";
  branchState: "deleted" | "kept" | "none";
  /** Por que algo foi mantido, em uma linha. */
  note: string | null;
};

/** Quantas sessões arquivadas ficam guardadas (as mais antigas saem). */
export const ARCHIVE_LIMIT = 300;

/** Só sessões com PR/MR mergeado oferecem "Arquivar e limpar". */
export const canArchive = (s: Pick<Session, "kind">, cr: ChangeRequest | null) => s.kind !== "maestro" && cr?.state === "merged";

export type Step = { done: boolean; text: string; detail?: SafetyLine[] | string[] };

export type ArchivePlan = {
  removeWorktree: boolean;
  deleteBranch: boolean;
  steps: Step[];
  /** O que fica de pé e por quê, para o registro. */
  note: string | null;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * O que o arquivamento vai fazer. A worktree só sai se nada se perder (sem
 * alterações, commits soltos ou arquivos locais e com a conferência completa);
 * a branch só sai se tudo nela estiver no PR. Nunca força nada.
 */
export function archivePlan(s: Pick<Session, "worktreePath" | "branch">, safety: Safety | null, branch: BranchCheck | null, keepReason?: string): ArchivePlan {
  const steps: Step[] = [{ done: true, text: "Fecha a sessão. A conversa do Claude fica salva." }];
  const notes: string[] = [];
  let removeWorktree = false;
  if (s.worktreePath && keepReason) {
    steps.push({ done: false, text: "Mantém a pasta da worktree", detail: [keepReason] });
    notes.push(keepReason);
  } else if (s.worktreePath && safety) {
    const blocked = isLossy(safety) || safety.errors.length > 0 || !safety.localFilesComplete;
    removeWorktree = !blocked;
    if (removeWorktree) steps.push({ done: true, text: "Remove a pasta da worktree" });
    else {
      const risks = safetyLines(safety).filter((l) => l.level === "loss" || l.text.startsWith("Não deu") || l.text.startsWith("Os arquivos"));
      steps.push({ done: false, text: "Mantém a worktree: ela tem algo que se perderia", detail: risks });
      notes.push("a worktree tinha algo que se perderia");
    }
  }
  // A branch só sai junto com a worktree: com a pasta de pé ela continua em uso.
  let deleteBranch = false;
  if (s.worktreePath && s.branch && branch?.exists) {
    if (!removeWorktree) {
      steps.push({ done: false, text: `Mantém a branch local ${s.branch}, que continua na worktree` });
    } else if (branch.extra > 0) {
      steps.push({ done: false, text: `Mantém a branch local ${s.branch}: ${plural(branch.extra, "commit ficou", "commits ficaram")} fora do PR`, detail: branch.commits });
      notes.push(`${plural(branch.extra, "commit", "commits")} fora do PR`);
    } else {
      deleteBranch = true;
      steps.push({ done: true, text: `Apaga a branch local ${s.branch}` });
    }
  } else if (!s.worktreePath && s.branch) {
    steps.push({ done: false, text: `Mantém a branch ${s.branch}: a sessão roda na pasta principal do projeto` });
  }
  return { removeWorktree, deleteBranch, steps, note: notes.length ? notes.join("; ") : null };
}

/** Registro guardado ao arquivar. */
export function toArchived(
  s: Session,
  projectName: string,
  cr: ChangeRequest | null,
  done: { worktree: ArchivedSession["worktree"]; branch: ArchivedSession["branchState"]; note: string | null },
  now = Date.now(),
): ArchivedSession {
  return {
    id: s.id,
    projectId: s.projectId,
    projectName,
    title: s.title,
    branch: s.branch,
    card: s.card ?? null,
    pr: cr ? { kind: crKind(cr.provider), ref: crRef(cr), url: cr.webUrl, title: cr.title } : null,
    summary: s.summary ?? null,
    workedMs: s.workedMs ?? null,
    claudeSession: s.claudeSession ?? null,
    archivedAt: now,
    worktree: done.worktree,
    branchState: done.branch,
    note: done.note,
  };
}

/** Novo registro na frente; o mesmo id não se repete e a lista tem limite. */
export function addArchived(list: ArchivedSession[], entry: ArchivedSession): ArchivedSession[] {
  return [entry, ...list.filter((a) => a.id !== entry.id)].slice(0, ARCHIVE_LIMIT);
}

/** Lista guardada no disco, ignorando o que não tem a forma certa. */
export function readArchived(saved: unknown): ArchivedSession[] {
  if (!Array.isArray(saved)) return [];
  return saved.filter((a): a is ArchivedSession => !!a && typeof a === "object" && typeof a.id === "string" && typeof a.title === "string" && typeof a.archivedAt === "number");
}

/** Busca por título, projeto, branch, card ou número do PR. */
export function filterArchived(list: ArchivedSession[], query: string): ArchivedSession[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((a) =>
    [a.title, a.projectName, a.branch, a.card?.key, a.pr?.ref, a.pr?.title, a.summary].some((v) => v?.toLowerCase().includes(q)),
  );
}

/** "Hoje", "Ontem", "Esta semana", depois mês e ano, para agrupar a lista. */
export function archiveGroup(at: number, now = Date.now()): string {
  const day = (t: number) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff <= 0) return "Hoje";
  if (diff === 1) return "Ontem";
  if (diff < 7) return "Nesta semana";
  const label = new Date(at).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Linha curta do que foi limpo: "worktree e branch removidas", etc. */
export function cleanupText(a: Pick<ArchivedSession, "worktree" | "branchState">): string {
  const wt = a.worktree === "removed" ? "worktree removida" : a.worktree === "kept" ? "worktree mantida" : null;
  const br = a.branchState === "deleted" ? "branch local apagada" : a.branchState === "kept" ? "branch local mantida" : null;
  return [wt, br].filter(Boolean).join(" · ") || "só a sessão fechada";
}
