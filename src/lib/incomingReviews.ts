import type { EditionId } from "./edition";

export type ReviewSourceId = { edition: EditionId; instance: string; userId: number; projectId: number };
export type DiffVersion = { source: string; target: string; baseSha: string; startSha: string; headSha: string };
export type IncomingReview = {
  id: string; scope: ReviewSourceId; localProjectIds: string[]; iid: number;
  title: string; author: string; url: string; sourceBranch: string; targetBranch: string;
  revision: string | null; version: DiffVersion | null; checkedAt: number;
  myApproval: "present" | "absent" | "unknown"; done: boolean;
  attention?: string | null;
  automatic?: { partial:boolean; findings?:number };
  /** O histórico foi lido mas não pôde ser salvo. Ausente se a própria leitura falhou. */
  completionUnconfirmed?: boolean;
};

export type ReviewBatch = {
  scope: ReviewSourceId | null; localProjectIds: string[];
  rows: IncomingReview[]; checkedAt: number | null;
  state: "complete" | "stale" | "denied" | "error"; message?: string | null; historyUnavailable?: boolean; historyWarning?: string;
};

export function clearReviewStatus(batches: ReviewBatch[], id: string, revision: string) {
  return batches.map(batch => {
    const row = batch.rows.find(mr => mr.id === id && mr.revision === revision);
    if (!row?.automatic) return batch;
    return { ...batch, rows: batch.rows.map(mr => mr === row ? { ...mr, automatic: undefined } : mr) };
  });
}

export function sameScope(a: ReviewSourceId | null, b: ReviewSourceId | null) {
  return !!a && !!b && a.edition === b.edition && a.instance === b.instance && a.userId === b.userId && a.projectId === b.projectId;
}

export function mergeIncoming(previous: ReviewBatch | undefined, next: ReviewBatch): ReviewBatch {
  if (!previous?.checkedAt || !sameScope(previous.scope, next.scope)) return next;
  if (next.state === "complete" && next.historyUnavailable) {
    // Só usar a memória se nem a leitura do arquivo foi possível. Uma versão nova volta à fila.
    const known = new Map(previous.rows.map(row => [row.id, row]));
    return { ...next, rows: next.rows.map(row => {
      if (row.completionUnconfirmed !== undefined || !row.revision) return row;
      const prior = known.get(row.id);
      if (!prior || prior.revision !== row.revision || !(prior.done || prior.completionUnconfirmed)) return row;
      if (prior.myApproval === "present" && row.myApproval === "absent") return row;
      return { ...row, completionUnconfirmed: true };
    }) };
  }
  if (next.state !== "error") return next;
  return { ...next, state: "stale", checkedAt: previous.checkedAt,
    rows: previous.rows.map(row => ({ ...row, localProjectIds: next.localProjectIds })) };
}

export function mergeBatches(previous: ReviewBatch[], next: ReviewBatch[]) {
  return next.map(batch => mergeIncoming(previous.find(b => sameScope(b.scope, batch.scope)), batch));
}

export function removeRequest(batches: ReviewBatch[], id: string): ReviewBatch[] {
  return batches.map(batch => {
    const ended = batch.rows.find(row => row.id === id);
    if (!ended) return batch;
    return { ...batch, rows: batch.rows.filter(row => row.id !== id),
      message: [batch.message, "O pedido de revisão !" + ended.iid + " saiu da sua fila no GitLab."].filter(Boolean).join(" ") };
  });
}

export function revokeScope(batches: ReviewBatch[], id: string): ReviewBatch[] {
  return batches.map(b => b.rows.some(row => row.id === id) ? {
    state: "denied", localProjectIds: b.localProjectIds, scope: null, checkedAt: null, rows: [],
    message: "Não foi possível confirmar o acesso ao projeto. Consulte os pedidos de novo.",
  } : b);
}
