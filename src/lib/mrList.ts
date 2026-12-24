/**
 * Página de MRs: os MRs das tarefas abertas e os pedidos de revisão de colegas,
 * separados por quem precisa agir. Só projeta o que o app já lê, com as regras
 * da linha do tempo (`deliverySteps`) e do próximo passo (`nextAction`).
 */
import type { Session } from "../types";
import { BUILD_NAME, buildHint, crOf, crRef, currentBuilds, buildsOf, heldByReviewer, observedCr, worstCi, type BuildState, type ChangeRequest, type ChangeState, type Ci } from "./board";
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

/** Um sinal do MR com o nome escrito: o CI, um build de fora, a aprovação ou os comentários. */
export type CrSign = Cell & { id: string; part: "ci" | "review"; tip?: string; url?: string };
const CI_SAID: Record<Exclude<Ci, "none">, Cell> = {
  passed: { tone: "success", icon: "passed", text: "passou" }, failed: { tone: "danger", icon: "failed", text: "falhou" }, running: { tone: "working", icon: "running", text: "rodando" },
};
const countOf = (n: number) => `${n} ${n === 1 ? "comentário" : "comentários"}`;

function approvalSign(cr: ChangeRequest): Cell & { tip?: string } {
  const by = cr.approvedBy;
  if (cr.review === "changes") return { tone: "talk", icon: "comments", text: "Mudanças pedidas" };
  if (by.length || cr.review === "approved")
    return { tone: "success", icon: "passed", text: !by.length ? "Aprovado" : by.length === 1 ? `Aprovado por ${by[0].split(/[ .]/)[0]}` : `${by.length} aprovações`, tip: by.length ? `Aprovado por ${by.join(", ")}` : undefined };
  return { tone: "calm", icon: cr.draft ? "waiting" : "review", text: cr.draft ? "Rascunho" : "Sem aprovação" };
}

/** O acompanhamento do MR aberto em Tarefas, sempre na mesma ordem. Mergeado não tem mais o que acompanhar. */
export function crSigns(cr: ChangeRequest, builds: BuildState | undefined): CrSign[] {
  if (cr.state !== "open") return [];
  const open = cr.threads?.length ?? 0;
  return [
    ...(cr.ci === "none" ? [] : [{ ...CI_SAID[cr.ci], id: "ci", part: "ci" as const, text: `CI ${CI_SAID[cr.ci].text}` }]),
    ...buildsOf(builds).map((b): CrSign => {
      // O resultado de outro commit não vale para este.
      const hint = buildHint(b, cr);
      const said: Cell = hint || b.ci === "none" ? { tone: "calm", icon: "waiting", text: "aguardando" } : CI_SAID[b.ci];
      return { ...said, id: `${b.provider}:${b.config}`, part: "ci", text: `${BUILD_NAME[b.provider]} ${said.text}`, tip: `${b.name} #${b.number}${hint ?? b.statusText ? `: ${hint ?? b.statusText}` : ""}`, url: b.webUrl || undefined };
    }),
    { ...approvalSign(cr), id: "approval", part: "review" },
    ...(open ? [{ id: "comments", part: "review" as const, tone: "talk" as const, icon: "comments" as const, text: countOf(open), tip: `${open} a resolver, ${cr.comments} no total` }]
      : cr.comments ? [{ id: "comments", part: "review" as const, tone: "calm" as const, icon: "comments" as const, text: countOf(cr.comments) }] : []),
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
