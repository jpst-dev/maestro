/**
 * Página do PDD: as histórias com as tarefas de cada uma, e onde cada tarefa
 * está na entrega. Só projeta o que a lateral e a página Tarefas já calculam.
 */
import type { DecisionKind } from "./decisionQueue";
import { currentStep, type Step, type StepId, type StepState } from "./deliverySteps";
import { taskSaid, type TaskItem } from "./taskList";
import type { WorkGroup } from "./work";

export type PddStory = {
  /** null: as tarefas do PDD que não são de nenhuma história. */
  key: string | null;
  title: string;
  items: TaskItem[];
  /** Tarefas que existem no ME.PRO e ninguém abriu. */
  todo: { key: string; title: string }[];
  /** Ainda não tem nenhuma tarefa: falta dividir. */
  split: boolean;
  done: number;
  total: number;
};
export type PddPage = { stories: PddStory[]; tasks: number; /** Histórias com alguma tarefa aberta. */ open: number; you: number; work: number; qa: number };

export function pddPage(group: WorkGroup | null, items: TaskItem[]): PddPage {
  const by = new Map(items.map((t) => [t.id, t]));
  const pick = (list: { id: string }[]) => list.flatMap((s) => by.get(s.id) ?? []);
  const stories = (group?.stories ?? []).map(({ key, title, sessions, todo, split, done, total }): PddStory => (
    { key, title: title ?? "História", items: pick(sessions), todo: split ? [] : todo, split, done, total }
  ));
  const direct = pick(group?.direct ?? []);
  if (direct.length) stories.push({ key: null, title: "Fora das histórias", items: direct, todo: [], split: false, done: 0, total: 0 });
  const all = stories.flatMap((h) => h.items);
  return {
    stories, tasks: all.length, open: stories.filter((h) => h.key && h.items.length).length,
    you: all.filter((t) => t.state.situation === "you").length,
    work: all.filter((t) => t.state.situation === "work").length,
    qa: all.filter((t) => t.stage === "qa").length,
  };
}

/** O pedido que vai para a conversa quando a pessoa escolhe abrir (ou dividir) uma história. */
export function storyRequest(h: PddStory): string {
  const name = `${h.key} (${h.title})`;
  if (h.split) return `Divida a história ${name} em tarefas. Mostre a tabela antes de criar os cards.`;
  const list = h.todo.map((c) => `${c.key} ${c.title}`).join("; ");
  return `${h.todo.length === 1 ? "Abra a tarefa que falta" : "Abra as tarefas que faltam"} da história ${name}: ${list}.`;
}

/** Pedidos prontos da conversa do maestro: nome do botão e o que ele envia. */
export const ASKS: readonly (readonly [string, string])[] = [
  ["Resumo de agora", "Como está o PDD agora? Resuma cada história em uma linha e diga o que precisa de mim."],
  ["O que está parado?", "O que está parado neste PDD e por quê?"],
  ["Próxima história", "Qual história vale abrir agora? Considere o que depende do quê."],
  ["Preparar para o QA", "O que falta em cada tarefa para mandar ao QA?"],
];

const ORDER: StepId[] = ["code", "mr", "ci", "review", "merge", "qa"];

export function columnsFor(qa: boolean, request: "MR" | "PR"): { id: StepId; label: string }[] {
  const label: Record<StepId, string> = { code: "Código", mr: request, ci: "CI", review: "Revisão", merge: "Merge", qa: "QA" };
  return ORDER.slice(0, qa ? 6 : 5).map((id) => ({ id, label: label[id] }));
}

/** Motivos que são de uma etapa: a nota fica nela, mesmo que outra também peça algo. */
const REASON_STEP: Partial<Record<DecisionKind, StepId>> = { ci: "ci", review: "review", conflict: "merge", base: "merge", qa: "qa" };

export type Track = { at: number; /** O texto fica à esquerda da nota. */ left: boolean; state: StepState; tone?: Step["tone"]; said: string };

/** Onde a nota da tarefa fica nas colunas do Andamento. */
export function trackOf(item: TaskItem, columns: number): Track {
  const { steps, state } = item;
  const step = currentStep(steps);
  const done = steps.length > 0 && !step;
  const asked = item.row && REASON_STEP[item.row.reasons[0].kind];
  const at = done ? columns - 1 : Math.min(columns - 1, Math.max(0, ORDER.indexOf(asked ?? step?.id ?? "code")));
  const you = state.situation === "you";
  return {
    at, left: at >= columns / 2,
    state: done ? "done" : you ? "you" : step?.state ?? (state.situation === "work" ? "run" : "now"),
    tone: you && state.tone !== "run" && state.tone !== "calm" && state.tone !== "success" ? state.tone : undefined,
    said: (state.situation === "work" && taskSaid(item, undefined, undefined)) || state.label,
  };
}
