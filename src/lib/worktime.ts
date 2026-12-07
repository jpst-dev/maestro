import type { Session } from "../types";

/**
 * Tempo em que o Claude da aba trabalhou (estado "Trabalhando"), para o
 * "Tempo HHhMM" do commit no padrão do time. Conta desde o último commit
 * marcado com commit_info.
 */
export function trackWork(prev: Session, next: Session, now: number): Session {
  const was = prev.status === "working";
  const is = next.status === "working";
  if (!was && is) return { ...next, workingSince: now };
  if (was && !is) {
    const since = prev.workingSince ?? now;
    return { ...next, workedMs: (prev.workedMs ?? 0) + Math.max(0, now - since), workingSince: undefined };
  }
  return next;
}

/** Tempo trabalhado até agora, contando o trecho em andamento. */
export function workedMs(s: Pick<Session, "workedMs" | "workingSince">, now: number): number {
  return (s.workedMs ?? 0) + (s.workingSince ? Math.max(0, now - s.workingSince) : 0);
}

/** Arredonda para cima em blocos de 15 minutos, no mínimo 15. */
export function roundedMinutes(ms: number): number {
  return Math.max(15, Math.ceil(ms / 60_000 / 15) * 15);
}

/** "02h00", "00h45" */
export function formatTempo(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}h${String(m).padStart(2, "0")}`;
}

/** "[APIA] ME.PRO PI-6034 - Tempo 02h00 - " (sem sigla, sem os colchetes). */
export function commitPrefix(tag: string, key: string, minutes: number): string {
  const t = tag.trim().replace(/^\[|\]$/g, "");
  return `${t ? `[${t}] ` : ""}ME.PRO ${key} - Tempo ${formatTempo(minutes)} - `;
}

/** Depois do commit: zera a contagem, sem perder um trecho em andamento. */
export function markCommitted(s: Session, now: number): Session {
  return { ...s, workedMs: 0, workingSince: s.workingSince ? now : undefined };
}
