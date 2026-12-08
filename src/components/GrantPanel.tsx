import { useState } from "react";
import type { Session } from "../types";
import { canRelaunch, grantFor, grantSessions, grantStamp, GRANT_ITEMS, NEVER, type Grant, type GrantItem } from "../lib/grant";

type Props = {
  maestro: Session;
  sessions: Session[];
  /** Salva (null = revoga) e reabre o Claude das abas paradas para valer. */
  onApply: (grant: Grant | null) => void;
};

const ITEMS = Object.keys(GRANT_ITEMS) as GrantItem[];

/** Onde a concessão está em cada aba. */
function stateOf(s: Session, sessions: Session[]): string {
  if ((s.grantApplied ?? "") === grantStamp(grantFor(s, sessions))) return "valendo";
  if (s.status === "paused") return "vale quando você abrir a aba";
  if (!canRelaunch(s)) return "vale quando o Claude parar e você aplicar de novo";
  return "falta aplicar";
}

/**
 * Concessão do PDD, no Resumo da aba maestro: o que a aba coordenadora pode
 * pedir às abas do PDD sem você repetir em cada uma. O app grava isso na
 * configuração de cada aba, não no texto de um agente.
 */
export function GrantPanel({ maestro, sessions, onApply }: Props) {
  const key = maestro.work?.key ?? "";
  const grant = maestro.grant ?? null;
  const candidates = sessions.filter((s) => s.work?.key === key);
  const [coordinator, setCoordinator] = useState(grant?.coordinator ?? maestro.id);
  const [items, setItems] = useState<GrantItem[]>(grant?.items ?? ["code", "run", "commit"]);
  const reached = grant ? grantSessions(maestro, sessions, grant.coordinator) : [];
  const toggle = (i: GrantItem) => setItems((xs) => (xs.includes(i) ? xs.filter((x) => x !== i) : ITEMS.filter((x) => x === i || xs.includes(x))));

  return (
    <section>
      <h3 className="summary-h">O que a coordenadora pode pedir às abas</h3>
      <div className="summary-box grant">
        <label className="grant-row">
          <span>Aba coordenadora</span>
          <select value={coordinator} onChange={(e) => setCoordinator(e.target.value)}>
            {candidates.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        {ITEMS.map((i) => (
          <label key={i} className="check">
            <input type="checkbox" checked={items.includes(i)} onChange={() => toggle(i)} />
            <span>
              {GRANT_ITEMS[i].label}
              {GRANT_ITEMS[i].who === "coordinator" && <span className="muted"> (a própria coordenadora)</span>}
            </span>
          </label>
        ))}
        <p className="summary-empty">
          Sempre com você, pedido na própria aba: push, abrir MR, gravar em ambiente compartilhado (trunk), mudar status de card e usar credenciais.
        </p>
        <p className="summary-empty">Bloqueado mesmo se você pedir: {NEVER.join("; ")}.</p>
        <div className="grant-actions">
          <button type="button" className="btn btn-accent btn-xs" disabled={!items.length} onClick={() => onApply({ coordinator, items, at: Date.now() })}>
            {grant ? "Salvar e aplicar" : "Conceder e aplicar"}
          </button>
          {grant && (
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => onApply(null)}>
              Revogar
            </button>
          )}
        </div>
        <p className="summary-empty">Aplicar reabre o Claude das abas paradas; a conversa continua.</p>
        {reached.length > 0 && (
          <ul className="grant-tabs">
            {reached.map((s) => (
              <li key={s.id}>
                <span className="grant-tab">{s.title}</span> <span className="muted">· {stateOf(s, sessions)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
