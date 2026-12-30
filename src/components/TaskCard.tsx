import type { ReactNode } from "react";
import { taskPolicy, mergedSuggestion } from "../lib/ruleRuntime";
import type { RuleBook } from "../lib/automationApi";
import { buildsOf, crOf, FIXING, observedCr } from "../lib/board";
import { isCodex } from "../lib/codex";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { ago } from "../lib/glance";
import { mrEvent, nextStatus, WAITING_BUILD, type MeproCard, type MeproEvent } from "../lib/mepro";
import { line } from "../lib/mrList";
import { useRequests, type OpenRequest } from "../lib/permissions";
import { splitTags } from "../lib/projects";
import { inboxLook } from "../lib/reviewInbox";
import { afterSaid, boardStage, taskSaid, type GroupBy, type TaskAction, type TaskItem } from "../lib/taskList";
import type { Session } from "../types";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import { CrChip } from "./CardParts";
import { CrTrack } from "./CrTrack";
import { FeedbackControls } from "./FeedbackControls";
import { BugIcon, CardNavIcon, ChevronIcon, PddIcon, SidebarPermissionIcon, SidebarQuestionIcon, TaskActivityIcon, TaskPausedIcon } from "./Icons";
import { DecisionLabel } from "./DecisionLabel";
import type { AskPage } from "./InboxFocus";
import { Monogram } from "./Monogram";
import { RailItem } from "./TasksRail";
import { taskDelivery, type DeliveryIntent } from "./taskDelivery";
import { TaskGlyph } from "./TaskGlyph";

export type TaskCardActions = {
  /** O que se sabe dos MRs e as ações dos avisos: o mesmo de Precisa de você. */
  ask: AskPage;
  cards: Record<string, MeproCard>;
  book?: RuleBook;
  unconfirmedDeployments?: Record<string, string>;
  menuFor: (s: Session) => MenuItem[];
  onOpen: (id: string) => void;
  /** Precisa de você, já nesta tarefa. */
  onResolve: (id: string) => void;
  /** Página de Cards com o card aberto; ausente quando a edição não tem a página. */
  onCards?: (key?: string) => void;
  onMerge: (id: string) => void;
  /** Página de MRs com o MR da tarefa aberto. */
  onMr?: (id: string) => void;
  githubLogin?: string;
  onDelivery?: (intent: DeliveryIntent) => void;
  onArchive: (id: string) => void;
  /** Move o card no ME.PRO para o status que o MR pede (revisão ou merge). */
  onMoveCard?: (sessionId: string, event: MeproEvent) => void;
};
type Props = TaskCardActions & { task: TaskItem; now: number };

const TIP: Partial<Record<TaskAction["kind"], string>> = { merge: "Abre o MR para você fazer o merge lá", changes: "Abre as alterações para conferir. O pedido sai de lá" };

function ActionButton({ quiet, queueLabel, ...p }: Props & { quiet?: boolean; queueLabel?: string }) {
  const { id, title, action, row } = p.task;
  if (!action) return null;
  const label = action.kind === "queue" && queueLabel ? queueLabel : action.label;
  const run = { queue: p.onResolve, details: () => p.ask.onOpen(id, row!.reasons[0].key), changes: p.ask.onChanges, merge: p.onMerge, archive: p.onArchive, open: p.onOpen }[action.kind];
  return <button type="button" className={`btn btn-small ${quiet || action.kind === "open" ? "btn-quiet" : "btn-primary"}`} aria-label={action.kind === "details" ? `${action.label} · ${row!.reasons[0].label}` : `${label}: ${title}`} data-tip={TIP[action.kind]} onClick={() => run(id)}>{label}{!quiet && <ChevronIcon open={false} />}</button>;
}

