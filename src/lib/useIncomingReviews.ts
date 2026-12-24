import { PublicationDrafts } from "./reviewPublication";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Project, Session } from "../types";
import type { ChangeState, TokenInfo } from "./board";
import type { Settings } from "./storage";
import type { MeproCard } from "./mepro";
import { invoke } from "./diagnostics";
import { beginReviewListing, confirmRead, type PendingRead, type QuestionDraft } from "./reviewConversation";
import { reviewDraftRow, reviewLinkRow, type ReviewLink, identityFailure, applyReviewChange, type ReviewChange, mergeBatches, unavailableReviews, type ReviewBatch } from "./incomingReviews";
import { listIncomingReviews, setReviewDone } from "./reviewApi";
import { keysToRead, matchesReviewTask, resolveReviewCard, reviewMatchesWork, type CardMatch } from "./reviewCard";
import type { Activity } from "./automations";
import type { ReviewItem } from "./reviewInbox";

import { checkReviewScope, type RuleBook } from "./automationApi";
import { liveReviewCards, pollReviewRules, preservesReviewQueue, reviewGeneration, scheduleError, scheduleSummary } from "./reviewSchedule";
import { accountChanged, preparePoll, reviewPollIds, reviewRefresh, strongerFailure } from "./ruleRuntime";

type Context = {
  book: RuleBook | undefined;
  /** Automações pausadas: nenhuma consulta por regra. */
  held: boolean;
  projects: Project[]; sessions: Session[]; settings: Settings; gitlab: TokenInfo | null | undefined;
  states: Record<string, ChangeState>; mepro: boolean; meproAccount: number;
  cardsAt: number; cards: Record<string, MeproCard>; trees: Record<string, MeproCard[]>;
  save: (ids: string[]) => void;
  opened: string | null;
  onDenied: () => void;
  open: (id:string | null) => void;
};

type Association = ReviewLink & { key: string | null };
type Metadata = { cards: Record<string, MeproCard>; errors: Record<string, string> };

