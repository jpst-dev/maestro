import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { taskPolicy, mergedSuggestion } from "../lib/ruleRuntime";
import type { RuleBook } from "../lib/automationApi";
import { buildsOf, crOf, observedCr } from "../lib/board";
import { isCodex } from "../lib/codex";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { describeTool, toolDetail } from "../lib/chat";
import { ago } from "../lib/glance";
import { mrEvent, nextStatus, WAITING_BUILD, type MeproCard, type MeproEvent } from "../lib/mepro";
import { crSigns, line, type CrSign } from "../lib/mrList";
import { questionsOf, useRequests, type OpenRequest } from "../lib/permissions";
import { inboxLook } from "../lib/reviewInbox";
import { STAGE_NAME, taskSaid, type GroupBy, type TaskItem } from "../lib/taskList";
import type { Session } from "../types";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import { CrChip } from "./CardParts";
import { FeedbackControls } from "./FeedbackControls";
import { BugIcon, CardNavIcon, CellIcon, PddIcon } from "./Icons";
import { DecisionLabel } from "./DecisionLabel";
import { TaskAsk, type AskPage } from "./InboxFocus";
import { Monogram } from "./Monogram";
import { Popover } from "./Popover";
import { TaskGlyph } from "./TaskGlyph";

export type TaskCardActions = {
  /** O que a caixa de resposta usa: o mesmo de Precisa de você. */
  ask: AskPage;
  cards: Record<string, MeproCard>;
  book?: RuleBook;
  unconfirmedDeployments?: Record<string, string>;
  menuFor: (s: Session) => MenuItem[];
  onOpen: (id: string) => void;
  onMerge: (id: string) => void;
  onArchive: (id: string) => void;
  /** Move o card no ME.PRO para o status que o MR pede (revisão ou merge). */
  onMoveCard?: (sessionId: string, event: MeproEvent) => void;
};
type Props = TaskCardActions & { task: TaskItem; by: GroupBy; now: number };

/** O pedido do agente em uma ou duas linhas: o comando, o arquivo ou a pergunta. */
function askSaid(req: OpenRequest, root: string): { text: string; mono: boolean } {
  const question = questionsOf(req)?.[0].question;
  if (question) return { text: line(question), mono: false };
  const tool = { id: "", name: req.toolName, input: req.toolInput };
  const view = describeTool(tool, root);
  return { text: line(view.target || toolDetail(tool)), mono: view.mono };
}

