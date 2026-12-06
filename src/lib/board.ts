/** Quadro: em que estágio está cada sessão, pelo MR da branch no GitLab. */

export const DEFAULT_GITLAB_URL = "https://gitlab.miisy.me";

/** MR como o backend devolve (`gitlab_mr`). */
export type MergeRequest = {
  iid: number;
  title: string;
  /** opened, merged, closed, locked */
  state: string;
  draft: boolean;
  webUrl: string;
  hasConflicts: boolean;
  /** `detailed_merge_status` do GitLab. */
  mergeStatus: string;
  comments: number;
  approvedBy: string[];
  targetBranch: string;
};

export type TokenInfo = { username: string | null; name: string | null; scopes: string[]; expiresAt: string | null };

/** Situação do MR de uma sessão: carregando, sem MR, com MR ou erro. */
export type MrState = { loading: true } | { mr: MergeRequest | null } | { error: string };

export type Stage = "building" | "review" | "changes" | "approved" | "merged";

export const STAGES: { id: Stage; label: string; hint: string }[] = [
  { id: "building", label: "Construindo", hint: "Ainda sem MR aberto" },
  { id: "review", label: "Em revisão", hint: "MR aberto esperando revisão" },
  { id: "changes", label: "Ajustes pedidos", hint: "Conflito, discussões abertas ou MR em rascunho" },
  { id: "approved", label: "Aprovado", hint: "Alguém aprovou o MR" },
  { id: "merged", label: "Mergeado", hint: "MR já entrou" },
];

/** Estados do GitLab que pedem ação de quem abriu o MR. */
const NEEDS_CHANGES = new Set(["conflict", "discussions_not_resolved", "need_rebase", "requested_changes", "draft_status", "ci_must_pass"]);

export function stageOf(mr: MergeRequest | null | undefined): Stage {
  if (!mr || mr.state === "closed") return "building";
  if (mr.state === "merged") return "merged";
  if (mr.hasConflicts || mr.draft || NEEDS_CHANGES.has(mr.mergeStatus)) return "changes";
  if (mr.approvedBy.length > 0) return "approved";
  return "review";
}

/** Motivo curto de "Ajustes pedidos", para o cartão. */
export function changesReason(mr: MergeRequest): string | null {
  if (mr.hasConflicts || mr.mergeStatus === "conflict") return "Conflito";
  if (mr.mergeStatus === "discussions_not_resolved") return "Discussões abertas";
  if (mr.mergeStatus === "requested_changes") return "Mudanças pedidas";
  if (mr.mergeStatus === "need_rebase") return "Precisa de rebase";
  if (mr.draft || mr.mergeStatus === "draft_status") return "Rascunho";
  if (mr.mergeStatus === "ci_must_pass") return "Pipeline precisa passar";
  return null;
}

const DAY = 24 * 60 * 60 * 1000;

/** Dias até o token vencer (vence no fim do dia `expiresAt`, AAAA-MM-DD). */
export function daysToExpire(expiresAt: string | null, now = Date.now()): number | null {
  if (!expiresAt) return null;
  const end = Date.parse(`${expiresAt}T23:59:59`);
  if (Number.isNaN(end)) return null;
  return Math.floor((end - now) / DAY);
}

/** Aviso de vencimento a partir de 14 dias antes. */
export function expiryWarning(expiresAt: string | null, now = Date.now()): string | null {
  const days = daysToExpire(expiresAt, now);
  if (days === null || days > 14) return null;
  if (days < 0) return "O token do GitLab venceu";
  if (days === 0) return "O token do GitLab vence hoje";
  return `O token do GitLab vence em ${days} ${days === 1 ? "dia" : "dias"}`;
}
