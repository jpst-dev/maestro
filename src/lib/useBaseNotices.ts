import { useEffect, useMemo, useState } from "react";
import type { Session } from "../types";
import type { RuleBook } from "./automationApi";
import { baseBatches, baseNotice, baseScope, conflictAutomation, noticeKey } from "./baseNotice";
import { crOf, type ChangeState } from "./board";
import { invoke } from "./diagnostics";
import type { FeedbackMode } from "./feedback";
import type { BranchSummary } from "./summary";

type Batch = ReturnType<typeof baseBatches>[number];
type Response = {
  userId:number; version:number; comparisons:Record<string,BranchSummary>; temporary:string[];
};
type Reading = {
  version:string; comparison?:BranchSummary; confirmed?:BranchSummary;
  next:number; expires?:number; retry?:number;
};
const POLL_INTERVAL = 300_000;
type Cache = Map<string,Reading>;
type Refresh = Map<string,{local:number; retry:number}>;

function useComparisons(book:RuleBook | undefined, batches:Batch[], refresh:Refresh, held:boolean) {
  // A peer changing its MR must not invalidate an unchanged task or reset its timer.
  const plan = useMemo(() => {
    const versions = new Map<string,string>();
    for (const batch of batches) batch.probes.forEach((probe,i) =>
      versions.set(probe.id, JSON.stringify([batch.id,probe,batch.versions[i],refresh.get(probe.id)?.local ?? 0])));
    return {book,batches,versions,refresh,held};
  }, [book, JSON.stringify(batches), refresh, held]);
  const [result, setResult] = useState<{book:RuleBook; readings:Cache; nextRound:number}>();
  const cache = useMemo(() => {
    const readings:Cache = new Map();
    if (result?.book === plan.book && result) {
      for (const [id,r] of result.readings) if (plan.versions.get(id) === r.version) readings.set(id,r);
    }
    return readings;
  },[plan,result]);

  useEffect(() => {
    const {book,batches,versions,refresh,held} = plan;
    // Pausado, os avisos já lidos ficam, mas nada consulta sozinho.
    const waits = new Set(held ? batches.filter(b=>b.mode === "auto").flatMap(b=>b.probes.map(p=>p.id)) : []);
    if (!book || !batches.length) {
      setResult(undefined);
      return;
    }
    const nextRound = result?.book === book ? result.nextRound : 0;
    if (result && result.readings.size !== cache.size) {
      setResult({book,readings:cache,nextRound});
      return;
    }
    let live = true;
    const due = (id:string) => {
      if (waits.has(id)) return Infinity;
      const r = cache.get(id);
      if (!r || r.retry !== refresh.get(id)?.retry) return 0;
      // A one-off refresh keeps its cooldown, then rejoins the shared round.
      // A short network retry is independent of the five-minute schedule.
      return r.expires && r.next < r.expires ? r.next : Math.max(r.next,nextRound);
    };
    const next = Math.min(...Array.from(versions.keys(),due));
    if (!Number.isFinite(next)) return;
    async function poll(book:RuleBook) {
      const readings = new Map(cache);
      const start = Date.now();
      let automatic = false;
      for (const batch of batches) {
        const probes = batch.probes.filter(p=>due(p.id) <= start);
        for (let i = 0; i < probes.length; i += 100) {
          if (!live) return;
          const request = {op:"checkBase",base:book.base,userId:book.userId,expectedVersion:book.version,
            id:batch.id,probes:probes.slice(i,i + 100)};
          const response = await invoke<Response>("automation_rules",{request}).catch(()=>null);
          if (!live) return;
          const valid = response?.userId === book.userId && response.version === book.version ? response : null;
          const failed = new Set(valid?.temporary);
          const now = Date.now();
          if (batch.mode === "auto") automatic = true;
          const next = batch.mode === "auto" ? now + POLL_INTERVAL : Infinity;
          for (const {id} of request.probes) {
            const version = versions.get(id)!;
            const retry = refresh.get(id)?.retry;
            const prior = cache.get(id);
            const comparison = valid?.comparisons[id];
            // Only a typed network failure may retain a notice. Access errors clear it immediately.
            if (failed.has(id)) {
              const expires = prior?.expires ?? now + 60_000;
              readings.set(id,{...prior,version,retry,expires,next:prior?.expires ? next : now + 30_000});
            } else {
              const confirmed = comparison?.counted ? comparison : comparison ? prior?.confirmed : undefined;
              readings.set(id,{version,retry,comparison,confirmed,next});
            }
          }
        }
      }
      if (live) setResult({book,readings,
        nextRound:automatic && start >= nextRound ? Date.now() + POLL_INTERVAL : nextRound});
    }
    const timer = window.setTimeout(() => void poll(book), Math.max(100,next-Date.now()));
    return () => { live = false; window.clearTimeout(timer); };
  }, [plan,cache,result]);

  // Expiring an old label must not abort an in-flight retry.
  const [expired, expire] = useState(0);
  useEffect(() => {
    const until = Math.min(...Array.from(cache.values(),r=>r.expires && r.expires > expired ? r.expires : Infinity));
    if (!Number.isFinite(until)) return;
    const timer = window.setTimeout(()=>expire(until),Math.max(0,until-Date.now()));
    return () => window.clearTimeout(timer);
  },[cache,expired]);
  return useMemo(() => (id:string) => {
    const r = cache.get(id);
    return r?.expires && r.expires <= expired ? {...r,comparison:undefined,confirmed:undefined} : r;
  },[cache,expired]);
}

