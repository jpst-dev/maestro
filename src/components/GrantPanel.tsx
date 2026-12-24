import { useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import { canRelaunch, grantDiffers, grantSessions, staleGrant, GRANT_ITEMS, NEVER, type Grant, type GrantItem } from "../lib/grant";

import { GrantIcon } from "./Icons";
import { Popover } from "./Popover";

type Props = {
  maestro: Session;
  sessions: Session[];
  /** Salva (null = revoga) e reabre o Claude das abas paradas para valer. */
  onApply: (grant: Grant | null) => void;
  onRetry: (id: string) => void;
};

const ITEMS = Object.keys(GRANT_ITEMS) as GrantItem[];

/** Onde a concessão está em cada aba. */
export function stateOf(s: Session, sessions: Session[]): string {
  if (s.grantOpening !== undefined) return "abrindo";
  if (s.grantRetry === "start") return "falha ao abrir o Claude";
  if (s.grantRetry === "stop") return "falha ao encerrar o Claude anterior";
  if (s.deliveryIssue === "uncertain") return "confira o envio no terminal da aba";
  if (s.status === "exited") return "Claude encerrado";
  if (s.status === "paused") return "vale quando você abrir a aba";
  if (s.grantApplied !== undefined && !grantDiffers(s, sessions)) return "valendo";
  if (s.grantApplied === undefined) return "abrindo";
  if (!canRelaunch(s)) return "vale quando o Claude parar (o app reabre sozinho)";
  return "falta aplicar";
}

/** Abas que o painel mostra: as que a concessão alcança e as que ainda seguem uma anterior (revogada ou mudada). */
export function grantRows(maestro: Session, sessions: Session[]): Session[] {
  const key = maestro.work?.key ?? "";
  const grant = maestro.grant ?? null;
  const reached = grant ? grantSessions(maestro, sessions, grant.coordinator) : [];
  return sessions.filter((s) => reached.includes(s) || (s.work?.key === key && (s.grantRetry || staleGrant(s, sessions))));
}

/**
 * Concessão do PDD, em Permissões na conversa do maestro: o que a aba coordenadora pode
 * pedir às abas do PDD sem você repetir em cada uma. O app grava isso na
 * configuração de cada aba, não no texto de um agente.
 */
export function GrantPanel({ maestro, sessions, onApply, onRetry }: Props) {
  const key = maestro.work?.key ?? "";
  const grant = maestro.grant ?? null;
  const candidates = sessions.filter((s) => s.work?.key === key);
  const [coordinator, setCoordinator] = useState(grant?.coordinator ?? maestro.id);
  const [items, setItems] = useState<GrantItem[]>(grant?.items ?? ["code", "run", "commit"]);
  const rows = grantRows(maestro, sessions);
  const revoking = !grant && rows.length > 0;
  const toggle = (i: GrantItem) => setItems((xs) => (xs.includes(i) ? xs.filter((x) => x !== i) : ITEMS.filter((x) => x === i || xs.includes(x))));

  return (
    <section>
      <h3 className="summary-h">O que a coordenadora pode pedir às tarefas</h3>
      <div className="summary-box grant">
        {revoking ? (
          <p className="summary-empty">Revogação pendente nestas abas:</p>
        ) : (
          <>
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
            <p className="summary-empty">Aplicar reabre o Claude das abas paradas; as que estão trabalhando reabrem quando pararem. A conversa continua.</p>
          </>
        )}
        {rows.length > 0 && (
          <ul className="grant-tabs">
            {rows.map((s) => (
              <li key={s.id}>
                <span className="grant-tab">{s.title}</span> <span className="muted">· {stateOf(s, sessions)}</span>
                {canRelaunch(s) && (s.grantRetry || (s.status === "exited" && grantDiffers(s, sessions))) && (
                  <button type="button" className="link-btn grant-retry" onClick={() => onRetry(s.id)}>
                    {revoking ? "Aplicar revogação" : "Tentar aplicar de novo"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Botão "Permissões" da conversa do maestro. O ponto avisa que falta aplicar em alguma tarefa. */
export function GrantMenu(p: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const stuck = grantRows(p.maestro, p.sessions).filter((s) => s.grantRetry).length;
  const close = () => { setOpen(false); button.current?.focus(); };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  return (
    <>
      <button ref={button} type="button" className="btn btn-quiet btn-small grant-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="Permissões do maestro" onClick={() => (open ? close() : setOpen(true))} data-tip="O que o maestro pode pedir às tarefas sem você repetir em cada uma">
        <GrantIcon /><span>Permissões</span>
        {stuck > 0 && <span className="tab-dirty" role="img" aria-label={stuck === 1 ? "Falta aplicar em 1 tarefa" : `Falta aplicar em ${stuck} tarefas`} />}
      </button>
      {open && (
        <Popover anchor={button} side="above-start" onClose={close} className="grant-pop" role="dialog" aria-label="Permissões do maestro">
          <div ref={box} tabIndex={-1}><GrantPanel {...p} /></div>
        </Popover>
      )}
    </>
  );
}
