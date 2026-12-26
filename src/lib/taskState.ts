/**
 * Como a tarefa está, em poucas palavras: a mesma leitura na lateral e na
 * página Tarefas. "Precisa de você" vem só da fila (`decisionQueue`), para as
 * contas baterem em todas as telas; o resto sai da linha do tempo da entrega.
 */
import type { Session } from "../types";
import { LOOK_LABEL, lookOf } from "./attention";
import type { DecisionKind, DecisionRow } from "./decisionQueue";
import { currentStep, READY, type Step, type StepId } from "./deliverySteps";
import { inboxLook, type InboxIcon, type InboxTone } from "./reviewInbox";

/** Cada tarefa aberta está em exatamente uma. */
export type Situation = "you" | "merge" | "work" | "wait" | "idle";
export type TaskIcon = InboxIcon | "work" | "running" | "waiting" | "merge" | "merged" | "ready" | "paused" | "exited";
export type TaskTone = InboxTone | "run";
export type TaskState = {
  situation: Situation; tone: TaskTone; icon: TaskIcon;
  label: string;
  /** O mesmo em uma ou duas palavras, para a lateral. */
  brief: string;
};

const BRIEF: Partial<Record<DecisionKind, string>> = { opening: "Não abriu", error: "Parou com erro", result: "Terminou", opinionResult: "Parecer" };

function asked(row: DecisionRow): TaskState {
  const { kind, label } = row.reasons[0];
  const tool = row.session.tool;
  const look = inboxLook({ kind: "task", row }, kind === "input" && tool ? { toolName: tool } : undefined);
  const brief = kind !== "input" ? BRIEF[kind] ?? label.replace(" a resolver", "") : !tool ? "Pede resposta" : look.icon === "question" ? look.label : "Pede autorização";
  return { situation: "you", ...look, brief };
}

const STEP_ICON: Record<StepId, TaskIcon> = { code: "waiting", mr: "waiting", ci: "waiting", review: "review", merge: "conflict", qa: "qa" };

export function taskState({ session, steps, decision }: { session: Session; steps: Step[]; decision?: DecisionRow }): TaskState {
  if (decision) return asked(decision);
  const look = lookOf(session);
  if (look === "working") {
    const label = session.opening ? "Abrindo" : LOOK_LABEL.working;
    return { situation: "work", tone: "run", icon: "work", label, brief: label };
  }
  const step = currentStep(steps);
  if (steps.length && !step) return { situation: "idle", tone: "calm", icon: "merged", label: "Concluída", brief: "Concluída" };
  if (step?.id === "merge" && step.hint === READY)
    return { situation: "merge", tone: "success", icon: "merge", label: "Aprovada. Falta o merge", brief: "Falta o merge" };
  if (step && step.id !== "code") {
    const label = step.hint ?? step.label;
    return { situation: "wait", tone: step.state === "run" ? "run" : "calm", icon: step.state === "run" ? "running" : STEP_ICON[step.id], label, brief: label };
  }
  const brief = look === "paused" ? "Pausada" : look === "exited" ? "Encerrada" : "Pronta";
  return { situation: "idle", tone: "calm", icon: look === "paused" || look === "exited" ? look : "ready", label: brief, brief };
}

const PARKED_AFTER = 3 * 86_400_000;

/** Sem mexer há dias: sai da árvore e vai para o grupo recolhido no fim da lateral. */
export function isParked(session: Session, state: TaskState, now = Date.now()): boolean {
  if (state.situation !== "idle") return false;
  return session.statusAt == null ? state.icon === "paused" : now - session.statusAt >= PARKED_AFTER;
}
