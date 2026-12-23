import type { ReviewItem } from "./reviewInbox";
import { sameScope, type ReviewBatch, type ReviewSourceId, type ReviewDraftTarget } from "./incomingReviews";
import type { ReviewRun, ReviewSnapshot } from "./reviewSession";

export type Target = Pick<ReviewItem,"id"|"revision">;
export type Requirement = Target & {
  key:string; description:string; stamp:string; grant:string | null; project:boolean; history:ReviewRun[];
};
export const draftKey = ({id,revision}: Target) => JSON.stringify([id,revision]);

export function currentRequirement(mr:Target & {stale:boolean}, key:string | null, card:Requirement | null) {
  return !mr.stale && card?.grant && card.key===key && card.id===mr.id && card.revision===mr.revision ? card : null;
}
export function messages(mr:Target, history:ReviewRun[]) {
  return history.filter(r => r.turn && r.reviewId===mr.id && r.revision===mr.revision &&
    (r.state==="complete" || r.state==="partial")).reverse();
}
export function questionError(question:string) {
  if (!question.trim()) return "Digite uma pergunta.";
  if (question.includes("\0") || new TextEncoder().encode(question).length>4000)
    return "Reduza a pergunta para até 4.000 bytes.";
  return "";
}
type CardProof=Pick<Requirement,"id"|"revision"|"key"|"grant"|"stamp">;
type Question={text:string;version?:number;card:CardProof|null};
export type QuestionDraft=ReviewDraftTarget & Question;

export function questionText(saved:Question|undefined,data:ReviewSnapshot|null,card:Requirement|null) {
  if(!saved || !data || (saved.version!==undefined && saved.version!==data.diff.versionId))return "";
  return !saved.card || sameAuthorization(saved.card,card) ? saved.text : "";
}

export function questionProtected(saved:Question|undefined,data:ReviewSnapshot|null,card:Requirement|null,typed:Question|null|undefined) {
  return !!saved?.card && saved!==typed && !questionText(saved,data,card);
}

export function sameAuthorization(start:CardProof, current:Requirement | null) {
  return !!current && start.id===current.id && start.revision===current.revision &&
    start.key===current.key && start.grant===current.grant && start.stamp===current.stamp;
}

export function clearDrafts<T>(drafts:Map<string,T>, confirmed:Map<string,T>, mr:Target, previous:boolean) {
  for (const [key,text] of confirmed) {
    const [id,revision]=JSON.parse(key);
    if (id===mr.id && (revision!==mr.revision)===previous && drafts.get(key)===text) drafts.delete(key);
  }
}

export type PendingRead={id:string;scope:ReviewSourceId;projectConfirmed:boolean};

export function confirmRead(reads:Set<PendingRead>,ticket:PendingRead) {
  // A superseded ticket no longer marks where newer reads begin.
  if(!reads.has(ticket))return;
  for(const read of reads){
    if(read===ticket)break;
    if(!sameScope(read.scope,ticket.scope))continue;
    if(read.id===ticket.id)reads.delete(read);
    else read.projectConfirmed=true;
  }
}

// A listing only supersedes reads already pending when its request started.
// Call with the accepted response, never the queue retained from earlier polls.
export function beginReviewListing(reads:Set<PendingRead>) {
  const earlier=[...reads];
  return (batches:ReviewBatch[])=>{
    if(batches.some(b=>b.loss==="account" || b.loss==="credential"))return;
    for(const read of earlier){
      const matching=batches.filter(b=>sameScope(b.scope,read.scope));
      if(matching.some(b=>b.state==="complete") && !matching.some(b=>b.state==="denied")){
        reads.delete(read);
      }
    }
  };
}
