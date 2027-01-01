/**
 * Página do PDD: as histórias com as tarefas de cada uma, e onde cada tarefa
 * está na entrega. Só projeta o que a lateral e a página Tarefas já calculam.
 */
import { cleanExternal } from "./chatDraft";
import type { DecisionKind } from "./decisionQueue";
import { currentStep, type Step, type StepId, type StepState } from "./deliverySteps";
import { approvalTitle, questionsOf, type OpenRequest } from "./permissions";
import { fold } from "./search";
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
export type PddPage = { stories: PddStory[]; tasks: number; /** Histórias com alguma tarefa aberta. */ open: number; you: number; work: number; qa: number; /** O que espera a pessoa, na ordem de Precisa de você. */ asks: TaskItem[] };

export function pddPage(group: WorkGroup | null, items: TaskItem[]): PddPage {
  const by = new Map(items.map((t) => [t.id, t]));
  const pick = (list: { id: string }[]) => list.flatMap((s) => by.get(s.id) ?? []);
  const stories = (group?.stories ?? []).map(({ key, title, sessions, todo, split, done, total }): PddStory => (
    { key, title: title ?? "História", items: pick(sessions), todo: split ? [] : todo, split, done, total }
  ));
  const direct = pick(group?.direct ?? []);
  if (direct.length) stories.push({ key: null, title: "Fora das histórias", items: direct, todo: [], split: false, done: 0, total: 0 });
  const all = stories.flatMap((h) => h.items);
  const shown = new Set(all);
  const asks = items.filter((t) => shown.has(t) && t.state.situation === "you");
  return {
    stories, tasks: all.length, open: stories.filter((h) => h.key && h.items.length).length,
    asks, you: asks.length,
    work: all.filter((t) => t.state.situation === "work").length,
    qa: all.filter((t) => t.stage === "qa").length,
  };
}

export type PddFilter = "all" | "you" | "work";

/** As histórias à vista. A busca vale para a história, as tarefas e o que falta abrir; o filtro, só para as tarefas. */
export function filterPdd(page: PddPage, filter: PddFilter, query: string): PddStory[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (filter === "all" && !words.length) return page.stories;
  const has = (...texts: (string | null | undefined)[]) => { const text = fold(texts.filter(Boolean).join(" ")); return words.every((w) => text.includes(w)); };
  return page.stories.flatMap((h) => {
    const items = h.items.filter((t) => (filter === "all" || t.state.situation === filter) && has(h.key, h.title, t.key, t.title, t.project?.name));
    const todo = filter === "all" ? h.todo.filter((c) => has(h.key, h.title, c.key, c.title)) : [];
    const own = filter === "all" && has(h.key, h.title);
    return items.length || todo.length || own ? [{ ...h, items, todo }] : [];
  });
}

export type NextStep = { story: PddStory; said: string; action: "Abrir" | "Dividir" };
/** Histórias que esperam uma tarefa: abrir o que já tem card ou dividir a que ainda não tem nenhum. */
export const nextSteps = ({ stories }: PddPage): NextStep[] => stories.flatMap((story): NextStep[] => {
  const n = story.todo.length;
  return story.split ? [{ story, said: "Sem tarefas", action: "Dividir" }]
    : n ? [{ story, said: `${n} ${n === 1 ? "tarefa" : "tarefas"} sem sessão`, action: "Abrir" }] : [];
});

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

/** Etapa e MR (ou PR) da tarefa. Quando a etapa é o próprio MR, a sigla aparece uma vez só. */
export const stageText = (stage: string, request: string | null) => !request ? stage : request.startsWith(`${stage} `) ? request : `${stage} · ${request}`;

export type Mark = { id: StepId; look: "done" | "now" | "wait" };
/** Cada etapa da tarefa. Feita só a que a entrega confirmou, não a que apenas vem antes da atual. */
export function marksOf(item: TaskItem, columns: { id: StepId; label: string }[]): Mark[] {
  const { at, state } = trackOf(item, columns.length);
  return columns.map(({ id }, i) => ({
    id, look: state !== "done" && i === at ? "now" : item.steps.find((s) => s.id === id)?.state === "done" ? "done" : "wait",
  }));
}

/** O que a tarefa pede ou faz agora, só com o que o app já tem. Nunca o título do card: o texto fica no campo mesmo sem acesso ao ME.PRO. */
export function taskText(t: TaskItem, requests: OpenRequest[]): string {
  const { session: s, row, state } = t;
  const kind = row?.reasons[0].kind;
  const req = kind === "input" ? requests[0] : undefined;
  const command = req?.toolInput.command;
  const text = req ? questionsOf(req)?.map((q) => q.question).join("\n") ?? [approvalTitle(req, s.cwd), typeof command === "string" ? command : ""].filter(Boolean).join("\n")
    : kind === "error" && s.error ? `A sessão parou com erro: ${s.error}`
    : kind === "opening" && s.opening?.error ? `A tarefa não abriu: ${s.opening.error}`
    : row ? row.reasons[0].label : state.label;
  return cleanExternal(text).trim();
}

/** A tarefa citada no campo do Maestro, para a pessoa completar. */
export function citeTask(t: TaskItem, requests: OpenRequest[]): string {
  const name = cleanExternal([t.key, t.project?.name].filter(Boolean).join(" · ")).replace(/\s+/g, " ").trim();
  return `Sobre ${name || "uma tarefa"}\n${taskText(t, requests).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}`;
}