/** O que mais a tarefa tem a dizer: leitura que falhou, base atrasada, aviso em andamento e regra atendida. */
function extras(p: Props): { notes: ReactNode; menu: MenuItem[] } {
  const { session, row, key } = p.task;
  const { ask } = p;
  const state = ask.states[session.id];
  const cr = crOf(state);
  const card = p.cards[key ?? ""];
  const error = state && "error" in state ? state.error : null;
  const base = row?.reasons.find((r, i) => i > 0 && r.kind === "base");
  const suggestion = mergedSuggestion(p.book, session, cr?.gitlab, cr?.state);
  const asks = feedbacksFor(cr, buildsOf(ask.builds[session.id]), session.mepro);
  const about = asks.find((f) => f.key === row?.reasons[0].key) ?? asks.find((f) => modeOf(ask.feedbackModes, f) !== "off") ?? asks[0];
  const override = ask.overrides.get(session.id)?.find((o) => o.key === about?.key);
  const feedback = !about || (modeOf(ask.feedbackModes, about) === "off" && !override) ? null : about;
  // O MR andou (revisão ou merge) e o card no ME.PRO ainda não acompanhou.
  const event = mrEvent(cr);
  const to = event ? nextStatus(card, event) : null;
  const check = to && p.book && card && taskPolicy(p.book, session, cr?.gitlab, card.status ?? undefined).kind === "check";
  const deploying = p.unconfirmedDeployments && !session.kind && card?.status === WAITING_BUILD && cr?.provider === "gitlab" && cr.state === "merged"
    && p.unconfirmedDeployments[session.id] === JSON.stringify([card.key, cr.gitlab]);
  return {
    menu: to && !feedback && p.onMoveCard ? [{ icon: <CardNavIcon />, label: `Mover ${card!.key} para ${to}`, note: `Agora está em ${card!.status}`, onClick: () => p.onMoveCard!(session.id, event!) }, "separator"] : [],
    notes: (
      <>
        {error && <span className="task-note" data-tone="danger" title={error}>{ask.request} não lido</span>}
        {deploying && <span className="task-note" title="O ME.PRO ainda não mostra um deploy no trunk depois do merge deste MR.">Deploy não confirmado</span>}
        {suggestion && <span className="task-note">{suggestion.name} · {suggestion.action === "notify" ? "MR mergeado" : "Confira se já pode arquivar"}</span>}
        {check && <span className="task-note">Confira o projeto e o status do card em Automações.</span>}
        {base && <button type="button" className="link-btn task-note" aria-label={`Abrir Detalhes · ${base.label}`} onClick={() => ask.onOpen(session.id, base.key)}>{base.label}</button>}
        <FeedbackControls compact override={override} session={session} feedback={feedback} modes={ask.feedbackModes} held={ask.held} onSend={(fb) => ask.onFeedback(session.id, fb)} onAction={ask.onFeedbackAction} />
      </>
    ),
  };
}

type DisplayState = TaskItem["state"] & { queueLabel?: string; detail?: string };

/** O texto pode ser mais curto que o da fila. O destino e os motivos continuam os mesmos. */
export function taskDisplayState(task: TaskItem, cards: Props["cards"], requests: OpenRequest[] = []): DisplayState {
  const { row, state, session } = task;
  if (!boardStage(task) && !row) return { ...state, label: afterSaid(task, cards[task.key ?? ""]) };
  if (row && task.action?.kind === "queue") {
    const single = row.reasons.length === 1;
    const first = row.reasons[0].kind;
    const [request] = requests;
    if (first === "input" && request) {
      const look = inboxLook({ kind: "task", row }, request);
      if (row.target !== "chat") return { ...state, ...look };
      const question = look.icon === "question";
      return {
        ...state, ...look, label: question ? "Aguarda resposta" : "Pede autorização", detail: look.label,
        queueLabel: single && requests.length === 1 ? (question ? "Responder" : "Ver pedido") : undefined,
      };
    }
    if (single && first === "error") return { ...state, queueLabel: "Ver erro" };
    // O agente trata o CI desta versão. A revisão continua pendente na fila.
    if (single && first === "review" && session.status === "working") {
      const ci = task.steps.find(s => s.id === "ci" && s.state === "run");
      if (ci?.hint === FIXING.ci || ci?.hint === FIXING.build) {
        return { ...state, tone: "run", icon: "work", label: line(session.summary ?? "") || ci.hint, detail: state.label, queueLabel: "Ver revisão" };
      }
    }
  }
  // Entre as etapas da entrega, "Pronta" se leria como tarefa acabada.
  return state.icon === "ready" ? { ...state, label: "Parada" } : state;
}

const taskIcons: Partial<Record<DisplayState["icon"], typeof TaskActivityIcon>> = {
  work: TaskActivityIcon, ready: TaskPausedIcon, question: SidebarQuestionIcon, permission: SidebarPermissionIcon,
};

function TaskStatusIcon({ state }: { state: DisplayState }) {
  const Icon = taskIcons[state.icon];
  return Icon ? <Icon /> : <TaskGlyph state={state} />;
}

