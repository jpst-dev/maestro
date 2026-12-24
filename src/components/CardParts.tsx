import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crKind, crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardNow, type CardRow } from "../lib/cardList";
import { CARD_PATH, CARD_STAGE, stageOfGroup, type CardOrigin, type CardStage } from "../lib/cardBoard";
import { BACK_LABEL } from "../lib/mepro";
import { BUG_TYPES } from "../lib/work";
import type { Project } from "../types";
import { Brand } from "./Brand";
import type { CardActions } from "./CardPane";
import { BugIcon, CardIcon, CellIcon, CheckIcon, PddIcon, StageBackIcon, StageTodoIcon, StoryIcon, TaskIcon } from "./Icons";
import { TaskGlyph } from "./TaskGlyph";

/** Um card pronto para aparecer na lista. */
export type CardView = {
  row: CardRow;
  title: string;
  project?: Project;
  origin: CardOrigin | null;
  /** O que acontece com ele agora (`cardNow`). */
  now: CardNow | null;
  /** A mudança de status está a caminho do ME.PRO. */
  busy?: boolean;
};

/** Link para o MR (ou PR), com a cor de como ele está. `said`: também por extenso; "ref": só o número, quando o estado ao lado já disse. */
export function CrChip({ cr, said, onOpen }: { cr: ChangeRequest; said?: boolean | "ref"; /** Abre na página de MRs, em vez do navegador. */ onOpen?: () => void }) {
  const { tone, text } = crState(cr);
  const host = cr.provider === "gitlab" ? "GitLab" : "GitHub";
  return (
    <button type="button" className="cr-chip" data-said={!!said || undefined} aria-label={onOpen ? `Abrir ${crRef(cr)}. ${text}` : `Abrir ${crRef(cr)} no ${host}. ${text}`} data-tip={onOpen ? `${text}. Abrir em ${crKind(cr.provider)}s` : `${text}. Abrir no ${host}`} onClick={() => (onOpen ? onOpen() : void openUrl(cr.webUrl))}>
      <Brand of={cr.provider} size={14} /><span className="mono">{crRef(cr)}</span>{said === "ref" ? null : said ? <span className="cr-said" data-tone={tone}>{text}</span> : <i data-tone={tone} aria-hidden="true" />}
    </button>
  );
}

const kindOf = (type: string | null | undefined) => (!type ? "none" : BUG_TYPES.includes(type) ? "bug" : /inici|ideia|projeto|pdd/i.test(type) ? "pdd" : /hist/i.test(type) ? "story" : "task");
const TYPE_ICON = { bug: BugIcon, pdd: PddIcon, story: StoryIcon, task: TaskIcon, none: CardIcon };
/** O tipo do card em um quadrado colorido, como no Jira, mas sem o visto dele: parecia uma caixa marcada. O nome do tipo fica escrito ao lado ou na dica. */
export function CardType({ type }: { type: string | null | undefined }) {
  const kind = kindOf(type), Icon = TYPE_ICON[kind];
  return <span className="card-kind" data-kind={kind} title={type ?? undefined} aria-hidden="true"><Icon /></span>;
}

/** O PDD ou Bug de que o card faz parte; dentro do grupo dele, a história. */
export function CardFrom({ view: { origin: o, row }, inLane }: { view: CardView; inLane: boolean }) {
  if (!o) return null;
  const tag = (kind: string, name: string, title: string) => <span className="card-from" data-kind={kind} title={title}><b>{name}</b> {title}</span>;
  if (inLane) return o.story && tag("story", "História", o.story.title ?? o.story.key);
  // O próprio PDD ou Bug não faz parte de si mesmo.
  return o.work.key !== row.key && tag(o.work.kind, o.work.kind === "bug" ? "Bug" : "PDD", o.title ?? o.work.key);
}

/** Embaixo do status: por que ele não conta tudo. */
export function CardUnder({ row: { back, late } }: { row: CardRow }) {
  // Return QA já é o próprio status.
  if (back === "reopened") return <span className="card-under" data-tone="danger">{BACK_LABEL[back]}</span>;
  if (!back && late) return <span className="card-under" data-tone="attention" title={`${late.why}. Mover para ${late.to}`}>Atrasado: {late.event === "merged" ? "o código já entrou" : "já em revisão"}</span>;
  return null;
}

/** A frase de Agora. O número do MR abre o MR. */
export function CardNowCell({ now, onMr }: { now: CardNow | null; onMr?: () => void }) {
  if (!now) return null;
  return (
    <>
      <span className="mr-cell" data-tone={now.tone} title={now.text}>{now.icon ? <CellIcon kind={now.icon} /> : now.task ? <TaskGlyph state={now.task} /> : <StageTodoIcon />}<span className="mr-state">{now.text}</span></span>
      {now.ref ? <button type="button" className="mr-key mono card-ref" aria-label={`Abrir ${now.ref}`} data-tip="Abrir o MR" onClick={onMr}>{now.ref}</button> : now.said && <span className="card-ref" title={now.said}>{now.said}</span>}
    </>
  );
}

/** Nome curto: as cinco cabem lado a lado no card aberto. */
const PATH_NAME: Partial<Record<CardStage, string>> = { dev: "Desenvolvendo", done: "Pronto" };
/** O caminho até a entrega, com o nome de cada etapa e a do card marcada. */
export function StagePath({ row }: { row: CardRow }) {
  const at = CARD_PATH.indexOf(stageOfGroup(row.group));
  if (at < 0) return null;
  const last = at === CARD_PATH.length - 1;
  return (
    <ol className="stage-path" aria-label="Caminho do card">
      {CARD_PATH.map((s, i) => {
        const state = i < at || last ? "done" : i > at ? "todo" : row.back ? "back" : "now";
        return <li key={s} data-state={state} aria-current={i === at ? "step" : undefined}><i aria-hidden="true">{state === "done" ? <CheckIcon /> : state === "back" ? <StageBackIcon /> : null}</i>{PATH_NAME[s] ?? CARD_STAGE[s]}</li>;
      })}
    </ol>
  );
}

export type CardSteps = Pick<CardActions, "onOpen" | "onAgent" | "onMove" | "onStart">;
/** O próximo passo do card: um botão só. `lead`: o primeiro retorno da página. */
export function CardStep({ row: { key, session: s, back, late, group }, lead, ...p }: CardSteps & { row: CardRow; lead?: boolean }): ReactNode {
  if (s && back) return <button type="button" className={`btn btn-small ${lead ? "btn-accent" : "btn-primary"}`} onClick={() => p.onAgent(s.id)}>Tratar retorno</button>;
  if (s && late) return <button type="button" className="btn btn-ghost btn-small" data-tip={`${late.why}. Mover para ${late.to}`} onClick={() => p.onMove(s.id, late.event)}>{late.event === "merged" ? "Mover para o QA" : "Mover para revisão"}</button>;
  if (s) return <button type="button" className="btn btn-quiet btn-small" onClick={() => p.onOpen(s.id)}>{s.kind === "maestro" ? "Abrir maestro" : "Abrir tarefa"}</button>;
  if (group === "ready") return <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Começar</button>;
  return ["back", "dev", "review"].includes(group) ? <button type="button" className="btn btn-ghost btn-small" onClick={() => p.onStart(key)}>Criar tarefa</button> : null;
}
