import { useEffect, useMemo, useRef, useState } from "react";
import type { TokenInfo } from "./board";
import { invoke } from "./diagnostics";
import { accountLoss, unavailableReviews, type ReviewBatch } from "./incomingReviews";
import type { Rule } from "./rulePolicy";

type Snapshot = {
  userId:number; version:number; rules:Rule[];
  reviewFailures?:ReviewBatch[];
  /** Local origin matched to a selected remote ID, 0 if distinct, null if unconfirmed. */
  baseRemotes?: Record<string, number | null>;
  cardRemotes?: Record<string, number | null>;
};
export type RuleBook = Snapshot & { base:string };
export type Change = {op:"activateBaseAuto"; id:string} | {op:"activateAuto"; id:string; profile:NonNullable<ReturnType<typeof import("./reviewSchedule").reviewProfile>>} | { op:"save"; draft:Rule } | { op:"pause" | "delete" | "activate"; id:string } | {op:"check"; id:string; targetProjectId?:string};
const empty: Snapshot = { userId:0, version:0, rules:[] };
const read = (base:string) => invoke<Snapshot>("automation_rules", { request:{ base, op:"load" } });
function change(book:RuleBook, operation:Change) {
  const { base, userId, version:expectedVersion } = book;
  return invoke<Snapshot>("automation_rules", { request:{ base, userId, expectedVersion, ...operation } });
}
/** Aplica em ordem: cada passo usa a versão que o anterior gravou. */
export async function chain<B extends { base: string }, O, D>(book: B, operations: O[], run: (book: B, op: O) => Promise<D>, done: (data: D) => void) {
  let at = book;
  for (const operation of operations) {
    const data = await run(at, operation);
    done(data);
    at = { ...at, ...data, base: book.base };
  }
}
export async function confirmScope(book:RuleBook, rule:Rule, targetProjectId?:string) {
  const result = await change(book,{op:"check",id:rule.id,targetProjectId}).catch(()=>null);
  return !!result && !result.reviewFailures && result.userId===book.userId && result.version===book.version;
}

export async function checkReviewScope(book:RuleBook,rule:Rule) {
  const result = await change(book,{op:"check",id:rule.id}).catch(e=>{
    if(e==="credential_unconfirmed" || e==="account_changed")throw e;
    return null;
  });
  if(!result || result.version!==book.version)return [unavailableReviews(rule.projectIds)];
  if(result.userId!==book.userId)return [accountLoss(rule.projectIds)];
  return result.reviewFailures;
}

type RuleLoad = { data?: Snapshot; error?: string };

async function loadRules(base: string, account: "connected" | "failed" | "disconnected"): Promise<RuleLoad> {
  if (account === "connected") {
    try {
      return { data: await read(base) };
    } catch {
      // Owner verification or local storage may have failed. Never assume an empty book.
    }
  }
  const inactive = await invoke<boolean>("automation_rules_inactive").catch(() => false);
  if (account === "disconnected") {
    return inactive === true ? { data:empty } : {
      error:"GitLab desconectado. Reconecte a conta para conferir as regras locais. Os efeitos das automações estão suspensos.",
    };
  }
  const reason = account === "failed" ? "A conta do GitLab não foi confirmada." : "Não foi possível carregar as regras.";
  return inactive === true
    ? { data:empty, error:reason + " Nenhuma regra ativa encontrada. Preferências globais mantidas." }
    : { error:reason + " Efeitos das automações suspensos até conferir as regras locais." };
}

export function useRules(gitlab:TokenInfo | null | undefined, base:string, accountFailed: boolean, recheck: () => void, connectionLost:(reason:unknown)=>void, hasReviewProjects:boolean) {
  const [retry,setRetry] = useState(0);
  const source = useMemo(()=>({gitlab, base, accountFailed}),[gitlab,base,accountFailed,retry]);
  const current = useRef(source);
  current.current = source;
  const [cache,setCache] = useState<RuleLoad & { source:typeof source }>();
  useEffect(()=>{
    if (source.gitlab === undefined && !source.accountFailed) return;
    const account = source.accountFailed ? "failed" : source.gitlab ? "connected" : "disconnected";
    let live=true;
    void loadRules(source.base, account).then(result => {
      if (live) setCache({ source, ...result });
    });
    return ()=>{ live=false; };
  },[source]);
  const snapshot = cache?.source === source ? cache.data : undefined;
  const book = useMemo(()=>snapshot && { ...snapshot, base },[snapshot,base]);
  const mutate = async (...operations:Change[]) => {
    if (!book?.userId || source!==current.current) throw Error("Confira a conta do GitLab.");
    await chain(book, operations, (at, operation) => change(at, operation).catch(e=>{
      if(source===current.current)connectionLost(e);
      if(e==="credential_unconfirmed")throw hasReviewProjects
        ? "Alteração não confirmada. Confira a conexão com o GitLab. Na página de MRs, em Para você revisar, escolha Tentar novamente."
        : "Alteração não confirmada. Confira a conexão com o GitLab e tente novamente.";
      if(e==="account_changed")throw "Alteração não confirmada. A conta mudou ou o GitLab recusou o acesso. Reabra Automações.";
      throw e;
    }), data => {
      if (source!==current.current || book.userId!==data.userId) {
        if(source===current.current)connectionLost("account_changed");
        throw "Alteração não confirmada. A conta mudou. Reabra Automações.";
      }
      setCache({source,data});
    });
  };
  return { book, error:cache?.source===source ? cache.error : undefined,
    reload:() => {
      if (accountFailed || gitlab === null) recheck();
      setRetry(n => n + 1);
    }, mutate, saveDefinition:(draft:Rule)=>mutate({op:"save",draft}) };
}
export type RuleController = ReturnType<typeof useRules>;
