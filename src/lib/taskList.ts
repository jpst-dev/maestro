/**
 * Página Tarefas: cada tarefa aberta na etapa da entrega em que está, com o
 * motivo em uma frase e um botão. Só projeta o que o app já calcula: quem
 * precisa de você vem da `decisionQueue`, e a etapa, da linha do tempo.
 */
import type { Project, Session } from "../types";
import { canArchive } from "./archive";
import { crOf, FIXING, observedCr, type BuildState, type ChangeState } from "./board";
import { groupOf } from "./cardList";
import type { DecisionRow } from "./decisionQueue";
import type { Step } from "./deliverySteps";
import { taskKey, WAITING_BUILD, type MeproCard } from "./mepro";
import { buildSaid, conflictSaid, line, threadSaid } from "./mrList";
import { taskTitle } from "./projects";
import type { TaskState } from "./taskState";
import { groupByWork, whereOf, type WorkKind } from "./work";

export type Stage = "code" | "review" | "ready" | "qa" | "done";
export const STAGE_NAME: Record<Stage, string> = { code: "Desenvolvendo", review: "Em revisão", ready: "Pronta para merge", qa: "Com o QA", done: "Concluída" };

/** As colunas da página Tarefas. O que já entrou fica em "Depois do merge". */
export type BoardStage = Exclude<Stage, "qa" | "done">;
export const BOARD: [BoardStage, string][] = [["code", "Desenvolvendo"], ["review", "Em revisão"], ["ready", "Prontas para merge"]];
/** A coluna da tarefa; `null` depois do merge. Só a reabertura do card volta a Desenvolvimento. */
export function boardStage({ stage, session }: Pick<TaskItem, "stage" | "session">): BoardStage | null {
  if (stage !== "qa" && stage !== "done") return stage;
  return session.mepro?.back === "reopened" ? "code" : null;
}

/** Uma única distribuição nas duas visões, na ordem da fila. */
export function partitionTasks(items: TaskItem[]) {
  const stages: Record<BoardStage, TaskItem[]> = { code: [], review: [], ready: [] };
  const after: TaskItem[] = [];
  for (const item of items) {
    const stage = boardStage(item);
    (stage ? stages[stage] : after).push(item);
  }
  return { stages, after };
}

/** Os filtros da página: só o que as colunas não dizem. */
export type TaskFilter = "you" | "idle";
export const TASK_FILTERS: [TaskFilter, string][] = [["you", "Precisam de você"], ["idle", "Paradas"]];
/** Entregue não é parada: não falta fazer nada nela. */
export const inFilter = (t: Pick<TaskItem, "state" | "stage">, id: TaskFilter) => t.state.situation === id && !(id === "idle" && t.stage === "done");

/**
 * queue: abre a tarefa em Precisa de você, onde ela se resolve. details: a base
 * atrasada, nos Detalhes da tarefa. changes: abre as
 * alterações, de onde sai o MR. merge: abre o MR lá fora. open: abre a tarefa (e
 * retoma a pausada). archive: arquivar e limpar.
 */
export type TaskAction = { kind: "queue" | "details" | "changes" | "merge" | "archive" | "open"; label: string };
export type TaskItem = {
  id: string; session: Session; project?: Project;
  state: TaskState; stage: Stage; steps: Step[];
  /** A linha da fila Precisa de você, quando há. */
  row?: DecisionRow;
  title: string; key: string | null;
  origin: { key: string; kind: WorkKind; title: string } | null;
  since?: number;
  action: TaskAction | null;
};

function stageOf(steps: Step[], state: ChangeState | undefined): Stage {
  const cr = observedCr(state);
  const step = (id: Step["id"]) => steps.find((s) => s.id === id);
  if (cr?.state === "merged") return step("qa") && step("qa")!.state !== "done" ? "qa" : "done";
  if (cr?.state !== "open") return "code";
  const merge = step("merge")?.state;
  return step("review")?.state === "done" && (merge === "now" || merge === "you") && !conflictSaid(cr) ? "ready" : "review";
}

/** O código mudou e o app já conferiu que não há MR. */
const unsent = ({ kind, branch, usage }: Session, change: ChangeState | undefined) =>
  !kind && !!branch && !!change && "cr" in change && !change.cr && (usage?.linesAdded ?? 0) + (usage?.linesRemoved ?? 0) > 0;

