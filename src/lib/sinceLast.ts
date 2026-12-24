/**
 * "Desde ontem" na página Tarefas: o que andou desde o último dia em que a
 * página esteve aberta. Guarda uma foto pequena por dia (o MR entrou, o QA
 * devolveu, quais conversas esperam) e compara; não lê nada a mais.
 */
import type { Session } from "../types";
import { observedCr, type ChangeState } from "./board";

/** O que se sabia de uma tarefa. Campo ausente: ainda não foi lido. */
type Seen = { merged?: boolean; into?: string; back: boolean; /** Última fala de cada conversa que espera a pessoa. */ threads?: number[] };
type Seens = Record<string, Seen>;
export type Snapshot = {
  /** Dia da última foto, "2026-12-24". */
  day: string; last: Seens;
  /** O fim da visita anterior, com que se compara. Sem ela, não há novidade a dizer. */
  from?: string; base?: Seens;
};
export type News = { from: string; merged: number; /** A branch, quando foi a mesma para todos. */ into: string | null; back: number; comments: number };

export const dayOf = (ts: number) => {
  const d = new Date(ts);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

export function observe(sessions: Session[], states: Record<string, ChangeState>): Seens {
  return Object.fromEntries(sessions.filter((s) => s.kind !== "maestro").map((s): [string, Seen] => {
    const back = !!s.mepro?.back;
    const state = states[s.id];
    if (!state || !("cr" in state)) return [s.id, { back }];
    const cr = observedCr(state);
    return [s.id, { back, merged: cr?.state === "merged", into: cr?.targetBranch, threads: cr?.state === "open" ? (cr.threads ?? []).map((t) => t.lastNote) : [] }];
  }));
}

/** Junta a leitura de agora à foto. Na primeira de um dia novo, a de antes vira a base da comparação. */
export function roll(prev: Snapshot | null, now: Seens, day: string): Snapshot {
  const last = Object.fromEntries(Object.entries(now).map(([id, seen]) => [id, { ...prev?.last[id], ...seen }]));
  if (!prev) return { day, last };
  return prev.day === day ? { ...prev, last } : { day, last, from: prev.day, base: prev.last };
}

export function newsOf({ from, base, last }: Snapshot): News | null {
  if (!base || !from) return null;
  const into = new Set<string>();
  let merged = 0, back = 0, comments = 0;
  for (const [id, now] of Object.entries(last)) {
    // Tarefa que não existia na base começou depois dela: tudo nela é novo.
    const was: Seen = base[id] ?? { back: false, merged: false, threads: [] };
    if (now.merged && was.merged === false) { merged++; into.add(now.into ?? ""); }
    if (now.back && !was.back) back++;
    if (was.threads) comments += (now.threads ?? []).filter((n) => !was.threads!.includes(n)).length;
  }
  return merged + back + comments ? { from, merged, into: into.size === 1 ? [...into][0] || null : null, back, comments } : null;
}

/** Some até outro dia trazer o que contar. */
export const dismiss = ({ day, last }: Snapshot): Snapshot => ({ day, last });

export function sinceLabel(from: string, today: string): string {
  const [a, b] = [from, today].map((d) => new Date(d + "T12:00:00"));
  const days = Math.round((b.getTime() - a.getTime()) / 86_400_000);
  if (days === 1) return "Desde ontem";
  if (days > 1 && days < 7) return `Desde ${a.toLocaleDateString("pt-BR", { weekday: "long" })}`;
  return `Desde ${a.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`;
}

export function readSnapshot(raw: string | null): Snapshot | null {
  try {
    const x = JSON.parse(raw ?? "null") as Snapshot | null;
    return x && typeof x.day === "string" && !!x.last && typeof x.last === "object" ? x : null;
  } catch {
    return null;
  }
}
