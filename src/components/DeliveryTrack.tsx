import { currentStep, type Step } from "../lib/deliverySteps";

const STATE: Record<Step["state"], string> = { todo: "ainda não chegou", now: "etapa atual", run: "em andamento", you: "precisa de você", done: "feito" };

/** Texto lido e mostrado na dica: "CI: precisa de você. CI falhou". */
export const stepText = (s: Step) => `${s.label}: ${STATE[s.state]}${s.hint ? `. ${s.hint}` : ""}`;

/** Linha do tempo da entrega no cabeçalho da tarefa: uma nota por etapa. */
export function DeliveryTrack({ steps, onStep }: { steps: Step[]; onStep: (step: Step) => void }) {
  const current = currentStep(steps);
  return (
    <ol className="track" aria-label="Etapas da entrega">
      {steps.map((s) => (
        <li key={s.id} data-state={s.state} data-tone={s.tone}>
          <button type="button" aria-label={stepText(s)} aria-current={s === current ? "step" : undefined} data-tip={s.hint ?? STATE[s.state]} onClick={() => onStep(s)}>
            <i className="track-note" aria-hidden="true" />
            <span className="track-label">{s.label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
