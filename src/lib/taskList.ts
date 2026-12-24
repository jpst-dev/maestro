/**
 * Página Tarefas: cada tarefa aberta na etapa da entrega em que está, com o
 * motivo em uma frase e um botão. Só projeta o que o app já calcula: quem
 * precisa de você vem da `decisionQueue`, e a etapa, da linha do tempo.
 */
import type { Project, Session } from "../types";
import { canArchive } from "./archive";
import { crOf, FIXING, observedCr, type BuildState, type ChangeState } from "./board";
import type { DecisionKind, DecisionRow } from "./decisionQueue";
import type { Step } from "./deliverySteps";
import { taskKey, type MeproCard } from "./mepro";
import { buildSaid, conflictSaid, line, threadSaid } from "./mrList";
import { taskTitle } from "./projects";
import type { Situation, TaskState } from "./taskState";
import { groupByWork, whereOf, type WorkKind } from "./work";

export type Stage = "code" | "review" | "ready" | "qa" | "done";
export const STAGE_NAME: Record<Stage, string> = { code: "Desenvolvendo", review: "Em revisão", ready: "Pronta para merge", qa: "Com o QA", done: "Concluída" };
export const stagesFor = (qa: boolean): Stage[] => ["code", "review", "ready", ...(qa ? ["qa" as const] : []), "done"];

/** Os filtros da página. Concluída não é parada: não falta fazer nada nela. */
export type TaskFilter = Situation | "done";
export const TASK_FILTERS: [TaskFilter, string][] = [["you", "Precisam de você"], ["merge", "Falta o merge"], ["work", "Trabalhando"], ["wait", "Esperando"], ["idle", "Paradas"], ["done", "Concluídas"]];
export const taskFilter = (t: Pick<TaskItem, "state" | "stage">): TaskFilter => (t.state.situation === "idle" && t.stage === "done" ? "done" : t.state.situation);

/**
 * ask: responde ali mesmo. go: abre a tarefa no ponto do motivo. merge: abre o
 * MR lá fora. open: abre a tarefa (e retoma a pausada). archive: arquivar e limpar.
 */
export type TaskAction = { kind: "ask" | "go" | "merge" | "archive" | "open"; label: string };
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

const VERB: Record<Exclude<DecisionKind, "input">, TaskAction> = {
  uncertain: { kind: "go", label: "Conferir" }, opening: { kind: "ask", label: "Ver o erro" }, error: { kind: "ask", label: "Ver o erro" }, failed: { kind: "ask", label: "Ver envio" },
  qa: { kind: "ask", label: "Ver retorno" }, review: { kind: "ask", label: "Ver comentários" }, ci: { kind: "ask", label: "Ver o erro" }, conflict: { kind: "ask", label: "Ver conflito" },
  base: { kind: "go", label: "Abrir Detalhes" }, overlap: { kind: "go", label: "Ver comparação" }, result: { kind: "ask", label: "Ver resultado" },
};

function actionOf(session: Session, state: TaskState, stage: Stage, change: ChangeState | undefined, row?: DecisionRow): TaskAction | null {
  if (row) {
    const { kind, target } = row.reasons[0];
    if (kind !== "input") return VERB[kind];
    // Sem pedido estruturado, a única resposta é no terminal.
    return { kind: target === "chat" ? "ask" : "go", label: "Responder" };
  }
  if (state.situation === "work") return null;
  if (state.situation === "merge") return crOf(change) ? { kind: "merge", label: "Fazer merge" } : null;
  if (stage === "done") return canArchive(session, crOf(change)) ? { kind: "archive", label: "Arquivar" } : null;
  return session.status === "paused" && state.situation === "idle" ? { kind: "open", label: "Retomar" } : null;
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
};

/** As tarefas na ordem da página: a fila de Precisa de você, o que anda há mais tempo e, no fim, as paradas. */
export function taskItems({ sessions, projects, cards, states, decisions, stepsOf, stateOf }: Input): TaskItem[] {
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
      action: actionOf(session, state, stage, states[session.id], row),
    };
  });
  const rank = (t: TaskItem) => (t.row ? at.get(t.id)! : t.state.situation === "idle" ? Infinity : decisions.length);
  return items.sort((a, b) => (rank(a) === rank(b) ? (a.since ?? Infinity) - (b.since ?? Infinity) || 0 : rank(a) - rank(b)));
}

const FIXES = Object.values(FIXING);

/** O motivo em uma frase, para decidir sem abrir. O pedido do agente vem de `askSaid`, na hora de desenhar. */
export function taskSaid({ session: s, row, state, key, steps }: TaskItem, change: ChangeState | undefined, builds: BuildState | undefined): string {
  const doing = line([s.todos?.total ? `${s.todos.done}/${s.todos.total}` : "", s.summary ?? ""].filter(Boolean).join(" · "));
  // Sem resumo do agente, vale o que ele foi corrigir a pedido do app.
  if (!row) return state.situation === "work" ? doing || (steps.find((x) => x.state === "run" && FIXES.includes(x.hint ?? ""))?.hint ?? "") : "";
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
  id: string; kind: "stage" | "pdd" | "story" | "bug" | "project" | "loose";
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
  cards: Record<string, MeproCard>; trees: Record<string, MeproCard[]>; projects: Project[]; stages: Stage[];
  /** Com filtro ou busca: só o que tem tarefa à vista, sem "a abrir". */
  narrowed: boolean;
  /** Maestros abertos: o PDD aparece mesmo antes da primeira tarefa. */
  maestros: Session[];
};

export function taskGroups(items: TaskItem[], by: GroupBy, { cards, trees, projects, stages, narrowed, maestros }: GroupInput): TaskGroup[] {
  const pick = (list: Session[]) => { const ids = new Set(list.map((s) => s.id)); return items.filter((t) => ids.has(t.id)); };
  const full = (g: TaskGroup) => g.items.length > 0 || g.toOpen > 0;
  if (by === "stage") return stages.map((id): TaskGroup => ({ id, kind: "stage", name: STAGE_NAME[id], items: items.filter((t) => t.stage === id), toOpen: 0 })).filter(full);
  if (by === "project") return projects.map((project): TaskGroup => ({ id: project.id, kind: "project", name: project.name, project, items: items.filter((t) => t.session.projectId === project.id), toOpen: 0 })).filter(full);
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
