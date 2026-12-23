import { useEffect, useRef, useState } from "react";
import type { MeproCard } from "../lib/mepro";
import { stageOf } from "../lib/cardList";
import { CheckIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

type Props = {
  card: MeproCard;
  /** Destinos que o card aceita agora; `null` quando a leitura falhou. */
  read: (card: MeproCard) => Promise<string[] | null>;
  /** Ausente: só mostra o status. */
  onPick?: (status: string) => void;
};

/** Status do card no ME.PRO. Com tarefa aberta aqui, abre a lista do que o card aceita. */
export function StatusMenu({ card, read, onPick }: Props) {
  const group = stageOf(card);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<string[] | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setList(undefined);
    void read(card).then((x) => active && setList(x));
    return () => { active = false; };
    // Só ao abrir: a escolha é conferida de novo antes de mover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, attempt]);
  useEffect(() => {
    if (list) (menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>("button"))?.focus();
  }, [list]);
  if (!onPick) return <span className="card-status" data-group={group} title={card.status ?? undefined}><span>{card.status}</span></span>;
  const close = () => { setOpen(false); button.current?.focus(); };
  return (
    <div className="menu-anchor card-status-anchor" ref={ref}>
      <button ref={button} type="button" className="card-status" data-group={group} aria-haspopup="menu" aria-expanded={open} aria-label={`Mudar o status de ${card.key}. Agora: ${card.status}`} title={card.status ?? undefined}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>
        <span>{card.status}</span><DropdownIcon />
      </button>
      {open && (
        <Popover anchor={ref} side="below-start" onClose={close} className="menu menu-status" role="menu" aria-label={`Status de ${card.key}`}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const all = [...e.currentTarget.querySelectorAll("button")];
            all[(all.indexOf(e.target as HTMLButtonElement) + step + all.length) % all.length]?.focus();
          }}>
          <div ref={menu}>
            {list === undefined && <p className="menu-heading" role="status">Lendo os status no ME.PRO…</p>}
            {list === null && <><p className="menu-notice" role="alert">Não deu para ler os status agora.</p><button type="button" role="menuitem" onClick={() => setAttempt((n) => n + 1)}>Tentar de novo</button></>}
            {list?.length === 0 && <p className="menu-heading">O ME.PRO não oferece outro status.</p>}
            {list?.map((status) => (
              <button key={status} type="button" role="menuitemradio" aria-checked={status === card.status} onClick={() => { close(); if (status !== card.status) onPick(status); }}>
                <span className="menu-label">{status}</span><span className="spacer" /><span className="menu-check">{status === card.status && <CheckIcon />}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}