/** Botão que abre a pendência ali mesmo. A caixa some sozinha quando o motivo muda ou o pedido é respondido. */
function AskButton({ task: { id, title, row, action }, page }: { task: TaskItem; page: AskPage }) {
  const requests = useRequests(id);
  const reason = row!.reasons[0];
  const [open, setOpen] = useState<{ key: string; request: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const live = !!open && open.key === reason.key && (!open.request || requests.length > 0);
  const close = () => { setOpen(null); button.current?.focus(); };
  // O foco vai para a caixa, nunca para um botão de decisão: Enter repetido não autoriza nada.
  // Respondido, a caixa e o botão somem: o teclado continua na mesma tarefa.
  useEffect(() => {
    if (!live) return;
    box.current?.focus();
    return () => { if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"] .task-open`)?.focus(); };
  }, [live, id]);
  useEffect(() => { if (open && !live) setOpen(null); }, [open, live]);
  const permission = reason.kind === "input" && requests[0] && !questionsOf(requests[0]);
  return (
    <>
      <button ref={button} type="button" className="btn btn-small btn-primary" aria-haspopup="dialog" aria-expanded={live} onClick={() => (live ? close() : setOpen({ key: reason.key, request: requests.length > 0 }))}>{permission ? "Autorizar" : action!.label}</button>
      {live && (
        <Popover anchor={button} onClose={close} className="task-ask" role="dialog" aria-label={`${title}: ${reason.label}`}>
          <div ref={box} tabIndex={-1}><TaskAsk row={row!} look={inboxLook({ kind: "task", row: row! }, requests[0])} page={page} /></div>
        </Popover>
      )}
    </>
  );
}

function ActionButton(p: Props) {
  const { id, action, row } = p.task;
  if (!action) return null;
  if (action.kind === "ask") return <AskButton task={p.task} page={p.ask} />;
  const run = { go: () => p.ask.onOpen(id, row!.reasons[0].key), merge: () => p.onMerge(id), archive: () => p.onArchive(id), open: () => p.onOpen(id) }[action.kind];
  const base = row?.reasons[0].kind === "base" ? row.reasons[0].label : null;
  return <button type="button" className="btn btn-small btn-primary" aria-label={base ? `Abrir Detalhes · ${base}` : undefined} data-tip={action.kind === "merge" ? "Abre o MR para você fazer o merge lá" : undefined} onClick={run}>{action.label}</button>;
}

/** Os sinais do MR por extenso. O build de fora abre a página dele. */
export function CrSigns({ signs }: { signs: CrSign[] }) {
  if (!signs.length) return null;
  return (
    <span className="task-signs">
      {signs.map((x) => {
        const said = <><CellIcon kind={x.icon} /><span>{x.text}</span></>;
        return x.url
          ? <button key={x.id} type="button" className="task-sign" data-tone={x.tone} data-tip={x.tip} onClick={() => void openUrl(x.url!)}>{said}</button>
          : <span key={x.id} className="task-sign" data-tone={x.tone} title={x.tip}>{said}</span>;
      })}
    </span>
  );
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
        {deploying && <span className="task-note" title="O ME.PRO ainda não confirmou a versão integrada deste MR no trunk.">Deploy não confirmado</span>}
        {suggestion && <span className="task-note">{suggestion.name} · {suggestion.action === "notify" ? "MR mergeado" : "Confira se já pode arquivar"}</span>}
        {check && <span className="task-note">Confira o projeto e o status do card em Automações.</span>}
        {base && <button type="button" className="link-btn task-note" aria-label={`Abrir Detalhes · ${base.label}`} onClick={() => ask.onOpen(session.id, base.key)}>{base.label}</button>}
        <FeedbackControls compact override={override} session={session} feedback={feedback} modes={ask.feedbackModes} held={ask.held} onSend={(fb) => ask.onFeedback(session.id, fb)} onAction={ask.onFeedbackAction} />
      </>
    ),
  };
}

/** Estado, motivo e o que se lê em voz alta: iguais no cartão e na linha. */
function useTask(p: Props) {
  const { task } = p;
  const requests = useRequests(task.id);
  const state = task.row && requests[0] ? { ...task.state, ...inboxLook({ kind: "task", row: task.row }, requests[0]) } : task.state;
  const asked = task.row?.reasons[0].kind === "input" && requests[0] ? askSaid(requests[0], task.session.cwd) : null;
  const said = asked ?? { text: taskSaid(task, p.ask.states[task.id], p.ask.builds[task.id]), mono: false };
  const base = task.row?.reasons[0].kind === "base" ? task.row.reasons[0].key : null;
  const when = task.since != null ? ago(task.since, p.now) : null;
  const open = (
    <button type="button" className="task-open" title={task.title} aria-label={[task.key, task.title, state.label].filter(Boolean).join(", ")} onClick={() => (base ? p.ask.onOpen(task.id, base) : p.onOpen(task.id))}>{task.title}</button>
  );
  const why = said.text && <span className="task-why" title={said.text}>{said.mono ? <code>{said.text}</code> : said.text}</span>;
  const seen = observedCr(p.ask.states[task.id]);
  const cr = seen?.state === "closed" ? null : seen;
  const signs = cr ? crSigns(cr, p.ask.builds[task.id]) : [];
  // CI, build e revisão já estão nos sinais do MR: como segundo motivo, seriam repetição.
  const row = task.row && { ...task.row, reasons: task.row.reasons.filter((r, i) => !i || (r.kind !== "ci" && r.kind !== "review")) };
  const chip = cr && <CrChip cr={cr} said={cr.state === "merged" || "ref"} />;
  const look = <span className="task-state" data-tone={state.tone}><TaskGlyph state={state} /><span><DecisionLabel label={state.label} row={row} /></span></span>;
  const { notes, menu } = extras(p);
  const more = <ActionMenu label={`Mais ações de ${task.title}`} tip="Mais ações" items={[...menu, ...p.menuFor(task.session)]} />;
  return { state, open, why, look, when, notes, more, chip, signs };
}

