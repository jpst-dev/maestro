import { type ReactNode, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Session } from "../types";
import { meproKey, type MeproCard } from "../lib/mepro";
import { displayTitle, splitTags } from "../lib/projects";
import type { whereOf } from "../lib/work";
import type { summaryStage } from "../lib/summaryStage";
import { MeMark } from "./Brand";
import { CiteIcon, DropdownIcon, LinkIcon, PddIcon, StageBackIcon, StoryIcon } from "./Icons";

type Props = {
  session: Session;
  card?: MeproCard;
  where: ReturnType<typeof whereOf>;
  stage: ReturnType<typeof summaryStage>;
  projectName?: string;
  returnControls?: ReactNode;
  reopened?: boolean;
  stale?: boolean;
  /** Leva a descrição ao rascunho do Chat, sem enviar. */
  onCite?: (card: MeproCard) => void;
};

export function SummaryCard({ session, card, where, stage, returnControls, reopened, projectName, stale, onCite }: Props) {
  const [expanded, setExpanded] = useState(stage === "development");
  if (!card || card.key !== meproKey(session)) return null;
  const { key, titulo, status, descricao, responsavelNome } = card;
  const { name, tags } = splitTags(displayTitle(titulo || session.title, key, projectName));
  const url = session.card?.key === key ? session.card.url : null;
  const details = descricao || where || responsavelNome;
  const title = <><strong>{name}</strong>{tags && <small>{tags}</small>}</>;
  return <section tabIndex={-1} className="stage-card" aria-label="Card do ME.PRO" data-stage={stage}>
    <div className="stage-key">
      <MeMark size={15} />
      {url ? <button type="button" className="details-link" onClick={() => openUrl(url)} data-tip="Abrir no ME.PRO">{key}<LinkIcon /></button> : <b>{key}</b>}
      {stale ? <span className="stage-status">Status não confirmado</span> : status && <span className="stage-status">{status}</span>}
    </div>
    {details ? <button type="button" className="stage-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {title}<DropdownIcon />
    </button> : <div className="stage-title">{title}</div>}
    {expanded && details && <div className="stage-description">
      {descricao && <p>{descricao}</p>}
      {descricao?.trim() && onCite && !stale && <button type="button" className="cite-btn" aria-label={`Citar o card ${key} na mensagem`}
        onClick={() => onCite(card)}><CiteIcon />Citar no chat</button>}
      {where && where.work.key !== key && <div><PddIcon /><span>{where.work.kind === "bug" ? "Bug" : "PDD"}</span><span><b>{where.work.key}</b> {where.workTitle}</span></div>}
      {where?.story && where.story.key !== key && <div><StoryIcon /><span>História</span><span><b>{where.story.key}</b> {where.story.title}</span></div>}
      {responsavelNome && <div className="stage-owner">
        <span className="thread-initials" aria-hidden="true">{responsavelNome.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase()}</span>
        <b>{responsavelNome}</b><span>Responsável</span></div>}
    </div>}
    {(stage === "qa" || reopened) && <div className="stage-return" tabIndex={-1}>
      <StageBackIcon /><strong>{stage === "qa" ? "Retorno do QA" : "Card reaberto"}</strong>
      {returnControls}
    </div>}
  </section>;
}
