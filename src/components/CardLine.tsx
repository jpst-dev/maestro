import { ago } from "../lib/glance";
import type { MeproCard } from "../lib/mepro";
import { CardFrom, CardNowCell, CardStep, CardType, CardUnder, type CardSteps, type CardView } from "./CardParts";
import { Monogram } from "./Monogram";
import { StatusMenu } from "./StatusMenu";

type Base = { view: CardView; selected?: boolean; now: number; onSelect: () => void };
type Props = Base & CardSteps & {
  inLane: boolean;
  /** O primeiro retorno da página: só ele tem o botão cheio. */
  lead?: boolean;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  onStatus?: (status: string) => void;
  onMr?: () => void;
};

function When({ card, now }: { card: MeproCard | null; now: number }) {
  const at = card?.updatedAt ? Date.parse(card.updatedAt) : NaN;
  return Number.isNaN(at) ? null : <time dateTime={card!.updatedAt!} title={new Date(at).toLocaleString("pt-BR")}>{ago(at, now)}</time>;
}

/** Um card na lista, na ordem do Jira. O clique abre o card ao lado; o que tem ação própria fica por cima. */
export function CardLine({ view, inLane, now, onSelect, lead, readStatuses, onStatus, onMr, ...steps }: Props) {
  const { row, title, project, busy } = view;
  const { key, card, session } = row;
  return (
    <article className="mr-row card-row" aria-busy={busy || undefined}>
      <span className="card-id"><CardType type={card?.tipo} /><span className="mono">{key}</span>{card?.tipo && <span className="card-type" title={card.tipo}>{card.tipo}</span>}</span>
      <div className="mr-what">
        <button type="button" className="mr-open" data-card={key} title={title} onClick={onSelect}><span className="sr-only">{key} · </span>{title}</button>
        <span className="mr-said">
          <CardFrom view={view} inLane={inLane} />
          {project ? <><Monogram project={project} size={18} /><span className="mr-repo" title={project.name}>{project.name}</span></> : session?.kind !== "maestro" && <span>Ainda sem projeto</span>}
        </span>
      </div>
      <span className="card-stage">{busy ? <span className="card-ref" role="status">Movendo…</span> : <>{card?.status && <StatusMenu card={card} read={readStatuses} onPick={onStatus} />}<CardUnder row={row} /></>}</span>
      <span className="card-here"><CardNowCell now={view.now} onMr={onMr} /></span>
      <span className="mr-when"><When card={card} now={now} /></span>
      <span className="mr-end"><CardStep row={row} lead={lead} {...steps} /></span>
    </article>
  );
}

/** A mesma linha ao lado do card aberto: só o que diferencia um do outro. */
export function CardItem({ view: { row, title, now: said }, selected, now, onSelect }: Base) {
  return (
    <article className="mr-item card-item" data-selected={selected || undefined}>
      <CardType type={row.card?.tipo} />
      <button type="button" className="mr-open" data-card={row.key} aria-current={selected || undefined} title={title} onClick={onSelect}>{title}</button>
      <When card={row.card} now={now} />
      <span className="mr-brief">{row.card?.tipo && <>{row.card.tipo} </>}<span className="mono">{row.key}</span> {said && <span data-tone={said.tone}>{said.text}</span>}</span>
    </article>
  );
}
