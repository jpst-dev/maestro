import type { Session } from "../types";
import { AUTO_LIMIT, FEEDBACK_HINT, automationFor, canResumeWith, decideFeedback, type Feedback, type FeedbackAction, type FeedbackMode } from "../lib/feedback";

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
  if (!deliveryIssue && !pendingFeedback && !session.followup && !showPolicy && (!feedback || mode === "off")) return null;

  const decision = decideFeedback(session, feedback, mode, Date.now());
  const sent = feedback && keys.includes(feedback.key);
  const at = feedback && session.feedback?.key === feedback.key ? session.feedback.at : null;
  const limit = count >= AUTO_LIMIT;
  const issue = deliveryIssue === "uncertain";
  // Só aparece com algo para clicar ou relatar. Enquanto o aviso não pode sair (Claude no meio da
  // rodada ou sem ter respondido), não há nada a dizer: o botão surge quando der.
  const status = session.followup ? "Retomando a conversa com o pedido…"
    : pendingFeedback ? "Enviando o aviso ao terminal…"
    : issue ? "Envio incerto. Confira o terminal antes de repetir."
    : deliveryIssue ? "Envio interrompido. Verifique antes de tentar de novo."
    : sent ? `Pedido enviado ao terminal${at ? " às " + new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : ""}`
    : null;
  // Aba pausada: o pedido vai junto com a retomada da conversa.
  const resumable = !!feedback && mode !== "off" && canResumeWith(session);
  const canSend = !!feedback && (decision.action !== "blocked" || resumable);
  if (!status && !canSend && !showPolicy) return null;
  return (
    <div className="feedback-controls" data-alert={!!deliveryIssue || undefined}>
      {status && <span role="status">{status}</span>}
      {issue && <button className="btn btn-ghost btn-xs" type="button" onClick={() => onAction(id, "open")}>Abrir terminal</button>}
      {canSend && (
        // O nome diz o pedido que sai (com push, quando tem); a dica mostra o texto inteiro.
        <button className="btn btn-ghost btn-xs" type="button" title={sent ? `${feedback.action}: ${feedback.message}` : feedback.message} onClick={() => onSend(feedback)}>
          {resumable ? resumeLabel(feedback.action) : sent ? "Repetir pedido" : feedback.action}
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

/** "Pedir ajustes e push" vira "Retomar e pedir ajustes"; "Analisar retorno do QA", "Retomar e analisar retorno do QA". */
export function resumeLabel(action: string): string {
  const what = action.replace(/ e push$/, "");
  return `Retomar e ${what.charAt(0).toLowerCase()}${what.slice(1)}`;
}
