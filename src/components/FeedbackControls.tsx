import type { Session } from "../types";
import { AUTO_LIMIT, FEEDBACK_HINT, automationFor, decideFeedback, type Feedback, type FeedbackAction, type FeedbackMode } from "../lib/feedback";

export type FeedbackHandler = (id: string, action: FeedbackAction | "open") => void;

type Props = {
  session: Session;
  feedback: Feedback | null;
  mode: FeedbackMode;
  onSend: (fb: Feedback) => void;
  onAction: FeedbackHandler;
  compact?: boolean;
};

export function FeedbackControls({ session, feedback, mode, onSend, onAction, compact }: Props) {
  const { id, deliveryIssue, pendingFeedback } = session;
  const { count, paused, keys } = automationFor(session);
  const automatic = mode === "auto";
  const showPolicy = automatic && (!compact || feedback || count || paused);
  if (!deliveryIssue && !pendingFeedback && !showPolicy && (!feedback || mode === "off")) return null;

  const decision = decideFeedback(session, feedback, mode, Date.now());
  const sent = feedback && keys.includes(feedback.key);
  const at = feedback && session.feedback?.key === feedback.key ? session.feedback.at : null;
  const limit = count >= AUTO_LIMIT;
  const issue = deliveryIssue === "uncertain";
  const status = pendingFeedback ? "Enviando ao terminal…"
    : issue ? "Envio incerto. Confira o terminal antes de repetir."
    : deliveryIssue ? "Envio interrompido. Verifique antes de tentar de novo."
    : sent ? `Enviado ao terminal${at ? " às " + new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : ""}`
    : decision.reason === "cooldown" ? "Aguardando o intervalo de 60 s"
    : decision.reason === "busy" ? "Aguardando o Claude terminar"
    : feedback?.label;
  return (
    <div className="feedback-controls" data-alert={!!deliveryIssue || undefined}>
      {status && <span role="status">{status}</span>}
      {issue && <button className="btn btn-ghost btn-xs" type="button" onClick={() => onAction(id, "open")}>Abrir terminal</button>}
      {feedback && decision.action !== "blocked" && (
        <button className="btn btn-ghost btn-xs" type="button" onClick={() => onSend(feedback)}>
          {sent ? "Mandar de novo" : "Mandar ao Claude"}
        </button>
      )}
      {deliveryIssue === "failed" && (
        <button className="btn btn-ghost btn-xs" type="button" onClick={() => onAction(id, "reviewed")}>Dispensar e pausar</button>
      )}
      {showPolicy && !deliveryIssue && (
        <div className="feedback-policy" title={FEEDBACK_HINT}>
          <span>
            {!paused && limit ? `Correções automáticas esgotadas · ${count} de ${AUTO_LIMIT}`
              : `Correção automática ${paused ? "pausada" : "do PR"} · ${count} de ${AUTO_LIMIT} usadas`}
          </span>
          <button type="button" className="link-btn" onClick={() => onAction(id, paused ? "resume" : "pause")}>
            {paused ? "Retomar" : "Pausar"}
          </button>
          {limit && !pendingFeedback && <button type="button" className="link-btn" onClick={() => onAction(id, "reset")}>Reiniciar limite</button>}
        </div>
      )}
    </div>
  );
}