export function useBaseNotices(book:RuleBook | undefined, sessions:Session[], states:Record<string,ChangeState>,
  checkedAt:Record<string,number>, mode:FeedbackMode, visibleSession:string | null, held = false) {
  const [summary, showSummary] = useState<string | null>(null);
  const visible = summary === visibleSession ? summary : null;
  const [requests, refresh] = useState<Refresh>(new Map());
  const [seen, setSeen] = useState(new Set<string>());
  const batches = baseBatches(book,sessions,states,visible);
  const readingFor = useComparisons(book,batches,requests,held);
  const projection = useMemo(() => {
    const board = {...states};
    const details = new Map<string,BaseDetails>();
    const resolved:string[] = [];
    const combined = new Map<string,string>();
    if (book?.rules.some(rule => rule.trigger === "base" && rule.mode !== "off")) {
      for (const task of sessions) {
        const state = states[task.id];
        const scope = baseScope(book,task,state,checkedAt[task.id]);
        if (!scope || (scope.rule.mode === "ask" && visible !== task.id)) continue;
        const mr = crOf(state);
        const reading = readingFor(task.id);
        const comparison = reading?.comparison ?? null;
        const account = JSON.stringify([book.base,book.userId,scope.remoteId]);
        const notice = baseNotice(task,comparison,mr,seen,account,reading?.confirmed);
        const loading = scope.lookupPending || !!(scope.target && task.branch && scope.remoteId && !reading && !(held && scope.rule.mode === "auto"));
        const automatic = !!mr && conflictAutomation(book,task,mr,mode);
        const temporary = !!reading?.expires;
        const noBase = !!state && "cr" in state && !state.cr && !scope.target;
        details.set(task.id,{notice,comparison,loading,automatic,temporary,noBase});
        if (mr?.conflictChecked && !mr.conflict && comparison?.baseSha) {
          const key = noticeKey(account,task,scope.target,comparison.baseSha,"conflict");
          if (seen.has(key)) resolved.push(key);
        }
        if (scope.rule.mode === "auto" && notice.pending && notice.key && state && "cr" in state) {
          if (mr?.conflict && comparison?.baseSha && (reading?.confirmed?.behind ?? 0) > 0)
            combined.set(notice.key,noticeKey(account,task,scope.target,comparison.baseSha,"behind"));
          const label = temporary && !notice.stale ? "Última leitura · " + notice.label : notice.label;
          board[task.id] = {...state,baseNotice:{key:notice.key,label}};
        }
      }
    }
    return {board,details,resolved,combined};
  },[book,sessions,states,checkedAt,mode,readingFor,seen,visible,held]);
  useEffect(() => {
    if (projection.resolved.length) setSeen(previous => {
      const next = new Set(previous);
      for (const key of projection.resolved) next.delete(key);
      return next;
    });
  },[projection.resolved]);
  return {...projection, showSummary, retry:(localChange = false)=> {
    if (visible) refresh(old=>{
      const {local,retry} = old.get(visible) ?? {local:0,retry:0};
      return new Map(old).set(visible,{local:local + Number(localChange),retry:retry+1});
    });
  }, acknowledge:(key:string)=>setSeen(previous=>{
    const next = new Set(previous).add(key);
    const delay = projection.combined.get(key);
    return delay ? next.add(delay) : next;
  })};
}

export type BaseDetails = {
  notice: ReturnType<typeof baseNotice>; comparison: BranchSummary | null;
  loading: boolean; automatic: boolean; temporary:boolean; noBase:boolean;
};