type Scene = { session: Session; state: TaskState; stage: Stage; change: ChangeState | undefined; row?: DecisionRow; card?: MeproCard; request: "MR" | "PR" };
function actionOf({ session, state, stage, change, row, card, request }: Scene): TaskAction | null {
  const ship: TaskAction | null = unsent(session, change) ? { kind: "changes", label: `Revisar e abrir ${request}` } : null;
  const merge: TaskAction | null = stage === "ready" && crOf(change) ? { kind: "merge", label: "Fazer merge" } : null;
  if (row?.reasons[0].kind === "base") return { kind: "details", label: "Abrir Detalhes" };
  if (row) return row.reasons[0].kind !== "result" ? { kind: "queue", label: "Resolver" } : merge ?? ship ?? { kind: "queue", label: "Ver resultado" };
  if (state.situation === "work") return null;
  if (state.situation === "merge") return merge;
  const over = stage === "done" || (stage === "qa" && !!card && groupOf(card, null, null) === "released");
  if (over) return canArchive(session, crOf(change)) ? { kind: "archive", label: "Arquivar" } : null;
  if (state.situation !== "idle") return null;
  return session.status === "paused" ? { kind: "open", label: "Retomar" } : ship;
}

/** Depois do merge: o que a tarefa pede ou, sem isso, onde a entrega está pelo status do card. */
export function afterSaid({ state, session }: Pick<TaskItem, "state" | "session">, card?: MeproCard): string {
  if (state.situation === "you" || state.situation === "work") return state.label;
  if (!card?.status || session.card?.tracker === "jira") return "Mergeada";
  if (card.status === WAITING_BUILD) return "Falta chegar ao trunk";
  const group = groupOf(card, null, null);
  return group === "qa" ? "No trunk, falta o QA" : group === "released" ? "O QA aprovou" : group === "done" ? "Concluída" : `Card ainda em ${card.status}`;
}

type Input = {
  sessions: Session[];
  projects: Project[];
  cards: Record<string, MeproCard>;
  states: Record<string, ChangeState>;
  /** A fila de Precisa de você, já em ordem. */
  decisions: DecisionRow[];
  stepsOf: (s: Session) => Step[];
  stateOf: (s: Session) => TaskState;
  /** Como se chama o pedido onde a tarefa vai entrar. */
  request?: "MR" | "PR";
};

/** As tarefas na ordem da página: a fila de Precisa de você, o que anda há mais tempo e, no fim, as paradas. */
export function taskItems({ sessions, projects, cards, states, decisions, stepsOf, stateOf, request = "MR" }: Input): TaskItem[] {
  const at = new Map(decisions.map((d, i) => [d.sessionId, i]));
  const items = sessions.map((session): TaskItem => {
    const row = decisions[at.get(session.id) ?? -1];
    const [state, steps, project] = [stateOf(session), stepsOf(session), projects.find((x) => x.id === session.projectId)];
    const stage = stageOf(steps, states[session.id]);
    const key = taskKey(session);
    const where = whereOf(session, cards, {});
    return {
      id: session.id, session, project, state, stage, steps, row, key,
      title: taskTitle(session, cards, project?.name),
      origin: where && { ...where.work, title: where.workTitle ?? where.work.key },
      since: row ? row.since : (state.situation === "work" ? session.workingSince : undefined) ?? session.statusAt,
      action: actionOf({ session, state, stage, change: states[session.id], row, card: cards[key ?? ""], request }),
    };
  });
  const rank = (t: TaskItem) => (t.row ? at.get(t.id)! : t.state.situation === "idle" ? Infinity : decisions.length);
  return items.sort((a, b) => (rank(a) === rank(b) ? (a.since ?? Infinity) - (b.since ?? Infinity) || 0 : rank(a) - rank(b)));
}

const FIXES = Object.values(FIXING);
/** O que o Claude foi corrigir a pedido do app: "Resolvendo conflito". */
export const fixingOf = (steps: Step[]): string => steps.find((x) => x.state === "run" && FIXES.includes(x.hint ?? ""))?.hint ?? "";

