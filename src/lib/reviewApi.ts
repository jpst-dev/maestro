import type { FileContent, Cleanup, LocalEnvironment, Preview, Reader } from "./reviewInvestigation";
import type { Draft, Outcome, Prepared } from "./reviewPublication";
import { questionError, type Target, type Requirement } from "./reviewConversation";
import { ReviewError, type Position, type ReviewRun, type ReviewSnapshot } from "./reviewSession";
import { invoke } from "./diagnostics";
import type { ReviewBatch } from "./incomingReviews";

export function listIncomingReviews(projectIds: string[], gitlabUrl: string) {
  return invoke<ReviewBatch[]>("list_incoming_reviews", { projectIds, gitlabUrl });
}

export function setReviewDone(id: string, revision: string, done: boolean) {
  return invoke<void>("set_review_done", { id, revision, done });
}

async function review<T>(command:string, args:Record<string,unknown>) {
  try { return await invoke<T>(command, args); }
  catch (e) { throw new ReviewError(typeof e === "string" ? e : "incomplete"); }
}
export async function readReviewDiff(id:string, revision:string) {
  const snapshot = await review<ReviewSnapshot>("read_review_diff", { id, revision });
  if (snapshot.id !== id || snapshot.revision !== revision) throw new ReviewError("changed");
  return snapshot;
}
export function previewRequirement(mr:Target & {title:string}, key:string, action:"check"|"preview"|"review"|"project", stamp?:string) {
  const { id,revision,title } = mr;
  return review<Requirement | null>("review_requirement",{id,revision,title,key,action,stamp}).then(card=>{
    if (card===null && action==="check") return null;
    if (!card || card.id!==id || card.revision!==revision || card.key!==key) throw new ReviewError("context_changed");
    return card;
  });
}
export async function revokeContext(grantId:string) {
  await review<void>("revoke_review_context",{grantId});
  window.dispatchEvent(new CustomEvent("review-context-revoked",{detail:grantId}));
}
export const clearHistory = ({id,revision}:Target,previous:boolean) => review<void>("clear_review_history",{id,revision,previous});

export function askReview(data:ReviewSnapshot,runId:string,question:string,card:Requirement | null) {
  if (questionError(question)) return Promise.reject(new ReviewError("question"));
  return analyzeReview(data,runId,card,question);
}
export async function analyzeReview(data:ReviewSnapshot, runId:string, card:Requirement | null=null, question?:string) {
  const { id, revision, receipt:stamp } = data;
  if (card && (!card.grant || card.id!==id || card.revision!==revision)) throw new ReviewError("context_changed");
  const ref = card ? { key:card.key, stamp:card.stamp, grant:card.grant } : null;
  const request = question || ref ? {request:{question,card:ref}} : {};
  const run = await review<ReviewRun>("analyze_review", { id, revision, stamp, profileId:"review", runId, ...request });
  if (run.card?.key!==card?.key || run.card?.grant!==card?.grant || run.turn?.question!==question ||
    (question && !run.turn?.answer)) throw new ReviewError("changed");
  if (run.id !== runId || run.reviewId !== id || run.revision !== revision) throw new ReviewError("changed");
  return run;
}
export function cancelReviewRun(runId:string) {
  return review<void>("cancel_review_run", { runId });
}

export function prepareDiscussions(run:ReviewRun,versionId:number,card:Requirement|null,drafts:Draft[],restore?:Position[]) {
  const reference=run.card && card ? { key:card.key, stamp:card.stamp, grant:card.grant } : null;
  const target={id:run.reviewId,revision:run.revision,versionId,runId:run.id,card:reference};
  return review<Prepared>("prepare_discussions",{target,drafts,restore});
}
export const discardDiscussions=(previewId:string)=>review<void>("discard_discussions",{previewId});
export const publishDiscussions=(previewId:string)=>review<Outcome[]>("publish_discussions",{previewId});

export const prepareInvestigation=(id:string,revision:string)=>review<Preview | {missingSource:string}>("prepare_investigation",{id,revision});
export const startInvestigation=(previewId:string)=>review<Reader>("start_investigation",{previewId});
export const readInvestigation=(investigationId:string,path:string)=>review<FileContent>("read_investigation",{investigationId,path});
export const discardInvestigation=(token:string)=>review<void>("discard_investigation",{token});
export const localInvestigations=()=>review<LocalEnvironment[]>("local_investigations",{});
export const requestCleanup=(investigationId:string)=>review<Cleanup>("request_cleanup",{investigationId});
export const confirmCleanup=(token:string)=>review<void>("confirm_cleanup",{token});