const Key = ({ task }: { task: TaskItem }) => <span className={task.key ? "task-key mono" : "task-key"}>{task.key ?? "Sem card"}</span>;

/** O PDD ou Bug de onde a tarefa vem. */
const Origin = ({ origin }: { origin: NonNullable<TaskItem["origin"]> }) => <>{origin.kind === "bug" ? <BugIcon /> : <PddIcon />}<b>{origin.kind === "bug" ? "Bug" : "PDD"}</b><span title={origin.title}>{origin.title}</span></>;

/** Uma tarefa no quadro: de quem é, o que é, como está, por quê, e um botão só. Parada, encolhe. */
export function TaskCard(p: Props) {
  const { task, by } = p;
  const t = useTask(p);
  const calm = t.state.situation === "idle";
  // O título do grupo já diz o projeto, o PDD ou o Bug: o cartão não repete.
  const inProject = by === "project";
  const origin = by === "work" || calm ? null : task.origin;
  const from = (!inProject || origin) && <span className="task-from">{!inProject && <Key task={task} />}{origin && <Origin origin={origin} />}</span>;
  return (
    <article className="task-card" data-task={task.id} data-calm={calm || undefined} data-tone={t.state.tone}>
      <span className="task-top">
        {task.project && <Monogram project={task.project} size={20} />}
        {inProject ? <Key task={task} /> : <span className="task-project" title={task.project?.name}>{task.project?.name}</span>}
        {isCodex(task.session) && <span className="task-agent">Codex</span>}
        <span className="spacer" />
        {t.when && <span className="task-when">{t.when}</span>}
        {t.more}
      </span>
      {calm ? <span className="task-line"><span className="task-what">{t.open}{from}</span><ActionButton {...p} /></span> : <>{t.open}{from}</>}
      {!calm && t.look}
      {t.why}
      {t.notes}
      {!calm && <CrSigns signs={t.signs} />}
      {!calm && (t.chip || task.action) && <span className="task-foot">{t.chip}<ActionButton {...p} /></span>}
    </article>
  );
}

/** A mesma tarefa na visão em lista. */
export function TaskRow(p: Props) {
  const { task, by } = p;
  const t = useTask(p);
  const project = by !== "project" && task.project?.name;
  const origin = by !== "work" && task.origin;
  return (
    <article className="task-row" data-task={task.id} data-tone={t.state.tone}>
      {task.project ? <Monogram project={task.project} size={20} /> : <span />}
      <span className="task-what">
        {t.open}
        <span className="task-from">
          {task.key && <Key task={task} />}
          {project && <span className="task-project" title={project}>{project}</span>}
          {origin && <Origin origin={origin} />}
        </span>
      </span>
      <span className="task-now">{t.look}{t.why}{t.notes}</span>
      {by !== "stage" && <span className="task-stage" data-stage={task.stage}>{STAGE_NAME[task.stage]}</span>}
      <span className="task-cr">{t.chip}</span>
      <span className="task-checks">{(["ci", "review"] as const).map((part) => <span key={part} className={`task-${part}`}><CrSigns signs={t.signs.filter((x) => x.part === part)} /></span>)}</span>
      <span className="task-when">{t.when}</span>
      <span className="task-end"><ActionButton {...p} />{t.more}</span>
    </article>
  );
}