/** Título, estado, avisos e menu: os mesmos no quadro e ao lado dele. */
function useTask(p: Props, compact = false) {
  const { task } = p;
  const requests = useRequests(task.id);
  const { name, tags } = splitTags(task.title);
  const after = !boardStage(task);
  const state = taskDisplayState(task, p.cards, requests);
  const base = task.row?.reasons[0].kind === "base" ? task.row.reasons[0].key : null;
  const { notes, menu } = extras(p);
  const delivery = taskDelivery({ task, compact, state: p.ask.states[task.id], builds: p.ask.builds[task.id], githubLogin: p.githubLogin, onDelivery: p.onDelivery, onMr: p.onMr });
  const actionKey = JSON.stringify([delivery.requestKey, task.action?.kind, task.action?.kind === "details" && task.row?.reasons[0].key]);
  const items: MenuItem[] = [...delivery.menu, ...menu, ...p.menuFor(task.session)];
  // Menu items are positional. Close this task's menu if an entry changes places or destination.
  const menuKey = JSON.stringify([delivery.requestKey, delivery.buildKey, task.session.card?.url,
    items.map(item => item === "separator" ? null : item.label)]);
  return {
    requestKey: delivery.requestKey, points: delivery.points, state, notes, after, when: task.since != null ? ago(task.since, p.now) : null,
    open: <button type="button" className="task-open" title={task.title} aria-label={[task.key, task.title, state.label, state.detail].filter(Boolean).join(", ")} onClick={() => (base ? p.ask.onOpen(task.id, base) : p.onOpen(task.id))}>{name}{tags && <small>{tags}</small>}</button>,
    action: <ActionButton key={actionKey} {...p} quiet={compact} queueLabel={state.queueLabel} />,
    more: <ActionMenu buttonId={`task-menu-${task.id}`} menuKey={menuKey} label={`Mais ações de ${task.title}`} tip="Mais ações" items={items} />,
  };
}

/** O PDD ou Bug de onde a tarefa vem. */
const Origin = ({ origin }: { origin: NonNullable<TaskItem["origin"]> }) => <span className="task-from">{origin.kind === "bug" ? <BugIcon /> : <PddIcon />}<b>{origin.kind === "bug" ? "Bug" : "PDD"}</b><span title={origin.title}>{origin.title}</span></span>;

/** Uma tarefa no quadro: de quem é, o que é, o que falta e um botão só. `live`: Agora já mostra o que ela faz. */
export function TaskCard({ by, live, ...p }: Props & { by: GroupBy; live?: boolean }) {
  const { task } = p;
  const { session, row, key } = task;
  const t = useTask(p);
  const seen = observedCr(p.ask.states[task.id]);
  const cr = seen?.state === "closed" ? null : seen;
  const working = session.status === "working" || task.state.situation === "work";
  const said = taskSaid(task, p.ask.states[task.id], p.ask.builds[task.id]);
  // Um segundo motivo que o cartão já mostra em outro lugar não entra na frase.
  const reasons = row && { ...row, reasons: row.reasons.filter((r, i) => !i || !["ci", "review", "base"].includes(r.kind)) };
  // O título do grupo já diz o projeto, o PDD ou o Bug: o cartão não repete.
  const origin = by === "work" || !task.origin ? null : <Origin origin={task.origin} />;
  return (
    <article className="task-card" data-task={task.id} data-anchor={`item:${task.id}`} data-after={t.after || undefined} data-calm={(!t.after && t.state.situation === "idle") || undefined} data-tone={t.state.tone}>
      <span className="task-top">
        {task.project && by !== "project" && <><Monogram project={task.project} size={18} /><span className="task-project" title={task.project.name}>{task.project.name}</span></>}
        {isCodex(session) && <span className="task-agent">Codex</span>}
        {!key ? <span className="task-key">Sem card</span>
          : p.onCards ? <button type="button" className="cr-chip mono" aria-label={`Abrir o card ${key}`} data-tip="Abrir em Cards" onClick={() => p.onCards!(key)}>{key}</button> : <span className="task-key mono">{key}</span>}
        {!t.after && <span className="spacer" />}
        {cr && <CrChip key={t.requestKey} cr={cr} said={(cr.state === "merged" && !t.after) || "ref"} onOpen={p.onMr && (() => p.onMr!(task.id))} />}
        {!t.after && t.more}
      </span>
      <div className="task-name">
        {t.open}
        {t.after && <span className="rail-when">{t.when && <span className="task-when">{t.when}</span>}{t.more}</span>}
        {origin}
      </div>
      <CrTrack key={t.requestKey} points={t.points} request={cr?.provider === "github" ? "PR" : "MR"} onMr={p.onMr && (() => p.onMr!(task.id))} />
      <div className="task-status" title={[t.state.detail, said, t.when].filter(Boolean).join(" · ") || undefined}>
        <TaskStatusIcon state={t.state} />
        <span><DecisionLabel label={t.state.label} row={reasons} /></span>
        {working && !live && !!session.todos?.total && <small><progress aria-label="Passos do agente" max={session.todos.total} value={session.todos.done} />{session.todos.done} de {session.todos.total}</small>}
      </div>
      {t.action}
      {t.notes}
    </article>
  );
}

/** Resumo compacto da faixa sem filtros. As buscas usam TaskCard. */
export function MergedTask(p: Props) {
  const t = useTask(p, true);
  const { task } = p;
  return (
    <RailItem id={task.id} anchor={`item:${task.id}`} title={t.open} when={t.when} more={t.more} code={task.key ?? undefined} tone={task.row && t.state.tone}
      said={t.state.label} action={t.action}>{t.notes}</RailItem>
  );
}
