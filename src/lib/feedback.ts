/**
 * Retorno do PR para o Claude: quando o CI
 * (do PR, do TeamCity ou do Jenkins) falha, pedem mudanças ou aparece conflito, o app avisa a sessão dona da
 * branch com um pedido pronto. Cada aviso tem uma chave (tipo + commit) para
 * não repetir o mesmo pedido; um push novo gera chave nova.
 */
import type { MeproTrack, Session } from "../types";
import { EDITION } from "./edition";
import { backKey, BACK_LABEL } from "./mepro";
import { BUILD_NAME, ciKey, crKind, crRef, currentBuilds, feedbackKey, threadsKey, threadsLabel, threadWhere, type Build, type ChangeRequest } from "./board";

export type FeedbackMode = "auto" | "button" | "off";
/** Cada assunto tem o próprio modo, em Automações. */
export type FeedbackSubject = "comments" | "ci" | "conflict" | "qa";
export type FeedbackModes = Record<FeedbackSubject, FeedbackMode>;

export const AUTO_LIMIT = 2;
export const COOLDOWN_MS = 60_000;

export function feedbackLimits(me: boolean) {
  const limits = `Até ${AUTO_LIMIT} correções por sessão, somando comentários, CI e conflitos, com intervalo mínimo de ${COOLDOWN_MS / 1000} segundos.`;
  return me ? limits + " Avisos de QA e do coordenador do PDD não entram nesse limite nem exigem esse intervalo." : limits;
}

export const FEEDBACK_HINT = "No automático, o Claude pode corrigir e fazer push. " + feedbackLimits(EDITION.mepro);

export const FEEDBACK_MODES: [FeedbackMode, string][] = [
  ["auto", "Avisar o Claude sozinho"],
  ["button", "Só quando eu clicar"],
  ["off", "Não avisar"],
];

/**
 * `label` descreve o fato (vai nas notas e no quadro); `action` diz o que o
 * botão pede ao Claude, com push quando o pedido inclui push.
 */
export type Feedback = { kind: "ci" | "changes" | "conflict" | "comments" | "mepro"; key: string; label: string; action: string; message: string };

/** O assunto de cada pedido: o modo dele e a linha dele em Automações. */
export const SUBJECT: Record<Feedback["kind"], FeedbackSubject> = { comments: "comments", changes: "comments", ci: "ci", conflict: "conflict", mepro: "qa" };

export const sameModes = (mode: FeedbackMode): FeedbackModes => ({ comments: mode, ci: mode, conflict: mode, qa: mode });

/** Até a 0.5.0-beta.2 havia um modo só (`old`): cada assunto sem escolha própria começa com ele. */
export function readModes(saved: unknown, old: unknown): FeedbackModes {
  const valid = (mode: unknown): FeedbackMode => (mode === "auto" || mode === "off" ? mode : "button");
  const own = (saved ?? {}) as Partial<Record<FeedbackSubject, unknown>>;
  const read = (subject: FeedbackSubject) => valid(own[subject] ?? old);
  return { comments: read("comments"), ci: read("ci"), conflict: read("conflict"), qa: read("qa") };
}

/** O modo do assunto do pedido. Sem pedido, o mais ativo entre todos. */
export function modeOf(modes: FeedbackModes, fb: Pick<Feedback, "kind"> | null | undefined): FeedbackMode {
  if (fb) return modes[SUBJECT[fb.kind]];
  const all = Object.values(modes);
  return all.includes("auto") ? "auto" : all.includes("button") ? "button" : "off";
}

/** O que o app avisa sozinho: um pedido por vez, o primeiro entre os assuntos no automático. */
export const nextAuto = (list: Feedback[], modes: FeedbackModes): Feedback | null => list.find((fb) => modeOf(modes, fb) === "auto") ?? null;

const TAIL = "Rode os testes do que mudou e faça push. Não use rebase nem force-push.";

/** "MeWeb Build (TeamCity #5120)" */
export const buildLabel = (b: Build) => `${b.name} (${BUILD_NAME[b.provider]} #${b.number})`;

