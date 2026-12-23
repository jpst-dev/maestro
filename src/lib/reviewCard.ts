import { observedCr, type ChangeState } from "./board";
import type { Session } from "../types";
import type { IncomingReview } from "./incomingReviews";
import { meproKey, type MeproCard } from "./mepro";
import type { Work } from "./work";
import { parseSource, type SourceOptions } from "./source";

export type CardMatch = { state: "none" | "suggested" | "ambiguous" | "linked"; keys: string[] };

export function parseReviewKey(input: string, options: SourceOptions) {
  if (!options.meproUrl) return null;
  try {
    const url = new URL(options.meproUrl);
    if (!["https:", "http:"].includes(url.protocol)) return null;
    if (/^https?:/i.test(input.trim()) && new URL(input).origin !== url.origin) return null;
  } catch { return null; }
  const source = parseSource(input, [], options);
  return source?.kind === "card" ? source.key : null;
}

export function matchesReviewTask(mr: IncomingReview, task: Session, state?: ChangeState) {
  const cr = observedCr(state);
  const identity = cr?.gitlab;
  return !task.kind && !task.opening && mr.localProjectIds.includes(task.projectId)
    && task.branch === mr.sourceBranch && cr?.provider === "gitlab" && cr.number === mr.iid
    && identity?.role === "other" && identity.iid === mr.iid && identity.instance === mr.scope.instance
    && identity.accountId === mr.scope.userId && identity.projectId === mr.scope.projectId && identity.branch === mr.sourceBranch;
}

export function resolveReviewCard(mr: IncomingReview, session: Session | null, options: SourceOptions, state?: ChangeState): CardMatch {
  const task = session && matchesReviewTask(mr, session, state) ? session : null;
  const explicit = task?.card && meproKey(task);
  // Os dois sistemas aceitam MW-123. Só suprimir a sugestão se há evidência neste MR.
  const jiraKey = task?.card?.tracker === "jira" ? task.card.key.toUpperCase() : null;
  const keys = new Set<string>();
  const add = (s?: string | null) => {
    const key = s && parseReviewKey(s, options);
    if (key && key !== jiraKey) keys.add(key);
  };
  add(explicit);
  for (const part of mr.sourceBranch.split("/")) {
    const key = /^([a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)?-\d+)(?!\w)/i.exec(part)?.[1];
    add(key);
  }
  add(/^ME\.PRO\s+(\S+)\s+-\s+/i.exec(mr.title)?.[1]);
  return { state: keys.size === 0 ? "none" : keys.size > 1 ? "ambiguous" : explicit && keys.has(explicit.toUpperCase()) ? "linked" : "suggested",
    keys: [...keys] };
}

export function reviewMatchesWork(key: string, work: Work, cards: MeproCard[]): boolean {
  const seen = new Set<string>();
  let at: string | null = key;
  while (at && !seen.has(at)) {
    seen.add(at);
    const card = cards.find(c => c.key === at);
    if (!card) return false;
    if (card.paiKey === work.key || card.raizKey === work.key) return true;
    at = card.paiKey;
  }
  return false;
}

export function keysToRead(matches: CardMatch[], recent: Record<string, MeproCard>, online: boolean,
  loadedAt = 0, requestedAt = 0): string[] {
  return online ? [...new Set(matches.filter(m => m.state === "linked").flatMap(m => m.keys).filter(k => !recent[k] || requestedAt - loadedAt >= 120_000))] : [];
}
