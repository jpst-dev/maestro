import { reviewDraftRow, type ReviewBatch, type IncomingReview } from "./incomingReviews";
import type { Patch, Position, ReviewRun } from "./reviewSession";

export type Draft = { index:number; position:Position; body:string };
export type Outcome = { index:number; state:"sent"|"failed"|"uncertain"|"blocked"|"notAttempted"; noteId?:number|null; reason?:string|null };
export type Prepared = { restored?:boolean; previewId?:string; drafts?:Draft[]; outcomes:Outcome[]; scanFailed?:boolean; prior?:Record<number,number> };
export const batchLimit=5;

type Identity=Pick<ReviewRun,"reviewId"|"revision"|"id"|"card">;
type Source=Pick<IncomingReview,"scope"|"localProjectIds">;
type Reference={positions:Position[];entry:object};
type Saved=Source & {
  reviewId:string;revision:string;version:number;grant?:string;items:Draft[];submitted:Set<number>;
  reference:Reference;suspended:boolean;
};
// One inbox per account and project selection. Never persist drafts, selection or confirmation.
export class PublicationDrafts {
  private entries=new Map<string,Saved>();
  private listeners=new Set<()=>void>();
  subscribe=(listener:()=>void)=>{
    this.listeners.add(listener);
    return ()=>{this.listeners.delete(listener);};
  };
  private hasSuspended=false;
  private notify() {
    const next=[...this.entries.values()].some(saved=>saved.suspended);
    if(next===this.hasSuspended)return;
    this.hasSuspended=next;
    for(const listener of this.listeners)listener();
  }
  private key(run:Identity,version:number) {
    return JSON.stringify([run.reviewId,run.revision,version,run.id,run.card?.key,run.card?.grant]);
  }
  save(run:Identity,version:number,items:Draft[],source:Source,sending:number[]=[]) {
    const key=this.key(run,version);
    const submitted=this.entries.get(key)?.submitted ?? new Set<number>();
    for (const index of sending) submitted.add(index);
    this.entries.set(key,{
      reviewId:run.reviewId,revision:run.revision,version,grant:run.card?.grant,items,submitted,
      scope:source.scope, localProjectIds:source.localProjectIds, suspended:false,
      reference:{entry:{},positions:items.map(d=>d.position)},
    });
    if(this.hasSuspended)this.notify();
  }
  forget(run:Identity,version:number) {
    if(this.entries.delete(this.key(run,version)))this.notify();
  }
  submitted(run:Identity,version:number,index:number) {
    return this.entries.get(this.key(run,version))?.submitted.has(index) ?? false;
  }
  // A reference contains no text. Only a fresh Rust verification may redeem it.
  reference(run:Identity,version:number) {
    return this.entries.get(this.key(run,version))?.reference;
  }
  restore(run:Identity,version:number,reference:Reference) {
    const saved=this.entries.get(this.key(run,version));
    if(!saved || saved.suspended || saved.reference!==reference)return;
    // A verified reopening supersedes older attempts even before the first keystroke.
    saved.reference={entry:{},positions:reference.positions};
    return saved.items;
  }
  // A recovered queue confirms the MR, not the analysis or its authorizations.
  // Only editing or redeeming a verified draft supersedes earlier refusals.
  rejectAttempt(run:Identity,version:number,ticket:Reference) {
    const saved=this.entries.get(this.key(run,version));
    if(saved?.reference.entry===ticket.entry)this.forget(run,version);
  }
  suspended=()=>this.hasSuspended;
  confirmVersion(id:string,revision:string,version:number) {
    for(const [key,saved] of this.entries)
      if(saved.reviewId===id && saved.revision===revision && saved.version!==version)this.entries.delete(key);
    this.notify();
  }
  confirmHistory(id:string,revision:string,runs:Identity[],context:"card"|"diff") {
    for(const [key,saved] of this.entries) {
      if(saved.reviewId!==id || saved.revision!==revision || !!saved.grant!==(context==="card"))continue;
      if(!runs.some(r=>this.key(r,saved.version)===key))this.entries.delete(key);
    }
    this.notify();
  }
  reconcile(batches:ReviewBatch[]) {
    for(const [key,saved] of this.entries) {
      const row=reviewDraftRow(saved,batches);
      if(row==="discard"){
        this.entries.delete(key);
        continue;
      }
      if(row==="suspended"){
        // Invalidate in-flight checks, even if the original version returns before they finish.
        saved.reference={...saved.reference};
        saved.suspended=true;
      } else {
        if(saved.suspended)saved.reference={...saved.reference};
        saved.localProjectIds=row.localProjectIds;
        saved.suspended=false;
      }
    }
    this.notify();
  }
  invalidate(id:string,revision:string|null,code:string) {
    if(["changed","denied","not_requested"].includes(code))this.remove(id,revision ?? undefined);
    else if(code==="context_changed" && revision)this.confirmHistory(id,revision,[],"card");
  }
  remove(id:string,revision?:string) {
    for(const [key,saved] of this.entries)
      if(saved.reviewId===id && (!revision || saved.revision===revision)) this.entries.delete(key);
    this.notify();
  }
  revoke(grant:string) {
    for(const [key,saved] of this.entries)
      if(saved.grant && (grant==="all" || grant===saved.grant)) this.entries.delete(key);
    this.notify();
  }
}

