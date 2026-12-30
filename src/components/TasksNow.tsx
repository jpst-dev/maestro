import { useEffect, useState, type ReactNode } from "react";
import type { ChangeState } from "../lib/board";
import { lookOf } from "../lib/attention";
import type { Step } from "../lib/deliverySteps";
import { taskKey, type MeproCard } from "../lib/mepro";
import { ago } from "../lib/glance";
import { line } from "../lib/mrList";
import { openRequests } from "../lib/permissions";
import { taskTitle } from "../lib/projects";
import { inboxKey, inboxLook, inboxSummary, type InboxItem } from "../lib/reviewInbox";
import { dayOf, dismiss, newsOf, observe, readSnapshot, roll, sinceLabel } from "../lib/sinceLast";
import { fixingOf, type TaskItem } from "../lib/taskList";
import type { Project, Session } from "../types";
import { MeMark } from "./Brand";
import { CloseIcon, DropdownIcon, ForwardIcon, TaskActivityIcon, InboxNavIcon, StageReadyIcon } from "./Icons";
import { inboxTitle } from "./Inbox";

/** O que andou desde a última visita, para a página abrir com as novidades. Some até outro dia no ×. */
export function useSinceLast(sessions: Session[], states: Record<string, ChangeState>, now: number) {
  const [saved, setSaved] = useState(() => localStorage.getItem("tasksSince"));
  const today = dayOf(now);
  const snap = roll(readSnapshot(saved), observe(sessions, states), today);
  const raw = JSON.stringify(snap);
  const keep = (text: string) => { localStorage.setItem("tasksSince", text); setSaved(text); };
  useEffect(() => { if (raw !== saved) keep(raw); }, [raw, saved]);
  const news = newsOf(snap);
  return news && { ...news, label: sinceLabel(news.from, today), onDismiss: () => keep(JSON.stringify(dismiss(snap))) };
}

type SinceProps = { news: NonNullable<ReturnType<typeof useSinceLast>>; request: "MR" | "PR"; mark: ReactNode; onMrs: () => void; onCards?: () => void };
export function SinceLast({ news: { label, merged, into, back, comments, onDismiss }, request, mark, onMrs, onCards }: SinceProps) {
  return (
    <section className="since" aria-label={label}>
      <h2>{label}</h2>
      {merged > 0 && <button type="button" className="btn btn-quiet btn-small" onClick={onMrs}>{mark}{merged} {merged === 1 ? `${request} entrou` : `${request}s entraram`}{into && ` em ${into}`}</button>}
      {back > 0 && <button type="button" className="btn btn-quiet btn-small" onClick={() => onCards?.()}><MeMark size={14} />O QA devolveu {back} {back === 1 ? "card" : "cards"}</button>}
      {comments > 0 && <button type="button" className="btn btn-quiet btn-small" onClick={onMrs}>{mark}{comments} {comments === 1 ? "comentário novo" : "comentários novos"}</button>}
      <span className="spacer" />
      <button type="button" className="icon-btn" aria-label="Dispensar as novidades" data-tip="Dispensar" onClick={onDismiss}><CloseIcon /></button>
    </section>
  );
}

export type Overview = "now" | "pending" | "after" | null;

/** O maestro também trabalha, mas não tem cartão próprio. */
export const workingNow = (sessions: Session[]) => sessions.filter((s) => lookOf(s) === "working")
  .sort((a, b) => (a.workingSince ?? Infinity) - (b.workingSince ?? Infinity) || 0);

type NowProps = {
  now: number;
  open: Overview;
  onToggle: (section: Overview) => void;
  inbox: InboxItem[];
  working: Session[];
  after: TaskItem[];
  children: ReactNode;
  projects: Project[];
  cards: Record<string, MeproCard>;
  stepsOf: (s: Session) => Step[];
  onInbox: (key?: string) => void;
  onOpen: (id: string) => void;
};

