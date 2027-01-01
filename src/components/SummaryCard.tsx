import { type HTMLAttributes, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Session } from "../types";
import { NEWS_LENGTH } from "../lib/cardBoard";
import { initials } from "../lib/cardPage";
import type { lastWord } from "../lib/cardList";
import { meproKey, type MeproCard } from "../lib/mepro";
import { displayTitle, splitTags } from "../lib/projects";
import type { whereOf } from "../lib/work";
import type { summaryStage } from "../lib/summaryStage";
import { MeMark } from "./Brand";
import { CiteIcon, ClaudeIcon, DropdownIcon, LinkIcon, PddIcon, ReplyIcon, StageBackIcon, StoryIcon } from "./Icons";

const moment = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

type Props = {
  session: Session;
  card?: MeproCard;
  where: ReturnType<typeof whereOf>;
  stage: ReturnType<typeof summaryStage>;
  projectName?: string;
  returnControls?: ReactNode;
  focusRef?: React.RefCallback<HTMLElement>;
  reopened?: boolean;
  stale?: boolean;
  /** O último comentário de outra pessoa no card (`lastWord`), quando o app já o leu. */
  said?: ReturnType<typeof lastWord>;
  /** Abre o card na página de Cards. */
  onCard?: () => void;
  qaScope?: string | null;
  onAnalyze?: () => void;
  onReply?: () => void;
  /** Leva a descrição ao rascunho do Chat, sem enviar. */
  onCite?: (card: MeproCard) => void;
};

export function SummaryCard({ session, card, where, stage, returnControls, focusRef, reopened, projectName, stale, said, onCard, qaScope, onAnalyze, onReply, onCite }: Props) {
  const [expanded, setExpanded] = useState(stage === "development");
  // Manter o botão focado impede que uma permissão recém-chegada receba o próximo Enter.
  // Só o gesto já iniciado perde a validade, inclusive em uma troca A → B → A.
  const gesture = useRef<"idle" | "active" | "expired">("idle");
  useLayoutEffect(() => {
    if (gesture.current === "active") gesture.current = "expired";
  }, [qaScope, session.id, session.launch, session.claudeSession, session.cwd, session.branch, card?.key, card?.status,
    session.mepro?.returns, said?.author, said?.at, said?.body, !!onAnalyze, !!onReply]);
  if (!card || card.key !== meproKey(session)) return null;
  const { key, titulo, status, descricao, responsavelNome } = card;
  const { name, tags } = splitTags(displayTitle(titulo || session.title, key, projectName));
  const url = session.card?.key === key ? session.card.url : null;
  const details = descricao || where || responsavelNome;
  const qa = stage === "qa";
  const guard: HTMLAttributes<HTMLElement> = qa ? {
    onPointerDownCapture: () => { gesture.current = "active"; },
    onKeyDownCapture: e => {
      if (e.key !== " " && e.key !== "Enter") return;
      if (e.repeat) e.preventDefault();
      else gesture.current = "active";
    },
    onClickCapture: e => {
      if (gesture.current === "expired") { e.preventDefault(); e.stopPropagation(); }
      gesture.current = "idle";
    },
  } : {};
  const clock = said && moment(said.at) ? new Date(said.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
  const title = <><strong>{name}</strong>{tags && <small>{tags}</small>}</>;
  return <section ref={focusRef} tabIndex={-1} className="stage-card" aria-label="Card do ME.PRO" data-stage={stage}>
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
      {descricao?.trim() && onCite && !stale && <button ref={focusRef} type="button" className="cite-btn" aria-label={`Citar o card ${key} na mensagem`}
        onClick={() => onCite(card)}><CiteIcon />Citar no chat</button>}
      {where && where.work.key !== key && <div><PddIcon /><span>{where.work.kind === "bug" ? "Bug" : "PDD"}</span><span><b>{where.work.key}</b> {where.workTitle}</span></div>}
      {where?.story && where.story.key !== key && <div><StoryIcon /><span>História</span><span><b>{where.story.key}</b> {where.story.title}</span></div>}
      {responsavelNome && <div className="stage-owner">
        <span className="thread-initials" aria-hidden="true">{responsavelNome.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase()}</span>
        <b>{responsavelNome}</b><span>Responsável</span></div>}
    </div>}
    {(qa || reopened) && <div className="stage-return" ref={qa ? focusRef : undefined} tabIndex={-1}>
      <StageBackIcon /><strong>{qa ? "Retorno do QA" : "Card reaberto"}</strong>
      {onCard && <button type="button" className="details-link" {...guard} onClick={onCard}>Ver retorno no card</button>}
      {said && <div className="stage-said">
        <span className="thread-initials" aria-hidden="true">{initials(said.author)}</span>
        <div className="stage-author"><b>{said.author}</b><small>Último comentário no card</small>
          <time title={moment(said.at)} dateTime={said.at}>{clock}</time></div>
        <p>{said.body}{[...said.body].length >= NEWS_LENGTH && "…"}</p>
      </div>}
      {qa && <div className="stage-actions" {...guard}>
        <button type="button" className="btn btn-small btn-primary" data-tip="Prepara o pedido no Chat. Nada é enviado" aria-disabled={!onAnalyze} onClick={onAnalyze}><ClaudeIcon />Analisar com Claude</button>
        <button type="button" className="btn btn-small btn-quiet" aria-disabled={!onReply} onClick={onReply}><ReplyIcon />Responder</button>
      </div>}
      {returnControls}
    </div>}
  </section>;
}
