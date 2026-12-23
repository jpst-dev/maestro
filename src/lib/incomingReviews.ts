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
  suspendedReviewIds?:string[];
  rows: IncomingReview[]; checkedAt: number | null;
  loss?: "account" | "binding" | "credential" | "lookup";
  state: "complete" | "stale" | "denied" | "error"; message?: string | null; historyUnavailable?: boolean; historyWarning?: string;
};

export function unavailableReviews(ids:string[],denied=false):ReviewBatch {
  return {scope:null,localProjectIds:ids,rows:[],checkedAt:null,state:denied?"denied":"error",
    message:"Não foi possível confirmar os pedidos. Confira o acesso e os projetos e consulte de novo."};
}

export function accountLoss(ids:string[]):ReviewBatch {
  return {...unavailableReviews([...new Set(ids)],true),loss:"account",
    message:"A conta mudou ou o GitLab recusou o acesso à conta. Confira a conexão e consulte os pedidos novamente."};
}

export function identityFailure(ids:string[],reason:unknown):ReviewBatch|undefined {
  if(reason==="account_changed")return accountLoss(ids);
  if(reason==="credential_unconfirmed")return {...unavailableReviews(ids),loss:"credential",
    message:"A conta do GitLab não foi confirmada. Confira a conexão e consulte os pedidos novamente."};
}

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

export type ReviewDraftTarget = Pick<IncomingReview,"scope"|"localProjectIds"|"revision"> & {reviewId:string};

type ReviewTarget=Omit<ReviewDraftTarget,"revision">;
export type ReviewLink=ReviewTarget & Pick<IncomingReview,"title"|"sourceBranch"|"targetBranch">;

export function reviewDraftRow(saved:ReviewDraftTarget,batches:ReviewBatch[]) {
  const row=verifiedRow(saved,batches);
  return typeof row==="string" || row.revision===saved.revision ? row : "discard";
}

// Only the manual choice can span revisions. It never includes a grant or text.
export function reviewLinkRow(link:ReviewLink,batches:ReviewBatch[]) {
  const row=verifiedRow(link,batches);
  if(typeof row==="string")return row;
  return link.title===row.title && link.sourceBranch===row.sourceBranch &&
    link.targetBranch===row.targetBranch ? row : "discard";
}

function verifiedRow(saved:ReviewTarget,batches:ReviewBatch[]):IncomingReview|"discard"|"suspended" {
  // Local IDs only locate potentially affected entries. They never establish access.
  const related=batches.filter(b=>sameScope(saved.scope,b.scope) ||
    b.localProjectIds.some(id=>saved.localProjectIds.includes(id)));
  // Only a positive match for this exact scope can cover a detached
  // sibling. An authenticated denial still wins over any matching row.
  const switched=batches.some(b=>b.loss==="account" || (b.scope && b.scope.edition===saved.scope.edition &&
    b.scope.instance===saved.scope.instance && b.scope.userId!==saved.scope.userId));
  // An unresolved path alone can never keep an edit alive. A different
  // local copy must still identify this scope or await a fresh query.
  const detached=(b:ReviewBatch)=>!b.scope && (b.loss==="binding" || b.loss==="lookup");
  const candidates=related.filter(b=>sameScope(saved.scope,b.scope) || (!b.scope && !detached(b)));
  if(switched || !candidates.length || candidates.some(b=>b.state==="denied")) {
    return "discard";
  }
  const complete=related.find(b=>b.state==="complete" && sameScope(saved.scope,b.scope));
  const row=complete?.rows.find(r=>r.id===saved.reviewId && sameScope(saved.scope,r.scope));
  if(complete && !row) {
    return complete.suspendedReviewIds?.includes(saved.reviewId) ? "suspended" : "discard";
  }
  return row?.revision ? row : "suspended";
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

// Only operations completed while a listing was in flight need replay.
export type ReviewChange =
  | {kind:"suspend";id:string}
  | {kind:"remove";id:string}
  | {kind:"deny";id:string;scope:ReviewSourceId|null}
  | {kind:"clear";id:string;revision:string}
  | {kind:"complete";id:string;revision:string;done:boolean};

export function applyReviewChange(batches:ReviewBatch[],change:ReviewChange):ReviewBatch[] {
  switch(change.kind){
    case "suspend":return batches.map(batch=>{
      const row=batch.rows.find(row=>row.id===change.id);
      if(!row)return batch;
      return {...batch,rows:batch.rows.filter(item=>item!==row),
        suspendedReviewIds:[...batch.suspendedReviewIds ?? [],change.id],
        message:[batch.message,"Confirme o acesso ao pedido !"+row.iid+" com uma nova consulta."].filter(Boolean).join(" ")};
    });
    case "remove":return removeRequest(batches,change.id);
    case "deny":return revokeScope(batches,change.id,change.scope);
    case "clear":return clearReviewStatus(batches,change.id,change.revision);
    case "complete":return batches.map(batch=>({...batch,rows:batch.rows.map(row=>
      row.id===change.id && row.revision===change.revision ? {...row,done:change.done,attention:null} : row)}));
  }
}

export function mergeBatches(previous: ReviewBatch[], next: ReviewBatch[], changes:ReviewChange[]=[]) {
  if(next.some(b=>b.loss==="account"))return [accountLoss(next.flatMap(b=>b.localProjectIds))];
  const refused=next.filter(b=>b.scope && b.state==="denied");
  const merged=next.map(batch=>{
    if(refused.some(b=>sameScope(b.scope,batch.scope)))return {...batch,state:"denied" as const,rows:[]};
    // A failed cached path must not duplicate the rows of a verified copy.
    if(batch.state==="error" && next.some(b=>b.state==="complete" && sameScope(b.scope,batch.scope)))return batch;
    return mergeIncoming(previous.find(b => sameScope(b.scope, batch.scope)), batch);
  });
  return changes.reduce(applyReviewChange,merged);
}

export function removeRequest(batches: ReviewBatch[], id: string): ReviewBatch[] {
  return batches.map(batch => {
    const ended = batch.rows.find(row => row.id === id);
    if (!ended) return batch;
    return { ...batch, rows: batch.rows.filter(row => row.id !== id),
      message: [batch.message, "O pedido de revisão !" + ended.iid + " saiu da sua fila no GitLab."].filter(Boolean).join(" ") };
  });
}

export function revokeScope(batches: ReviewBatch[], id: string, scope:ReviewSourceId|null=null): ReviewBatch[] {
  return batches.map(b => sameScope(scope,b.scope) || b.rows.some(row => row.id === id) ? {
    state: "denied", localProjectIds: b.localProjectIds, scope: null, checkedAt: null, rows: [],
    message: "Não foi possível confirmar o acesso ao projeto. Consulte os pedidos de novo.",
  } : b);
}
