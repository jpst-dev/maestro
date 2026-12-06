/**
 * Retorno do PR para o Claude, no estilo do agent-orchestrator: quando o CI
 * falha, pedem mudanças ou aparece conflito, o app avisa a sessão dona da
 * branch com um pedido pronto. Cada aviso tem uma chave (tipo + commit) para
 * não repetir o mesmo pedido; um push novo gera chave nova.
 */
import type { Session } from "../types";
import { crKind, crRef, type ChangeRequest } from "./board";

export type FeedbackMode = "auto" | "button" | "off";

export const FEEDBACK_MODES: [FeedbackMode, string][] = [
  ["auto", "Avisar o Claude sozinho quando ele estiver parado"],
  ["button", "Só quando eu clicar no cartão do quadro"],
  ["off", "Não avisar"],
];

export type Feedback = { kind: "ci" | "changes" | "conflict"; key: string; label: string; message: string };

/** O que o PR pede do Claude agora, se pedir algo. */
export function feedbackFor(cr: ChangeRequest | null): Feedback | null {
  if (!cr || cr.state !== "open") return null;
  const pr = `${crKind(cr.provider)} ${crRef(cr)}`;
  const gh = cr.provider === "github";
  const tail = "Rode os testes do que mudou e faça push. Não use rebase nem force-push.";
  if (cr.ci === "failed")
    return {
      kind: "ci",
      key: `ci:${cr.number}:${cr.headSha}`,
      label: "CI falhou",
      message:
        `O CI do ${pr} falhou. Veja quais checks falharam e leia os logs ` +
        `(${gh ? "gh pr checks e gh run view --log-failed" : "glab ci status e glab ci trace"}, ou o MCP, se houver), ` +
        `encontre a causa e corrija. ${tail}`,
    };
  if (cr.review === "changes")
    return {
      kind: "changes",
      key: `changes:${cr.number}:${cr.headSha}`,
      label: "Mudanças pedidas",
      message:
        `Pediram mudanças no ${pr}. Leia os comentários de review ainda abertos ` +
        `(${gh ? "gh pr view --comments e gh api .../pulls/N/comments" : "glab mr view --comments"}, ou o MCP, se houver), ` +
        `faça os ajustes e me diga o que mudou em cada comentário antes de responder lá. ${tail}`,
    };
  if (cr.conflict)
    return {
      kind: "conflict",
      key: `conflict:${cr.number}:${cr.headSha}`,
      label: "Conflito",
      message: `O ${pr} tem conflito com ${cr.targetBranch || "a branch de destino"}. Faça git fetch e merge de origin/${cr.targetBranch || "main"} nesta branch, resolva os conflitos com cuidado e me mostre o que decidiu. ${tail}`,
    };
  return null;
}

/**
 * Claude terminou uma rodada e não tem pergunta aberta: dá para mandar sem
 * atropelar nada. "idle" fica de fora: pode ser o Claude ainda abrindo.
 */
export function canSendNow(s: Pick<Session, "status">): boolean {
  return s.status === "finished";
}

/** Manda sozinho? Só no modo automático, com o Claude parado e se este aviso ainda não foi. */
export function shouldAutoSend(s: Pick<Session, "status" | "feedback">, fb: Feedback | null, mode: FeedbackMode): fb is Feedback {
  return mode === "auto" && !!fb && canSendNow(s) && s.feedback?.key !== fb.key;
}
