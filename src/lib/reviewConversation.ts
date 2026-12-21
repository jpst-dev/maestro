import type { ReviewItem } from "./reviewInbox";
import type { ReviewRun } from "./reviewSession";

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
export function sameAuthorization(start:Requirement, current:Requirement | null) {
  return !!current && start.id===current.id && start.revision===current.revision &&
    start.key===current.key && start.grant===current.grant && start.stamp===current.stamp;
}

export function clearDrafts(drafts:Map<string,string>, confirmed:Map<string,string>, mr:Target, previous:boolean) {
  for (const [key,text] of confirmed) {
    const [id,revision]=JSON.parse(key);
    if (id===mr.id && (revision!==mr.revision)===previous && drafts.get(key)===text) drafts.delete(key);
  }
}