/** O motivo em uma frase, para decidir sem abrir. O pedido do agente vem de `askSaid`, na hora de desenhar. */
export function taskSaid({ session: s, row, state, key, steps }: TaskItem, change: ChangeState | undefined, builds: BuildState | undefined): string {
  const doing = line([s.todos?.total ? `${s.todos.done}/${s.todos.total}` : "", s.summary ?? ""].filter(Boolean).join(" · "));
  // Sem resumo do agente, vale o que ele foi corrigir a pedido do app.
  if (!row) return state.situation === "work" ? doing || fixingOf(steps) : "";
  const cr = crOf(change);
  if (row.group === 1 && s.status === "working" && doing) return doing;
  switch (row.reasons[0].kind) {
    case "opening": return line(s.opening?.error ?? "");
    case "error": return line(s.error ?? "");
    case "uncertain": return "O app não confirmou o envio. Confira antes de repetir.";
    case "qa": return s.mepro?.status ? `${key ?? s.mepro.key} está em ${s.mepro.status}` : "";
    case "review": return cr ? threadSaid(cr) : "";
    case "ci": return cr ? buildSaid(cr, builds) : "";
    case "conflict": return cr ? conflictSaid(cr) : "";
    case "overlap": return "Outra tarefa mexe nos mesmos arquivos.";
    case "result": return line(s.summary ?? "");
    default: return "";
  }
}

export type GroupBy = "stage" | "work" | "project";
export type TaskGroup = {
  id: string; kind: "pdd" | "story" | "bug" | "project" | "loose";
  name: string; key?: string; project?: Project;
  items: TaskItem[];
  /** Tarefas da história (ou do PDD) que ainda não têm aba. */
  toOpen: number;
  /** História sem nenhuma tarefa: falta dividir, não abrir. */
  split?: boolean;
  /** Só no PDD: as histórias e as tarefas fora delas. */
  kids?: TaskGroup[]; direct?: TaskItem[];
  /** Só na história: o PDD dela. */
  work?: string;
};

type GroupInput = {
  cards: Record<string, MeproCard>; trees: Record<string, MeproCard[]>; projects: Project[];
  /** Com filtro ou busca: só o que tem tarefa à vista, sem "a abrir". */
  narrowed: boolean;
  /** Maestros abertos: o PDD aparece mesmo antes da primeira tarefa. */
  maestros: Session[];
};

export function taskGroups(items: TaskItem[], by: Exclude<GroupBy, "stage">, { cards, trees, projects, narrowed, maestros }: GroupInput): TaskGroup[] {
  const pick = (list: Session[]) => { const ids = new Set(list.map((s) => s.id)); return items.filter((t) => ids.has(t.id)); };
  const full = (g: TaskGroup) => g.items.length > 0 || g.toOpen > 0;
  if (by === "project") {
    const groups = projects.map((project): TaskGroup => ({
      id: project.id, kind: "project", name: project.name, project,
      items: items.filter(t => t.session.projectId === project.id), toOpen: 0,
    })).filter(full);
    const missing = items.filter(t => !projects.some(project => project.id === t.session.projectId));
    if (missing.length) groups.push({ id: "missing:project", kind: "loose", name: "Projeto indisponível", items: missing, toOpen: 0 });
    return groups;
  }
  const { pdds, bugs, loose } = groupByWork([...items.map((t) => t.session), ...(narrowed ? [] : maestros)], cards, trees, narrowed);
  return [
    ...pdds.map(({ work, title, direct, stories }): TaskGroup => {
      const kids = stories.map((h): TaskGroup => ({ id: `h:${h.key}`, kind: "story", key: h.key, name: h.title ?? "História", items: pick(h.sessions), toOpen: narrowed ? 0 : h.toOpen, split: h.split, work: work.key })).filter(full);
      return { id: `w:${work.key}`, kind: "pdd", key: work.key, name: title ?? "PDD", items: pick([...direct, ...stories.flatMap((h) => h.sessions)]), toOpen: kids.reduce((n, k) => n + k.toOpen, 0), kids, direct: pick(direct) };
    }),
    ...bugs.map(({ work, title, direct, stories }): TaskGroup => ({ id: `w:${work.key}`, kind: "bug", key: work.key, name: title ?? "Bug", items: pick([...direct, ...stories.flatMap((h) => h.sessions)]), toOpen: 0 })),
    { id: "loose", kind: "loose" as const, name: "Sem PDD ou Bug", items: pick(loose), toOpen: 0 },
  ].filter(full);
}
