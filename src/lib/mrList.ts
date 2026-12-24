/**
 * Página de MRs: os MRs das tarefas abertas e os pedidos de revisão de colegas,
 * separados por quem precisa agir. Só projeta o que o app já lê, com as regras
 * da linha do tempo (`deliverySteps`) e do próximo passo (`nextAction`).
 */
import type { Session } from "../types";
import { BUILD_NAME, buildHint, crKind, crOf, crRef, currentBuilds, buildsOf, heldByReviewer, observedCr, worstCi, type Build, type BuildState, type ChangeRequest, type ChangeState, type Ci } from "./board";
import type { DecisionRow } from "./decisionQueue";
import type { Step } from "./deliverySteps";
import { nextAction, type NextAction } from "./nextAction";
import { needsReview, reviewLabel, type ReviewItem } from "./reviewInbox";

export type MrGroup = "you" | "review" | "others" | "merged";
export const MR_GROUPS: [MrGroup, string][] = [["you", "Precisam de você"], ["review", "Para você revisar"], ["others", "Esperando os outros"], ["merged", "Mergeados"]];

export type CellTone = "success" | "danger" | "attention" | "talk" | "working" | "calm";
export type Cell = { tone: CellTone; icon: "passed" | "failed" | "running" | "waiting" | "comments" | "review" | "merged"; text: string };

/** MR de uma tarefa aberta. Os pedidos de colegas vêm de `useIncomingReviews`. */
export type MrRow = {
  id: string; session: Session; cr: ChangeRequest; ref: string;
  group: Exclude<MrGroup, "review">;
  build: Cell; review: Cell; said: string; since?: number;
  action: NextAction | null;
};

type Input = {
  sessions: Session[];
  states: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  stepsOf: (s: Session) => Step[];
  /** A fila de Precisa de você: dá a ordem e o tempo de espera. */
  decisions?: Pick<DecisionRow, "sessionId" | "since">[];
};

/** "ME.PRO PI-1 - Título" vira "Título": a chave tem coluna própria. */
export const requestTitle = (title: string) => title.replace(/^ME\.PRO\s+\S+\s+-\s+/i, "");

/** Texto de várias linhas em uma só. */
export const line = (text: string) => text.replace(/\s+/g, " ").trim();

function buildCell(cr: ChangeRequest, step: Step | undefined, builds: BuildState | undefined): Cell {
  const worst = worstCi(cr.ci, ...currentBuilds(cr, buildsOf(builds)).map((b) => b.ci));
  if (worst === "failed") return step?.state === "run" ? { tone: "working", icon: "running", text: "Corrigindo" } : { tone: "danger", icon: "failed", text: "Falhou" };
  if (step?.state === "run") return { tone: "working", icon: "running", text: "Rodando" };
  if (step?.state === "done" && worst === "passed") return { tone: "success", icon: "passed", text: "Passou" };
  if (step?.state === "now" || step?.state === "you") return { tone: "calm", icon: "waiting", text: "Aguardando" };
  return { tone: "calm", icon: "waiting", text: "Sem CI" };
}

function reviewCell(cr: ChangeRequest, step: Step | undefined): Cell {
  if (cr.state === "merged") return { tone: "success", icon: "merged", text: "Mergeado" };
  if (step?.state === "run") return { tone: "working", icon: "running", text: "Ajustando" };
  const n = cr.threads?.length;
  if (n) return { tone: "talk", icon: "comments", text: n === 1 ? "1 comentário" : `${n} comentários` };
  if (cr.review === "changes") return { tone: "talk", icon: "comments", text: "Mudanças pedidas" };
  if (cr.blocker === "discussions" && !cr.threads) return { tone: "talk", icon: "comments", text: "Discussões" };
  if (heldByReviewer(cr)) return { tone: "calm", icon: "waiting", text: "Com o revisor" };
  if (cr.review === "approved") return { tone: "success", icon: "passed", text: "Aprovado" };
  return { tone: "calm", icon: "waiting", text: cr.draft ? "Rascunho" : "Esperando" };
}

