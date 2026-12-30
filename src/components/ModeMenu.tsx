import { useEffect, useRef, useState } from "react";
import { MODES, MODE_LABEL } from "../lib/chat";
import { DropdownIcon, ModeIcon } from "./Icons";
import { Popover } from "./Popover";

type Props = {
  /** Modo atual (lido no terminal ou vindo dos hooks). */
  mode: string | null;
  /** Motivo para não trocar agora, ou null. */
  disabled: string | null;
  onPick: (mode: string) => void;
};

/** Menu de modo de permissão do campo de mensagem: ícone do modo atual e a lista, abrindo para cima. */
export function ModeMenu({ mode, disabled, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = mode ?? "default";
  const label = MODE_LABEL[current] ?? current;

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className="chat-chip chat-mode"
        data-mode={current}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Modo: ${label}`}
        data-tip={open ? undefined : (disabled ?? `${label} · trocar (Shift+Tab)`)}
        disabled={!!disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <ModeIcon mode={current} />
        <span className="chat-mode-label">{label}</span>
        <DropdownIcon />
      </button>
      {open && (
        <Popover anchor={ref} side="above-start" onClose={() => setOpen(false)} className="menu menu-mode" role="menu" aria-label="Modo de permissão">
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitemradio"
              aria-checked={m === current}
              data-mode={m}
              onClick={() => {
                setOpen(false);
                if (m !== current) onPick(m);
              }}
            >
              <span className="menu-dot" aria-hidden="true">{m === current ? "●" : ""}</span>
              <ModeIcon mode={m} />
              <span className="menu-label">{MODE_LABEL[m]}</span>
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}
