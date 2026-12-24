import { currentStep, stepDetail, type Step } from "../lib/deliverySteps";
import { ChatIcon, CheckIcon, CloseIcon } from "./Icons";

export function StepSymbol({ step }: { step: Step }) {
  if (step.state === "done") return <CheckIcon />;
  if (step.state === "run") return <span className="meter"><i /><i /><i /></span>;
  if (step.state !== "you") return null;
  return step.tone === "talk" ? <ChatIcon /> : step.tone === "danger" ? <CloseIcon /> : "?";
}

const STATE: Record<Step["state"], string> = { todo: "ainda não chegou", now: "etapa atual", run: "em andamento", you: "precisa de você", done: "feito" };

/** Texto lido e mostrado na dica: "CI: precisa de você. CI falhou". */
export const stepText = (s: Step) => `${s.label}: ${STATE[s.state]}${s.hint ? `. ${s.hint}` : ""}`;

type Props = {
  steps: Step[];
  onStep: (step: Step) => void;
  /** Larga: cada etapa diz embaixo como está. `lines` são as linhas mexidas no código. */
  wide?: boolean;
  task?: boolean;
  lines?: { added: number; removed: number } | null;
};

/** Linha do tempo da entrega: uma nota por etapa, no cabeçalho da tarefa e em Precisa de você. */
export function DeliveryTrack({ steps, onStep, wide, task, lines }: Props) {
  const current = currentStep(steps);
  return (
    <ol className="track" data-wide={wide || undefined} aria-label="Etapas da entrega">
      {steps.map((s) => (
        <li key={s.id} data-state={s.state} data-tone={s.tone}>
          <button type="button" aria-label={stepText(s)} aria-current={s === current ? "step" : undefined} data-tip={s.hint ?? STATE[s.state]} onClick={() => onStep(s)}>
            <i className="track-note" aria-hidden="true">{task && <StepSymbol step={s} />}</i>
            <span className="track-label">{task && s.id === "mr" ? s.label.split(" ")[0] : s.label}</span>
            {wide && <span className="track-detail">{stepDetail(s, lines)}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}
