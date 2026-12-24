import { openUrl } from "@tauri-apps/plugin-opener";
import type { MeproCard } from "../lib/mepro";
import { CardNewsDot, CardSaid, CardStep, CrChip, type CardSteps, type CardView } from "./CardParts";
import { LinkIcon } from "./Icons";
import { TaskCell } from "./MrRow";
import { StatusMenu } from "./StatusMenu";

type Props = CardSteps & {
  view: CardView; inLane: boolean; selected: boolean; onSelect: () => void;
  url: string;
  /** O primeiro retorno da página: só ele tem o botão cheio. */
  lead?: boolean;
  readStatuses: (card: MeproCard) => Promise<string[] | null>;
  onStatus?: (status: string) => void;
};

/** Um card na lista. O clique abre o card ao lado; o que tem ação própria fica por cima. */
export function CardLine({ view, inLane, selected, onSelect, url, lead, readStatuses, onStatus, ...steps }: Props) {
  const { row, title, news, busy } = view;
  const { key, card, session, here, cr, group } = row;
  const site = session?.card?.tracker === "jira" ? "Jira" : "ME.PRO";
  const over = group === "done" || group === "released";
  return (
    <article className="card-row" data-selected={selected || undefined} aria-busy={busy || undefined}>
      <span className="mono mr-ref" aria-hidden="true">{key}</span>
      <div className="mr-what">
        <span className="card-top"><button type="button" className="card-open" data-card={key} title={title} aria-expanded={selected} onClick={onSelect}><span className="sr-only">{key} · </span>{title}</button><CardNewsDot news={news} /></span>
        <CardSaid view={view} inLane={inLane} />
      </div>
      <span className="card-stage">{busy ? <span className="card-sub" role="status">Movendo…</span> : card?.status && <StatusMenu card={card} read={readStatuses} onPick={onStatus} />}</span>
      <span className="card-here">{here ? <TaskCell state={here} /> : group !== "ready" && !over && <span className="mr-cell">Sem tarefa aqui</span>}</span>
      <span className="card-cr">{cr && <CrChip cr={cr} />}</span>
      <span className="mr-end">
        <CardStep row={row} lead={lead} {...steps} />
        <button type="button" className="icon-btn" aria-label={`Abrir ${key} no ${site}`} data-tip={`Abrir no ${site}`} onClick={() => void openUrl(url)}><LinkIcon /></button>
      </span>
    </article>
  );
}
