import type { Proposal } from "./routineSchedule";
import type { DecisionRow } from "./decisionQueue";
import type { IncomingReview } from "./incomingReviews";
import type { CardMatch } from "./reviewCard";
import { fold } from "./search";

export type ReviewItem = IncomingReview & {
  projectName: string; cardMatch: CardMatch; works: string[]; stale: boolean; historyUnavailable?: boolean;
};
export type InboxItem = { kind:"routine"; proposal:Proposal } | { kind: "task"; row: DecisionRow } | { kind: "review"; mr: ReviewItem };

export function needsReview(mr: ReviewItem) {
  return !mr.done && !mr.completionUnconfirmed;
}

export function composeInbox(rows: DecisionRow[], incoming: ReviewItem[], proposals:Proposal[]=[]): InboxItem[] {
  const tasks = rows.map(row => ({ kind: "task" as const, row }));
  const unique = new Map(incoming.filter(needsReview).map(mr => [mr.id, mr]));
  return [
    ...tasks.filter(t => t.row.group !== 2),
    ...Array.from(unique.values(), mr => ({ kind: "review" as const, mr })),
    ...proposals.map(proposal=>({kind:"routine" as const,proposal})),
    ...tasks.filter(t => t.row.group === 2),
  ];
}

export function nextItem(items: InboxItem[], sessionId: string | null, reviewId?: string | null): InboxItem | null {
  const index = items.findIndex(item => item.kind === "review" ? item.mr.id === reviewId : item.kind==="task" && !reviewId && item.row.sessionId === sessionId);
  if (!items.length || (index === 0 && items.length === 1 && !reviewId)) return null;
  return items[(index + 1) % items.length];
}

export function filterReviews(items: ReviewItem[], query: string, filter?: string | null) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return items.filter(mr => {
    if (filter && !(filter.startsWith("w:") ? mr.works.includes(filter.slice(2)) : mr.localProjectIds.includes(filter))) return false;
    const text = fold([mr.projectName, "!" + mr.iid, "@" + mr.author, mr.title, mr.sourceBranch, ...mr.cardMatch.keys].join(" "));
    return words.every(word => text.includes(word));
  });
}

export function reviewLabel(mr: ReviewItem): string {
  if (mr.stale) return "Desatualizado";
  if (mr.completionUnconfirmed) return "Conclusão não confirmada";
  if (mr.done) return mr.myApproval === "present" ? "Aprovado por você" : "Concluído aqui";
  if (!mr.revision) return "Aguardando versão";
  if (mr.attention && mr.attention!=="Nova versão") return mr.attention;
  if (mr.myApproval==="unknown") return "Aprovação incerta";
  if (mr.automatic) {
    const { partial, findings }=mr.automatic;
    const label=partial?"Análise parcial":"Análise pronta";
    return findings==null ? label : label+" · "+findings+(findings===1?" achado":" achados");
  }
  return mr.attention || "Revisar";
}
