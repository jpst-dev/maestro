/**
 * Ctrl+K: uma lista só para achar tarefa, PDD, revisão, MR e card, ou executar
 * uma ação. Quem abre cada coisa é o App; aqui só se decide o que aparece.
 */
import type { ReviewItem } from "./reviewInbox";
import { fold } from "./search";
import type { Source } from "./source";
import type { TaskItem } from "./taskList";

export type PaletteAction = { id: string; label: string; /** Só aparece quando a pessoa digita. */ quiet?: boolean };
/** Endereço lá fora de uma tarefa: o MR ou o card. */
export type PaletteLink = { id: string; kind: "mr" | "card"; task: string; label: string; /** Número do MR, para achar a tarefa por ele. */ words: string };
export type PaletteInput = {
  query: string;
  tasks: TaskItem[];
  pdds: { id: string; key: string; title: string }[];
  reviews: Pick<ReviewItem, "id" | "iid" | "title" | "author" | "projectName">[];
  links: PaletteLink[];
  /** Meus cards que ainda não têm tarefa. */
  cards: { key: string; title: string; note: string }[];
  /** O que foi colado no campo, quando é um card, uma issue ou um link. */
  source: Source | null;
  actions: PaletteAction[];
};
/** `id`: a sessão, a revisão, o link, a ação ou, em "new", a origem da tarefa nova. */
export type PaletteItem = { kind: "task" | "pdd" | "review" | "mr" | "card" | "new" | "action"; id: string; label: string; note: string };

const LIMIT = 12;
/** Cada grupo tem um teto, para a ação procurada não sumir atrás das tarefas. */
const PER_GROUP = 7;

const finder = (query: string) => {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return (...text: (string | number | null | undefined)[]) => {
    const all = fold(text.filter(Boolean).join(" "));
    return words.every((w) => all.includes(w));
  };
};

function pasted(source: Source | null): { id: string; label: string } | null {
  switch (source?.kind) {
    case "card": case "jira": return { id: source.key, label: `Abrir tarefa de ${source.key}` };
    case "issue": return { id: `#${source.number}`, label: `Abrir tarefa da issue #${source.number}` };
    case "link": return { id: source.url, label: "Abrir tarefa deste link" };
    default: return null;
  }
}

export function paletteItems({ query, tasks, pdds, reviews, links, cards, source, actions }: PaletteInput): PaletteItem[] {
  const action = ({ id, label }: PaletteAction): PaletteItem => ({ kind: "action", id, label, note: "" });
  if (!query.trim())
    return [
      ...tasks.filter((t) => t.state.situation === "you").slice(0, 4).map((t): PaletteItem => ({ kind: "task", id: t.id, label: t.title, note: [t.state.brief, t.key, t.project?.name].filter(Boolean).join(" · ") })),
      ...actions.filter((a) => !a.quiet).map(action),
    ];

  const has = finder(query);
  const key = source?.kind === "card" || source?.kind === "jira" ? source.key : null;
  const linksOf = (id: string) => links.filter((l) => l.task === id);
  const foundTasks = tasks
    .filter((t) => (key && t.key === key) || has(t.title, t.key, t.session.branch, t.session.work?.key, t.session.parent, t.project?.name, t.project?.mono, ...linksOf(t.id).map((l) => l.words)))
    // O card inteiro digitado vem antes dos que só começam igual.
    .sort((a, b) => Number(b.key === key) - Number(a.key === key))
    .slice(0, PER_GROUP);
  const foundPdds = pdds.filter((p) => p.key === key || has("pdd maestro", p.key, p.title)).slice(0, PER_GROUP);
  const here: PaletteItem[] = [
    ...foundTasks.map((t): PaletteItem => ({ kind: "task", id: t.id, label: t.title, note: [t.key, t.project?.name].filter(Boolean).join(" · ") })),
    ...foundPdds.map((p): PaletteItem => ({ kind: "pdd", id: p.id, label: p.title, note: `PDD ${p.key}` })),
  ];

  const taken = key !== null && (tasks.some((t) => t.key === key) || pdds.some((p) => p.key === key));
  const paste = taken ? null : pasted(source);
  const open = (c: PaletteInput["cards"][number]): PaletteItem => ({ kind: "new", id: c.key, label: `Abrir tarefa de ${c.key}: ${c.title}`, note: c.note });
  const known = paste && cards.find((c) => c.key === paste.id);
  const fresh: PaletteItem[] = [
    ...(paste ? [known ? open(known) : { kind: "new" as const, ...paste, note: "" }] : []),
    ...cards.filter((c) => c !== known && has(c.key, c.title)).slice(0, 4).map(open),
  ];

  return [
    ...here, ...fresh,
    ...reviews.filter((r) => has("revisar", `!${r.iid}`, r.title, r.author, r.projectName)).slice(0, PER_GROUP).map((r): PaletteItem => ({ kind: "review", id: r.id, label: r.title, note: `Revisar !${r.iid} · ${r.author}` })),
    ...actions.filter((a) => has(a.label)).map(action),
    ...foundTasks.flatMap((t) => linksOf(t.id)).map((l): PaletteItem => ({ kind: l.kind, id: l.id, label: l.label, note: "" })),
  ].slice(0, LIMIT);
}
