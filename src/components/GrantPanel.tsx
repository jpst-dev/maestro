import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Session } from "../types";
import { canRelaunch, grantDiffers, grantSessions, staleGrant, GRANT_ITEMS, NEVER, type Grant, type GrantItem } from "../lib/grant";
import { GrantIcon } from "./Icons";
import { PddDialog } from "./PddDialogs";

type Props = {
  maestro: Session;
  sessions: Session[];
  /** Salva (null = revoga) e reabre o Claude das abas paradas para valer. */
  onApply: (grant: Grant | null) => void;
  onRetry: (id: string) => void;
  /** Como a aba aparece na lista. */
  titleOf?: (s: Session) => string;
};

const ITEMS = Object.keys(GRANT_ITEMS) as GrantItem[];

type Tone = "success" | "attention" | "danger" | "muted";
/** Onde a concessão está em cada aba. */
export function stateOf(s: Session, sessions: Session[]): [string, Tone] {
  if (s.grantOpening !== undefined) return ["Abrindo", "muted"];
  if (s.grantRetry === "start") return ["Falha ao abrir", "danger"];
  if (s.grantRetry === "stop") return ["Falha ao encerrar", "danger"];
  if (s.deliveryIssue === "uncertain") return ["confira o envio no terminal da aba", "attention"];
  if (s.status === "exited") return ["Claude encerrado", "muted"];
  if (s.status === "paused") return ["Ao abrir a aba", "muted"];
  if (s.grantApplied !== undefined && !grantDiffers(s, sessions)) return ["Em vigor", "success"];
  if (s.grantApplied === undefined) return ["Abrindo", "muted"];
  if (!canRelaunch(s)) return ["Quando parar", "attention"];
  return ["Falta aplicar", "attention"];
}

/** O que está marcado na janela difere do que foi concedido. */
export const grantChanged = (grant: Grant | null, coordinator: string, items: GrantItem[]) =>
  !!grant && (grant.coordinator !== coordinator || ITEMS.some((i) => grant.items.includes(i) !== items.includes(i)));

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
export function GrantPanel({ maestro, sessions, onApply, onRetry, titleOf = (s) => s.title }: Props) {
  const key = maestro.work?.key ?? "";
  const grant = maestro.grant ?? null;
  const candidates = sessions.filter((s) => s.work?.key === key);
  const [coordinator, setCoordinator] = useState(grant?.coordinator ?? maestro.id);
  const [items, setItems] = useState<GrantItem[]>(grant?.items ?? ["code", "run", "commit"]);
  const rows = grantRows(maestro, sessions);
  const revoking = !grant && rows.length > 0;
  const toggle = (i: GrantItem) => setItems((xs) => (xs.includes(i) ? xs.filter((x) => x !== i) : ITEMS.filter((x) => x === i || xs.includes(x))));
  const check = (i: GrantItem) => <label key={i} className="check"><input type="checkbox" checked={items.includes(i)} onChange={() => toggle(i)} /><span>{GRANT_ITEMS[i].label}</span></label>;

  return (
    <>
      <div className="pdd-body">
        {revoking ? <p className="pdd-empty">Revogação pendente nestas abas:</p> : <>
          <div className="grant-row">
            <span aria-hidden="true">Aba coordenadora</span>
            <select aria-label="Aba coordenadora" value={coordinator} onChange={(e) => setCoordinator(e.target.value)}>
              {candidates.map((s) => <option key={s.id} value={s.id}>{titleOf(s)}</option>)}
            </select>
          </div>
          <fieldset><legend>O que pode pedir às outras sessões</legend>{ITEMS.filter((i) => GRANT_ITEMS[i].who === "tabs").map(check)}</fieldset>
          <fieldset><legend>Apenas na coordenadora</legend>{ITEMS.filter((i) => GRANT_ITEMS[i].who === "coordinator").map(check)}</fieldset>
          <p className="pdd-empty">Sempre com você, pedido na própria aba: push, abrir MR, gravar em ambiente compartilhado (trunk), mudar status de card e usar credenciais.</p>
          <details>
            <summary>Restrições permanentes</summary>
            <p className="pdd-empty">Bloqueado mesmo se você pedir:</p>
            <ul>{NEVER.map((rule) => <li key={rule}>{rule}</li>)}</ul>
          </details>
        </>}
        {rows.length > 0 && <>
          {!revoking && <h3>Aplicação atual</h3>}
          <ul className="grant-tabs">
            {rows.map((s) => {
              const [said, tone] = stateOf(s, sessions);
              return (
                <li key={s.id}>
                  <span className="grant-tab" title={titleOf(s)}>{titleOf(s)}</span>
                  {canRelaunch(s) && (s.grantRetry || (s.status === "exited" && grantDiffers(s, sessions))) && (
                    <button type="button" className="link-btn grant-retry" onClick={() => onRetry(s.id)}>{revoking ? "Aplicar revogação" : "Tentar aplicar de novo"}</button>
                  )}
                  <span className="grant-state" data-tone={tone}>{said}</span>
                </li>
              );
            })}
          </ul>
        </>}
        {!revoking && <p className="pdd-empty">Aplicar reabre o Claude das abas paradas; as que estão trabalhando reabrem quando pararem. A conversa continua.</p>}
      </div>
      {!revoking && <footer>
        {grant && <button type="button" className="btn btn-quiet" onClick={() => onApply(null)}>Revogar</button>}
        <span className="pdd-changed" role="status">{grantChanged(grant, coordinator, items) && "Alterações ainda não aplicadas"}</span>
        <button type="button" className="btn btn-accent" disabled={!items.length} onClick={() => onApply({ coordinator, items, at: Date.now() })}>{grant ? "Salvar e aplicar" : "Conceder e aplicar"}</button>
      </footer>}
    </>
  );
}

/** Botão "Permissões" da conversa do maestro. O ponto avisa que falta aplicar em alguma tarefa. */
export function GrantMenu(p: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const stuck = grantRows(p.maestro, p.sessions).filter((s) => s.grantRetry).length;
  return (
    <>
      <button ref={button} type="button" className="btn btn-quiet btn-small grant-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="Permissões do maestro" onClick={() => setOpen(true)} data-tip="O que o maestro pode pedir às tarefas sem você repetir em cada uma">
        <GrantIcon /><span>Permissões</span>
        {stuck > 0 && <span className="tab-dirty" role="img" aria-label={stuck === 1 ? "Falta aplicar em 1 tarefa" : `Falta aplicar em ${stuck} tarefas`} />}
      </button>
      {open && createPortal(
        <PddDialog className="grant-pop" icon={<GrantIcon />} title="Permissões do PDD" sub={p.maestro.work?.key} opener={button.current} leaving={() => false} onClose={() => setOpen(false)}>
          <GrantPanel {...p} />
        </PddDialog>, document.body)}
    </>
  );
}
