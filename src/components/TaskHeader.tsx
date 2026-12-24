import type { Step } from "../lib/deliverySteps";
import { isMac } from "../lib/shortcuts";
import type { Project, Session } from "../types";
import { DeliveryTrack } from "./DeliveryTrack";
import { BranchIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { WindowControls } from "./WindowControls";

type Props = {
  session: Session;
  project: Project;
  title: string;
  steps: Step[];
  onStep: (step: Step) => void;
  /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */
  railOnly: boolean;
};

/**
 * Cabeçalho da tarefa: o que é, de onde veio e em que etapa está. Também é a
 * barra da janela: arrasta, e guarda os botões de minimizar e fechar.
 */
export function TaskHeader({ session, project, title, steps, onStep, railOnly }: Props) {
  return (
    <header className="task-header" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      <Monogram project={project} size={28} />
      <div className="task-header-text" data-tauri-drag-region>
        <h1 title={title} data-tauri-drag-region>{title}</h1>
        <p data-tauri-drag-region>
          {session.branch && <span className="task-branch mono" title={session.branch} data-tauri-drag-region><BranchIcon /><span data-tauri-drag-region>{session.branch}</span></span>}
          <span className="task-header-project" title={project.name} data-tauri-drag-region>{project.name}</span>
        </p>
      </div>
      {steps.length > 0 && <DeliveryTrack task steps={steps} onStep={onStep} />}
      {!isMac && <WindowControls />}
    </header>
  );
}
