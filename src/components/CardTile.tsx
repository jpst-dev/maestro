import type { PointerEvent } from "react";
import { plainStatus } from "../lib/cardBoard";
import { CardCounts, CardFrom, CardNewsDot, CardNote, CardProject, CardType, type CardView } from "./CardParts";

type Props = { view: CardView; inLane: boolean; selected: boolean; onSelect: () => void; onGrab?: (e: PointerEvent<HTMLElement>) => void };

/** Um card no quadro. O clique abre; arrastar muda o status. */
export function CardTile({ view, inLane, selected, onSelect, onGrab }: Props) {
  const { row, title, project, news, busy } = view;
  return (
    <article className="card-tile" data-selected={selected || undefined} data-movable={!!onGrab || undefined} aria-busy={busy || undefined} onPointerDown={onGrab}>
      <div className="card-top">
        <button type="button" className="card-open" data-card={row.key} title={title} aria-expanded={selected} onClick={onSelect}>{title}</button>
        <CardNewsDot news={news} />
      </div>
      {busy ? <span className="card-sub" role="status">Movendo…</span> : <>
        <CardNote view={view} />
        {!plainStatus(row) && <span className="card-sub">{row.card!.status}</span>}
      </>}
      <CardFrom view={view} inLane={inLane} />
      <div className="card-foot"><CardType row={row} /><span className="mono card-key">{row.key}</span><span className="spacer" /><CardCounts view={view} /></div>
      <CardProject project={project} />
    </article>
  );
}
