import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  /** Uma troca de destino invalida o menu aberto, mas preserva o botão. */
  menuKey?: string;
  /** Gatilho que pode reaparecer em outro grupo na mesma atualização. */
  buttonId?: string;
  /** O menu saiu da tela com o foco nele, e nada o recebeu. */
  onLost?: () => void;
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
export function ActionMenu({ label, tip, items, menuKey, buttonId, onLost, buttonClass = "icon-btn", children }: Props) {
  const [opened, setOpened] = useState<{ key?: string; items: MenuItem[] } | null>(null);
  const open = !!opened;
  const invalid = open && opened.key !== menuKey;
  const spaceKey = useRef<string | undefined>(undefined);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const lost = useRef(onLost);
  useLayoutEffect(() => { lost.current = onLost; });
  useLayoutEffect(() => {
    const anchor = ref.current;
    return () => {
      if (!anchor?.contains(document.activeElement) && !list.current?.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body || anchor?.isConnected) return;
        const target = buttonId ? document.getElementById(buttonId) : null;
        if (target?.getClientRects().length) target.focus({ preventScroll: true });
        else lost.current?.();
      });
    };
  }, [buttonId]);
  useLayoutEffect(() => {
    if (!invalid) return;
    if (list.current?.contains(document.activeElement)) ref.current?.querySelector("button")?.focus({ preventScroll: true });
    setOpened(null);
  }, [invalid]);
  // Aberto pelo teclado, o foco entra no menu e volta ao botão ao fechar.
  const keyboard = useRef(false);
  useEffect(() => { if (open && keyboard.current) list.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus(); }, [open]);
  const close = () => {
    setOpened(null);
    if (keyboard.current) ref.current?.querySelector("button")?.focus();
  };

  return (
    <div className="menu-anchor" ref={ref}
      onKeyDownCapture={e => { if (e.key === " " && !e.repeat) spaceKey.current = menuKey; }}
      onKeyUpCapture={e => {
        if (e.key === " " && spaceKey.current !== menuKey) e.preventDefault();
      }}>
      <button
        type="button"
        id={buttonId}
        className={buttonClass}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open || children ? undefined : tip}
        onClick={(e) => { keyboard.current = e.detail === 0; setOpened(open ? null : { key: menuKey, items }); }}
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
          {/* Keep the focused item mounted until the layout effect restores focus. */}
          <div ref={list}><MenuItems items={invalid ? opened.items : items} onDone={close} /></div>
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
