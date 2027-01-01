import { openUrl } from "@tauri-apps/plugin-opener";
import { crKind, crRef, type ChangeRequest } from "../lib/board";
import { crState, type CardNow, type CardRow } from "../lib/cardList";
import type { CardOrigin } from "../lib/cardBoard";
import { BACK_LABEL } from "../lib/mepro";
import { BUG_TYPES } from "../lib/work";
import type { Project } from "../types";
import { Brand } from "./Brand";
import { BugIcon, CardIcon, CellIcon, ForwardIcon, PddIcon, StageBackIcon, StageTodoIcon, StoryIcon, TaskIcon } from "./Icons";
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
/** O desenho do tipo do card. O nome do tipo fica escrito ao lado ou na dica. */
export function CardType({ type }: { type: string | null | undefined }) {
  const kind = kindOf(type), Icon = TYPE_ICON[kind];
  return <span className="card-kind" data-kind={kind} title={type ?? undefined} aria-hidden="true"><Icon /></span>;
}

/** O PDD ou Bug de que o card faz parte; dentro do grupo dele, a história. */
export function CardFrom({ view: { origin: o, row }, inLane }: { view: CardView; inLane: boolean }) {
  if (!o) return null;
  const tag = (kind: "bug" | "pdd" | "story", name: string, title: string) => {
    const Icon = { bug: BugIcon, pdd: PddIcon, story: StoryIcon }[kind];
    return <span className="card-from" data-kind={kind} title={`${name} ${title}`}><Icon /><span className="sr-only">{name} </span><span>{title}</span></span>;
  };
  if (inLane) return o.story && tag("story", "História", o.story.title ?? o.story.key);
  // O próprio PDD ou Bug não faz parte de si mesmo.
  return o.work.key !== row.key && tag(o.work.kind, o.work.kind === "bug" ? "Bug" : "PDD", o.title ?? o.work.key);
}

/** Embaixo do status: por que ele não conta tudo. */
export function CardUnder({ row: { back, late } }: { row: CardRow }) {
  // Return QA já é o próprio status.
  if (back === "reopened") return <span className="card-under" data-tone="danger"><StageBackIcon />{BACK_LABEL[back]}</span>;
  if (!back && late) return <span className="card-under" data-tone="attention" title={`${late.why}. Abra para mover para ${late.to}`}><ForwardIcon />{late.event === "merged" ? "MR integrado" : "MR em revisão"}</span>;
  return null;
}

/** A frase de Agora. O número do MR abre o MR. */
export function CardNowCell({ now, host, onMr }: { now: CardNow | null; host?: ChangeRequest["provider"]; onMr?: () => void }) {
  if (!now) return null;
  return (
    <>
      <span className="mr-cell" data-tone={now.tone} title={now.text}>{now.icon ? <CellIcon kind={now.icon} /> : now.task ? <TaskGlyph state={now.task} /> : <StageTodoIcon />}<span className="mr-state">{now.text}</span></span>
      {now.ref ? <button type="button" className="mr-key mono card-ref" aria-label={`Abrir ${now.ref}`} data-tip="Abrir o MR" onClick={onMr}>{host && <Brand of={host} size={13} />}{now.ref}</button> : now.said && <span className="card-ref" title={now.said}>{now.said}</span>}
    </>
  );
}
