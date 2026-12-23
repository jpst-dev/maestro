import type { Proposal } from "./routineSchedule";
import type { DecisionKind, DecisionRow } from "./decisionQueue";
import type { IncomingReview } from "./incomingReviews";
import type { CardMatch } from "./reviewCard";
import { requestLabel, type PermissionRequest } from "./permissions";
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

// ---------- Página Precisa de você ----------

export type InboxGroup = "now" | "review" | "result";
export const INBOX_FILTERS: [InboxGroup | "all", string][] = [["all", "Tudo"], ["now", "Decidir"], ["review", "Revisar"], ["result", "Resultados"]];

/** Identidade da linha: a escolha continua nela quando a fila muda de ordem. */
export const inboxKey = (item: InboxItem): string =>
  item.kind === "task" ? "task:" + item.row.sessionId : item.kind === "review" ? "review:" + item.mr.id : "routine:" + item.proposal.id;

export const inboxGroup = (item: InboxItem): InboxGroup =>
  item.kind === "review" ? "review" : item.kind === "routine" ? "result" : (["now", "review", "result"] as const)[item.row.group];

/** Quem assume a escolha quando ela sai da fila: a próxima e, no fim, a anterior. */
export function successor(before: string[], now: string[], id: string | null): string | null {
  if (id && now.includes(id)) return id;
  const at = id ? before.indexOf(id) : -1;
  const near = at < 0 ? [] : [...before.slice(at + 1), ...before.slice(0, at).reverse()];
  return near.find((x) => now.includes(x)) ?? now[0] ?? null;
}

/** attention: decidir. danger: quebrou. talk: gente falando. success: pronto. calm: só aviso. */
export type InboxTone = "attention" | "danger" | "talk" | "success" | "calm";
export type InboxIcon = "permission" | "question" | "error" | "qa" | "failed" | "comments" | "conflict" | "base" | "files" | "review" | "reminder" | "result";

const LOOKS: Record<DecisionKind, [InboxTone, InboxIcon]> = {
  input: ["attention", "question"], uncertain: ["attention", "error"], opening: ["danger", "error"], error: ["danger", "error"], failed: ["danger", "error"],
  qa: ["danger", "qa"], review: ["talk", "comments"], base: ["calm", "base"], conflict: ["attention", "conflict"], ci: ["danger", "failed"],
  overlap: ["calm", "files"], result: ["success", "result"],
};

/** Cada tipo de pendência tem sempre o mesmo ícone, o mesmo tom e o mesmo nome. */
export function inboxLook(item: InboxItem, request?: Pick<PermissionRequest, "toolName">): { tone: InboxTone; icon: InboxIcon; label: string } {
  if (item.kind === "review") return { tone: "talk", icon: "review", label: item.mr.attention || item.mr.automatic ? reviewLabel(item.mr) : `${item.mr.author} pediu sua revisão` };
  if (item.kind === "routine") return { tone: "calm", icon: "reminder", label: item.proposal.detail };
  const { kind, label } = item.row.reasons[0];
  const [tone, icon] = LOOKS[kind];
  if (kind !== "input" || !request) return { tone, icon, label };
  return { tone, icon: request.toolName === "AskUserQuestion" ? "question" : "permission", label: requestLabel(request) };
}

const COUNTED: [string, string, DecisionKind[]][] = [
  ["decisão sua", "decisões suas", ["input", "uncertain"]],
  ["quebrou", "quebraram", ["opening", "error", "failed", "qa", "ci", "conflict"]],
  ["conversa de revisão", "conversas de revisão", ["review"]],
  ["aviso", "avisos", ["base", "overlap"]],
  ["resultado", "resultados", ["result"]],
];

/** "3 decisões suas, 2 quebraram, 1 resultado": toda linha da fila entra em uma conta. */
export function inboxSummary(items: InboxItem[]): string {
  const kinds = items.map((i): DecisionKind => (i.kind === "task" ? i.row.reasons[0].kind : i.kind === "review" ? "review" : "result"));
  return COUNTED.flatMap(([one, many, of]) => {
    const n = kinds.filter((k) => of.includes(k)).length;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  }).join(", ");
}

export const greeting = (hour: number): string => (hour < 5 || hour >= 18 ? "Boa noite" : hour < 12 ? "Bom dia" : "Boa tarde");
