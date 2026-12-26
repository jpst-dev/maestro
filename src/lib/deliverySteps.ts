/**
 * Linha do tempo da entrega: Código → MR → CI → Revisão → Merge → QA.
 * Função pura, a mesma no cabeçalho da tarefa e nas listas. Usa as regras de
 * `cardStatus`: só MR da pessoa pede algo a ela, e um aviso que o
 * agente já está tratando anda em vez de pedir.
 */
import type { Session } from "../types";
import {
  buildBlocker, buildsOf, ciKey, crKind, crOf, crRef, currentBuilds, feedbackKey, FIXING, HELD, heldByReviewer, mergeRule, observedCr, threadsKey, threadsLabel, worstCi,
  type BuildState, type ChangeState,
} from "./board";
import { lookOf, statusLabel } from "./attention";
import { BACK_LABEL, backKey, type MeproCard } from "./mepro";

export type StepId = "code" | "mr" | "ci" | "review" | "merge" | "qa";
/** todo: ainda não chegou. now: é a vez dela. run: andando sozinha. you: pede a pessoa. done: feita. */
export type StepState = "todo" | "now" | "run" | "you" | "done";
export type Step = {
  id: StepId;
  label: string;
  state: StepState;
  /** Só com `you`: âmbar (decidir), vermelho (quebrou) ou comentário de alguém. */
  tone?: "attention" | "danger" | "talk";
  /** O que está acontecendo, em poucas palavras. */
  hint?: string;
};

type Input = {
  opinion?: boolean;
  session: Session;
  state: ChangeState | undefined;
  builds?: BuildState;
  /** Card do ME.PRO, para o QA. */
  card?: MeproCard;
  /** Se a entrega passa pelo QA (tarefa com card do ME.PRO). */
  qa: boolean;
  /** Nome do pedido enquanto ele não existe. */
  request?: "MR" | "PR";
};

/** Aprovado e com o CI em dia: só falta apertar o merge. */
export const READY = "Pronto para merge";

const isCurrent = (s: Step) => s.state === "you" || s.state === "run" || s.state === "now";

/** Onde a tarefa está: a etapa que pede a pessoa ou a primeira que ainda anda. `null` = tudo entregue. */
export const currentStep = (steps: Step[]): Step | null => steps.find((s) => s.state === "you") ?? steps.find(isCurrent) ?? null;

