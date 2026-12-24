/**
 * Nova tarefa em um campo só: o que a pessoa colou ou escreveu vira a origem
 * (card, issue, branch ou link) e o pedido dela.
 */
import { fold } from "./search";
import { parseSource, type Source, type SourceOptions } from "./source";

export type Entry = { source: Source | null; request: string };

/** `asText`: a pessoa disse que o começo não é um card nem um link. */
export function readEntry(text: string, branches: string[], opts: SourceOptions, asText = false): Entry {
  const t = text.trim();
  if (!t || asText) return { source: null, request: t };
  const whole = parseSource(t, branches, opts);
  if (whole && whole.kind !== "name" && !(whole.kind === "link" && /\s/.test(t))) return { source: whole, request: "" };
  // Origem no começo e o pedido depois. Branch só vale sozinha: "develop não compila" é uma frase.
  const [first] = t.split(/\s/, 1);
  const source = first === t ? null : parseSource(first.replace(/[:,;]$/, ""), [], opts);
  if (!source || source.kind === "name") return { source: null, request: t };
  return { source, request: t.slice(first.length).replace(/^[\s:·-]+/, "").trim() };
}

const TITLE_MAX = 60;

/** Nome curto da tarefa: a primeira linha do pedido, cortada entre palavras. */
export function entryTitle(request: string): string {
  const line = request.trim().split("\n", 1)[0].trim();
  if (line.length <= TITLE_MAX) return line.replace(/[.:;,]+$/, "");
  const cut = line.slice(0, TITLE_MAX + 1);
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : line.slice(0, TITLE_MAX)).replace(/[.:;,]+$/, "");
}

const list = (keys: string[]) => (keys.length < 2 ? keys.join("") : `${keys.slice(0, -1).join(", ")} e ${keys[keys.length - 1]}`);

/** Frase para o maestro quando a pessoa desmarca histórias do PDD. */
export function storyNote(stories: string[], off: ReadonlySet<string>): string {
  const now = stories.filter((k) => !off.has(k));
  const later = stories.filter((k) => off.has(k));
  if (!now.length || !later.length) return "";
  return `Comece ${now.length === 1 ? "pela história" : "pelas histórias"} ${list(now)}. Deixe para depois: ${list(later)}.`;
}

/** O time escreve o repositório no começo do título do card: "[loja-web] Exportar faturas". */
export function cardProject(title: string | null, projects: { id: string; name: string }[]): string | null {
  const name = /^\s*\[([^\]]+)\]/.exec(title ?? "")?.[1];
  return (name && projects.find((p) => fold(p.name) === fold(name.trim()))?.id) || null;
}

export type EntryCard = { key: string; title: string; type: string | null; status: string | null; /** Na etapa de começar. */ ready: boolean };
export type Suggestion = { kind: "card" | "pdd" | "bug" | "branch"; value: string; title: string; note: string };

const LIMIT = 6;

/** Vazio: os meus cards prontos para começar. Digitando: cards e branches que casam. */
export function suggestions(text: string, cards: EntryCard[], branches: string[]): Suggestion[] {
  const card = ({ key, title, type, status }: EntryCard): Suggestion => {
    const kind = type === "Iniciativa" ? "pdd" : type === "Bug" || type === "Incidente" ? "bug" : "card";
    return { kind, value: key, title, note: [kind === "pdd" ? "PDD" : type, status].filter(Boolean).join(" · ") };
  };
  const q = fold(text.trim());
  if (!q) return cards.filter((c) => c.ready).slice(0, LIMIT).map(card);
  if (q.length < 2 || text.trim().includes("\n") || cards.some((c) => fold(c.key) === q)) return [];
  const words = q.split(/\s+/);
  const has = (s: string) => words.every((w) => fold(s).includes(w));
  return [
    ...cards.filter((c) => has(`${c.key} ${c.title}`)).map(card),
    ...branches.filter((b) => fold(b) !== q && has(b)).map((b): Suggestion => ({ kind: "branch", value: b, title: b, note: "" })),
  ].slice(0, LIMIT);
}
