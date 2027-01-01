import { useLayoutEffect, useRef, useState } from "react";
import type { FeedbackOverride } from "../lib/useFeedback";
import { safeRequest } from "../lib/rulePolicy";
import type { Session } from "../types";
import { agentName } from "../lib/codex";
import { ForwardIcon } from "./Icons";
import { heldMode } from "../lib/automationPause";
import { AUTO_LIMIT, FEEDBACK_HINT, automationFor, canResumeWith, decideFeedback, modeOf, type Feedback, type FeedbackAction, type FeedbackModes } from "../lib/feedback";

export type FeedbackHandler = (id: string, action: FeedbackAction | "open") => void;

type Props = {
  session: Session;
  feedback: Feedback | null;
  modes: FeedbackModes;
  onSend: (fb: Feedback) => void;
  onAction: FeedbackHandler;
  /** No cartão da página Tarefas: só o que está acontecendo. O pedido sai pela caixa do botão do cartão. */
  compact?: boolean;
  /** No Resumo do QA, preparar no Chat substitui só o pedido comum. */
  draftInstead?: boolean;
  /** Ação principal da área (Precisa de você): botão cheio, respondido pelo número. */
  primary?: boolean;
  /** Só navega na fila. Não responde ao pedido. */
  onNextDecision?: () => void;
  override?: FeedbackOverride;
  /** Pausar tudo, em Automações: nada sai sozinho e o clique continua valendo. */
  held?: boolean;
};

/** Por que o pedido não pode sair agora. */
function whyNot({ status }: Session): string {
  if (status === "working") return "O Claude está trabalhando. Dá para pedir quando ele terminar.";
  if (status === "exited") return "O Claude não está rodando nesta tarefa. Abra a tarefa para continuar.";
  if (status === "paused") return "A tarefa está pausada. Abra a tarefa para retomar.";
  return "O Claude ainda não respondeu nesta conversa. Abra a tarefa para pedir por lá.";
}

export function FeedbackControls({ session, feedback, modes, onSend, onAction, compact, draftInstead, primary, override, held, onNextDecision }: Props) {
  const { id, deliveryIssue, pendingFeedback } = session;
  const { count, paused, keys } = automationFor(session);
  const rule = feedback && override?.key === feedback.key ? override : undefined;
  const mode = rule ? "button" : modeOf(modes, feedback);
  // O limite e a pausa são da sessão: continuam à mão enquanto algum assunto corrige sozinho.
  const automatic = mode === "auto" || (!rule && (paused || count >= AUTO_LIMIT) && modeOf(modes, null) === "auto");
  const showPolicy = automatic && (!compact || feedback || count || paused);
  if (!deliveryIssue && !pendingFeedback && !session.followup && !showPolicy && (!feedback || mode === "off")) return null;

  const decision = decideFeedback(session, feedback, heldMode(mode, !!held), Date.now());
  const sent = feedback && keys.includes(feedback.key);
  const repeat = sent && !rule;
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
  const canSend = !!feedback && (!rule || (rule.request && !deliveryIssue && !resumable)) && (decision.action !== "blocked" || resumable);
  // Na caixa de resposta, o pedido que não pode sair continua à vista, com o motivo.
  const blocked = primary && feedback && !rule && !status && decision.action === "blocked" && decision.reason === "busy" && !canSend;
  const send = canSend && (!compact || rule) && (!draftInstead || rule || resumable || repeat || deliveryIssue);
  if (!rule && !status && !showPolicy && !blocked && !send) return null;
  return (
    <div className="feedback-controls" data-alert={!!deliveryIssue || undefined}>
      {rule && <span>{rule.label}{rule.request && session.status === "paused" ? " · Retome a sessão para conferir" : ""}</span>}
      {status && <span role="status">{status}</span>}
      {issue && <button className={primary ? "btn btn-accent btn-small" : "btn btn-ghost btn-xs"} data-act={primary || undefined} type="button" onClick={() => onAction(id, "open")}>Abrir terminal</button>}
      {blocked && (onNextDecision && session.status === "working" ? (
        <>
          <button type="button" className="btn btn-accent btn-small" onClick={onNextDecision}>Próxima decisão <ForwardIcon /></button>
          <span className="sr-only">Aguarde o {agentName(session)} terminar para {feedback.action[0].toLowerCase() + feedback.action.slice(1)}.</span>
        </>
      ) : <><button className="btn btn-accent btn-small" type="button" disabled>{feedback.action}</button><span>{whyNot(session)}</span></>)}
      {send && (
        // O nome diz o pedido que sai (com push, quando tem); a dica mostra o texto inteiro.
        // Repetir só com o clique: o número que acabou de enviar não envia de novo.
        <button className={!primary ? "btn btn-ghost btn-xs" : repeat ? "btn btn-primary btn-small" : "btn btn-accent btn-small"} data-act={(primary && !repeat) || undefined} type="button" title={rule ? "Revisar o texto antes de enviar" : sent ? `${feedback.action}: ${feedback.message}` : feedback.message} onClick={() => onSend(feedback)}>
          {rule ? "Conferir pedido" : resumable ? resumeLabel(feedback.action) : sent ? "Repetir pedido" : draftInstead ? "Enviar pedido ao terminal" : feedback.action}
        </button>
      )}
      {deliveryIssue === "failed" && (
        <button className="btn btn-ghost btn-xs" type="button" onClick={() => onAction(id, "reviewed")}>Dispensar e pausar</button>
      )}
      {showPolicy && !deliveryIssue && (
        <div className="feedback-policy" title={FEEDBACK_HINT}>
          <span>
            {held && !paused ? "Correção automática pausada em Automações" : !paused && limit ? `Correções automáticas esgotadas · ${count} de ${AUTO_LIMIT}`
              : `Correção automática ${paused ? "pausada" : "do PR"} · ${count} de ${AUTO_LIMIT} usadas`}
          </span>
          {(!held || paused) && <button type="button" className="link-btn" onClick={() => onAction(id, paused ? "resume" : "pause")}>
            {paused ? "Retomar" : "Pausar"}
          </button>}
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

export function RuleRequestDialog({ session, project, name, instructions, onClose, onSubmit }: {
  session: Session; project: string; name: string; instructions: string; onClose: () => void; onSubmit: (text:string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, edit] = useState(instructions);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="dialog auto-dialog" aria-labelledby="request-heading" onCancel={onClose}>
    <h2 id="request-heading">{name}</h2>
    <p><strong>{project} · {session.branch}</strong><br/>{session.title}</p>
    <textarea className="input" aria-label="Pedido à sessão" rows={4} maxLength={1000} value={text} onChange={e=>edit(e.target.value)} />
    {!safeRequest(text) && <p role="alert">Escreva o pedido em uma linha, sem começar com / ou !.</p>}
    <p>Envia este texto e Enter ao Claude nessa sessão. Pode consumir tokens, alterar arquivos e fazer push conforme as permissões da sessão.</p>
    <div className="dialog-actions">
      <button className="btn" onClick={onClose}>Cancelar</button>
      <button className="btn btn-primary" disabled={!safeRequest(text)} onClick={()=>onSubmit(text)}>Enviar à sessão</button>
    </div>
  </dialog>;
}
