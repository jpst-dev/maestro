import type { PointerEvent } from "react";
import { plainStatus } from "../lib/cardBoard";
import { since } from "./CardLine";
import { CardCounts, CardFrom, CardKey, CardNewsMark, CardNote, CardStep, CardTask, CrChip, sameAsCr, type CardSteps, type CardView } from "./CardParts";
import { Monogram } from "./Monogram";

type Props = CardSteps & { view: CardView; inLane: boolean; selected: boolean; now: number; lead?: boolean; onSelect: () => void; onGrab?: (e: PointerEvent<HTMLElement>) => void };

/** Um card no quadro, com a cara do cartão de Tarefas. O clique abre; arrastar muda o status. */
export function CardTile({ view, inLane, selected, now, lead, onSelect, onGrab, ...steps }: Props) {
  const { row, title, project, news, busy, comments, files } = view;
  const at = row.card?.updatedAt ? Date.parse(row.card.updatedAt) : NaN;
  const step = busy ? null : CardStep({ row, lead, ...steps });
  return (
    <article className="card-tile" data-selected={selected || undefined} data-calm={row.group === "done" || undefined} data-movable={!!onGrab || undefined} aria-busy={busy || undefined} onPointerDown={onGrab}>
      <span className="task-top">
        {project ? <><Monogram project={project} size={20} /><span className="task-project" title={project.name}>{project.name}</span></> : <span className="card-id"><CardKey row={row} /></span>}
        <span className="spacer" />
        {!Number.isNaN(at) && <time className="task-when" dateTime={row.card!.updatedAt!} title={`Mudou em ${new Date(at).toLocaleString("pt-BR")}`}>{since(at, now)}</time>}
      </span>
      <button type="button" className="card-open" data-card={row.key} title={title} aria-expanded={selected} onClick={onSelect}>{title}</button>
      {project && <span className="card-id"><CardKey row={row} /></span>}
      <span className="task-from"><CardFrom view={view} inLane={inLane} /></span>
      {busy ? <span className="card-sub" role="status">Movendo…</span> : <>
        {!plainStatus(row) && <span className="card-sub">{row.card!.status}</span>}
        <CardNote view={view} />
        <CardNewsMark news={news} />
        {row.here && !row.back && (row.late || !sameAsCr(row)) && <CardTask row={row} long onOpen={steps.onOpen} />}
        {row.cr && !row.late && <CrChip cr={row.cr} said />}
      </>}
      {(step || !!comments?.n || !!files?.n) && <span className="task-foot"><span className="card-counts"><CardCounts view={view} /></span>{step}</span>}
    </article>
  );
}