/**
 * Um ponto da linha do tempo do MR. todo: ainda não. now: é a vez. run: rodando.
 * done: feito. seen: só informa. fail, warn e talk: quebrou, trava ou alguém pediu.
 */
export type TrackPoint = {
  id: "ci" | "comments" | "approval" | "merge"; label: string;
  state: "todo" | "now" | "run" | "done" | "seen" | "fail" | "warn" | "talk";
  count?: number;
  /** O mesmo por extenso. */
  tip: string;
  url?: string;
};
const CI_SAID: Record<Ci, string> = { none: "aguardando", passed: "passou", failed: "falhou", running: "rodando" };
const countOf = (n: number) => `${n} ${n === 1 ? "comentário" : "comentários"}`;

function ciPoint(cr: ChangeRequest, builds: Build[]): TrackPoint {
  const kind = crKind(cr.provider);
  // O resultado de outro commit não vale para este.
  const seen = builds.map((b) => { const hint = buildHint(b, cr); return { b, ci: hint ? "none" as const : b.ci, more: hint ?? b.statusText }; });
  const all: Ci[] = [...(cr.ci === "none" ? [] : [cr.ci]), ...seen.map((x) => x.ci)];
  const worst = worstCi(...all);
  const state = worst === "failed" ? "fail" : worst === "running" ? "run" : all.length && !all.includes("none") && !cr.ciUnconfirmed ? "done" : "todo";
  const said = [...(cr.ci === "none" ? [] : [`CI ${CI_SAID[cr.ci]}`]), ...seen.map(({ b, ci, more }) => `${BUILD_NAME[b.provider]} ${CI_SAID[ci]} (${b.name} #${b.number}${more ? `: ${more}` : ""})`)];
  return { id: "ci", label: "CI", state, tip: said.join(". ") || `Sem CI neste ${kind}`, url: (seen.find((x) => x.ci === worst) ?? seen[0])?.b.webUrl || undefined };
}

/** O acompanhamento do MR aberto em Tarefas: sempre os quatro pontos, na mesma ordem. Mergeado não tem mais o que acompanhar. */
export function crTrack(cr: ChangeRequest, builds: BuildState | undefined, merge?: Step): TrackPoint[] {
  if (cr.state !== "open") return [];
  const open = cr.threads?.length ?? 0;
  const held = open > 0 || (cr.blocker === "discussions" && !cr.threads);
  const by = cr.approvedBy.join(", ");
  const approved = by || cr.review === "approved";
  return [
    ciPoint(cr, buildsOf(builds)),
    { id: "comments", label: "Comentários", state: held ? "talk" : cr.comments ? "seen" : "todo", count: open || cr.comments || undefined,
      tip: open ? `${countOf(open)} a resolver, ${cr.comments} no total` : held ? "Discussões abertas" : cr.comments ? countOf(cr.comments) : "Sem comentários" },
    { id: "approval", label: "Aprovação", state: cr.review === "changes" ? "talk" : approved ? "done" : "todo",
      tip: cr.review === "changes" ? "Mudanças pedidas" : by ? `Aprovado por ${by}` : approved ? "Aprovado" : cr.draft ? "Rascunho, ainda sem aprovação" : "Sem aprovação" },
    { id: "merge", label: "Merge", state: cr.conflict || cr.blocker === "rebase" ? (merge?.state === "run" ? "run" : "warn") : merge?.state === "now" ? "now" : "todo", tip: merge?.hint ?? (conflictSaid(cr) || "Ainda não") },
  ];
}

/** Uma frase de cada motivo que o MR pode ter: quem comentou, o build que caiu e o conflito. */
export const threadSaid = (cr: ChangeRequest) => {
  const [thread] = cr.threads ?? [];
  return thread ? line(`${thread.author || "Alguém"}: ${thread.body}`) : "";
};
export const buildSaid = (cr: ChangeRequest, builds: BuildState | undefined) => {
  const failed = currentBuilds(cr, buildsOf(builds)).find((b) => b.ci === "failed");
  return failed ? line(`${failed.name} #${failed.number}${failed.statusText ? `: ${failed.statusText}` : ""}`) : "";
};
export const conflictSaid = (cr: ChangeRequest) => (cr.conflict ? `Conflito com ${cr.targetBranch}` : cr.blocker === "rebase" ? `Precisa de rebase com ${cr.targetBranch}` : "");

