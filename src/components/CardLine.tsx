import { openUrl } from "@tauri-apps/plugin-opener";
import { ago } from "../lib/glance";
import type { MeproCard } from "../lib/mepro";
import { CardHere, CardKey, CardNewsDot, CardSaid, CardStep, CardUnder, CrChip, StageName, sameAsCr, type CardSteps, type CardView } from "./CardParts";
import { LinkIcon } from "./Icons";
import { StatusMenu } from "./StatusMenu";

type Props = CardSteps & {
  view: CardView; inLane: boolean; selected: boolean; now: number; onSelect: () => void;
  url: string;
  /** O primeiro retorno da página: só ele tem o botão cheio. */
  lead?: boolean;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  onStatus?: (status: string) => void;
};

/** "há 3 h", "ontem", "agora". */
export const since = (at: number, now: number) => ago(at, now).replace(/^(?=\d)/, "há ");

/** Um card na lista. O clique abre o card ao lado; o que tem ação própria fica por cima. */
export function CardLine({ view, inLane, selected, now, onSelect, url, lead, readStatuses, onStatus, ...steps }: Props) {
  const { row, title, news, busy } = view;
  const { key, card, session, here, cr, group } = row;
  const site = session?.card?.tracker === "jira" ? "Jira" : "ME.PRO";
  const at = card?.updatedAt ? Date.parse(card.updatedAt) : NaN;
  const over = group === "done" || group === "released";
  return (
    <article className="card-row" data-selected={selected || undefined} aria-busy={busy || undefined}>
      <span className="card-id" aria-hidden="true"><CardKey row={row} /></span>
      <div className="mr-what">
        <span className="card-top"><button type="button" className="card-open" data-card={key} title={title} aria-expanded={selected} onClick={onSelect}><span className="sr-only">{key} · </span>{title}</button><CardNewsDot news={news} said /></span>
        <CardSaid view={view} inLane={inLane} />
      </div>
      <span className="card-track">{inLane && <StageName row={row} />}{!Number.isNaN(at) && <time className="card-sub" dateTime={card!.updatedAt!} title={new Date(at).toLocaleString("pt-BR")}>{inLane && "mudou "}{since(at, now)}</time>}</span>
      <span className="card-stage">{busy ? <span className="card-sub" role="status">Movendo…</span> : card?.status && <StatusMenu card={card} read={readStatuses} onPick={onStatus} />}{!busy && <CardUnder row={row} />}</span>
      <span className="card-here">{here ? !sameAsCr(row) && <CardHere state={here} /> : group !== "ready" && !over && <span className="mr-cell">Sem tarefa aqui</span>}{cr && <CrChip cr={cr} said />}</span>
      <span className="mr-end">
        <CardStep row={row} lead={lead} {...steps} />
        <button type="button" className="icon-btn" aria-label={`Abrir ${key} no ${site}`} data-tip={`Abrir no ${site}`} onClick={() => void openUrl(url)}><LinkIcon /></button>
      </span>
    </article>
  );
}
