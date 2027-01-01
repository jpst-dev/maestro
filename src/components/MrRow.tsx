import type { ReactNode } from "react";
import { initials } from "../lib/cardPage";
import type { Cell, CellTone, MrRow, MrTab } from "../lib/mrList";
import { splitTags } from "../lib/projects";
import type { TaskState } from "../lib/taskState";
import type { Project } from "../types";
import { CellIcon, CheckIcon, ChevronIcon, FailIcon, ForwardIcon, NoteIcon, StageTodoIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { TaskGlyph } from "./TaskGlyph";

export const MrIcon = ({ cell }: { cell: Pick<Cell, "icon" | "tone"> }) =>
  cell.icon === "failed" ? <FailIcon /> : cell.icon === "running" ? <StageTodoIcon /> : cell.icon === "comments" && cell.tone === "talk" ? <NoteIcon /> : <CellIcon kind={cell.icon} />;

export function StateCell({ cell, name }: { cell: Cell; name: string }) {
  return <span className="mr-cell" data-tone={cell.tone} title={cell.said || cell.text}><MrIcon cell={cell} /><span className="sr-only">{name}: </span><span className="mr-state">{cell.text}</span></span>;
}

/** A tarefa como na lateral e em Tarefas, numa coluna de lista. */
export function TaskCell({ state }: { state: TaskState }) {
  return <span className="mr-cell" data-tone={state.tone} title={state.label}><TaskGlyph state={state} /><span className="sr-only">No Maestro: </span><span className="mr-state">{state.brief}</span></span>;
}

/** As iniciais de quem revisa, comenta ou pede. "ana.silva" também tem duas. */
export function Face({ name }: { name: string }) {
  const tint = [...name].reduce((sum, c) => (sum * 2 + c.charCodeAt(0)) % 9973, 0) % 3;
  return <span className="mr-face" data-tint={tint} aria-hidden="true">{initials(name.replace(/[._]+/g, " "))}</span>;
}

/** O título com as etiquetas depois do nome, que é o que distingue as linhas. */
export function MrTitle({ title, draft }: { title: string; draft?: boolean }) {
  const { name, tags } = splitTags(title);
  return <>{name}{tags && <small>{tags}</small>}{draft && <small>Rascunho</small>}</>;
}

/** O nome do grupo recolhe a lista dele. */
export function GroupHead({ icon, name, count, open, locked, onFold }: { icon: ReactNode; name: string; count: number; open: boolean; /** Com filtro ou busca, tudo fica à mostra. */ locked: boolean; onFold: () => void }) {
  return (
    <h2>
      <button type="button" className="mr-heading" aria-expanded={open} disabled={locked} onClick={onFold}>
        <span className="mr-stage">{icon}</span><b>{name}</b><span>{count}</span>{!locked && <ChevronIcon open={open} />}
      </button>
    </h2>
  );
}

type Base = { id: string; refText: string; title: string; draft?: boolean; selected?: boolean };
type LineProps = Base & {
  /** Sem parte, abre na que pede ação. */
  onOpen: (tab?: MrTab) => void;
  when?: string;
  project?: Project;
  projectName: string;
  /** O card, ou o que falta: "Sem tarefa", "Sem card". */
  card?: ReactNode;
  review: Pick<MrRow["review"], "who" | "more" | "said" | "tone" | "named">;
  talk: Cell;
  ci: Cell;
  /** Comentários e CI abrem a parte deles. */
  parts: boolean;
};

function Part({ cell, name, className, label, onOpen }: { cell: Cell; name: string; className: string; /** O que o clique abre; sem ele, a célula só informa. */ label?: string; onOpen: () => void }) {
  if (!label) return <span className={className}><StateCell cell={cell} name={name} /></span>;
  return <button type="button" className={`${className} mr-part`} onClick={onOpen}><StateCell cell={cell} name={name} /><span className="sr-only">. {label}</span></button>;
}

function Subject({ id, refText, title, draft, projectName, project, card, said, onOpen }: Base & { projectName: string; project?: Project; card?: ReactNode; said: string; onOpen: () => void }) {
  return (
    <div className="mr-what">
      <button type="button" className="mr-open" data-mr={id} title={title} onClick={onOpen}><MrTitle title={title} draft={draft} /><span className="sr-only">, {projectName} {refText}. {said}</span></button>
      <span className="mr-said">{project && <Monogram project={project} size={16} />}<span className="mr-repo">{projectName}</span><span className="mono">{refText}</span>{card && <span className="mr-card">{card}</span>}</span>
    </div>
  );
}

/** Uma linha da página de MRs. O título abre, e o alvo dele é a linha inteira; Comentários e CI vão direto à parte deles. */
export function MrLine({ review, talk, ci, parts, when, onOpen, ...line }: LineProps) {
  const names = [review.who, ...review.more].join(", ");
  return (
    <div className="mr-row">
      <Subject {...line} said={review.said || review.who} onOpen={() => onOpen()} />
      <span className="mr-review" title={review.said ? `${names}: ${review.said}` : names}>
        <span className="sr-only">Revisão: </span>{review.named && <Face name={review.who} />}<span className="mr-who">{review.who}</span>
        {review.more.length > 0 && <small>+{review.more.length}</small>}
        {review.tone !== "calm" && <span className="mr-verdict" data-tone={review.tone}>{review.tone === "success" ? <CheckIcon /> : <NoteIcon />}<span className="sr-only">{review.said}</span></span>}
      </span>
      {talk.text === "Nenhum" ? <span className="mr-talk muted"><span aria-hidden="true">—</span><span className="sr-only">Nenhum comentário</span></span>
        : <Part cell={talk} name="Comentários" className="mr-talk" label={parts ? `Abrir conversas de ${line.refText}` : undefined} onOpen={() => onOpen("talk")} />}
      <Part cell={ci} name="CI" className="mr-build" label={parts && ci.text !== "Sem CI" ? `Abrir pipelines de ${line.refText}` : undefined} onOpen={() => onOpen("runs")} />
      <time className="mr-when">{when}</time>
      <span className="mr-go"><ChevronIcon open={false} /></span>
    </div>
  );
}

/** O pedido de um colega: de quem é e como está a sua revisão. O app não lê o CI nem os comentários dele. */
export function RequestLine({ author, state, action, onOpen, ...line }: Base & { author: string; state: { tone: CellTone; icon?: ReactNode; text: string }; action: string; project?: Project; projectName: string; card?: ReactNode; onOpen: () => void }) {
  return (
    <div className="mr-row mr-request">
      <Subject {...line} said={`de ${author}. ${state.text}`} onOpen={onOpen} />
      <span className="mr-review" title={author}><small className="mr-from-who">de</small><Face name={author} /><span className="mr-who">{author}</span></span>
      <span className="mr-asked mr-cell" data-tone={state.tone} title={state.text}>{state.icon}<span className="mr-state">{state.text}</span></span>
      <span className="mr-end" aria-hidden="true">{action}{action === "Revisar" && <ForwardIcon />}</span>
    </div>
  );
}

/** A mesma linha ao lado do MR aberto: só o que diferencia um do outro. */
export function MrItem({ id, refText, title, selected, onOpen, brief }: Base & { onOpen: () => void; brief: { tone: CellTone; text: string } }) {
  return (
    <div className="mr-item" data-selected={selected || undefined}>
      <button type="button" className="mr-open" data-mr={id} aria-current={selected || undefined} title={title} onClick={onOpen}><MrTitle title={title} /></button>
      <span className="mr-brief" title={brief.text}><span className="mono">{refText}</span> <span data-tone={brief.tone}>{brief.text}</span></span>
    </div>
  );
}
