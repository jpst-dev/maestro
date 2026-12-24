import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

export type PickOption = { id: string; label: string; icon?: ReactNode; /** Número do card, para quem procura por ele. */ code?: string; /** Título acima do primeiro de um grupo. */ heading?: string };

type Props = {
  /** Nome acessível do botão e do menu: "Agrupar por". */
  label: string;
  options: PickOption[];
  value: string;
  onPick: (id: string) => void;
  /** Escolha diferente da inicial: o botão fica marcado. */
  active?: boolean;
  /** Dica do botão, para quando só o valor aparece nele. */
  tip?: string;
  /** Aviso no pé do menu; o botão fica com a cor de atenção. */
  warning?: ReactNode;
  children: ReactNode;
};

/** Botão com uma escolha entre várias, num menu. Setas andam, Enter escolhe, Esc fecha. */
export function PickMenu({ label, options, value, onPick, active, tip, warning, children }: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);
  const close = () => { setOpen(false); button.current?.focus(); };
  return (
    <>
      <button ref={button} type="button" className="btn btn-quiet btn-small pick" aria-haspopup="menu" aria-expanded={open} data-active={active || undefined} data-warn={!!warning || undefined} data-tip={open ? undefined : tip} onClick={() => setOpen(!open)}>
        {children}<DropdownIcon />
      </button>
      {open && (
        <Popover anchor={button} side="below-start" onClose={close} className="menu pick-menu" role="menu" aria-label={label}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll("button")];
            all[(all.indexOf(e.target as HTMLButtonElement) + step + all.length) % all.length]?.focus();
          }}>
          <div ref={menu}>
            {options.map((o) => (
              <Fragment key={o.id}>
                {o.heading && <p className="menu-heading">{o.heading}</p>}
                <button type="button" role="menuitemradio" aria-checked={o.id === value} onClick={() => { close(); onPick(o.id); }}>
                  {o.icon}<span className="menu-label">{o.label}</span>{o.code && <span className="mono muted small">{o.code}</span>}<span className="menu-check">{o.id === value && <CheckIcon />}</span>
                </button>
              </Fragment>
            ))}
          </div>
          {warning && <div className="pick-warning">{warning}</div>}
        </Popover>
      )}
    </>
  );
}
