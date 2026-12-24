import type { ReactNode } from "react";
import type { Cell } from "../lib/mrList";
import type { TaskState } from "../lib/taskState";
import type { Project } from "../types";
import { CellIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { TaskGlyph } from "./TaskGlyph";

export function StateCell({ cell, name }: { cell: Cell | null; name: string }) {
  if (!cell) return <span className="mr-cell muted" aria-hidden="true">–</span>;
  return <span className="mr-cell" data-tone={cell.tone} title={cell.text}><CellIcon kind={cell.icon} /><span className="sr-only">{name}: </span><span className="mr-state">{cell.text}</span></span>;
}

/** A tarefa como na lateral e em Tarefas, numa coluna de lista. */
export function TaskCell({ state }: { state: TaskState }) {
  return <span className="mr-cell" data-tone={state.tone} title={state.label}><TaskGlyph state={state} /><span className="sr-only">No Maestro: </span><span className="mr-state">{state.brief}</span></span>;
}

type Props = {
  refText: string;
  title: string;
  project?: Project;
  projectName: string;
  /** O que aconteceu por último. */
  said: string;
  build: Cell | null;
  review: Cell;
  card?: ReactNode;
  when?: string;
  onOpen: () => void;
  children: ReactNode;
};

/** Uma linha da página de MRs. O título abre; o alvo dele é a linha inteira. */
export function MrRow({ refText, title, project, projectName, said, build, review, card, when, onOpen, children }: Props) {
  return (
    <div className="mr-row">
      <span className="mono mr-ref" aria-hidden="true">{refText}</span>
      <div className="mr-what">
        <button type="button" className="mr-open" title={title} onClick={onOpen}>
          <span className="sr-only">{projectName} {refText} · </span>{title}<span className="sr-only"> · {review.text}</span>
        </button>
        <span className="mr-said" title={said || undefined}>{project && <Monogram project={project} size={18} />}<span>{projectName}{said && ` · ${said}`}</span></span>
      </div>
      <span className="mr-build"><StateCell cell={build} name="Build" /></span>
      <span className="mr-review"><StateCell cell={review} name="Revisão" /></span>
      <span className="mr-card mono">{card}</span>
      <time className="mr-when">{when}</time>
      <span className="mr-end">{children}</span>
    </div>
  );
}
