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

export function lookOf(s: Pick<Session, "status" | "unseen" | "opening">): Look {
  if (s.opening) return s.opening.error ? "error" : "working";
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
  if (s.opening) return s.opening.error ? `Não abriu: ${s.opening.error}` : "Abrindo";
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
    statusAt: p.status !== s.status ? now : (s.statusAt ?? now),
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
export function latestLimits(sessions: Session[]): { fiveHour: Limit | null; sevenDay: Limit | null; receivedAt: number } | null {
  let best: Usage | undefined;
  for (const s of sessions) {
    const u = s.usage;
    if (u && (u.fiveHour || u.sevenDay) && (!best || u.receivedAt > best.receivedAt)) best = u;
  }
  return best ? { fiveHour: best.fiveHour, sevenDay: best.sevenDay, receivedAt: best.receivedAt } : null;
}

/** Uso atual de um limite: se o horário de reinício já passou, o limite zerou
 *  (a statusLine só manda um número novo quando alguma sessão responde). */
export function limitNow(l: Limit, now = Date.now()): { pct: number; reset: boolean } {
  const reset = l.resetsAt != null && l.resetsAt * 1000 <= now;
  return { pct: reset ? 0 : Math.min(100, Math.max(0, l.usedPercentage)), reset };
}

/** Nível de alerta de uma porcentagem de uso: âmbar a partir de 70%, vermelho a partir de 90%. */
export function usageLevel(pct: number): "ok" | "warn" | "high" {
  return pct >= 90 ? "high" : pct >= 70 ? "warn" : "ok";
}

const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const weekday = (d: Date) => d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");

/** "reinicia às 14:30" (hoje), "reinicia amanhã, 09:00" ou "reinicia sex, 09:00". */
export function resetLabel(resetsAt: number | null, now = new Date()): string {
  if (!resetsAt) return "";
  const d = new Date(resetsAt * 1000);
  if (d.getTime() <= now.getTime()) return `reiniciou às ${hhmm(d)}`;
  if (d.toDateString() === now.toDateString()) return `reinicia às ${hhmm(d)}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `reinicia amanhã, ${hhmm(d)}`;
  return `reinicia ${weekday(d)}, ${hhmm(d)}`;
}

/** Quanto falta: "em 45 min", "em 2 h 10 min", "em 3 dias e 4 h". */
export function timeUntil(resetsAt: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((resetsAt * 1000 - now) / 60000));
  if (min < 60) return `em ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `em ${h} h ${min % 60} min` : `em ${h} h`;
  const days = Math.floor(h / 24);
  const rest = h % 24;
  const d = days === 1 ? "1 dia" : `${days} dias`;
  return rest ? `em ${d} e ${rest} h` : `em ${d}`;
}

/** Dica de um limite, em linhas: uso, reinício exato e quando o número foi lido. */
export function limitTip(name: string, l: Limit, receivedAt: number, now = new Date()): string {
  const { pct, reset } = limitNow(l, now.getTime());
  const lines = [`${name}: ${Math.round(pct)}% usado`];
  if (l.resetsAt) {
    const d = new Date(l.resetsAt * 1000);
    const date = `${weekday(d)} ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, ${hhmm(d)}`;
    lines.push(reset ? `Reiniciou ${date}` : `Reinicia ${date} (${timeUntil(l.resetsAt, now.getTime())})`);
  }
  if (receivedAt) lines.push(`Lido às ${hhmm(new Date(receivedAt))}${reset ? ". O novo uso aparece na próxima resposta do Claude" : ""}`);
  return lines.join("\n");
}
