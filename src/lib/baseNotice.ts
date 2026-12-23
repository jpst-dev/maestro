import type { Session } from "../types";
import type { RuleBook } from "./automationApi";
import { crOf, feedbackKey, fullSha, type ChangeRequest, type ChangeState } from "./board";
import type { BranchSummary } from "./summary";
import type { FeedbackMode } from "./feedback";
import { feedbackPolicy } from "./ruleRuntime";

export const unknownBase = "Não foi possível conferir a base";
export type BaseNotice = {
  kind: "unknown" | "behind" | "current" | "conflict";
  label: string; target: string; key?: string; pending: boolean; stale?: boolean;
};

export function explicitBase(task: Session) {
  return task.taskBase?.branch === task.branch ? task.taskBase?.target : undefined;
}

// An explicit base is usable only after a successful lookup found no MR.
export function baseScope(book: RuleBook | undefined, task: Session, state: ChangeState | undefined, checkedAt?:number) {
  if (!book?.userId || task.kind || task.opening || (state && "cr" in state && state.readOnly)) return;
  const mr = crOf(state);
  const identity = mr?.gitlab;
  if (state && "cr" in state && state.cr && (!identity || mr?.state !== "open" || mr.provider !== "gitlab" ||
    identity.role !== "self" || identity.instance !== book.base.replace(/\/+$/, "") || identity.accountId !== book.userId ||
    identity.branch !== task.branch || identity.iid !== mr.number || identity.targetBranch !== mr.targetBranch ||
    identity.headSha !== mr.headSha || !fullSha(mr.headSha))) return;
  const target = state && "cr" in state ? (mr ? mr.targetBranch : explicitBase(task)) ?? "" : "";
  const remote = identity?.projectId ?? book.baseRemotes?.[task.projectId];
  const matches = book.rules.filter(rule => {
    if (rule.trigger !== "base" || rule.mode === "off" || rule.action !== "notify" ||
        (target && rule.where.target && rule.where.target !== target)) return false;
    const index = rule.projectIds.indexOf(task.projectId);
    return index < 0 ? !!remote && rule.remoteIds.includes(remote) :
      remote == null || rule.remoteIds[index] === remote;
  });
  if (!matches.length || (target && matches.length !== 1)) return;
  // Without a destination every matching rule can only show the same unknown state.
  const rule = matches[0];
  const remoteId = remote ?? rule.remoteIds[rule.projectIds.indexOf(task.projectId)];
  // A completed local lookup can leave no MR state (e.g. detached HEAD).
  const lookupPending = state ? "loading" in state : !!task.branch && task.branch !== "HEAD" && checkedAt == null;
  return {rule, target, remoteId, lookupPending};
}

export function baseNotice(task: Session, summary: BranchSummary | null, mr: ChangeRequest | null,
  lastSeen?: ReadonlySet<string>, scope = "", previous?: BranchSummary): BaseNotice {
  const target = (mr ? mr.targetBranch : explicitBase(task)) ?? "";
  const unknown: BaseNotice = {kind:"unknown", label:unknownBase, target, pending:false};
  if (!summary || !task.branch || !target || summary.branch !== task.branch ||
      summary.base !== target || summary.baseRef !== "refs/remotes/origin/" + target ||
      !fullSha(summary.headSha) || !summary.baseSha || !fullSha(summary.baseSha) || !fullSha(summary.remoteSha) ||
      (mr && (mr.gitlab?.role !== "self" || mr.state !== "open" || mr.gitlab.branch !== task.branch ||
        (mr.conflict && mr.headSha !== summary.headSha)))) return unknown;
  const {behind, baseSha} = summary;
  if (summary.remoteSha !== baseSha) {
    const stale = {...unknown,stale:true};
    if (!previous?.counted || previous.baseSha !== baseSha || previous.remoteSha !== baseSha ||
        previous.headSha !== summary.headSha || previous.behind <= 0) return stale;
    const last = baseNotice(task,previous,mr,lastSeen,scope);
    if (!last.key) return stale;
    return {...stale, key:last.key, pending:last.pending,
      label:(mr?.conflict ? "Conflito · " : "") + "Última leitura · pelo menos " + delayLabel(previous.behind,target)};
  }
  if (!summary.counted || ![summary.ahead,behind].every(n=>Number.isSafeInteger(n) && n>=0)) return unknown;
  if (!behind && !mr?.conflict) return {kind:"current", target, label:"Base em dia", pending:false};
  const kind = mr?.conflict ? "conflict" : "behind";
  const key = noticeKey(scope,task,target,baseSha,kind);
  const delay = delayLabel(behind,target);
  const label = mr?.conflict ? (behind ? "Conflito · " + delay : "Conflito com " + target) : delay;
  return {kind, label, target, key, pending:!lastSeen?.has(key)};
}

function delayLabel(behind:number, target:string) {
  return behind + (behind === 1 ? " commit" : " commits") + " atrás de " + target;
}

export function noticeKey(scope:string, task:Session, target:string, baseSha:string, kind:"behind"|"conflict") {
  return JSON.stringify([scope, task.projectId, task.id, target, baseSha, kind]);
}

type Probe = {
  id: string; projectId: string; remoteId: number; branch: string; target: string; root: string;
};
export function baseBatches(book: RuleBook | undefined, sessions: Session[], states: Record<string, ChangeState>,
  visible: string | null) {
  const groups = new Map<string, {id:string; mode:"ask"|"auto"; probes:Probe[]; versions:string[]}>();
  if (!book?.rules.some(r => r.trigger === "base" && r.mode !== "off")) return [];
  for (const task of sessions) {
    const state = states[task.id];
    const scope = baseScope(book, task, state);
    if (!scope?.target || !task.branch || !scope.remoteId) continue;
    const {rule, target, remoteId} = scope;
    if (rule.mode === "off" || (rule.mode === "ask" && task.id !== visible)) continue;
    const batch = groups.get(rule.id) ?? {id:rule.id, mode:rule.mode, probes:[], versions:[]};
    const mr = crOf(state);
    batch.probes.push({id:task.id, projectId:task.projectId, remoteId, root:task.cwd, branch:task.branch, target});
    batch.versions.push(JSON.stringify([mr?.number, mr?.headSha, mr?.conflict, task.restarts]));
    groups.set(rule.id, batch);
  }
  return [...groups.values()];
}

export function conflictAutomation(book:RuleBook, task:Session, mr:ChangeRequest, mode:FeedbackMode) {
  if (!mr.conflict || mode !== "auto" || task.automation?.paused) return false;
  const key = feedbackKey("conflict", mr);
  return feedbackPolicy(book, task, mr.gitlab, {kind:"conflict",key}, mode).kind === "legacy";
}
