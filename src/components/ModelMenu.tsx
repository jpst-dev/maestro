import { useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import { EFFORTS, MODELS, effortCommand, modelAlias, modelCommand, switchBlocked } from "../lib/model";
import { CheckIcon, DropdownIcon } from "./Icons";

type Props = {
  session: Session;
  /** Manda um comando (ex.: "/model opus") ao Claude da sessão. */
  onCommand: (command: string) => void;
  /** Abre para cima (no campo de mensagem do chat). */
  up?: boolean;
};

/**
 * Modelo e esforço da sessão, com um menu para trocar no estilo do Orca:
 * modelos com descrição e o esforço numa fileira. A troca vai como `/model` e
 * `/effort` no terminal, igual a digitar; a statusLine confirma.
 */
export function ModelMenu({ session, onCommand, up }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const u = session.usage;
  const alias = modelAlias(u?.model);
  const blocked = switchBlocked(session.status);
  const effort = u?.effort ? EFFORTS.find((e) => e.level === u.effort)?.label ?? u.effort : null;
  const label = [u?.model ?? "Modelo", effort].filter(Boolean).join(" ");

  useEffect(() => {
    if (!open) return;
    const onEvent = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onEvent);
    window.addEventListener("keydown", onEvent);
    return () => {
      window.removeEventListener("mousedown", onEvent);
      window.removeEventListener("keydown", onEvent);
    };
  }, [open]);

  const pick = (command: string | null) => {
    setOpen(false);
    if (command) onCommand(command);
  };

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className="model-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Modelo e esforço: ${label}`}
        data-tip={open ? undefined : "Trocar o modelo ou o esforço desta sessão"}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{u?.model ?? "Modelo"}</span>
        {effort && <span className="model-btn-effort">{effort}</span>}
        <DropdownIcon />
      </button>
      {open && (
        <div className={`menu menu-model${up ? " menu-up" : ""}`} role="menu" aria-label="Modelo e esforço">
          {blocked && <p className="menu-notice">{blocked}.</p>}
          {MODELS.map((m) => (
            <button key={m.alias} type="button" role="menuitemradio" aria-checked={alias === m.alias} disabled={!!blocked} onClick={() => pick(alias === m.alias ? null : modelCommand(m.alias))}>
              <span className="menu-label">
                <span className="model-name">{m.label}</span>
                <span className="menu-note">{m.description}</span>
              </span>
              <span className="spacer" />
              <span className="menu-check">{alias === m.alias && <CheckIcon />}</span>
            </button>
          ))}
          <hr />
          <p className="menu-heading">Esforço</p>
          <div className="effort-row" role="radiogroup" aria-label="Esforço">
            {EFFORTS.map((e) => (
              <button key={e.level} type="button" role="radio" aria-checked={u?.effort === e.level} disabled={!!blocked} onClick={() => pick(u?.effort === e.level ? null : effortCommand(e.level))}>
                {e.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
