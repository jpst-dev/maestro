/**
 * Retorno do PR para o Claude, no estilo do agent-orchestrator: quando o CI
 * (do PR, do TeamCity ou do Jenkins) falha, pedem mudanças ou aparece conflito, o app avisa a sessão dona da
 * branch com um pedido pronto. Cada aviso tem uma chave (tipo + commit) para
 * não repetir o mesmo pedido; um push novo gera chave nova.
 */
import type { MeproTrack, Session } from "../types";
import { backKey, BACK_LABEL } from "./mepro";
import { BUILD_NAME, ciKey, crKind, crRef, feedbackKey, type Build, type ChangeRequest } from "./board";

export type FeedbackMode = "auto" | "button" | "off";

export const FEEDBACK_MODES: [FeedbackMode, string][] = [
  ["auto", "Avisar o Claude sozinho quando ele estiver parado"],
  ["button", "Só quando eu clicar no cartão do quadro"],
  ["off", "Não avisar"],
];

export type Feedback = { kind: "ci" | "changes" | "conflict" | "mepro"; key: string; label: string; message: string };

const TAIL = "Rode os testes do que mudou e faça push. Não use rebase nem force-push.";

/** "MeWeb Build (TeamCity #5120)" */
export const buildLabel = (b: Build) => `${b.name} (${BUILD_NAME[b.provider]} #${b.number})`;

/**
 * O que o PR (e os builds do TeamCity/Jenkins da branch) pedem do Claude
 * agora, se pedirem algo. Build falhando conta mesmo sem PR aberto.
 */
export function feedbackFor(cr: ChangeRequest | null, builds: Build[] = [], mepro?: MeproTrack | null): Feedback | null {
  // A volta do card vem antes: o MR costuma já estar mergeado quando o QA reprova.
  if (mepro?.back) {
    const why = mepro.back === "qa" ? `voltou do QA (${mepro.status})` : `foi reaberto (agora em ${mepro.status})`;
    return {
      kind: "mepro",
      key: backKey(mepro),
      label: BACK_LABEL[mepro.back],
      message:
        `O card ${mepro.key} ${why}. Leia o retorno (comentários e anexos) e, se precisar de mais, o card pelo MCP do ME.PRO. ` +
        `Me diga o que foi apontado, se você concorda e o plano de correção antes de mexer no código. Não mude o status do card.`,
    };
  }
  const open = cr?.state === "open" ? cr : null;
  const failed = builds.filter((b) => b.ci === "failed");
  const ci = ciKey(open, builds);
  if (ci) {
    const parts: string[] = [];
    if (open?.ci === "failed") {
      const gh = open.provider === "github";
      parts.push(
        `O CI do ${crKind(open.provider)} ${crRef(open)} falhou. Veja quais checks falharam e leia os logs ` +
          `(${gh ? "gh pr checks e gh run view --log-failed" : "glab ci status e glab ci trace"}, ou o MCP, se houver).`,
      );
    }
    if (failed.length)
      parts.push(
        `${failed.length === 1 ? "O build" : "Os builds"} ${failed.map(buildLabel).join(", ")} desta branch ${failed.length === 1 ? "falhou" : "falharam"}` +
          `${failed.some((b) => b.statusText) ? ` (${failed.map((b) => b.statusText).filter(Boolean).join("; ")})` : ""}.`,
      );
    return {
      kind: "ci",
      key: ci,
      label: open?.ci === "failed" ? "CI falhou" : "Build falhou",
      message: `${parts.join(" ")} Encontre a causa e corrija. ${TAIL}`,
    };
  }
  if (!open) return null;
  const pr = `${crKind(open.provider)} ${crRef(open)}`;
  const gh = open.provider === "github";
  if (open.review === "changes")
    return {
      kind: "changes",
      key: feedbackKey("changes", open),
      label: "Mudanças pedidas",
      message:
        `Pediram mudanças no ${pr}. Leia os comentários de review ainda abertos ` +
        `(${gh ? "gh pr view --comments e gh api .../pulls/N/comments" : "glab mr view --comments"}, ou o MCP, se houver), ` +
        `faça os ajustes e me diga o que mudou em cada comentário antes de responder lá. ${TAIL}`,
    };
  if (open.conflict)
    return {
      kind: "conflict",
      key: feedbackKey("conflict", open),
      label: "Conflito",
      message: `O ${pr} tem conflito com ${open.targetBranch || "a branch de destino"}. Faça git fetch e merge de origin/${open.targetBranch || "main"} nesta branch, resolva os conflitos com cuidado e me mostre o que decidiu. ${TAIL}`,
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