/** O primeiro pedido, na ordem em que o app avisa o Claude. */
export function feedbackFor(cr: ChangeRequest | null, builds: Build[] = [], mepro?: MeproTrack | null): Feedback | null {
  return feedbacksFor(cr, builds, mepro)[0] ?? null;
}

/**
 * Tudo o que o PR (e os builds do TeamCity/Jenkins da branch) pedem do Claude
 * agora. Só entram os builds da revisão atual do PR aberto. A chave é a mesma do
 * motivo na fila (`decisionQueue`): quem mostra um motivo oferece o pedido dele.
 */
export function feedbacksFor(cr: ChangeRequest | null, builds: Build[] = [], mepro?: MeproTrack | null): Feedback[] {
  const list: Feedback[] = [];
  // A volta do card vem antes: o MR costuma já estar mergeado quando o QA reprova.
  if (mepro?.back) {
    const why = mepro.back === "qa" ? `voltou do QA (${mepro.status})` : `foi reaberto (agora em ${mepro.status})`;
    list.push({
      kind: "mepro",
      key: backKey(mepro),
      label: BACK_LABEL[mepro.back],
      action: mepro.back === "qa" ? "Analisar retorno do QA" : "Analisar card reaberto",
      message:
        `O card ${mepro.key} ${why}. Leia o retorno (comentários e anexos) e, se precisar de mais, o card pelo MCP do ME.PRO. ` +
        `Me diga o que foi apontado, se você concorda e o plano de correção antes de mexer no código. Não mude o status do card.`,
    });
  }
  if (cr?.state !== "open") return list;
  const open = cr;
  const ci = ciKey(open, builds);
  if (ci) {
    const failed = currentBuilds(open, builds).filter((b) => b.ci === "failed");
    const parts: string[] = [];
    if (open.ci === "failed") {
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
    list.push({
      kind: "ci",
      key: ci,
      label: open.ci === "failed" ? "CI falhou" : "Build falhou",
      action: open.ci === "failed" ? "Pedir correção do CI e push" : "Pedir correção do build e push",
      message: `${parts.join(" ")} Encontre a causa e corrija. ${TAIL}`,
    });
  }
  const pr = `${crKind(open.provider)} ${crRef(open)}`;
  const gh = open.provider === "github";
  const threads = open.threads ?? [];
  const tk = threadsKey(open);
  if (tk) {
    const shown = threads.slice(0, 3).map(threadWhere).join("; ");
    const more = threads.length > 3 ? ` e mais ${threads.length - 3}` : "";
    list.push({
      kind: "comments",
      key: tk,
      label: threadsLabel(threads.length),
      action: "Pedir ajustes e push",
      // Uma linha só: o terminal recebe o texto e o Enter. Os fios inteiros vão na nota.
      message:
        `O ${pr} tem ${threads.length === 1 ? "1 comentário de revisão aberto" : `${threads.length} comentários de revisão abertos`} esperando você (${shown}${more}). ` +
        `Leia cada fio, faça os ajustes que concordar e, se discordar de algum, me explique antes de mudar. ` +
        `No fim, me dê para cada fio uma resposta curta (quem comentou, onde e o que mudou). ${TAIL}`,
    });
  } else if (open.review === "changes")
    list.push({
      kind: "changes",
      key: feedbackKey("changes", open),
      label: "Mudanças pedidas",
      action: "Pedir ajustes da revisão e push",
      message:
        `Pediram mudanças no ${pr}. Leia os comentários de review ainda abertos ` +
        `(${gh ? "gh pr view --comments e gh api .../pulls/N/comments" : "glab mr view --comments"}, ou o MCP, se houver), ` +
        `faça os ajustes e me diga o que mudou em cada comentário antes de responder lá. ${TAIL}`,
    });
  if (open.conflict)
    list.push({
      kind: "conflict",
      key: feedbackKey("conflict", open),
      label: "Conflito",
      action: "Pedir resolução do conflito e push",
      message: `O ${pr} tem conflito com ${open.targetBranch || "a branch de destino"}. Faça git fetch e merge de origin/${open.targetBranch || "main"} nesta branch, resolva os conflitos com cuidado e me mostre o que decidiu. ${TAIL}`,
    });
  return list;
}

/**
 * Fecho do pedido de comentários: com token que escreve (escopo `api`), o
 * Claude manda as respostas pela ferramenta do app, que mostra tudo antes de
 * enviar; sem ele, não mexe nos fios.
 */
export function commentsTail(canReply: boolean): string {
  return canReply
    ? "Depois do push, mande as respostas pela ferramenta mr_reply do claude-workspace, com o id de cada fio (está na nota). Resolva só os fios que você ajustou; quando discordar, responda sem resolver. O app me mostra tudo antes de enviar."
    : "Não responda nem resolva os fios no GitLab.";
}

/**
 * Claude terminou uma rodada e não tem pergunta aberta: dá para mandar sem
 * atropelar nada. "idle" fica de fora: pode ser o Claude ainda abrindo.
 */
export function canSendNow(s: Pick<Session, "status">): boolean {
  return s.status === "finished";
}

/**
 * Aba pausada (o app reabriu e a conversa ainda não voltou) com conversa para
 * retomar: o pedido sai junto com o `--resume`, sem digitar no terminal.
 */
export function canResumeWith(s: Pick<Session, "status" | "claudeSession" | "followup" | "pendingFeedback" | "opening">): boolean {
  return s.status === "paused" && !!s.claudeSession && !s.followup && !s.pendingFeedback && !s.opening;
}

export type FeedbackDecision =
  | { action: "auto"; reason: "ready" }
  | { action: "manual"; reason: "failed" | "button" | "paused" | "duplicate" | "limit" | "cooldown" }
  | { action: "blocked"; reason: "off" | "missing" | "busy" | "pending" | "uncertain" };

/** O registro antigo só guardava o último aviso, sem distinguir envio automático de clique. */
export function automationFor(s: Pick<Session, "automation" | "feedback">): NonNullable<Session["automation"]> {
  const state = s.automation ?? { count: 0, keys: [] };
  if (!s.feedback || state.keys.includes(s.feedback.key)) return state;
  return { ...state, keys: [...state.keys, s.feedback.key] };
}

const isCorrection = (key: string) => !key.startsWith("mepro:");

export function decideFeedback(s: Session, fb: Pick<Feedback, "key"> | null, mode: FeedbackMode, now: number): FeedbackDecision {
  if (mode === "off") return { action: "blocked", reason: "off" };
  if (s.pendingFeedback) return { action: "blocked", reason: "pending" };
  if (s.deliveryIssue === "uncertain") return { action: "blocked", reason: "uncertain" };
  if (!fb) return { action: "blocked", reason: "missing" };
  if (!canSendNow(s)) return { action: "blocked", reason: "busy" };
  if (s.deliveryIssue === "failed") return { action: "manual", reason: "failed" };
  const state = automationFor(s);
  if (state.paused) return { action: "manual", reason: "paused" };
  if (state.keys.includes(fb.key)) return { action: "manual", reason: "duplicate" };
  if (mode !== "auto") return { action: "manual", reason: "button" };
  if (isCorrection(fb.key)) {
    if (state.count >= AUTO_LIMIT) return { action: "manual", reason: "limit" };
    if (state.lastAt != null && now - state.lastAt < COOLDOWN_MS) return { action: "manual", reason: "cooldown" };
  }
  return { action: "auto", reason: "ready" };
}

/** Só depois de o terminal aceitar o texto e o Enter. */
export function recordFeedback(s: Session, key: string, automatic: boolean, at: number): Session {
  const state = automationFor(s);
  const keys = state.keys.includes(key) ? state.keys : [...state.keys, key];
  const automation = automatic && isCorrection(key)
    ? { ...state, keys, count: state.count + 1, lastAt: at }
    : { ...state, keys };
  return { ...s, automation, feedback: { key, at }, pendingFeedback: undefined, deliveryIssue: undefined };
}

export type FeedbackAction = "pause" | "resume" | "reset" | "reviewed";

export function applyFeedbackAction(s: Session, action: FeedbackAction): Session {
  const state = automationFor(s);
  if (action === "reset") return { ...s, automation: { ...state, count: 0 } };
  if (action === "reviewed") return { ...s, deliveryIssue: undefined, automation: { ...state, paused: true } };
  return { ...s, automation: { ...state, paused: action === "pause" } };
}
