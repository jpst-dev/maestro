import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crKind, crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardRow, type Late } from "../lib/cardList";
import { CARD_PATH, CARD_STAGE, stageOfGroup, type CardCount, type CardNews, type CardOrigin, type CardStage } from "../lib/cardBoard";
import { BACK_LABEL } from "../lib/mepro";
import type { TaskState } from "../lib/taskState";
import type { Project } from "../types";
import { Brand } from "./Brand";
import type { CardActions } from "./CardPane";
import { AttachIcon, BugIcon, CellIcon, PddIcon, StoryIcon, ThreadIcon, TriggerIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { TaskCell } from "./MrRow";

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

/** Link para o MR (ou PR), com a cor de como ele está. `said`: também por extenso. */
export function CrChip({ cr, said }: { cr: ChangeRequest; said?: boolean }) {
  const { tone, text } = crState(cr);
  const host = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  return (
    <button type="button" className="cr-chip" data-said={said || undefined} aria-label={`Abrir ${crRef(cr)} no ${host}. ${text}`} data-tip={`${text}. Abrir no ${host}`} onClick={() => void openUrl(cr.webUrl)}>
      <Brand of={cr.provider} size={14} /><span className="mono">{crRef(cr)}</span>{said ? <span className="cr-said" data-tone={tone}>{text}</span> : <i data-tone={tone} aria-hidden="true" />}
    </button>
  );
}

/** O número e o tipo do card: Tarefa, História, Bug. */
export function CardKey({ row: { key, card } }: { row: CardRow }) {
  return <><span className="mono task-key">{key}</span>{card?.tipo && <span className="card-type" title={card.tipo}>{card.tipo}</span>}</>;
}

/** O que o card pede e a etapa não diz. */
function alertOf({ row, news }: CardView) {
  if (row.back) return { tone: "danger", icon: <TriggerIcon kind="qa" />, text: BACK_LABEL[row.back] };
  // A dica traz a frase inteira e para onde o card deve ir.
  if (row.late) return { tone: "attention", icon: <CellIcon kind="waiting" />, text: `Status atrasado: ${row.late.why.split(", mas")[0].replace(/^O /, "o ")}`, tip: lateTip(row.late) };
  if (news) return { tone: "news", icon: <ThreadIcon />, text: commented(news) };
  return null;
}
const lateTip = (late: Late) => `${late.why}. Mover para ${late.to}`;
const commented = (news: CardNews) => `${news.author.split(" ")[0] || "Alguém"} comentou`;

/** Como está a tarefa daqui. "Pronta", a palavra das outras telas, aqui se leria como card pronto. */
export function CardHere({ state, long }: { state: TaskState; long?: boolean }) {
  const said = state.icon === "ready" ? "Aberta, parada" : long ? state.label : state.brief;
  return <TaskCell state={{ ...state, label: said, brief: said }} />;
}

/** O estado da tarefa é só o do MR: a linha do MR já diz, e diz de qual. */
export const sameAsCr = ({ here, cr }: CardRow) => !!here && !!cr && crState(cr).text === here.brief;

/** O aviso no cartão, com a cara do estado da tarefa em Tarefas. */
export function CardNote({ view }: { view: CardView }) {
  const say = alertOf(view);
  return say && <span className="task-state card-note" data-tone={say.tone} title={say.tip}><span className="card-note-icon" aria-hidden="true">{say.icon}</span><span>{say.text}</span></span>;
}

/** Embaixo do status, na lista: por que ele não conta tudo. */
export function CardUnder({ row: { back, late, cr } }: { row: CardRow }) {
  // Return QA já é o próprio status.
  if (back === "reopened") return <span className="card-under" data-tone="danger">{BACK_LABEL[back]}</span>;
  if (!back && late) return <span className="card-under" data-tone="attention" title={lateTip(late)}>Atrasado: {cr ? crKind(cr.provider) : "MR"} {late.event === "merged" ? "já entrou" : "em revisão"}</span>;
  return null;
}

/** A segunda linha do card na lista: o projeto e de onde ele vem. */
export function CardSaid({ view, inLane }: { view: CardView; inLane: boolean }) {
  const { project } = view;
  return (
    <span className="card-said-line">
      {project && <><Monogram project={project} size={18} /><span className="card-said-project" title={project.name}>{project.name}</span></>}
      <CardFrom view={view} inLane={inLane} />
      <CardCounts view={view} />
    </span>
  );
}

/** A etapa do card no caminho até a entrega, com o desenho da linha do tempo da tarefa. */
export function StageTrack({ row }: { row: CardRow }) {
  if (row.back) {
    return <span className="task-dots" role="img" aria-label="Voltou do QA para o desenvolvimento" data-tip="Voltou do QA para o desenvolvimento">{CARD_PATH.map((s) => <i key={s} data-state={s === "todo" ? "done" : s === "dev" ? "you" : "todo"} data-tone={s === "dev" ? "danger" : undefined} />)}</span>;
  }
  const at = CARD_PATH.indexOf(stageOfGroup(row.group));
  if (at < 0) return null;
  const last = at === CARD_PATH.length - 1;
  const label = `Etapa ${at + 1} de ${CARD_PATH.length}: ${CARD_STAGE[CARD_PATH[at]]}`;
  return <span className="task-dots" role="img" aria-label={label} data-tip={label}>{CARD_PATH.map((s, i) => <i key={s} data-state={i < at || last ? "done" : i === at ? "now" : "todo"} />)}</span>;
}

/** Um quadradinho por card da faixa, na cor da etapa. */
export function StageSquares({ rows }: { rows: CardRow[] }) {
  const all = [...CARD_PATH, "other" as const].map((stage) => ({ stage, n: rows.filter((r) => stageOfGroup(r.group) === stage).length })).filter((x) => x.n);
  const name = (stage: CardStage, n: number) => (stage === "done" ? (n === 1 ? "pronto" : "prontos") : stage === "other" ? "em outras etapas" : CARD_STAGE[stage].toLowerCase().replace(" qa", " QA"));
  const label = all.map(({ stage, n }) => `${n} ${name(stage, n)}`).join(", ");
  return <span className="card-squares" role="img" aria-label={label} data-tip={label}>{all.flatMap(({ stage, n }) => Array.from({ length: n }, (_, i) => <i key={stage + i} data-stage={stage} />))}</span>;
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

/** Comentário novo de outra pessoa. `said`: com o nome ao lado do ponto. */
export const CardNewsDot = ({ news, said }: { news?: CardNews; said?: boolean }) => news ? <span className="card-news" role="img" aria-label={`Comentário novo de ${news.author || "alguém"}`} data-tip={`Comentário novo de ${news.author || "alguém"}`}><i />{said && <span>{commented(news)}</span>}</span> : null;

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
  if (inLane) return o.story && <span className="card-from" title={o.story.title ?? o.story.key}><StoryIcon /><b>História</b><span>{o.story.title ?? o.story.key}</span></span>;
  // O próprio PDD ou Bug não faz parte de si mesmo.
  return o.work.key !== view.row.key && <span className="card-from" title={o.title ?? o.work.key}>{o.work.kind === "bug" ? <BugIcon /> : <PddIcon />}<b>{o.work.kind === "bug" ? "Bug" : "PDD"}</b><span>{o.title ?? o.work.key}</span></span>;
}
