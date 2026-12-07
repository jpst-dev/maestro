import { pausedLabel } from "./restore";
import type { ActivityPayload, Limit, Session, Usage } from "../types";

/**
 * Como a sessão aparece na tela. "finished" só enquanto você não abriu a
 * sessão; depois vira "ready" (pronta para o próximo pedido).
 */
export type Look = "input" | "error" | "finished" | "working" | "ready" | "paused" | "exited";

export const LOOK_LABEL: Record<Look, string> = {
  input: "Precisa de você",
  error: "Erro",
  finished: "Terminou",
  working: "Trabalhando",
  ready: "Pronta",
  paused: "Pausada",
  exited: "Claude encerrado",
};

/** Do mais urgente para o menos: o projeto herda o primeiro que tiver. */
const PRIORITY: Look[] = ["input", "error", "finished", "working", "ready", "paused", "exited"];

export function lookOf(s: Pick<Session, "status" | "unseen">): Look {
  switch (s.status) {
    case "input":
    case "error":
    case "working":
    case "exited":
    case "paused":
      return s.status;
    case "finished":
      return s.unseen ? "finished" : "ready";
    default:
      return "ready";
  }
}

/** Dica do ícone de estado: o erro, a explicação da pausa ou o nome do estado. */
export function statusLabel(s: Session): string {
  if (s.status === "error" && s.error) return s.error;
  if (s.status === "paused") return pausedLabel(s);
  return LOOK_LABEL[lookOf(s)];
}

/** Estado mais urgente entre as sessões (o do grupo na barra lateral). */
export function aggregateLook(sessions: Pick<Session, "status" | "unseen">[]): Look | null {
  const looks = new Set(sessions.map(lookOf));
  return PRIORITY.find((l) => looks.has(l)) ?? null;
}

/** Pediu algo, ou terminou/errou e você ainda não viu. */
export function needsYou(s: Pick<Session, "status" | "unseen">): boolean {
  return s.status === "input" || (!!s.unseen && (s.status === "finished" || s.status === "error"));
}

/** Fila "precisa de você", da mais antiga para a mais nova. */
export function attentionQueue<T extends Session>(sessions: T[]): T[] {
  return sessions.filter(needsYou).sort((a, b) => (a.attentionAt ?? 0) - (b.attentionAt ?? 0));
}

/** Próxima sessão da fila que não é a atual. */
export function nextInQueue(sessions: Session[], currentId: string | null): Session | null {
  return attentionQueue(sessions).find((s) => s.id !== currentId) ?? null;
}

/**
 * Aplica um evento dos hooks. `watching` = a sessão está na tela e a janela
 * em foco; nesse caso "terminou" já conta como visto.
 */
export function applyActivity(s: Session, p: ActivityPayload, watching: boolean, now = Date.now()): Session {
  const asks = p.status === "input" || p.status === "finished" || p.status === "error";
  const entered = asks && p.status !== s.status;
  return {
    ...s,
    status: p.status,
    // Conversa retomada começa sem resumo no backend: fica o da última vez.
    // Conversa nova (/clear) traz outro id e limpa.
    summary: p.summary ?? (p.claudeSession && p.claudeSession === s.claudeSession ? s.summary : null),
    tool: p.tool,
    subagents: p.subagents,
    error: p.error,
    claudeSession: p.claudeSession ?? s.claudeSession,
    transcript: p.claudeSession && p.claudeSession !== s.claudeSession ? p.transcript : (p.transcript ?? s.transcript),
    permissionMode: p.permissionMode ?? s.permissionMode,
    interrupted: false,
    unseen: asks ? (entered ? !watching : s.unseen) : false,
    attentionAt: entered ? now : asks ? s.attentionAt : undefined,
  };
}

/**
 * Aviso do sistema para um evento dos hooks, ou `null` se não precisa: só
 * quando a sessão passa a terminar, errar ou pedir algo, e não está na tela
 * com a janela em foco (`watching`).
 */
export function notificationFor(
  s: Session,
  p: ActivityPayload,
  watching: boolean,
  projectName?: string,
): { title: string; body: string } | null {
  if (watching || p.status === s.status) return null;
  const what = p.summary ?? s.summary ?? "";
  let body: string;
  switch (p.status) {
    case "input":
      body = p.tool ? `Precisa de você: aprovar ${p.tool}` : "Precisa de você";
      break;
    case "finished":
      body = what ? `Terminou: ${what}` : "Terminou";
      break;
    case "error":
      body = `Erro: ${p.error ?? "erro na API"}`;
      break;
    default:
      return null;
  }
  return { title: projectName ? `${projectName} · ${s.title}` : s.title, body };
}

/** Limites do plano mais recentes entre as sessões (são da conta, não da sessão). */
export function latestLimits(sessions: Session[]): { fiveHour: Limit | null; sevenDay: Limit | null } | null {
  let best: Usage | undefined;
  for (const s of sessions) {
    const u = s.usage;
    if (u && (u.fiveHour || u.sevenDay) && (!best || u.receivedAt > best.receivedAt)) best = u;
  }
  return best ? { fiveHour: best.fiveHour, sevenDay: best.sevenDay } : null;
}

/** Nível de alerta de uma porcentagem de uso. */
export function usageLevel(pct: number): "ok" | "warn" | "high" {
  return pct >= 90 ? "high" : pct >= 75 ? "warn" : "ok";
}

/** "renova às 14:30" (hoje) ou "renova sex 09:00". */
export function resetLabel(resetsAt: number | null, now = new Date()): string {
  if (!resetsAt) return "";
  const d = new Date(resetsAt * 1000);
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `renova às ${time}`;
  const day = d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
  return `renova ${day} ${time}`;
}
