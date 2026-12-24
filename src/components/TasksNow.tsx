import { useEffect, useState, type ReactNode } from "react";
import type { ChangeState } from "../lib/board";
import { lookOf } from "../lib/attention";
import { ago } from "../lib/glance";
import type { Step } from "../lib/deliverySteps";
import type { MeproCard } from "../lib/mepro";
import { line } from "../lib/mrList";
import { openRequests } from "../lib/permissions";
import { taskTitle } from "../lib/projects";
import { inboxLook, inboxSummary, type InboxItem } from "../lib/reviewInbox";
import { dayOf, dismiss, newsOf, observe, readSnapshot, roll, sinceLabel } from "../lib/sinceLast";
import { fixingOf } from "../lib/taskList";
import type { Project, Session } from "../types";
import { MeMark } from "./Brand";
import { CloseIcon, InboxIcon, PddIcon } from "./Icons";
import { inboxTitle } from "./Inbox";
import { Monogram } from "./Monogram";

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

const TILES = 3;
/** Quem está trabalhando agora, há mais tempo primeiro. O maestro também conta. */
const workingNow = (sessions: Session[]) => sessions.filter((s) => lookOf(s) === "working").sort((a, b) => (a.workingSince ?? Infinity) - (b.workingSince ?? Infinity) || 0);

type NowProps = { inbox: InboxItem[]; sessions: Session[]; projects: Project[]; cards: Record<string, MeproCard>; stepsOf: (s: Session) => Step[]; now: number; all: boolean; onAll: (all: boolean) => void; onInbox: () => void; onOpen: (id: string) => void };
/** As sessões que Agora mostra: o cartão delas não repete o que está aqui. */
export const nowShown = (sessions: Session[], inbox: InboxItem[], all: boolean) => (all ? workingNow(sessions) : workingNow(sessions).slice(0, TILES - (inbox.length ? 1 : 0)));

/** Agora: o que espera a pessoa, resolvido em Precisa de você, e o que o Claude está fazendo. */
export function TasksNow({ inbox, sessions, projects, cards, stepsOf, now, all, onAll, onInbox, onOpen }: NowProps) {
  const working = workingNow(sessions);
  const shown = nowShown(sessions, inbox, all);
  if (!inbox.length && !working.length) return null;
  const rest = working.length - nowShown(sessions, inbox, false).length;
  return (
    <section className="tasks-now" aria-label="Agora">
      <header>
        <h2>Agora</h2>
        {rest > 0 && <button type="button" className="btn btn-quiet btn-small" aria-expanded={all} onClick={() => onAll(!all)}>{all ? "Mostrar menos" : `Mostrar mais ${rest}`}</button>}
      </header>
      <div className="now-tiles">
        {inbox.length > 0 && <Queue inbox={inbox} projects={projects} cards={cards} onInbox={onInbox} />}
        {shown.map((s) => <Working key={s.id} session={s} project={projects.find((x) => x.id === s.projectId)} cards={cards} fixing={fixingOf(stepsOf(s))} now={now} onOpen={onOpen} />)}
      </div>
    </section>
  );
}

function Queue({ inbox, projects, cards, onInbox }: Pick<NowProps, "inbox" | "projects" | "cards" | "onInbox">) {
  const [first] = inbox;
  const look = inboxLook(first, first.kind === "task" ? openRequests(first.row.sessionId)[0] : undefined);
  const title = inboxTitle(first, { projects, cards });
  return (
    <article className="now-queue">
      <h3>{inbox.length} {inbox.length === 1 ? "espera" : "esperam"} você</h3>
      <p>{inboxSummary(inbox)}</p>
      <strong title={title}>{title}</strong>
      <span className="now-look" data-tone={look.tone}><InboxIcon kind={look.icon} /><span title={look.label}>{look.label}</span></span>
      <button type="button" className="btn btn-accent btn-small" onClick={onInbox}>Resolver a fila</button>
    </article>
  );
}

function Working({ session: s, project, cards, fixing, now, onOpen }: { session: Session; project?: Project; fixing: string; cards: Record<string, MeproCard>; now: number; onOpen: (id: string) => void }) {
  const pdd = s.kind === "maestro" && s.work ? s.work.key : null;
  const title = pdd ? `Maestro de ${cards[pdd]?.titulo ?? pdd}` : taskTitle(s, cards, project?.name);
  const doing = line(s.summary ?? "");
  const { linesAdded: added = 0, linesRemoved: removed = 0 } = s.usage ?? {};
  const steps = s.todos?.total ? s.todos : null;
  return (
    <article className="now-tile">
      <span className="task-top">
        {pdd ? <span className="task-from"><PddIcon /><b>PDD</b><span className="mono">{pdd}</span></span> : <>{project && <Monogram project={project} size={20} />}<span className="task-project">{project?.name}</span></>}
        <span className="spacer" />
        {s.workingSince != null && <span className="task-when">{ago(s.workingSince, now)}</span>}
      </span>
      <button type="button" className="task-open" title={title} onClick={() => onOpen(s.id)}>{title}</button>
      <span className="now-look" data-tone="run"><span className="meter" aria-hidden="true"><i /><i /><i /></span><span>{s.opening ? "Abrindo" : fixing || "Trabalhando"}</span></span>
      {doing && <p title={doing}>{doing}</p>}
      {(steps || !!(added || removed)) && (
        <span className="now-steps">
          {steps && <span role="progressbar" aria-label="Passos do Claude" aria-valuemin={0} aria-valuemax={steps.total} aria-valuenow={steps.done}><i style={{ width: `${(steps.done / steps.total) * 100}%` }} /></span>}
          <span>{steps && `${steps.done} de ${steps.total} passos`}</span>
          {!!(added || removed) && <span title="Linhas alteradas">+{added} −{removed}</span>}
        </span>
      )}
    </article>
  );
}
