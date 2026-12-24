import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardRow } from "../lib/cardList";
import type { CardCount, CardNews, CardOrigin } from "../lib/cardBoard";
import { BACK_LABEL } from "../lib/mepro";
import { BUG_TYPES, isInitiative } from "../lib/work";
import type { Project } from "../types";
import { Brand } from "./Brand";
import { AttachIcon, BugIcon, PddIcon, StoryIcon, TaskTypeIcon, ThreadIcon } from "./Icons";
import { Monogram } from "./Monogram";

/** Um card pronto para aparecer: o mesmo no quadro e na lista. */
export type CardView = {
  row: CardRow;
  title: string;
  project?: Project;
  origin: CardOrigin | null;
  /** Comentário de outra pessoa que ainda não foi visto. */
  news?: CardNews;
  comments?: CardCount;
  files?: CardCount;
  /** A mudança de status está a caminho do ME.PRO. */
  busy?: boolean;
};

/** Link para o MR (ou PR), com a cor de como ele está. */
export function CrChip({ cr }: { cr: ChangeRequest }) {
  const { tone, text } = crState(cr);
  const host = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  return (
    <button type="button" className="cr-chip mono" aria-label={`Abrir ${crRef(cr)} no ${host}. ${text}`} data-tip={`${text}. Abrir no ${host}`} onClick={() => void openUrl(cr.webUrl)}>
      <Brand of={cr.provider} size={14} />{crRef(cr)}<i data-tone={tone} aria-hidden="true" />
    </button>
  );
}

export function CardType({ row }: { row: CardRow }) {
  if (!row.card) return null;
  const kind = row.card.tipo && BUG_TYPES.includes(row.card.tipo) ? "bug" : isInitiative(row.card) ? "pdd" : "task";
  return <span className="card-type" data-kind={kind} role="img" aria-label={row.card.tipo ?? "Card"}>{kind === "bug" ? <BugIcon /> : kind === "pdd" ? <PddIcon /> : <TaskTypeIcon />}</span>;
}

/** O que o card pede e a coluna não diz. A dica diz para onde ele deve ir. */
export function CardNote({ view: { row, news } }: { view: CardView }) {
  if (row.back) return <span className="card-note" data-tone="danger">{BACK_LABEL[row.back]}</span>;
  if (row.late) return <span className="card-note" data-tone="attention" title={`${row.late.why}. Mover para ${row.late.to}`}>{row.late.why.split(", mas")[0]}</span>;
  if (news) return <span className="card-note" data-tone="news">{news.author.split(" ")[0] || "Alguém"} comentou</span>;
  return null;
}

export const CardNewsDot = ({ news }: { news?: CardNews }) => news ? <span className="card-new" role="img" aria-label={`Comentário novo de ${news.author || "alguém"}`} data-tip={`Comentário novo de ${news.author || "alguém"}`} /> : null;

const Count = ({ count, one, many, children }: { count?: CardCount; one: string; many: string; children: ReactNode }) => {
  if (!count?.n) return null;
  const label = `${count.n} ${count.n === 1 ? one : many}${count.more ? " ou mais" : ""}`;
  return <span className="card-count" role="img" aria-label={label} data-tip={label}>{children}{count.n}{count.more && "+"}</span>;
};
/** Quantos anexos e comentários o card tem. */
export const CardCounts = ({ view }: { view: CardView }) => (
  <>
    <Count count={view.files} one="anexo" many="anexos"><AttachIcon /></Count>
    <Count count={view.comments} one="comentário" many="comentários"><ThreadIcon /></Count>
  </>
);

/** O PDD ou Bug; dentro da faixa dele, a história. */
export function CardFrom({ view, inLane }: { view: CardView; inLane: boolean }) {
  const o = view.origin;
  if (!o) return null;
  if (inLane) return o.story && <span className="card-from" title={o.story.title ?? o.story.key}><StoryIcon /><span>{o.story.title ?? o.story.key}</span></span>;
  // O próprio PDD ou Bug não faz parte de si mesmo.
  return o.work.key !== view.row.key && <span className="card-from" title={o.title ?? o.work.key}>{o.work.kind === "bug" ? <BugIcon /> : <PddIcon />}<span>{o.title ?? o.work.key}</span></span>;
}

export const CardProject = ({ project }: { project?: Project }) => project ? <span className="card-project"><Monogram project={project} size={16} /><span title={project.name}>{project.name}</span></span> : null;
