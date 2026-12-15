import { useRef, useState, type ReactNode } from "react";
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
export function ActionMenu({ label, tip, items, buttonClass = "icon-btn" }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={buttonClass}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open ? undefined : tip}
        onClick={() => setOpen(!open)}
      >
        <MoreIcon />
      </button>
      {open && (
        <Popover anchor={ref} onClose={close} className="menu" role="menu" aria-label={label}>
          <MenuItems items={items} onDone={close} />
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
