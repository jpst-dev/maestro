import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardRow } from "../lib/cardList";
import type { CardCount, CardNews, CardOrigin } from "../lib/cardBoard";
import { BACK_LABEL } from "../lib/mepro";
import type { Project } from "../types";
import { Brand } from "./Brand";
import type { CardActions } from "./CardPane";
import { AttachIcon, BugIcon, CellIcon, PddIcon, StoryIcon, ThreadIcon, TriggerIcon } from "./Icons";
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

/** O que o card pede e a etapa não diz. */
function alertOf({ row, news }: CardView) {
  if (row.back) return { tone: "danger", icon: <TriggerIcon kind="qa" />, text: BACK_LABEL[row.back], tip: undefined };
  if (row.late) return { tone: "attention", icon: <CellIcon kind="waiting" />, text: row.late.why, tip: `${row.late.why}. Mover para ${row.late.to}` };
  if (news) return { tone: "news", icon: <ThreadIcon />, text: `${news.author.split(" ")[0] || "Alguém"} comentou`, tip: undefined };
  return null;
}

/** O aviso no cartão, com a cara do estado da tarefa em Tarefas. */
export function CardNote({ view }: { view: CardView }) {
  const say = alertOf(view);
  // Na largura do cartão cabe só o começo; a dica conta o resto.
  return say && <span className="task-state card-note" data-tone={say.tone} title={say.tip}><span className="card-note-icon" aria-hidden="true">{say.icon}</span><span>{say.text.split(", mas")[0]}</span></span>;
}

/** A segunda linha do card na lista: o projeto e o aviso ou, sem aviso, de onde o card vem. */
export function CardSaid({ view, inLane }: { view: CardView; inLane: boolean }) {
  const { row, project } = view;
  // Return QA já está no status e no estado da tarefa.
  const say = row.back === "qa" ? null : alertOf(view);
  return (
    <span className="card-said-line">
      {project && <><Monogram project={project} size={18} /><span className="card-said-project" title={project.name}>{project.name}</span></>}
      {say ? <span className="card-said-now" data-tone={say.tone} title={say.tip}>{say.text}</span> : <CardFrom view={view} inLane={inLane} />}
      <CardCounts view={view} />
    </span>
  );
}

export type CardSteps = Pick<CardActions, "onAgent" | "onMove" | "onStart">;
/** O próximo passo do card: um botão só, o mesmo no quadro e na lista. `lead`: o primeiro retorno da página. */
export function CardStep({ row: { key, session: s, back, late, group }, lead, ...p }: CardSteps & { row: CardRow; lead?: boolean }) {
  if (s && back) return <button type="button" className={`btn btn-small ${lead ? "btn-accent" : "btn-primary"}`} onClick={() => p.onAgent(s.id)}>Tratar retorno</button>;
  if (s && late) return <button type="button" className="btn btn-ghost btn-small" data-tip={`Mover para ${late.to}`} onClick={() => p.onMove(s.id, late.event)}>Mover card</button>;
  if (s) return null;
  if (group === "ready") return <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Começar</button>;
  return ["back", "dev", "review"].includes(group) ? <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Abrir aqui</button> : null;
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
