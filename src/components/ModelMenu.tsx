import { useEffect, useRef, useState } from "react";
import type { Session } from "../types";
import { EFFORTS, MODELS, effortCommand, effortShort, modelAlias, modelCommand, switchBlocked } from "../lib/model";
import { CheckIcon, DropdownIcon } from "./Icons";

type Props = {
  session: Session;
  /** Manda um comando (ex.: "/model opus") ao Claude da sessão. */
  onCommand: (command: string) => void;
};

/**
 * Modelo e esforço da sessão, com um menu para trocar. A troca vai como
 * `/model` e `/effort` no terminal, igual a digitar; a statusLine confirma.
 */
export function ModelMenu({ session, onCommand }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const u = session.usage;
  const alias = modelAlias(u?.model);
  const blocked = switchBlocked(session.status);
  const label = [u?.model ?? "Modelo", u?.effort ? effortShort(u.effort) : null].filter(Boolean).join(" · ");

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

  const item = (key: string, text: string, checked: boolean, command: string | null, note?: string) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={checked} disabled={!!blocked} onClick={() => pick(command)}>
      <span className="menu-check">{checked && <CheckIcon />}</span>
      <span className="menu-label">
        {text}
        {note && <span className="menu-note">{note}</span>}
      </span>
    </button>
  );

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
        <span>{label}</span>
        <DropdownIcon />
      </button>
      {open && (
        <div className="menu menu-model" role="menu" aria-label="Modelo e esforço">
          {blocked && <p className="menu-notice">{blocked}.</p>}
          <p className="menu-heading">Modelo</p>
          {MODELS.map((m) => item(m.alias, m.label, alias === m.alias, modelCommand(m.alias)))}
          {item("default", "Padrão da conta", false, modelCommand("default"))}
          <hr />
          <p className="menu-heading">Esforço</p>
          {EFFORTS.map((e) => item(e.level, e.label, u?.effort === e.level, effortCommand(e.level)))}
          {item("auto", "Padrão do modelo", false, effortCommand("auto"))}
        </div>
      )}
    </div>
  );
}