export function TasksNow({ now, open, onToggle, inbox, working, after, children, projects, cards, stepsOf, onInbox, onOpen }: NowProps) {
  const returns = after.filter(t => t.session.mepro?.back === "qa").length;
  const toggle = (id: NonNullable<Overview>, count: number, label: string, content: ReactNode) => (
    <button type="button" className={`overview-${id}`} aria-label={label} aria-controls={`tasks-${id}`} aria-expanded={!!count && open === id}
      disabled={!count} onClick={() => onToggle(open === id ? null : id)}>
      {content}{count > 0 && <DropdownIcon />}
    </button>
  );
  const summary = inboxSummary(inbox);
  const qa = returns ? `${returns} ${returns === 1 ? "retorno" : "retornos"} do QA` : "";
  return (
    <div className="tasks-now">
      <div className="tasks-overview">
        {toggle("now", working.length, `Agora, ${working.length} trabalhando`, <><TaskActivityIcon /><b>Agora</b><span>{working.length} trabalhando</span></>)}
        {toggle("pending", inbox.length, `${inbox.length} na fila. ${summary}`, <><span><InboxNavIcon />{inbox.length} na fila</span><small>{summary.replace(/, /g, " · ")}</small></>)}
        {toggle("after", after.length, `Depois do merge, ${after.length} ${qa}`, <><StageReadyIcon /><b>Depois do merge</b><span>{after.length}</span>{qa && <small>{qa}</small>}</>)}
      </div>
      <section id="tasks-now" hidden={open !== "now" || !working.length} aria-label="Agora">
        {working.map(s => {
          const pdd = s.kind === "maestro" && s.work ? s.work.key : null;
          const project = projects.find(x => x.id === s.projectId);
          const title = pdd ? `Maestro de ${cards[pdd]?.titulo ?? pdd}` : taskTitle(s, cards, project?.name);
          const steps = s.todos?.total ? s.todos : null;
          const { linesAdded: added = 0, linesRemoved: removed = 0 } = s.usage ?? {};
          return (
            <button key={s.id} type="button" className="now-tile" data-anchor={`now:${s.id}`} onClick={() => onOpen(s.id)}>
              <span className="mono">{pdd ?? taskKey(s) ?? project?.name}</span><b title={title}>{title}</b>
              <span>{s.opening ? "Abrindo" : fixingOf(stepsOf(s)) || "Trabalhando"}</span>
              {s.workingSince != null && <span className="task-when">{ago(s.workingSince, now)}</span>}
              {s.summary && <span className="now-summary" title={s.summary}>{line(s.summary)}</span>}
              {steps && <span role="progressbar" aria-label="Passos do agente" aria-valuemin={0} aria-valuemax={steps.total} aria-valuenow={steps.done}>{steps.done} de {steps.total} passos</span>}
              {!!(added || removed) && <span className="now-lines">+{added} −{removed}</span>}<ForwardIcon />
            </button>
          );
        })}
      </section>
      <section id="tasks-pending" hidden={open !== "pending" || !inbox.length} aria-label="Pendências">
        {open === "pending" && inbox.map(item => {
          const key = inboxKey(item);
          const look = inboxLook(item, item.kind === "task" ? openRequests(item.row.sessionId)[0] : undefined);
          const title = inboxTitle(item, { projects, cards });
          const code = item.kind === "review" ? `!${item.mr.iid}` : item.kind === "task" ? taskKey(item.row.session) : null;
          return (
            <button type="button" key={key} data-anchor={key} className="now-pending" onClick={() => onInbox(key)}>
              <span className="mono">{code}</span><b title={title}>{title}</b><span data-tone={look.tone}>{look.label}</span><ForwardIcon />
            </button>
          );
        })}
        <button type="button" className="btn btn-accent btn-small" onClick={() => onInbox()}>Resolver a fila</button>
      </section>
      <section id="tasks-after" hidden={open !== "after" || !after.length} aria-label="Depois do merge">
        <ul>{children}</ul>
      </section>
    </div>
  );
}
