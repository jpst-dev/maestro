import type { Session } from "../types";
import { automationFor, recordFeedback } from "./feedback";

/** O que fazer com as abas ao reabrir o app. */
export type ResumeMode = "lazy" | "all" | "off";

export const RESUME_MODES: [ResumeMode, string][] = [
  ["lazy", "Retomar ao abrir cada aba"],
  ["all", "Retomar todas na hora"],
  ["off", "Começar sem abas"],
];

/** Aba como fica guardada no disco: sem o que só vale com o app aberto. */
export type SavedSession = Omit<Session, "status" | "unseen" | "attentionAt" | "tool" | "subagents" | "error" | "prep" | "prompt" | "context" | "workingSince" | "restarts" | "turnId" | "grantApplied" | "grantOpening" | "grantRetry" | "followup">;

/** Aba que estava trabalhando ou esperando você quando o app fechou. */
const busy = (s: Session) => s.status === "working" || s.status === "input" || (s.status === "paused" && !!s.interrupted);

export function toSaved(sessions: Session[]): SavedSession[] {
  // Aba ainda abrindo não tem Claude nem pasta certa: some ao fechar o app.
  return sessions.filter((s) => !s.opening).map((s) => {
    // O primeiro pedido e o texto da issue nunca são repetidos: a conversa já os tem.
    const { status: _st, unseen: _u, attentionAt: _a, tool: _t, subagents: _sa, error: _e, prep: _p, prompt: _pr, context: _c, restarts: _r, turnId: _turn, grantApplied: _g, grantOpening: _go, grantRetry: _gr, followup: _f, workingSince, usage, ...rest } = s;
    return {
      ...rest,
      // O trecho em andamento entra no total; o relógio não segue com o app fechado.
      workedMs: workingSince ? (s.workedMs ?? 0) + Math.max(0, Date.now() - workingSince) : s.workedMs,
      // Limites do plano e contexto envelhecem; modelo e esforço servem para retomar.
      usage: usage ? { model: usage.model, modelId: usage.modelId ?? null, effort: usage.effort, contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 } : undefined,
      interrupted: busy(s) || undefined,
    };
  });
}

export async function sessionsOnOpen(mode: ResumeMode, read: () => Promise<Session[]>, retained: () => Promise<string[] | null>) {
  if (mode !== "off") return read();
  // Only a reload of this same window can have an in-memory consultation.
  const ids = await retained();
  if (ids === null) return read();
  const tabs = new Set(ids);
  return tabs.size ? (await read()).filter(s => tabs.has(s.id)) : [];
}

/** Abas guardadas voltam pausadas; as de projetos removidos ficam de fora. */
export function restoreSessions(saved: unknown, projectIds: string[]): Session[] {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((s): s is SavedSession => !!s && typeof s === "object" && typeof s.id === "string" && typeof s.cwd === "string" && projectIds.includes(s.projectId))
    .map((s): Session => ({
      ...s,
      status: "paused",
      unseen: false,
      automation: automationFor(s),
      // O terminal pode ter aceitado o texto antes de o app fechar.
      deliveryIssue: s.pendingFeedback ? "uncertain" : s.deliveryIssue,
      pendingFeedback: undefined,
    }));
}

/** Escolhas da tarefa para o terminal do Claude. Na retomada, vale o modo da conversa. */
export function claudeLaunch(s: Session) {
  if (s.status !== "paused") return s.launch;
  // O Rust repõe plano, edições e auto com o histórico. Acesso total só
  // volta pelos argumentos extras, mesmo se o Claude tiver um padrão permissivo.
  const manual = s.permissionMode === "default" || s.permissionMode === "bypassPermissions";
  return { ...s.launch, mode: manual ? "default" : null };
}

/** Pedido de retomada para o backend (`claude --resume`), ou null para abrir uma conversa nova. */
export function resumeRequest(s: Session) {
  if (!s.claudeSession) return null;
  return {
    sessionId: s.claudeSession,
    transcript: s.transcript ?? null,
    model: s.usage?.modelId ?? null,
    effort: s.usage?.effort ?? null,
    permissionMode: s.permissionMode ?? null,
    followup: s.followup?.text ?? null,
  };
}

/** O terminal abriu com o pedido: conta como enviado (pelo botão, não automático). */
export function followupStarted(s: Session, generation: number, at: number): Session {
  if (!s.followup || (s.restarts ?? 0) !== generation) return s;
  const { followup, ...rest } = s;
  return recordFeedback(rest, followup.key, false, at);
}

/** Retomar uma aba pausada já com o pedido do MR: o terminal abre de novo, sem esperar a aba aparecer. */
export function resumeWithFollowup(s: Session, key: string, text: string): Session {
  return { ...s, followup: { key, text }, restarts: (s.restarts ?? 0) + 1, deliveryIssue: undefined };
}

/** Texto da dica de uma aba pausada. */
export function pausedLabel(s: Pick<Session, "interrupted" | "claudeSession">): string {
  if (!s.claudeSession) return "Pausada: abre o Claude quando você abrir a aba";
  return s.interrupted
    ? "Pausada: o app fechou com o Claude trabalhando. A conversa volta quando você abrir a aba; peça para ele continuar."
    : "Pausada: a conversa volta quando você abrir a aba";
}
