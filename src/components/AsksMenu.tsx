import { useEffect, useRef, useState } from "react";
import { ASKS } from "../lib/pddPage";
import { AsksIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

/** Pedidos prontos do Maestro do PDD. Escolher só escreve no campo: quem envia é a pessoa. */
export function AsksMenu({ disabled, onPick }: { disabled?: boolean; onPick: (request: string) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) menu.current?.querySelector("button")?.focus(); }, [open]);
  const close = () => { setOpen(false); button.current?.focus(); };
  return (
    <>
      <button ref={button} type="button" className="btn btn-quiet btn-small grant-btn" aria-haspopup="menu" aria-expanded={open} aria-label="Pedidos prontos" disabled={disabled} data-tip={open ? undefined : "Escreve um pedido no campo, sem enviar"}
        onKeyDown={e => { if (e.repeat && e.key === "Enter") e.preventDefault(); }} onClick={() => setOpen(!open)}>
        <AsksIcon /><span>Pedidos</span><DropdownIcon />
      </button>
      {open && (
        <Popover anchor={button} side="above-start" onClose={close} className="menu pdd-asks" role="menu" aria-label="Pedidos prontos"
          onKeyDown={(e) => {
            // Abrir o menu transfere o foco. Só uma nova pressão escolhe a opção.
            if (e.repeat && e.key === "Enter") { e.preventDefault(); return; }
            const all = [...e.currentTarget.querySelectorAll("button")];
            const at = all.indexOf(e.target as HTMLButtonElement);
            const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
            if (to === null) return;
            e.preventDefault();
            all[(to + all.length) % all.length]?.focus();
          }}>
          <div ref={menu}>
            {ASKS.map(([label, request]) => (
              <button key={label} type="button" role="menuitem" onClick={() => { close(); onPick(request); }}><span><b>{label}</b><small>{request}</small></span></button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
