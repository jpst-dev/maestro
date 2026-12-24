import { ago } from "../lib/glance";
import type { MeproCard } from "../lib/mepro";
import { CardCounts, CardFrom, CardNewsDot, CardNote, CardProject, CardType, type CardView } from "./CardParts";
import { StatusMenu } from "./StatusMenu";

type Props = {
  view: CardView; inLane: boolean; selected: boolean; now: number; onSelect: () => void;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  onStatus?: (status: string) => void;
};

/** Um card na lista: o que é, de onde vem, o que pede e o status, que muda ali mesmo. */
export function CardLine({ view, inLane, selected, now, onSelect, readStatuses, onStatus }: Props) {
  const { row, title, project, news, busy } = view;
  const at = row.card?.updatedAt ? Date.parse(row.card.updatedAt) : NaN;
  return (
    <article className="card-row" data-selected={selected || undefined} aria-busy={busy || undefined}>
      <div className="card-what">
        <span className="card-top"><CardType row={row} /><button type="button" className="card-open" data-card={row.key} title={title} aria-expanded={selected} onClick={onSelect}>{title}</button><CardNewsDot news={news} /></span>
        <span className="card-foot"><span className="mono card-key">{row.key}</span><CardProject project={project} /><CardCounts view={view} /></span>
      </div>
      <span className="card-of"><CardFrom view={view} inLane={inLane} /></span>
      <span className="card-notes"><CardNote view={view} /></span>
      <span className="card-stage">{busy ? <span className="card-sub" role="status">Movendo…</span> : row.card?.status && <StatusMenu card={row.card} read={readStatuses} onPick={onStatus} />}</span>
      <span className="card-when">{Number.isNaN(at) ? "" : <time dateTime={row.card!.updatedAt!} title={new Date(at).toLocaleString("pt-BR")}>{ago(at, now)}</time>}</span>
    </article>
  );
}
