import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreIcon } from "./Icons";
import { Popover } from "./Popover";

export type MenuItem =
  | "separator"
  | {
      icon: ReactNode;
      label: string;
      onClick: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** Linha menor embaixo do item. */
      note?: string;
      /** Pede um segundo clique antes de agir. */
      confirm?: { label: string; note?: string };
      /** Atalho mostrado à direita. */
      hint?: string;
    };

type Props = {
  /** Nome acessível do botão "…". */
  label: string;
  tip: string;
  items: MenuItem[];
  buttonClass?: string;
  /** Texto do botão no lugar do "…". */
  children?: ReactNode;
};

/** Itens do menu; o que pede confirmação troca o texto no primeiro clique. */
function MenuItems({ items, onDone }: { items: MenuItem[]; onDone: () => void }) {
  const [confirming, setConfirming] = useState<number | null>(null);
  return (
    <>
      {items.map((item, i) => {
        if (item === "separator") return <hr key={i} />;
        const asking = confirming === i && item.confirm;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={item.danger ? "menu-danger" : undefined}
            disabled={item.disabled}
            onClick={() => {
              if (item.confirm && confirming !== i) return setConfirming(i);
              onDone();
              item.onClick();
            }}
          >
            {item.icon}
            <span className="menu-label">
              {asking ? item.confirm!.label : item.label}
              {(asking ? item.confirm!.note : item.note) && <span className="menu-note">{asking ? item.confirm!.note : item.note}</span>}
            </span>
            {item.hint && <span className="menu-hint mono">{item.hint}</span>}
          </button>
        );
      })}
    </>
  );
}

/** Botão "…" com um menu de ações pouco usadas. */
export function ActionMenu({ label, tip, items, buttonClass = "icon-btn", children }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Aberto pelo teclado, o foco entra no menu e volta ao botão ao fechar.
  const keyboard = useRef(false);
  useEffect(() => { if (open && keyboard.current) list.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus(); }, [open]);
  const close = () => {
    setOpen(false);
    if (keyboard.current) ref.current?.querySelector("button")?.focus();
  };

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={buttonClass}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open || children ? undefined : tip}
        onClick={(e) => { keyboard.current = e.detail === 0; setOpen(!open); }}
      >
        {children ?? <MoreIcon />}
      </button>
      {open && (
        <Popover anchor={ref} onClose={close} className="menu" role="menu" aria-label={label}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            all[(all.indexOf(e.target as HTMLButtonElement) + step + all.length) % all.length]?.focus();
          }}>
          <div ref={list}><MenuItems items={items} onDone={close} /></div>
        </Popover>
      )}
    </div>
  );
}

/** O mesmo menu, aberto no ponto do clique direito. */
export function ContextMenu({ label, items, at, onClose }: { label: string; items: MenuItem[]; at: { x: number; y: number }; onClose: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={ref} aria-hidden="true" style={{ position: "fixed", left: at.x, top: at.y, width: 0, height: 0 }} />
      <Popover anchor={ref} side="below-start" onClose={onClose} className="menu" role="menu" aria-label={label}>
        <MenuItems items={items} onDone={onClose} />
      </Popover>
    </>
  );
}
