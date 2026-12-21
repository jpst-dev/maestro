import { useEffect, useMemo, useRef, useState } from "react";
import type { Project, Session } from "../types";
import type { ChangeState, TokenInfo } from "./board";
import type { Settings } from "./storage";
import type { MeproCard } from "./mepro";
import { invoke } from "./diagnostics";
import { mergeBatches, removeRequest, revokeScope, type ReviewBatch } from "./incomingReviews";
import { listIncomingReviews, setReviewDone } from "./reviewApi";
import { keysToRead, matchesReviewTask, resolveReviewCard, reviewMatchesWork, type CardMatch } from "./reviewCard";
import type { Activity } from "./automations";
import type { ReviewItem } from "./reviewInbox";

import { confirmScope, type RuleBook } from "./automationApi";
import { mergePoll, reviewPollIds } from "./ruleRuntime";

type Context = {
  book: RuleBook | undefined;
  projects: Project[]; sessions: Session[]; settings: Settings; gitlab: TokenInfo | null | undefined;
  states: Record<string, ChangeState>; mepro: boolean; meproAccount: number;
  cardsAt: number; cards: Record<string, MeproCard>; trees: Record<string, MeproCard[]>;
  save: (ids: string[]) => void;
  opened: string | null;
  onDenied: () => void;
  open: (id:string | null) => void;
};

type Association = { key: string | null; evidence: string };
type Metadata = { cards: Record<string, MeproCard>; errors: Record<string, string> };