/** O que aconteceu por último no MR, em uma frase. */
function saidOf(cr: ChangeRequest, action: NextAction | null, builds: BuildState | undefined): string {
  if (cr.state !== "open") return "";
  const approved = action?.id !== "merge" ? "" : cr.approvedBy.length ? `Aprovado por ${cr.approvedBy.join(", ")}` : "Aprovado";
  return threadSaid(cr) || buildSaid(cr, builds) || conflictSaid(cr) || approved;
}

function taskRow(s: Session, state: ChangeState | undefined, builds: BuildState | undefined, steps: Step[], since?: number): MrRow | null {
  const cr = observedCr(state);
  if (!cr || cr.state === "closed") return null;
  const mine = crOf(state);
  const step = (id: Step["id"]) => steps.find((x) => x.id === id);
  const open = cr.state === "open";
  // Um motivo novo pede a pessoa mesmo com o agente ocupado em outra coisa.
  const asks = steps.some((x) => x.state === "you");
  const action = open && mine
    ? nextAction({ status: asks && s.status === "working" ? "idle" : s.status, tab: "changes", steps, provider: cr.provider, changes: 0, canShip: false, canArchive: false, request: cr.provider === "gitlab" ? "MR" : "PR" })
    : null;
  return {
    id: s.id, session: s, cr, ref: crRef(cr), group: !open ? "merged" : action ? "you" : "others",
    build: buildCell(cr, step("ci"), builds), review: reviewCell(cr, step("review")), said: saidOf(cr, action, builds), action,
    since: action ? since : undefined,
  };
}

/** As linhas na ordem da página: por grupo e, no seu, pela fila de Precisa de você. */
export function changeRows({ sessions, states, builds, stepsOf, decisions = [] }: Input): MrRow[] {
  const at = new Map(decisions.map((d, i) => [d.sessionId, i]));
  const rows = sessions.flatMap((s) => taskRow(s, states[s.id], builds[s.id], stepsOf(s), decisions[at.get(s.id) ?? -1]?.since) ?? []);
  const of = (group: MrGroup) => rows.filter((r) => r.group === group);
  return [...of("you").sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || 0), ...of("others"), ...of("merged")];
}

/** Situação do pedido de um colega. O app não lê o CI dele. */
export function requestCell(mr: ReviewItem): Cell {
  const label = reviewLabel(mr);
  return { tone: mr.done ? "success" : "talk", icon: mr.done ? "passed" : "review", text: label === "Revisar" ? "Com você" : label };
}

/** MRs em aberto, seus e para revisar: a contagem da barra lateral. */
export const countOpen = (rows: MrRow[], reviews: ReviewItem[]) => rows.filter((r) => r.group !== "merged").length + reviews.filter(needsReview).length;

/**
 * Linha do tempo do MR de um colega. Sem CI: o app não lê o dele, e uma etapa
 * parada diria o contrário. `qa` quando o MR tem card do ME.PRO.
 */
export function requestSteps(mr: ReviewItem, qa: boolean): Step[] {
  const reviewed = mr.done || mr.myApproval === "present";
  const hint = mr.myApproval === "present" ? "Aprovado por você" : mr.done ? "Concluído aqui" : requestCell(mr).text;
  return [
    { id: "code", label: "Código", state: "done" },
    { id: "mr", label: `MR !${mr.iid}`, state: "done" },
    reviewed ? { id: "review", label: "Revisão", state: "done", hint }
      : needsReview(mr) && !mr.stale ? { id: "review", label: "Revisão", state: "you", tone: "talk", hint }
      : { id: "review", label: "Revisão", state: "now", hint },
    { id: "merge", label: "Merge", state: reviewed ? "now" : "todo" },
    ...(qa ? [{ id: "qa", label: "QA", state: "todo" } as Step] : []),
  ];
}
