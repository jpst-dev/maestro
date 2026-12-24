import type { ReactNode } from "react";
import type { Cell, CellTone } from "../lib/mrList";
import type { TaskState } from "../lib/taskState";
import type { Project } from "../types";
import { CellIcon, PullRequestIcon, StageReadyIcon } from "./Icons";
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

/** O desenho do GitLab para MR aberto ou que já entrou. */
export const MrGlyph = ({ merged }: { merged?: boolean }) => <span className="mr-glyph" data-merged={merged || undefined} aria-hidden="true">{merged ? <StageReadyIcon /> : <PullRequestIcon />}</span>;

type Base = { id: string; refText: string; title: string; merged?: boolean; when?: string; selected?: boolean; onOpen: () => void };
type LineProps = Base & {
  project?: Project;
  projectName: string;
  /** O card, ou o que falta: "Sem tarefa", "Sem card". */
  card?: ReactNode;
  review: { who: string; said: string; tone: CellTone };
  talk: Cell | null;
  ci: Cell | null;
  children?: ReactNode;
};

const under = (cell: Cell | null) => cell?.said && <span className="mr-under" title={cell.said}>{cell.said}</span>;

/** Uma linha da página de MRs, na ordem do GitLab. O título abre; o alvo dele é a linha inteira. */
export function MrLine({ id, refText, title, merged, when, selected, onOpen, project, projectName, card, review, talk, ci, children }: LineProps) {
  return (
    <div className="mr-row" data-selected={selected || undefined}>
      <MrGlyph merged={merged} />
      <div className="mr-what">
        <button type="button" className="mr-open" data-mr={id} title={title} onClick={onOpen}>{title}<span className="sr-only">, {projectName} {refText}. {review.said || review.who}</span></button>
        <span className="mr-said">{project && <Monogram project={project} size={18} />}<span className="mr-repo">{projectName}</span><span className="mono">{refText}</span>{card && <span className="mr-card">{card}</span>}</span>
      </div>
      <span className="mr-review"><span className="mr-who" title={review.who}><span className="sr-only">Revisão: </span>{review.who}</span>{review.said && <span className="mr-under" data-tone={review.tone}>{review.said}</span>}</span>
      <span className="mr-talk">{talk?.text === "Nenhum" ? <span className="mr-under"><span className="sr-only">Comentários: </span>Nenhum</span> : talk && <StateCell cell={talk} name="Comentários" />}{under(talk)}</span>
      <span className="mr-build">{ci && <StateCell cell={ci} name="CI" />}{under(ci)}</span>
      <time className="mr-when">{when}</time>
      <span className="mr-end">{children}</span>
    </div>
  );
}

/** A mesma linha ao lado do MR aberto: só o que diferencia um do outro. */
export function MrItem({ id, refText, title, merged, when, selected, onOpen, brief }: Base & { brief: { tone: CellTone; text: string } }) {
  return (
    <div className="mr-item" data-selected={selected || undefined}>
      <MrGlyph merged={merged} />
      <button type="button" className="mr-open" data-mr={id} aria-current={selected || undefined} title={title} onClick={onOpen}>{title}</button>
      <time>{when}</time>
      <span className="mr-brief"><span className="mono">{refText}</span> <span data-tone={brief.tone}>{brief.text}</span></span>
    </div>
  );
}