export function useIncomingReviews(ctx: Context) {
  const { projects, sessions, settings, gitlab, states, mepro, meproAccount, cards, trees } = ctx;
  const { gitlabUrl, meproUrl, jiraUrl, keySource } = settings;
  const options = { meproUrl, jiraUrl, keys: keySource };
  const projectPaths = JSON.stringify(projects.map(p => [p.id, p.path]));
  const source = useMemo(() => ({}), [gitlab, gitlabUrl, projectPaths, meproUrl, meproAccount, jiraUrl, keySource]);
  const activity = useMemo(() => new Map<string, Activity[]>(), [source]);
  const drafts = useMemo(() => new Map<string,QuestionDraft>(), [source]);
  const pendingReads=useMemo(()=>new Set<PendingRead>(),[source]);
  const publications = useMemo(() => new PublicationDrafts(), [source]);
  const suspended=useSyncExternalStore(publications.subscribe,publications.suspended,publications.suspended);
  useEffect(()=>{
    const revoke=(event:Event)=>{
      const grant=(event as CustomEvent<string>).detail;
      publications.revoke(grant);
      for(const [key,draft] of drafts)
        if(draft.card && (grant==="all" || grant===draft.card.grant))drafts.delete(key);
    };
    window.addEventListener("review-context-revoked",revoke);
    return ()=>window.removeEventListener("review-context-revoked",revoke);
  },[publications,drafts]);
  const active = useRef(source);
  active.current = source;
  const request = useRef(0);
  const listings=useMemo(()=>new Set<ReviewChange[]>(),[source]);
  const changeRows=(change:ReviewChange)=>{
    for(const pending of listings)pending.push(change);
    setSnapshot(prev=>prev.source===source ? {source,batches:applyReviewChange(prev.batches,change)} : prev);
  };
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

  const blocked=batches.some(b=>b.loss==="credential" || b.loss==="account");
  const [refreshed,setRefreshed]=useState<{source:object; profile:TokenInfo}>();
  const reviewAccount=refreshed?.source===source ? refreshed.profile : gitlab;
  const accountId=gitlab?.userId ?? ctx.book?.userId;
  const identityLoss=(rows:ReviewBatch[])=>rows.some(b=>b.loss==="account" ||
    (b.scope && accountId && b.scope.userId!==accountId)) ? "account_changed" :
    rows.some(b=>b.loss==="credential") ? "credential_unconfirmed" : undefined;
  // Block rows until a fresh manual query. Keep listening for stronger evidence
  // from this request, even after another operation suspended the connection.
  const blockedAt=useRef(-1);
  const connectionRequest=request.current;
  const connectionLost=(reason:unknown,seq=connectionRequest,ids=selected)=>{
    const failure=identityFailure(ids,reason);
    if(!failure)return false;
    if(active.current===source && request.current===seq){
      blockedAt.current=seq;
      setLoading(false);
      setSnapshot(prev=>({source,batches:strongerFailure(prev.source===source ? prev.batches : [],failure)}));
    }
    return true;
  };
  const consult = async (ids: string[]) => {
    if (!gitlab || !ids.length || loading) return;
    const seq = ++request.current;
    const confirm=beginReviewListing(pendingReads);
    ctx.save(ids);
    setLoading(true);
    const changes:ReviewChange[]=[];
    listings.add(changes);
    const refresh=()=>active.current===source
      ? reviewRefresh(seq,request.current,blockedAt.current,changes.length>0) : "obsolete";
    try {
      if(blocked){
        const profile=await invoke<TokenInfo|null>("gitlab_status",{baseUrl:gitlabUrl,review:true})
          .catch(e=>{throw e==="account_changed" ? e : "credential_unconfirmed";});
        if(profile===null)throw "account_changed";
        if(!profile.userId || !accountId)throw "credential_unconfirmed";
        if(profile.userId!==accountId)throw "account_changed";
        if(refresh()==="obsolete" || refresh()==="identity")return;
        setRefreshed({source,profile});
      }
      const next=await listIncomingReviews(ids,gitlabUrl);
      if(connectionLost(identityLoss(next),seq,ids))return;
      if(refresh()==="all" || refresh()==="reconcile"){
        confirm(next);
        const local=changes.slice();
        setSnapshot(prev=>({source,batches:mergeBatches(prev.batches,next,local)}));
      }
    }catch(e){
      if(connectionLost(e,seq,ids) || refresh()==="obsolete" || refresh()==="identity")return;
      if(blocked){
        connectionLost("credential_unconfirmed",seq,ids);
        return;
      }
      setSnapshot({source,batches:[{...unavailableReviews(ids),
        message:String(e).includes("HTTPS") ? "Use GitLab com HTTPS na porta padrão, sem subcaminho." : "Confira a conexão com o GitLab e tente novamente."}]});
    }finally{
      listings.delete(changes);
      if(refresh()!=="obsolete")setLoading(false);
    }
  };

  // Manual queries and revocations always win over a pending timer.
  const { book, held } = ctx;
  const paused = useRef(held);
  paused.current = held;
  const selection = JSON.stringify(selected);

  const autoKey=reviewGeneration(book);
  const generation = useMemo(() => ({}), [source, autoKey, selection]);
  const currentBook=useRef(book);
  currentBook.current=book;
  const pollGeneration = useRef(generation);
  pollGeneration.current = generation;
  const reading = useRef(false);
  const [status,setStatus]=useState<{source:object; text:string}>();
  const auto=book?.rules.filter(r=>r.mode==="auto" && r.action==="privateReview") ?? [];
  const ready=auto.length>0 && auto.every(r=>r.projectIds.every(id=>selected.includes(id)));
  const schedule=!auto.length ? undefined : held ? "Pausado. Pedidos que chegarem agora ficam para você revisar." : blocked ? "Análise suspensa. Confira a conta e consulte os pedidos novamente." : !ready ? "Análise suspensa. Confira os projetos em Para você revisar." :
    status?.source===generation ? status.text : "Aguardando a consulta de revisão…";
  const hadAuto=useRef(false);
  useEffect(()=>{
    if (hadAuto.current) void invoke("reset_review_schedule").catch(()=>{});
  },[source,selection]);
  useEffect(()=>{hadAuto.current=auto.length>0;},[book]);
  const poll = useRef(async (_initial=false) => {});
  poll.current = async (initial=false) => {
    if (!gitlab || !book || loading || blocked || paused.current || reading.current) return;
    const ids = reviewPollIds(book, selected);
    if (!ids.length) return;
    const rules = book.rules.filter(rule => rule.trigger === "reviewRequested" && rule.mode === "ask" &&
      rule.projectIds.every(id => ids.includes(id)));
    const seq = request.current;
    const changes:ReviewChange[]=[];
    const refresh=()=>reviewRefresh(seq,request.current,blockedAt.current,changes.length>0);
    // Reconcile an in-flight result, but stop before scheduling more work.
    const sameConnection = () => active.current===source && refresh()!=="obsolete" &&
      generation===pollGeneration.current && currentBook.current===book;
    const connected = () => sameConnection() && refresh()!=="identity";
    const valid = () => sameConnection() && refresh()==="all";
    const applyPoll=(next:ReviewBatch[],scope:RuleBook["rules"],confirm?:ReturnType<typeof beginReviewListing>)=>{
      if(!connected())return;
      const local=changes.slice();
      const merge=preparePoll(next,book,scope,confirm);
      setSnapshot(prev=>({source,batches:merge(prev.batches,local)}));
    };
    const stopForIdentity=(reason:unknown)=>{
      if(!sameConnection())return !!identityFailure([],reason);
      return connectionLost(reason,seq);
    };
    const stopForBatch=(next:ReviewBatch[])=>stopForIdentity(accountChanged(next,book) ?
      "account_changed" : next.some(b=>b.loss==="credential") ? "credential_unconfirmed" : undefined);
    if(accountId && accountId!==book.userId){stopForIdentity("account_changed");return;}
    listings.add(changes);
    reading.current = true;
    try {
      for (const rule of initial ? [] : rules) {
        const failures = await checkReviewScope(book, rule);
        if(failures && stopForBatch(failures))return;
        if(!valid()){
          if(failures)applyPoll(failures,[rule]);
          return;
        }
        const confirm=failures ? undefined : beginReviewListing(pendingReads);
        const next = failures ?? await listIncomingReviews(rule.projectIds, gitlabUrl).catch(e=>{
          if(identityFailure([],e))throw e;
          return [];
        });
        if(stopForBatch(next))return;
        applyPoll(next,[rule],confirm);
        if(!valid())return;
      }
      if (ready) {
        try {
          let confirm:ReturnType<typeof beginReviewListing> | undefined;
          const result=await pollReviewRules(currentBook.current ?? book,liveReviewCards(items,online),({projectId,iid})=>{
            if (!valid()) return;
            const rule=auto.find(r=>r.remoteIds.includes(projectId));
            const localId=rule?.projectIds[rule.remoteIds.indexOf(projectId)];
            const name=projects.find(p=>p.id===localId)?.name;
            setStatus({source:generation,text:"Analisando "+(name?name+" ":"")+"!"+iid+" em privado…"});
          },()=>{
            if(!valid())return false;
            confirm=beginReviewListing(pendingReads);
            return true;
          });
          if (result && !stopForBatch(result.batches) && connected()) {
            setStatus({source:generation,text:scheduleSummary(result.summary)});
            applyPoll(result.batches,auto,confirm);
          }
        } catch (e) {
          if(stopForIdentity(e) || !connected())return;
          setStatus({source:generation,text:scheduleError(e)});
          if (!preservesReviewQueue(e)) {
            const targets=[...new Set(auto.flatMap(r=>r.projectIds))];
            const failed=unavailableReviews(targets,String(e)==="denied");
            applyPoll([failed],auto);
          }
        }
      }
    } catch(e) {
      if(!stopForIdentity(e))throw e;
    } finally {
      listings.delete(changes);
      reading.current = false;
      if (pollGeneration.current!==generation) void poll.current(true);
    }
  };
  useEffect(() => {
    if (held || !reviewPollIds(book, selected).length) return;
    if (ready) void poll.current(true);
    const timer = window.setInterval(() => void poll.current(), 300_000);
    return () => window.clearInterval(timer);
  }, [generation, held, JSON.stringify(reviewPollIds(book, selected))]);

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
    const cardMatch: CardMatch = link && reviewLinkRow(link,batches)===mr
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
  useLayoutEffect(()=>{
    publications.reconcile(batches);
    for(const [key,draft] of drafts){
      const row=reviewDraftRow(draft,batches);
      if(row==="discard")drafts.delete(key);
      else if(row!=="suspended")draft.localProjectIds=row.localProjectIds;
    }
    setLinks(previous=>{
      let next=previous;
      for(const [id,link] of Object.entries(previous)){
        const row=reviewLinkRow(link,batches);
        if(row==="suspended")continue;
        if(row==="discard"){
          if(next===previous)next={...previous};
          delete next[id];
        }else if(row.localProjectIds!==link.localProjectIds){
          if(next===previous)next={...previous};
          next[id]={...link,localProjectIds:row.localProjectIds};
        }
      }
      return next;
    });
    if(blocked){
      activity.clear();
      setDetails({cards:{},errors:{}});
    }
  },[publications,batches,activity,drafts,blocked]);
  const remove = (id: string, reason: "denied" | "not_requested") => {
    if (active.current !== source) return;
    const denied = reason === "denied";
    const refused = denied ? batches.find(b => b.rows.some(row => row.id === id)) : null;
    changeRows(denied ? {kind:"deny",id,scope:refused?.scope ?? null} : {kind:"remove",id});
    const affected=new Set([id,...(refused?.rows.map(row=>row.id) ?? [])]);
    for(const target of affected){
      activity.delete(target);
      publications.remove(target);
    }
    for(const [key,draft] of drafts)if(affected.has(draft.reviewId))drafts.delete(key);
    setLinks(prev => {
      const next = { ...prev };
      delete next[id];
      for (const row of refused?.rows ?? []) delete next[row.id];
      return next;
    });
    if(currentId.current && affected.has(currentId.current)){
      if(denied)ctx.onDenied();
      else open(null);
    }
  };
  // Leaving the screen cancels display, not evidence of lost access. A newer
  // verified opening or an accepted listing supersedes the earlier read.
  const watchAccess=({id,scope}:ReviewItem,onSuperseded:()=>void)=>{
    const ticket={id,scope,projectConfirmed:false};
    pendingReads.add(ticket);
    return {
      finish:()=>pendingReads.delete(ticket),
      confirm:()=>confirmRead(pendingReads,ticket),
      refused:(code:string)=>{
        if(code!=="denied" && code!=="not_requested")return false;
        if(active.current!==source)return true;
        if(!pendingReads.has(ticket)){
          // A listing proves neither the diff nor the outcome of a local action.
          onSuperseded();
          return true;
        }
        // Success on a sibling proves the project, not access to this MR.
        if(code==="denied" && ticket.projectConfirmed){
          activity.delete(id);
          changeRows({kind:"suspend",id});
        }else remove(id,code);
        return true;
      },
    };
  };
  const current = items.find(mr => mr.id === opened);
  useEffect(() => {
    if (opened && !current) open(null);
  }, [opened, current, open]);
  const link = (id: string, key: string | null) => {
    const mr=items.find(item=>item.id===id);
    if(!mr || !mr.revision || mr.stale)return;
    publications.remove(id);
    for(const [draftKey,entry] of drafts)if(entry.reviewId===id && entry.card)drafts.delete(draftKey);
    void invoke("clear_review_link",{id}).catch(()=>{});
    setLinks(prev => ({ ...prev, [id]: { key, reviewId:id,
      title:mr.title,sourceBranch:mr.sourceBranch,targetBranch:mr.targetBranch,
      scope:mr.scope,localProjectIds:mr.localProjectIds } }));
  };
  const [historyEpoch,resetHistory]=useState(0);
  const historyCleared = (mr: ReviewItem, previous: boolean, late:boolean) => {
    const revision = mr.revision;
    if (!revision || active.current !== source) return;
    // A committed deletion also invalidates snapshots opened while the writer was busy.
    if(late && currentId.current===mr.id)resetHistory(value=>value+1);
    if(previous)return;
    publications.remove(mr.id,revision);
    changeRows({kind:"clear",id:mr.id,revision});
  };
  const complete = async (mr: ReviewItem) => {
    if (!mr.revision || mr.stale || mr.historyUnavailable || loading) return;
    await setReviewDone(mr.id, mr.revision, !mr.done);
    if (active.current !== source) return;
    changeRows({kind:"complete",id:mr.id,revision:mr.revision,done:!mr.done});
    if (currentId.current === mr.id) open(null);
  };
  return { schedule, historyEpoch, watchAccess, connectionLost, reviewAccount, suspended, items, activity, drafts, publications, selected, batches, loading, consult, remove, open, current, link, complete, historyCleared, options, online, metadata, errors: details.errors };
}

export type ReviewInbox = ReturnType<typeof useIncomingReviews>;
export type BoardReviews = Pick<ReviewInbox, "items" | "selected" | "batches" | "loading" | "consult" | "open"> & {suspended?:boolean};
