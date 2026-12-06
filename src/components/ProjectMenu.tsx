import { useEffect, useRef, useState } from "react";
import { isMac } from "../lib/shortcuts";
import { EditIcon, FolderIcon, MoreIcon, TrashIcon } from "./Icons";

type Props = {
  name: string;
  sessions: number;
  onEdit: () => void;
  onReveal: () => void;
  onRemove: () => void;
};

/** Menu "…" do projeto na barra lateral. */
export function ProjectMenu({ name, sessions, onEdit, onReveal, onRemove }: Props) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) {
        setOpen(false);
        setConfirm(false);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    setConfirm(false);
    fn();
  };

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className="icon-btn"
        aria-label={`Opções de ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open ? undefined : "Opções do projeto"}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreIcon />
      </button>
      {open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={pick(onEdit)}>
            <EditIcon /> Configurações do projeto
          </button>
          <button type="button" role="menuitem" onClick={pick(onReveal)}>
            <FolderIcon /> Abrir a pasta no {isMac ? "Finder" : "Explorer"}
          </button>
          <hr />
          {sessions > 0 ? (
            <button type="button" role="menuitem" className="menu-danger" disabled>
              <TrashIcon /> Remover projeto
              <span className="menu-note">Feche as sessões dele antes</span>
            </button>
          ) : confirm ? (
            <button type="button" role="menuitem" className="menu-danger" onClick={pick(onRemove)}>
              <TrashIcon /> Confirmar remoção
              <span className="menu-note">A pasta não é apagada</span>
            </button>
          ) : (
            <button type="button" role="menuitem" className="menu-danger" onClick={() => setConfirm(true)}>
              <TrashIcon /> Remover projeto
            </button>
          )}
        </div>
      )}
    </div>
  );
}
