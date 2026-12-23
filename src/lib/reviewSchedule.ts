import { listen } from "@tauri-apps/api/event";
import type { ReviewItem } from "./reviewInbox";
import type { Settings } from "./storage";
import type { ReviewBatch } from "./incomingReviews";
import type { RuleBook } from "./automationApi";
import { invoke } from "./diagnostics";

export function reviewProfile(settings: Pick<Settings,"agentProfiles"|"model"|"effort">) {
  const p=settings.agentProfiles.find(entry=>entry.id==="review");
  return p ? { id:p.id, instructions:p.instructions, model:p.model || settings.model, effort:p.effort || settings.effort } : null;
}

type Summary = { used:number; baseline:boolean; manual:number; uncovered?:number; finished:number; failed:number };
export function scheduleSummary(s:Summary) {
  const notes=[s.used+" de 3 usos automáticos de modelo hoje"];
  if (s.baseline) notes.push("Pedidos anteriores ficam para revisão manual");
  if (s.finished) notes.push("Análises privadas concluídas nesta consulta: "+s.finished);
  if (s.manual) notes.push("Para revisão manual: "+s.manual);
  if (s.uncovered) notes.push("Faltou confirmar todos os projetos da regra. Eventos mantidos para revisão manual sem uso de modelo — "+s.uncovered);
  if (s.failed) notes.push("Não foi possível concluir a conferência. Consulte a página de MRs.");
  return notes.join(" · ");
}
export function liveReviewCards(rows:Pick<ReviewItem,"id"|"cardMatch"|"stale">[],online:boolean) {
  return Object.fromEntries(rows.filter(r=>online && !r.stale && r.cardMatch.state==="linked" && r.cardMatch.keys.length===1)
    .map(r=>[r.id,r.cardMatch.keys[0]]));
}
export function reviewGeneration(book:RuleBook|undefined) {
  return JSON.stringify([book?.base,book?.userId,book?.rules.filter(r=>r.mode==="auto" && r.action==="privateReview").map(r=>[r.id,r.version])]);
}

export function preservesReviewQueue(reason: unknown) {
  return ["profile_changed","consent_changed","storage","busy","clock"].includes(String(reason));
}

export function scheduleError(reason:unknown) {
  switch(reason) {
    case "credential_unconfirmed":case "account_changed":return "Análise suspensa. Confira a conta e consulte os pedidos novamente.";
    case "profile_changed":return "Análise suspensa. Confira o perfil Revisar e a versão do Claude Code. Desligue a regra e ative de novo.";
    case "consent_changed":return "Análise suspensa. O perfil ou o projeto mudou. Confira o alcance, desligue a regra e ative de novo.";
    case "storage":return "A agenda local não pôde ser lida ou salva. Preserve os arquivos e confira as permissões da pasta do Maestro. Use a revisão manual.";
    case "busy":return "A agenda local está em uso. Mantivemos os pedidos até a próxima consulta.";
    case "clock":return "O relógio está atrás da data registrada na agenda. Confira a data do computador. Até lá, use a revisão manual.";
    default:return "Consulta automática indisponível. Confira o GitLab e os projetos. A revisão manual continua disponível.";
  }
}

type Progress = { pollId:string; iid:number; projectId:number };
export async function pollReviewRules({base,userId,version}:RuleBook, linkedCards:Record<string,string>, progress:(event:Progress)=>void, start:()=>boolean) {
  const pollId=crypto.randomUUID();
  const stop=await listen<Progress>("review://progress",({payload})=>{
    if(payload.pollId===pollId) progress(payload);
  }).catch(()=>undefined);
  try {
    if(!start())return null;
    return await invoke<{batches:ReviewBatch[];summary:Summary}|null>("poll_review_rules", {
      base,userId,expectedVersion:version,linkedCards,pollId,
    });
  } finally { stop?.(); }
}