export function deliverySteps({ session, state, builds: buildState, card, qa, request = "MR", opinion }: Input): Step[] {
  const seen = observedCr(state);
  const cr = seen?.state === "closed" ? null : seen;
  const mine = !!crOf(state);
  const merged = cr?.state === "merged";
  const open = cr?.state === "open" ? cr : null;
  const look = lookOf(session);
  const working = look === "working";
  const handling = (key: string | null) => working && !!key && session.feedback?.key === key;

  const code: Step = { id: "code", label: "Código", state: cr ? "done" : working ? "run" : "now" };
  const mr: Step = { id: "mr", label: cr ? `${crKind(cr.provider)} ${crRef(cr)}` : request, state: !cr ? "todo" : open?.draft ? "now" : "done", hint: open?.draft ? "Rascunho" : undefined };
  const ci: Step = { id: "ci", label: "CI", state: merged ? "done" : "todo" };
  const review: Step = { id: "review", label: "Revisão", state: merged ? "done" : "todo" };
  const merge: Step = { id: "merge", label: "Merge", state: merged ? "done" : "todo" };
  const test: Step = { id: "qa", label: "QA", state: "todo" };
  const steps = [code, mr, ci, review, merge, ...(qa ? [test] : [])];

  if (open) {
    const failed = ciKey(open, buildsOf(buildState));
    const worst = worstCi(open.ci, ...currentBuilds(open, buildsOf(buildState)).map((b) => b.ci));
    const blocker = buildBlocker(open, buildState);
    if (failed) {
      const fixing = handling(failed);
      Object.assign(ci, fixing ? { state: "run", hint: open.ci === "failed" ? FIXING.ci : FIXING.build }
        : { state: mine ? "you" : "now", tone: "danger", hint: open.ci === "failed" ? "CI falhou" : "Build falhou" });
    } else if (blocker) Object.assign(ci, { state: "now", hint: blocker });
    else if (worst === "running") Object.assign(ci, { state: "run", hint: "CI rodando" });
    else if (worst === "passed") ci.state = "done";
    else ci.hint = `Sem CI neste ${crKind(open.provider)}`;

    const settled = ci.state === "done" || ci.state === "todo";
    const threads = threadsKey(open);
    const asked = threads ? threadsLabel(open.threads!.length) : open.review === "changes" ? "Mudanças pedidas" : open.blocker === "discussions" && !open.threads ? "Discussões abertas" : null;
    if (asked) {
      const kind = threads ? "comments" : "changes";
      const fixing = handling(threads ?? feedbackKey("changes", open));
      Object.assign(review, fixing ? { state: "run", hint: FIXING[kind] } : { state: mine ? "you" : "now", tone: "talk", hint: asked });
    } else if (heldByReviewer(open)) {
      // Vem antes da aprovação: aprovado assim o GitLab ainda não deixa mergear.
      if (settled && !open.draft) Object.assign(review, { state: "now", hint: HELD });
    } else if (open.review === "approved") Object.assign(review, { state: "done", hint: open.approvedBy.length ? `Aprovado por ${open.approvedBy.join(", ")}` : "Aprovado" });
    else if (settled && !open.draft) Object.assign(review, { state: "now", hint: "Esperando revisão" });

    const stuck = open.conflict ? "Conflito" : open.blocker === "rebase" ? "Precisa de rebase" : null;
    if (stuck) {
      Object.assign(merge, handling(feedbackKey("conflict", open)) ? { state: "run", hint: FIXING.conflict } : { state: mine ? "you" : "now", tone: "attention", hint: stuck });
    } else if (review.state === "done" && settled && !open.draft) {
      const rule = mergeRule(open);
      Object.assign(rule && open.blocker === "ci" ? ci : rule && open.blocker === "approval" ? review : merge, { state: "now", hint: rule ?? READY });
    }
  }

  const back = session.mepro?.back;
  if (qa && back) {
    Object.assign(test, handling(backKey(session.mepro!)) ? { state: "run", hint: FIXING.qa } : { state: "you", tone: "danger", hint: BACK_LABEL[back] });
  } else if (qa && merged) {
    Object.assign(test, card?.statusCategoria === "done" ? { state: "done", hint: card.status ?? undefined } : { state: "now", hint: card?.status ?? "Aguardando o QA" });
  }

  // O pedido (ou o erro) do agente aparece onde a tarefa está, sem esconder outro motivo.
  if ((look === "input" || look === "error") && !steps.some((s) => s.state === "you")) {
    Object.assign(steps.find(isCurrent) ?? code, { state: "you", tone: look === "error" ? "danger" : "attention", hint: statusLabel(session) });
  }
  // A cor é só de quem pede a pessoa.
  if (opinion && !steps.some(s => s.state === "you"))
    Object.assign(steps.find(isCurrent) ?? code, { state: "you", tone: "attention", hint: "Pede opinião" });
  for (const s of steps) if (s.state !== "you") delete s.tone;
  return steps;
}

const DONE: Record<StepId, string> = { code: "Feito", mr: "Aberto", ci: "Passou", review: "Aprovado", merge: "Feito", qa: "Concluído" };

/** Uma ou duas palavras embaixo da etapa, na linha do tempo larga. */
export function stepDetail(step: Step, lines?: { added: number; removed: number } | null): string {
  if (step.id === "code" && lines && lines.added + lines.removed > 0) return `+${lines.added} −${lines.removed}`;
  if (step.state === "todo") return step.id === "mr" ? "Ainda não" : "–";
  if (step.state === "done") return DONE[step.id];
  return step.hint ?? (step.state === "run" ? "Trabalhando" : "Etapa atual");
}