export function useIncomingReviews(ctx: Context) {
  const { projects, sessions, settings, gitlab, states, mepro, meproAccount, cards, trees } = ctx;
  const { gitlabUrl, meproUrl, jiraUrl, keySource } = settings;
  const options = { meproUrl, jiraUrl, keys: keySource };
  const projectPaths = JSON.stringify(projects.map(p => [p.id, p.path]));
  const source = useMemo(() => ({}), [gitlab, gitlabUrl, projectPaths, meproUrl, meproAccount, jiraUrl, keySource]);
  const activity = useMemo(() => new Map<string, Activity[]>(), [source]);
  const drafts = useMemo(() => new Map<string,string>(), [source]);
  const active = useRef(source);
  active.current = source;
  const request = useRef(0);
  const [snapshot, setSnapshot] = useState<{ source: object; batches: ReviewBatch[] }>({ source, batches: [] });
  const [loading, setLoading] = useState(false);
  const { opened, open } = ctx;
  const currentId = useRef(opened);
  currentId.current = opened;
  const [links, setLinks] = useState<Record<string, Association>>({});
  const [details, setDetails] = useState<Metadata>({ cards: {}, errors: {} });
  const selected = projects.filter(p => settings.reviewProjects?.includes(p.id)).map(p => p.id);
  const batches = snapshot.source === source ? snapshot.batches : [];
  const online = !!(meproUrl && mepro);
  useEffect(() => {
    request.current++;
    setSnapshot({ source, batches: [] });
    setLinks({});
    setDetails({ cards: {}, errors: {} });
    open(null);
    setLoading(false);
  }, [source]);

  const consult = async (ids: string[]) => {
    if (!gitlab || !ids.length || loading) return;
    const seq = ++request.current;
    ctx.save(ids);
    setLoading(true);
    const next = await listIncomingReviews(ids, gitlabUrl).catch((e): ReviewBatch[] => [{
      localProjectIds: ids, scope: null, state: "error", rows: [], checkedAt: null,
      message: String(e).includes("HTTPS") ? "Use GitLab com HTTPS na porta padrão, sem subcaminho." : "Confira a conexão com o GitLab e tente novamente.",
    }]);
    if (active.current !== source || request.current !== seq) return;
    setSnapshot({ source, batches: mergeBatches(batches, next) });
    setLoading(false);
  };

  // Manual queries and revocations always win over a pending timer.
  const { book } = ctx;
  const selection = JSON.stringify(selected);
  const generation = useMemo(() => ({}), [source, book, selection]);
  const pollGeneration = useRef(generation);
  pollGeneration.current = generation;
  const completed = useRef(0);
  const reading = useRef(false);
  const poll = useRef(async () => {});
  poll.current = async () => {
    if (!gitlab || !book || loading || reading.current) return;
    const ids = reviewPollIds(book, selected);
    if (!ids.length) return;
    const rules = book.rules.filter(rule => rule.trigger === "reviewRequested" && rule.mode === "ask" &&
      rule.projectIds.every(id => ids.includes(id)));
    const seq = request.current;
    const done = completed.current;
    const valid = () => active.current === source && seq === request.current &&
      done === completed.current && generation === pollGeneration.current;
    reading.current = true;
    try {
      for (const rule of rules) {
        const allowed = await confirmScope(book, rule);
        if (!valid()) return;
        const next = allowed ? await listIncomingReviews(rule.projectIds, gitlabUrl).catch(() => []) : [];
        if (!valid()) return;
        setSnapshot(prev => ({ source, batches: mergePoll(prev.batches, next, book, [rule]) }));
      }
    } finally {
      reading.current = false;
    }
  };
  useEffect(() => {
    if (!reviewPollIds(book, selected).length) return;
    const timer = window.setInterval(() => void poll.current(), 300_000);
    return () => window.clearInterval(timer);
  }, [source, book, selection]);

  const evidence = (id: string) => {
    const mr = batches.flatMap(b => b.rows).find(m => m.id === id);
    return JSON.stringify([mr?.sourceBranch, mr?.title, mr?.targetBranch]);
  };

  // A leitura de revisão nunca alimenta o estado das tarefas, do PDD ou de trackCard.
  const matches = batches.flatMap(batch => batch.rows.map(mr => {
    const related = sessions.filter(s => matchesReviewTask(mr, s, states[s.id]));
    const tasks = related.filter(s => s.card?.tracker !== "jira");
    const task = tasks.find(s => s.card) ?? related.find(s => s.card?.tracker === "jira") ?? null;
    const inferred = resolveReviewCard(mr, task, options, task ? states[task.id] : undefined);
    const distinct = new Set(tasks.flatMap(s => s.card ? [s.card.key] : []));
    if (distinct.size > 1) {
      inferred.state = "ambiguous";
      inferred.keys = Array.from(new Set([...inferred.keys, ...distinct]));
    }
    const link = links[mr.id];
    const cardMatch: CardMatch = link && link.evidence === evidence(mr.id)
      ? link.key ? { state: "linked", keys: [link.key] } : { state: "none", keys: [] }
      : inferred;
    return { mr, tasks, cardMatch, historyUnavailable: batch.historyUnavailable, stale: batch.state !== "complete" };
  }));
  const linked = matches.filter(m => !m.stale).map(m => m.cardMatch);
  const requestedAt = Math.max(0, ...batches.map(b => b.checkedAt ?? 0));
  const missing = keysToRead(linked, cards, online, ctx.cardsAt, requestedAt).sort().join(",");
  const checked = batches.map(b => b.checkedAt).join(",");
  useEffect(() => {
    let valid = true;
    setDetails({ cards: {}, errors: {} });
    if (!missing) return;
    const keys = missing.split(",");
    const load = async () => {
      for (let i = 0; i < keys.length && valid; i += 100) {
        const page = keys.slice(i, i + 100);
        const found: Metadata = { cards: {}, errors: {} };
        try {
          const result = await invoke<{ cards: MeproCard[] }>("mepro_cards", { keys: page });
          for (const key of page) {
            const card = result.cards.find(c => c.key === key);
            if (card) found.cards[key] = card;
            else found.errors[key] = "Card não encontrado nesta consulta.";
          }
        } catch (e) {
          const message = /limite|muitas chamadas/i.test(String(e)) ? "Limite de leituras do ME.PRO. Tente novamente mais tarde."
            : /permiss|acesso|token|conecte|403/i.test(String(e)) ? "Sem acesso ao card no ME.PRO."
            : "Não foi possível conferir o card.";
          for (const key of page) found.errors[key] = message;
        }
        if (valid) setDetails(prev => ({ cards: { ...prev.cards, ...found.cards }, errors: { ...prev.errors, ...found.errors } }));
      }
    };
    void load();
    return () => { valid = false; };
  }, [source, missing, checked]);

  const recent = requestedAt - ctx.cardsAt < 120_000 ? cards : {};
  const metadata = online ? { ...details.cards, ...recent } : {};
  const hierarchy = [...Object.values(metadata), ...Object.values(trees).flat()];
  const items: ReviewItem[] = matches.map(({ mr, tasks, cardMatch, stale, historyUnavailable }) => {
    const key = cardMatch.state === "linked" ? cardMatch.keys[0] : null;
    const works = key ? sessions.flatMap(s => s.work && (tasks.some(t => t.card?.key === key && t.work?.key === s.work?.key)
      || (metadata[key] && reviewMatchesWork(key, s.work, hierarchy))) ? [s.work.key] : []) : [];
    const projectName = projects.filter(p => mr.localProjectIds.includes(p.id)).map(p => p.name).join(" / ");
    return { ...mr, cardMatch, projectName, works, stale, historyUnavailable };
  });
  const remove = (id: string, reason: "denied" | "not_requested") => {
    if (active.current !== source) return;
    ++request.current;
    setLoading(false);
    const denied = reason === "denied";
    const update = denied ? revokeScope : removeRequest;
    setSnapshot(prev => ({ ...prev, batches: update(prev.batches, id) }));
    activity.delete(id);
    const refused = denied ? batches.find(b => b.rows.some(row => row.id === id)) : null;
    for (const row of refused?.rows ?? []) activity.delete(row.id);
    setLinks(prev => {
      const next = { ...prev };
      delete next[id];
      for (const row of refused?.rows ?? []) delete next[row.id];
      return next;
    });
    if (denied) ctx.onDenied();
    else open(null);
  };
  const current = items.find(mr => mr.id === opened);
  useEffect(() => {
    if (opened && !current) open(null);
  }, [opened, current, open]);
  const link = (id: string, key: string | null) => setLinks(prev => ({ ...prev, [id]: { key, evidence: evidence(id) } }));
  const complete = async (mr: ReviewItem) => {
    if (!mr.revision || mr.stale || mr.historyUnavailable || loading) return;
    await setReviewDone(mr.id, mr.revision, !mr.done);
    completed.current++;
    if (active.current !== source) return;
    setSnapshot(prev => ({ ...prev, batches: prev.batches.map(b => ({ ...b, rows: b.rows.map(r =>
      r.id === mr.id && r.revision === mr.revision ? { ...r, done: !mr.done, attention: null } : r) })) }));
    if (currentId.current === mr.id) open(null);
  };
  return { items, activity, drafts, selected, batches, loading, consult, remove, open, current, link, complete, options, online, metadata, errors: details.errors };
}

export type ReviewInbox = ReturnType<typeof useIncomingReviews>;
export type BoardReviews = Pick<ReviewInbox, "items" | "selected" | "batches" | "loading" | "consult" | "open">;
