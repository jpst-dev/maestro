import { useEffect, useRef } from "react";
import type { Session } from "../types";
import type { ArchivedSession } from "../lib/archive";
import { describeFact, RETENTION, type History, type SessionLog } from "../lib/sessionHistory";
import { CloseIcon } from "./Icons";

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** "14:32" hoje; "16/12, 18:02" em outro dia. */
const when = (at: number, now: number) =>
  new Date(at).toLocaleString("pt-BR", { ...(!sameDay(at, now) && { day: "2-digit", month: "2-digit" }), hour: "2-digit", minute: "2-digit" });

type TimelineProps = {
  log: SessionLog | undefined;
  /** No Resumo: só os mais novos e sem os textos de apoio, que ficam no histórico completo. */
  limit?: number;
  /** Marca de leitura: os fatos depois dela aparecem como novos. */
  newAfter?: number;
  now?: number;
};

/** Linha do tempo de uma sessão: o que o Maestro viu mudar, a fonte e a hora em que viu. */
export function SessionTimeline({ log, limit, newAfter, now = Date.now() }: TimelineProps) {
  if (!log) return <p className="summary-empty">O Maestro ainda não leu esta sessão.</p>;
  const events = [...log.events].reverse();
  const shown = limit ? events.slice(0, limit) : events;
  return (
    <div className="history">
      {events.length === 0 && <p className="summary-empty">Nada mudou desde que o Maestro começou a observar.</p>}
      <ol className="history-list">
        {shown.map((event) => {
          const { text, source } = describeFact(event);
          const fresh = newAfter !== undefined && event.seq > newAfter;
          return (
            <li key={event.seq} data-type={event.type} data-new={fresh || undefined} title={fresh ? "Novo desde a última visita" : undefined}>
              <time dateTime={new Date(event.at).toISOString()} title={`Observado em ${new Date(event.at).toLocaleString("pt-BR")}`}>{when(event.at, now)}</time>
              <span className="history-text">
                {text}
                {event.gap && <small>{limit ? "visto ao reabrir" : "Visto ao reabrir o Maestro. Pode ter acontecido com ele fechado."}</small>}
              </span>
              <span className="history-source">{source}</span>
            </li>
          );
        })}
      </ol>
      {!limit && (
        <p className="history-foot">
          {log.cut
            ? `Fatos mais antigos saíram pela retenção (${RETENTION.days} dias ou ${RETENTION.perSession} por sessão).`
            : `${log.seen ? "Observando desde" : "Observada a partir de"} ${when(log.since, now)}. O que aconteceu antes não está aqui.`}
        </p>
      )}
    </div>
  );
}

type DialogProps = {
  history: History;
  sessions: Session[];
  archived: ArchivedSession[];
  projectName: (projectId: string) => string | undefined;
  selected: string | null;
  onSelect: (id: string) => void;
  /** O disco falhou: o histórico vale só até fechar o app. */
  unsaved: boolean;
  onClear: () => void;
  onClose: () => void;
  now?: number;
};

/** Histórico de qualquer sessão ainda guardada, inclusive arquivada ou fechada, sem reabrir nada. */
export function HistoryDialog({ history, sessions, archived, projectName, selected, onSelect, unsaved, onClear, onClose, now = Date.now() }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const logs = history.sessions;
  const open = sessions.filter((s) => logs[s.id]);
  const filed = archived.filter((a) => logs[a.id] && !open.some((s) => s.id === a.id));
  const loose = Object.keys(logs).filter((id) => !open.some((s) => s.id === id) && !filed.some((a) => a.id === id));
  const current = selected && logs[selected] ? selected : (open[0]?.id ?? filed[0]?.id ?? loose[0] ?? null);
  const title = (name: string, project: string | undefined) => [name, project].filter(Boolean).join(" · ");
  return (
    <dialog ref={ref} className="dialog dialog-scroll history-dialog" onClose={onClose} aria-label="Histórico observado">
      <div className="archived-head">
        <h2>Histórico observado</h2>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Fechar" data-tip="Esc" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      {current ? (
        <>
          <select aria-label="Sessão" value={current} onChange={(e) => onSelect(e.target.value)}>
            {open.length > 0 && (
              <optgroup label="Abertas">
                {open.map((s) => <option key={s.id} value={s.id}>{title(s.title, projectName(s.projectId))}</option>)}
              </optgroup>
            )}
            {filed.length > 0 && (
              <optgroup label="Arquivadas">
                {filed.map((a) => <option key={a.id} value={a.id}>{title(a.title, a.projectName || projectName(a.projectId))}</option>)}
              </optgroup>
            )}
            {loose.length > 0 && (
              <optgroup label="Fechadas sem arquivar">
                {loose.map((id) => <option key={id} value={id}>{title("Sessão fechada", projectName(logs[id].projectId))}</option>)}
              </optgroup>
            )}
          </select>
          <SessionTimeline log={logs[current]} now={now} />
        </>
      ) : (
        <p className="muted">Nenhuma sessão observada ainda. Os fatos aparecem quando algo muda numa sessão aberta.</p>
      )}
      {unsaved && <p className="warning hint">O histórico não está sendo gravado no disco agora. O que aparece aqui vale até fechar o Maestro.</p>}
      <p className="hint muted small">
        Fica só o que o Maestro viu mudar, por até {RETENTION.days} dias, {RETENTION.perSession} fatos por sessão e {RETENTION.total.toLocaleString("pt-BR")} no total. Sem conversa, texto, arquivo ou nome de pessoa.
      </p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" disabled={!current} onClick={onClear}>Limpar todo o histórico</button>
      </div>
    </dialog>
  );
}
