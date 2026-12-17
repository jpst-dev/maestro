import type { Session } from "../types";
import { decisionGroups, type DecisionRow } from "../lib/decisionQueue";
import { ago } from "../lib/glance";
import { useNow } from "../lib/useNow";
import { AttentionIcon, CommentIcon, ForwardIcon, PassIcon } from "./Icons";

type Props = {
  rows: DecisionRow[];
  selectedId: string | null;
  projectName: (session: Session) => string;
  onOpen: (id: string, reasonKey: string) => void;
  /** Último fato do histórico da sessão. Só informa: a ordem da fila não muda. */
  lastFact?: (sessionId: string) => { text: string; at: number } | undefined;
};

const icons = [AttentionIcon, CommentIcon, PassIcon];

export function DecisionList({ rows, selectedId, projectName, onOpen, lastFact }: Props) {
  const now = useNow();
  return (
    <div className="decision-list" aria-label="Decisões por sessão" role="region">
      {decisionGroups.map((label, group) => {
        const items = rows.filter(row => row.group === group);
        if (!items.length) return null;
        const Icon = icons[group];
        return (
          <section key={label} data-group={group} aria-label={label}>
            <h3><Icon />{label}<span>{items.length}</span></h3>
            {items.map(({ session, reasons, since }) => {
              const [first, ...others] = reasons;
              const name = projectName(session);
              const key = session.card?.key;
              const fact = lastFact?.(session.id);
              return (
                <div className="decision-row" key={session.id}>
                  <button type="button" className="decision-main" aria-current={selectedId === session.id ? "page" : undefined}
                    title={[name, session.title, session.branch, first.label].filter(Boolean).join(" · ")}
                    onClick={() => onOpen(session.id, first.key)}>
                    <span className="decision-meta">
                      <span>{name}{key && !session.title.includes(key) && " · " + key}</span>
                      {since != null && <time title={new Date(since).toLocaleString("pt-BR")}>{ago(since, now)}</time>}
                    </span>
                    <strong>{session.title}</strong>
                    <span className="decision-label">{first.label}</span>
                    <span className="decision-action">{first.action}<ForwardIcon /></span>
                    {fact && (
                      <span className="decision-fact" title={`Observado em ${new Date(fact.at).toLocaleString("pt-BR")}`}>
                        Último fato: {fact.text} · {ago(fact.at, now)}
                      </span>
                    )}
                  </button>
                  {!!others.length && (
                    <details>
                      <summary>+ {others.length} {others.length === 1 ? "motivo" : "motivos"}</summary>
                      {others.map(reason => (
                        <button type="button" key={reason.key} title={reason.action} onClick={() => onOpen(session.id, reason.key)}>
                          {reason.label}<ForwardIcon />
                        </button>
                      ))}
                    </details>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
