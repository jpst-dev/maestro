import { EDITION } from "./edition";
import { mergeBatches, sameScope, type ReviewBatch } from "./incomingReviews";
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

/** A partial refresh cannot replace unrelated manual queries or carry rows across accounts. */
export function mergePoll(previous: ReviewBatch[], next: ReviewBatch[], book: RuleBook, rules: Rule[]) {
  const targets = new Map(rules.flatMap(rule => rule.projectIds.map((id, i) => [id, rule.remoteIds[i]] as const)));
  const bound = new Set(targets.values());
  const rest = previous.filter(b => !b.localProjectIds.some(id => targets.has(id)) && !(b.scope && bound.has(b.scope.projectId)));
  const returned = next.flatMap(batch => batch.localProjectIds);
  if (returned.length !== targets.size || new Set(returned).size !== targets.size || next.some(({scope, localProjectIds, rows,state}) => {
      if (!localProjectIds.length || localProjectIds.some(id=>!targets.has(id))) return true;
      if (!scope) return rows.length>0 || (state!=="denied" && state!=="error");
      return scope.edition !== EDITION.id || scope.instance !== book.base.replace(/\/+$/, "") ||
        scope.userId !== book.userId || localProjectIds.some(id => targets.get(id) !== scope.projectId) ||
        rows.some(row => !sameScope(scope, row.scope));
    })) {
    return [...rest, { scope:null, localProjectIds:[...targets.keys()], state:"denied" as const,
      checkedAt:null, rows:[], message:"Confira o acesso e os projetos em Automações. Consulte os pedidos de novo." }];
  }
  return [...rest, ...mergeBatches(previous, next)];
}
