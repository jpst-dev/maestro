import { EDITION } from "./edition";
import { accountLoss, mergeBatches, sameScope, unavailableReviews, type ReviewBatch, type ReviewChange } from "./incomingReviews";
import type { Rule } from "./rulePolicy";
import type { Session } from "../types";
import type { GitlabIdentity } from "./board";
import { automationFor, type Feedback, type FeedbackMode } from "./feedback";
import type { RuleBook } from "./automationApi";
import { resolveEffect, type RuleEvent } from "./rulePolicy";

type Identity = Pick<GitlabIdentity,"accountId"|"projectId"|"branch"|"role"|"instance">;
function decide(book:RuleBook | undefined, s:Session, mr:Identity | undefined, event:Pick<RuleEvent,"trigger"|"key"|"status"|"handled">, mode:FeedbackMode) {
  if (!book) return {kind:"check"} as const;
  const sameInstance = mr?.instance === book.base.replace(/\/+$/, "");
  const active = book.rules.filter(r => r.mode === "ask" && r.trigger === event.trigger);
  const card = event.trigger === "taskFlow" || event.trigger === "qa";
  const hint = card ? book.cardRemotes?.[s.projectId] : undefined;
  if (card && active.length && !mr && book.cardRemotes && hint == null) return {kind:"check"} as const;
  if (hint && mr && active.some(r => r.remoteIds.includes(hint)) && (!sameInstance || mr.projectId !== hint)) {
    return {kind:"check"} as const;
  }
  const remoteId = mr ? (sameInstance ? mr.projectId : undefined) : hint ?? undefined;
  const candidates = active.filter(r => r.projectIds.includes(s.projectId) || (remoteId && r.remoteIds.includes(remoteId)));
  if (!candidates.length) return {kind:"legacy",mode} as const;
  if (mr && (mr.accountId!==book.userId || !sameInstance || mr.role!=="self" || mr.branch!==s.branch)) {
    return {kind:"check"} as const;
  }
  // A card can precede its MR. Its local project is bound again in Rust before any effect.
  const binding = card ? candidates.find(r => r.projectIds.includes(s.projectId)) : undefined;
  const bound = remoteId ?? binding?.remoteIds[binding.projectIds.indexOf(s.projectId)];
  return resolveEffect({...event, projectId:s.projectId, remoteId:bound, branch:s.branch ?? undefined,
    pdd:s.work?.kind==="pdd" ? s.work.key : undefined},candidates,mode);
}

export function allowsCoordinatorEvent(
  book: RuleBook, s: Session, mr: Identity | undefined, trigger: "comment" | "ci" | "qa" | "merged", key: string,
) {
  return decide(book, s, mr, {trigger, key, status:s.mepro?.status}, "auto").kind === "legacy";
}

export function feedbackPolicy(book:RuleBook | undefined, s:Session, mr:Identity | undefined, fb:Pick<Feedback,"kind"|"key">, mode:FeedbackMode) {
  if (fb.kind==="changes") return {kind:"legacy",mode} as const;
  const trigger=fb.kind==="comments"?"comment":fb.kind==="mepro"?"qa":fb.kind;
  return decide(book,s,mr,{trigger,key:fb.key,status:s.mepro?.status,handled:automationFor(s).keys.includes(fb.key)},mode);
}

export function handledInAnotherSession(
  sessions: Session[], target: Session, fb: Pick<Feedback, "key" | "kind">, identity: (s: Session) => Identity | undefined,
) {
  const mr = identity(target);
  return sessions.some(other => {
    if (other.id === target.id || (other.pendingFeedback !== fb.key && !automationFor(other).keys.includes(fb.key))) return false;
    if (fb.kind === "mepro") return target.mepro?.key != null && target.mepro.key === other.mepro?.key;
    const remote = identity(other);
    return !!mr && !!remote && mr.instance === remote.instance && mr.projectId === remote.projectId &&
      mr.accountId === remote.accountId && mr.branch === remote.branch;
  });
}

export function mergedSuggestion(book: RuleBook | undefined, s: Session, mr: Identity | undefined, state?: string) {
  if (!book || !mr || state !== "merged" || s.kind) return;
  const result = decide(book, s, mr, {trigger:"merged", key:s.id, status:s.mepro?.status}, "button");
  if (result.kind === "ask") return result.rule;
}

export function taskPolicy(book:RuleBook | undefined,s:Session,mr:Identity | undefined,status:string|undefined) {
  return decide(book,s,mr,{trigger:"taskFlow",key:s.id,status},"button");
}

export function reviewPollIds(book:RuleBook | undefined,selected:string[]) {
  const active=book?.rules.filter(r=>((r.trigger==="reviewRequested" && r.mode==="ask") || (r.action==="privateReview" && r.mode==="auto")) &&
    r.projectIds.every(id=>selected.includes(id))) ?? [];
  return [...new Set(active.flatMap(r=>r.projectIds))];
}

