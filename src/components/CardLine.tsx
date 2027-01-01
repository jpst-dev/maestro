import { ago } from "../lib/glance";
import type { MeproCard } from "../lib/mepro";
import { CardFrom, CardNowCell, CardType, CardUnder, type CardView } from "./CardParts";
import { ChevronIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { StatusMenu } from "./StatusMenu";

type Base = { view: CardView; selected?: boolean; now: number; onSelect: () => void };
type Props = Base & {
  inLane: boolean;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  onStatus?: (status: string) => void;
  onMr?: () => void;
};

function When({ card, now }: { card: MeproCard | null; now: number }) {
  const at = card?.updatedAt ? Date.parse(card.updatedAt) : NaN;
  return Number.isNaN(at) ? null : <time dateTime={card!.updatedAt!} title={new Date(at).toLocaleString("pt-BR")}>{ago(at, now)}</time>;
}

/** Um card na lista. O clique na linha abre o card ao lado; o status e o MR ficam por cima. */
export function CardLine({ view, inLane, now, onSelect, readStatuses, onStatus, onMr }: Props) {
  const { row, title, project, busy } = view;
  const { key, card } = row;
  return (
    <article className="mr-row card-row" aria-busy={busy || undefined}>
      <div className="mr-what">
        <button type="button" className="mr-open" data-card={key} title={title} onClick={onSelect}><span>{title}</span></button>
        <span className="mr-said">
          <span className="card-id" title={card?.tipo ?? undefined}><CardType type={card?.tipo} />{card?.tipo && <span>{card.tipo}</span>}<span className="mono">{key}</span></span>
          {project && <span className="card-project" title={project.name}><Monogram project={project} size={16} /><span className="mr-repo">{project.name}</span></span>}
          <CardFrom view={view} inLane={inLane} />
        </span>
      </div>
      <span className="card-stage">{busy ? <span className="card-ref" role="status">Movendo…</span> : <>{card?.status && <StatusMenu card={card} read={readStatuses} onPick={onStatus} />}<CardUnder row={row} /></>}</span>
      <span className="card-here"><CardNowCell now={view.now} host={row.cr?.provider} onMr={onMr} /></span>
      <span className="mr-when"><When card={card} now={now} /></span>
      <span className="mr-go"><ChevronIcon open={false} /></span>
    </article>
  );
}

/** A mesma linha ao lado do card aberto: só o que diferencia um do outro. */
export function CardItem({ view: { row, title, now: said }, selected, onSelect }: Omit<Base, "now">) {
  const { card, key, late, back } = row;
  return (
    <article className="mr-item card-item" data-selected={selected || undefined}>
      <button type="button" className="mr-open" data-card={key} aria-current={selected || undefined} title={title} onClick={onSelect}>{title}</button>
      <span className="mr-brief">
        {card?.tipo && <>{card.tipo} </>}<span className="mono">{key}</span>{" "}
        {late && !back ? <span data-tone="attention">Status a atualizar</span>
          : card?.status ? <span data-group={row.group}>{card.status}</span>
          : said && <span data-tone={said.tone}>{said.text}</span>}
      </span>
    </article>
  );
}
