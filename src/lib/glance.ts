/**
 * O que dá para saber de uma sessão sem abrir: há quanto tempo está no estado
 * atual, o que está fazendo, o progresso da lista de tarefas do Claude e se o
 * pedido foi interrompido (o histórico cobre versões sem o hook Interrupt).
 */
import { lookOf } from "./attention";
import { validTodos, type TranscriptEntry } from "./chat";
import type { Session } from "../types";

export type TodoProgress = { done: number; total: number };

const INTERRUPTED = /^\[Request interrupted by user/;

function textOf(e: TranscriptEntry): string | null {
  const c = e.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return null;
  const t = c.find((b) => b.type === "text");
  return t && t.type === "text" ? t.text : null;
}

/** Progresso da última lista de tarefas (TodoWrite) entre as entradas, ou `undefined` se não há nenhuma. */
export function todoProgress(entries: TranscriptEntry[]): TodoProgress | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const c = entries[i].message?.content;
    if (entries[i].type !== "assistant" || !Array.isArray(c)) continue;
    for (let j = c.length - 1; j >= 0; j--) {
      const b = c[j];
      if (b.type === "tool_use" && b.name === "TodoWrite") {
        const todos = b.input.todos;
        if (!validTodos(todos)) return undefined;
        return { done: todos.filter((t) => t.status === "completed").length, total: todos.length };
      }
    }
  }
  return undefined;
}

/**
 * A conversa termina num "[Request interrupted by user…]": nada do Claude
 * depois dele. Entradas de sistema e meta não contam.
 */
export function endsInterrupted(entries: TranscriptEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === "system" || e.isMeta) continue;
    if (e.type === "assistant") return false;
    const text = textOf(e);
    if (text === null) return false; // resultado de ferramenta
    return INTERRUPTED.test(text.trim());
  }
  return false;
}

/** "agora", "4 min", "2 h", "ontem", "3 d". */
export function ago(since: number, now = Date.now()): string {
  const min = Math.floor(Math.max(0, now - since) / 60_000);
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "ontem" : `${d} d`;
}

export type Glance = {
  /** Segunda linha da sessão na barra lateral; `null` quando não há nada a dizer. */
  detail: string | null;
  /** Tempo no estado atual (há quanto tempo espera, quando precisa de você). */
  age: string | null;
  tone: "attention" | "danger" | "neutral";
};

const progress = (s: Pick<Session, "todos">) => (s.todos && s.todos.total > 0 ? `${s.todos.done}/${s.todos.total}` : null);

function stateSince(s: Session, look = lookOf(s)): number | undefined {
  if (look === "working") return s.workingSince ?? s.statusAt;
  if (look === "input" || look === "finished" || look === "error") return s.attentionAt ?? s.statusAt;
  return s.statusAt;
}

/** Quando o tempo distingue as sessões, a lateral mostra todos os horários. */
export function hideRepeatedNow(sessions: Session[], now: number): boolean {
  return sessions.length > 1 && sessions.every((s) => {
    const since = stateSince(s);
    return since != null && ago(since, now) === "agora";
  });
}

/** Resumo de uma sessão para a linha da barra lateral e o cartão do quadro. */
export function glanceOf(s: Session, now = Date.now()): Glance {
  const look = lookOf(s);
  const since = stateSince(s, look);
  const age = since != null ? ago(since, now) : null;
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ") || null;
  switch (look) {
    case "input":
      return { detail: s.tool ? `Quer usar ${s.tool}` : "Esperando sua resposta", age, tone: "attention" };
    case "error":
      return { detail: s.error ?? "Erro na API", age, tone: "danger" };
    case "working":
      return { detail: join(progress(s), s.tool ? `Usando ${s.tool}` : s.summary), age, tone: "neutral" };
    case "finished":
      return { detail: join(progress(s), s.summary ? `Terminou: ${s.summary}` : "Terminou"), age, tone: "neutral" };
    default:
      return { detail: null, age, tone: "neutral" };
  }
}

/**
 * Marca curta da sessão no trilho, para diferenciar abas do mesmo projeto:
 * o número do card (PF-1234 → 1234) ou as iniciais do título.
 */
export function railLabel(s: Pick<Session, "title" | "card" | "kind">): string {
  if (s.kind === "maestro") return "PDD";
  const num = (s.card?.key ?? s.title).match(/\b[A-Z][A-Z0-9]*-(\d+)\b/)?.[1];
  if (num) return num.slice(-4);
  const words = s.title.replace(/^[A-Z]+-\d+\s*[·:-]?\s*/, "").split(/[\s/_-]+/).filter((w) => /[\p{L}\d]/u.test(w));
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "·";
}
