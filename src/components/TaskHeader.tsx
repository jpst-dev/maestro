import { openUrl } from "@tauri-apps/plugin-opener";
import type { Step } from "../lib/deliverySteps";
import { LOGO } from "../lib/logo";
import { isMac } from "../lib/shortcuts";
import type { Project, Session } from "../types";
import { DeliveryTrack } from "./DeliveryTrack";
import { BugIcon, PddIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { WindowControls } from "./WindowControls";

type Props = {
  session: Session;
  project: Project;
  title: string;
  /** PDD ou Bug de que a tarefa faz parte. */
  work: { kind: "pdd" | "bug"; key: string; title: string | null } | null;
  steps: Step[];
  onStep: (step: Step) => void;
  /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */
  railOnly: boolean;
};

/**
 * Cabeçalho da tarefa: o que é, de onde veio e em que etapa está. Também é a
 * barra da janela: arrasta, e guarda os botões de minimizar e fechar.
 */
export function TaskHeader({ session, project, title, work, steps, onStep, railOnly }: Props) {
  const maestro = session.kind === "maestro";
  const Work = work?.kind === "bug" ? BugIcon : PddIcon;
  return (
    <header className="task-header" data-tauri-drag-region data-mac={(isMac && railOnly) || undefined}>
      {maestro ? <img className="maestro-baton" src={LOGO} alt="" width={28} height={28} /> : <Monogram project={project} size={28} />}
      <div className="task-header-text" data-tauri-drag-region>
        <h1 title={title} data-tauri-drag-region>{title}</h1>
        <p data-tauri-drag-region>
          {session.card && (
            <button type="button" className="task-header-key mono" onClick={() => openUrl(session.card!.url)} data-tip={session.card.tracker === "jira" ? "Abrir a issue no Jira" : "Abrir o card no ME.PRO"}>
              {session.card.key}
            </button>
          )}
          {maestro && session.work && !session.card && <span className="mono task-header-key">{session.work.key}</span>}
          <span className="task-header-project" title={maestro ? session.cwd : project.name} data-tauri-drag-region>{maestro ? "Maestro do PDD" : project.name}</span>
          {work && (
            <span className="task-header-work" title={`${work.kind === "bug" ? "Bug" : "PDD"} ${work.key}${work.title ? ` · ${work.title}` : ""}`} data-tauri-drag-region>
              <Work />
              <span>{work.title ?? `${work.kind === "bug" ? "Bug" : "PDD"} ${work.key}`}</span>
            </span>
          )}
        </p>
      </div>
      {steps.length > 0 && <DeliveryTrack steps={steps} onStep={onStep} />}
      {!isMac && <WindowControls />}
    </header>
  );
}
