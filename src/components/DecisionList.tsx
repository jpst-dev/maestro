import type { Proposal } from "../lib/routineSchedule";
import type { Ref } from "react";
import type { Session } from "../types";
import { decisionGroups, type DecisionRow } from "../lib/decisionQueue";
import { reviewLabel, type ReviewItem } from "../lib/reviewInbox";
import { ago } from "../lib/glance";
import { useNow } from "../lib/useNow";
import { AttentionIcon, CommentIcon, ForwardIcon, PassIcon } from "./Icons";

type Props = {
  rows: DecisionRow[];
  proposals?:Proposal[];
  reviews?: ReviewItem[];
  activeReview?: string | null;
  firstReviewRef?: Ref<HTMLButtonElement>;
  onReview?: (id: string) => void;
  selectedId: string | null;
  projectName: (session: Session) => string;
  onOpen: (id: string, reasonKey: string) => void;
  /** Último fato do histórico da sessão, para a dica da linha. A ordem da fila não muda. */
  lastFact?: (sessionId: string) => { text: string; at: number } | undefined;
};

const icons = [AttentionIcon, CommentIcon, PassIcon];

export function DecisionList({ proposals=[], rows, activeReview, reviews = [], firstReviewRef, onReview, selectedId, projectName, onOpen, lastFact }: Props) {
  const now = useNow();
  return (
    <div className="decision-list" aria-label="Decisões por sessão" role="region">
      {decisionGroups.map((label, group) => {
        const items = rows.filter(row => row.group === group);
        const incoming = group === 1 ? reviews : [];
        const pending=group===1 ? proposals : [];
        if (!items.length && !incoming.length && !pending.length) return null;
        const Icon = icons[group];
        return (
          <section key={label} data-group={group} aria-label={label}>
            <h3><Icon />{label}<span>{items.length + incoming.length + pending.length}</span></h3>
            {items.map(({ session, reasons, since }) => {
              const [first, ...others] = reasons;
              const name = projectName(session);
              const key = session.card?.key;
              const fact = lastFact?.(session.id);
              return (
                <div className="decision-row" key={session.id}>
                  <button type="button" className="decision-main" aria-current={selectedId === session.id ? "page" : undefined}
                    title={[name, session.title, session.branch, first.label, fact && `Último fato: ${fact.text}, ${ago(fact.at, now)}`].filter(Boolean).join(" · ")}
                    onClick={() => onOpen(session.id, first.key)}>
                    <span className="decision-meta">
                      <span>{name}{key && !session.title.includes(key) && " · " + key}</span>
                      {since != null && <time title={new Date(since).toLocaleString("pt-BR")}>{ago(since, now)}</time>}
                    </span>
                    <strong>{session.title}</strong>
                    {/* Motivo e ação na mesma linha; se a barra estiver estreita, a ação desce. */}
                    <span className="decision-foot">
                      <span className="decision-label">{first.label}</span>
                      <span className="decision-action">{first.action}<ForwardIcon /></span>
                    </span>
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
            {incoming.map((mr, index) => (
              <div className="decision-row" key={mr.id}>
                <button ref={index === 0 ? firstReviewRef : undefined} type="button" className="decision-main" aria-current={mr.id===activeReview ? "page" : undefined} onClick={() => onReview?.(mr.id)}>
                  <span className="decision-meta"><span>{mr.projectName} · !{mr.iid}</span><span>@{mr.author}</span></span>
                  <strong>{mr.title}</strong>
                  <span className="decision-foot">
                    <span className="decision-label">Revisão recebida</span>
                    <span className="decision-action">{reviewLabel(mr)}<ForwardIcon /></span>
                  </span>
                </button>
              </div>
            ))}
            {pending.map(item=><div className="decision-row agenda-proposal" tabIndex={-1} id={"proposal-"+item.id} aria-busy={!!item.busy} key={item.id}>
              <strong>{item.title}</strong><small>{item.detail}</small>
              {item.failure && !item.busy && <small role="alert">{item.failure}</small>}
              <div>{item.run && <button className="btn btn-primary btn-small" disabled={item.busy} onClick={item.run}>{item.busy?"Executando…":item.failure?"Tentar de novo":"Executar"}</button>}{" "}
                <button className="btn btn-ghost btn-small" disabled={item.busy} onClick={item.dismiss}>Dispensar</button></div>
            </div>)}
          </section>
        );
      })}
    </div>
  );
}
