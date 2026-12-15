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

/** Botão "…" com um menu de ações pouco usadas. */
export function ActionMenu({ label, tip, items, buttonClass = "icon-btn" }: Props) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    setConfirming(null);
  };

  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={buttonClass}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open ? undefined : tip}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <MoreIcon />
      </button>
      {open && (
        <Popover anchor={ref} onClose={close} className="menu" role="menu" aria-label={label}>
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
                  close();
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
        </Popover>
      )}
    </div>
  );
}