export function interruptedOutcomes(items:Draft[],code:string):Outcome[] {
  const beforePost=["busy","expired","already","storage","receipts","pending_position","prior_changed","invalid"].includes(code);
  return items.map(({index})=>beforePost ? {index,state:"notAttempted",reason:code} : {index,state:"uncertain"});
}

export function bodyError(text:string) {
  if (!text.trim()) return "Escreva um comentário.";
  if (text.includes("\0") || new TextEncoder().encode(text).length>8000) return "Use texto simples de até 8.000 bytes.";
  if (/^[\s\u0085]*\/(?![/*])/mu.test(text)) return "Uma linha começa com /. Remova o comando rápido do GitLab.";
  return "";
}
export function canComment(files:Patch[],p:Position) {
  return files.some(f=>!f.reason && f.oldPath===p.oldPath && f.newPath===p.newPath &&
    f.lines.some(l=>l[p.side]===p.line && l[p.side==="old"?"new":"old"]===null));
}
export function sameDrafts(a:Draft[],b:Draft[]) {
  return a.length===b.length && a.every(({index,body,position:p},i)=>{
    const other=b[i], q=other?.position;
    return index===other?.index && body===other.body && p.side===q.side && p.line===q.line && p.oldPath===q.oldPath && p.newPath===q.newPath;
  });
}
export function editable(row?:Outcome) {
  return !row || row.state==="failed" || row.state==="notAttempted";
}
export function selectedDrafts(items:Draft[],checked:Set<number>,rows:Outcome[]) {
  return items.filter(d=>checked.has(d.index) && editable(rows.find(r=>r.index===d.index)))
    .map(d=>({...d,body:d.body.replace(/\r/g,"").replace(/[ \t\n\v\f]+$/,"")}));
}
export function initialDrafts(run:ReviewRun):Draft[] {
  return run.findings.map((f,index)=>({index,position:f.position,body:[f.impact,f.evidence,f.suggestion].join("\n\n")}));
}
export const publicationLabel = {blocked:"Envio incerto nesta linha",sent:"Publicada",failed:"Não publicada",uncertain:"Conferir no GitLab",notAttempted:"Não tentada"};
export function publicationError(code?:string|null) {
  switch(code) {
    case "investigation_unconfirmed": return "Não foi possível confirmar a origem. Confira a pasta e atualize a revisão.";
    case "credential_unconfirmed": return "Não foi possível confirmar a conta. Confira a conexão com o GitLab.";
    case "account_changed": return "A conta mudou ou o GitLab recusou o acesso. Confira a conexão.";
    case "permission": return "O GitLab recusou a publicação. Confira a permissão de escrita.";
    case "denied": case "not_requested": return "A conta, o acesso ou a atribuição mudou. Atualize os pedidos de revisão.";
    case "changed": return "A versão do MR ou a análise mudou. Atualize a revisão.";
    case "context_changed": case "requirement": return "O contexto do card precisa de nova conferência.";
    case "position": return "A linha não foi confirmada nesta versão. Confira o MR.";
    case "receipts": return "Recibos locais ilegíveis ou incompatíveis. Não apague os recibos. Feche o Maestro, preserve review-publications.json e review-publications.lock e confira as permissões da pasta. Só restaure uma cópia deste perfil que inclua a última tentativa de envio. Em dúvida, procure suporte.";
    case "incomplete": return "A consulta ao GitLab não foi concluída. Confira a conexão e os envios antes de tentar novamente.";
    case "scan": return "Não foi possível ler todas as discussões. Confira a conexão e tente novamente.";
    case "pending_position": return "Há um envio incerto nessa linha em outra seleção. Confira os envios e o MR antes de continuar.";
    case "prior_changed": return "Outra discussão foi publicada nessa linha. Revise a seleção novamente.";
    case "limited": return "Limite de pedidos do GitLab atingido. Aguarde antes de tentar novamente.";
    case "redirect": return "O servidor redirecionou o pedido. Confira a URL do GitLab e a conexão.";
    case "too_large": return "O servidor recusou o tamanho do pedido. Reduza o texto e tente novamente.";
    case "storage": return "Não foi possível confirmar os recibos locais. Confira o MR antes de continuar.";
    case "history_busy": return "O histórico de revisão está em uso. Aguarde e confira os envios novamente.";
    case "busy": return "Outra publicação está em andamento. Confira os envios em instantes.";
    case "already": return "Há uma publicação ou um envio incerto para essa seleção. Confira o GitLab.";
    case "expired": return "A confirmação expirou. Confira a seleção novamente.";
    case "invalid": return "Confira o texto e remova comentários repetidos ou comandos rápidos.";
    case "rejected": return "O GitLab recusou a discussão. Confira a posição ou copie o texto.";
    default: return "Não foi possível confirmar a publicação. Confira o MR no GitLab.";
  }
}