// Changing one row cannot invalidate evidence about the account.
export function reviewRefresh(seq:number,current:number,blockedAt:number,rowsChanged:boolean) {
  if(seq!==current)return "obsolete";
  if(seq===blockedAt)return "identity";
  return rowsChanged ? "reconcile" : "all";
}

export function strongerFailure(previous:ReviewBatch[],failure:ReviewBatch) {
  return previous.some(b=>b.loss==="account") ? previous : [failure];
}

export function accountChanged(next:ReviewBatch[],book:RuleBook) {
  return next.some(({scope,loss})=>loss==="account" || (scope && scope.edition===EDITION.id &&
    scope.instance===book.base.replace(/\/+$/, "") && scope.userId!==book.userId));
}

function outsidePoll(previous:ReviewBatch[],targets:Map<string,number>) {
  const bound = new Set(targets.values());
  return previous.flatMap(batch => {
    if (batch.scope && bound.has(batch.scope.projectId)) return [];
    const localProjectIds = batch.localProjectIds.filter(id => !targets.has(id));
    // An account change invalidates the old queue once. Unchecked projects
    // remain hidden without invalidating new drafts on every partial poll.
    if (batch.loss==="account") return localProjectIds.length ? [unavailableReviews(localProjectIds,true)] : [];
    if (localProjectIds.length === batch.localProjectIds.length) return [batch];
    // A failed manual refresh may cover projects outside this rule.
    return !batch.scope && localProjectIds.length ? [{...batch,localProjectIds}] : [];
  });
}

// Validate once before updating access. Only the returned merge runs inside React.
export function preparePoll(next:ReviewBatch[],book:RuleBook,rules:Rule[],confirm?:(batches:ReviewBatch[])=>void)
    :(previous:ReviewBatch[],changes?:ReviewChange[])=>ReviewBatch[] {
  const targets = new Map(rules.flatMap(rule => rule.projectIds.map((id, i) => [id, rule.remoteIds[i]] as const)));
  if(accountChanged(next,book))
    return previous=>[accountLoss([...previous.flatMap(b=>b.localProjectIds),...targets.keys()])];
  // A verified scope for a different project proves a detached local
  // binding. Keep it out of the rule and never display its rows.
  next=next.flatMap((batch):ReviewBatch[]=>{
    const {scope,localProjectIds,rows}=batch;
    if(!scope || scope.edition!==EDITION.id || scope.userId!==book.userId ||
        scope.instance!==book.base.replace(/\/+$/, "") || rows.some(row=>!sameScope(scope,row.scope)) ||
        !localProjectIds.length || localProjectIds.some(id=>!targets.has(id)))return [batch];
    const detached=localProjectIds.filter(id=>targets.get(id)!==scope.projectId);
    if(!detached.length)return [batch];
    const matched=localProjectIds.filter(id=>targets.get(id)===scope.projectId);
    return [{...unavailableReviews(detached,true),loss:"binding"},...(matched.length?[unavailableReviews(matched,batch.state==="denied")]:[])];
  });
  const returned = next.flatMap(batch => batch.localProjectIds);
  if (returned.length !== targets.size || new Set(returned).size !== targets.size || next.some(({scope, localProjectIds, rows,state}) => {
      if (!localProjectIds.length || localProjectIds.some(id=>!targets.has(id))) return true;
      if (!scope) return rows.length>0 || (state!=="denied" && state!=="error");
      return scope.edition !== EDITION.id || scope.instance !== book.base.replace(/\/+$/, "") ||
        scope.userId !== book.userId || localProjectIds.some(id => targets.get(id) !== scope.projectId) ||
        rows.some(row => !sameScope(scope, row.scope));
    })) {
    // Reject the entire response for display. A partial failure must not turn
    // into an access revocation for every other project covered by the rule.
    const refused = [...targets.keys()].filter(id=>next.some(b=>b.localProjectIds.includes(id) &&
      (b.state==="denied" || (b.scope && (b.scope.edition!==EDITION.id || b.scope.userId!==book.userId ||
        b.scope.instance!==book.base.replace(/\/+$/, "") || b.scope.projectId!==targets.get(id))))));
    const unknown = [...targets.keys()].filter(id=>!refused.includes(id));
    return previous=>[...outsidePoll(previous,targets), ...(refused.length?[unavailableReviews(refused,true)]:[]),
      ...(unknown.length?[unavailableReviews(unknown)]:[])];
  }
  confirm?.(next);
  return (previous,changes)=>[...outsidePoll(previous,targets), ...mergeBatches(previous,next,changes)];
}
