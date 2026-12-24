/**
 * O quadro de Cards: em que coluna cada card fica, para que status ele vai ao
 * ser arrastado, qual é a sprint atual e de que PDD ou Bug ele faz parte.
 */
import type { CardGroup, CardRow } from "./cardList";
import { CODE_REVIEW, IN_DEV, IN_REVIEW, READY_TESTING, WAITING_BUILD, reviewStatus, type MeproCard } from "./mepro";
import { fold } from "./search";
import { BUG_TYPES, isInitiative, type Work } from "./work";

export type CardStage = "todo" | "dev" | "review" | "qa" | "done" | "other";
export const CARD_STAGE: Record<CardStage, string> = {
  todo: "A fazer", dev: "Em desenvolvimento", review: "Em revisão", qa: "Com o QA", done: "Prontos", other: "Outras etapas",
};

/** O que voltou do QA está de novo com o dev; o que o QA aprovou só espera a produção. */
export function stageOfGroup(group: CardGroup): CardStage {
  if (group === "ready") return "todo";
  if (group === "back") return "dev";
  return group === "released" ? "done" : group;
}

/** Os grupos da lista: as mesmas etapas do quadro, com o que voltou do QA à parte e na frente. */
export type CardSection = "back" | CardStage;
export const CARD_SECTIONS: CardSection[] = ["back", "todo", "dev", "review", "qa", "other", "done"];
export const sectionOf = (group: CardGroup): CardSection => (group === "back" ? "back" : stageOfGroup(group));
/** Na lista há espaço para o título dizer o que falta; no quadro e nos filtros vai o nome curto. */
const SECTION_NAME: Partial<Record<CardSection, string>> = { back: "Voltaram do QA para corrigir", review: "Esperando revisão", qa: "Esperando o QA" };
export const sectionName = (id: CardSection) => SECTION_NAME[id] ?? CARD_STAGE[id as CardStage];
/** Completa o título: com quem o card está. */
export const SECTION_HINT: Record<CardSection, string> = {
  back: "O QA achou um problema",
  todo: "Você ainda não começou",
  dev: "Você está fazendo agora",
  review: "O código está pronto, falta aprovar o MR",
  qa: "O código foi entregue, falta o build ou o teste",
  other: "Status do ME.PRO que não entram nas outras etapas",
  done: "Aprovados pelo QA ou concluídos",
};
/** O caminho de um card, na ordem. "Outras etapas" fica fora: não se sabe em que ponto está. */
export const CARD_PATH: CardStage[] = ["todo", "dev", "review", "qa", "done"];

/** No filtro, o nome curto: a lista inteira cabe em uma linha. */
export const SECTION_TAB: Partial<Record<CardSection, string>> = { back: "Voltaram", dev: "Desenvolvendo", review: "Em revisão", qa: "Com o QA", other: "Outras" };

export function cardStages(rows: CardRow[]): CardStage[] {
  const odd = rows.some((r) => r.group === "other");
  return (Object.keys(CARD_STAGE) as CardStage[]).filter((s) => s !== "other" || odd);
}

/** Os status de cada etapa, do preferido ao último. O ME.PRO tem três conjuntos e cada card aceita um. */
const STATUSES: Record<CardStage, (card: MeproCard) => string[]> = {
  todo: () => ["To Do", "Tarefas pendentes", "Ready for Development", "Backlog", "A Iniciar"],
  dev: () => [IN_DEV, "Em Andamento", "Em Execução"],
  review: (card) => [reviewStatus(card), CODE_REVIEW, IN_REVIEW],
  qa: () => [READY_TESTING, "Ready For Testing QA", "Preparação para QA", WAITING_BUILD],
  other: () => [],
  done: () => ["Concluído"],
};

/** Status para onde o card vai ao cair na etapa, ou null se ele não aceita nenhum dela. */
export function dropStatus(card: MeproCard, stage: CardStage, targets: string[]): string | null {
  for (const want of STATUSES[stage](card)) {
    const found = targets.find((t) => fold(t) === fold(want));
    if (found) return found;
  }
  return null;
}

/** O status já é o que a coluna diz: não precisa aparecer no cartão. */
export function plainStatus(row: CardRow): boolean {
  if (!row.card?.status) return true;
  return row.group === "back" || [...STATUSES[stageOfGroup(row.group)](row.card)].slice(0, 2).some((s) => fold(s) === fold(row.card!.status!));
}

const TODO = ["to do", "tarefas pendentes", "ready for development", "backlog", "refinement", "selected for development", "selecionado para dev", "pronto para dev", "a iniciar"];
const DONE = ["concluido", "cancelado", "resolvido", "fechado", "recusada", "producao"];
/** A mudança de status devolve só o nome; a categoria vem na próxima leitura. */
export function categoryOf(status: string): "todo" | "in_progress" | "done" {
  const s = fold(status);
  return TODO.includes(s) ? "todo" : DONE.includes(s) ? "done" : "in_progress";
}

/** "[Time] Sprint 2 - Q4/2026" em ordem de tempo; nome sem essa forma fica no começo. */
function sprintOrder(name: string): number {
  const n = /sprint\s*(\d+)/i.exec(name)?.[1], q = /q([1-4])\D+(\d{4})/i.exec(name);
  return (q ? Number(q[2]) * 1000 + Number(q[1]) * 100 : 0) + Number(n ?? 0);
}

/** O ME.PRO não diz qual sprint está aberta: vale a dos meus cards em andamento e, sem nenhum, a dos que estão a fazer. */
export function currentSprint(rows: CardRow[]): string | null {
  const of = (stages: CardStage[]) => {
    const count = new Map<string, number>();
    for (const r of rows) if (r.card?.sprint && r.group !== "released" && stages.includes(stageOfGroup(r.group))) count.set(r.card.sprint, (count.get(r.card.sprint) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || sprintOrder(b[0]) - sprintOrder(a[0]))[0]?.[0] ?? null;
  };
  return of(["dev", "review", "qa"]) ?? of(["todo"]);
}

const RECENT = 14 * 86_400_000;
const WEEK = 7 * 86_400_000;
/** `sprint` nulo: todos os meus, com os concluídos das últimas duas semanas. */
export function inScope(row: CardRow, sprint: string | null, now: number): boolean {
  if (sprint) return row.card?.sprint === sprint || row.group === "back";
  if (row.group !== "done" || !row.card) return true;
  return !!row.card.updatedAt && now - Date.parse(row.card.updatedAt) <= RECENT;
}

const NEXT: CardGroup[] = ["back", "ready", "dev"];
/** O que dá para começar agora: os cards da sprint que ainda não viraram tarefa aqui. */
export function startNext(rows: CardRow[], now: number): CardRow[] {
  const sprint = currentSprint(rows);
  const open = rows.filter((r) => !r.session && r.card && inScope(r, sprint, now));
  return NEXT.flatMap((group) => open.filter((r) => r.group === group));
}

export type CardOrigin = { work: Work; title: string | null; story: { key: string; title: string | null } | null };

/** Sobe pelos pais já lidos até o PDD ou o Bug. Pai que ainda não chegou: nada, em vez de um palpite. */
export function cardOrigin(card: MeproCard, known: (key: string) => MeproCard | null): CardOrigin | null {
  let below: MeproCard | null = null;
  let at: MeproCard | null = card;
  for (let i = 0; at && i < 6; i++) {
    const bug = !!at.tipo && BUG_TYPES.includes(at.tipo);
    // Bug dentro de um PDD é trabalho do PDD.
    if ((bug && !at.paiKey) || isInitiative(at) || at.profundidade === "subprojeto") {
      const story = below && below.key !== card.key ? { key: below.key, title: below.titulo } : null;
      return { work: { key: at.key, kind: bug ? "bug" : "pdd" }, title: at.titulo, story };
    }
    below = at;
    at = at.paiKey ? known(at.paiKey) : null;
  }
  return null;
}

export type CardLane = { work: Work | null; title: string; done: number; rows: CardRow[] };

/** Uma faixa por PDD, depois uma por Bug, e os avulsos no fim. O PDD ou Bug sem outro card à mostra também é avulso. */
export function cardLanes(rows: CardRow[], originOf: (row: CardRow) => CardOrigin | null): CardLane[] {
  const lanes = new Map<string, CardLane>();
  const from = rows.map((r) => [r, originOf(r)] as const);
  const shared = new Set(from.flatMap(([r, o]) => (o && o.work.key !== r.key ? [o.work.key] : [])));
  for (const [r, own] of from) {
    const o = own && shared.has(own.work.key) ? own : null;
    const id = o?.work.key ?? "";
    let lane = lanes.get(id);
    if (!lane) lanes.set(id, (lane = { work: o?.work ?? null, title: o ? o.title ?? o.work.key : "Cards avulsos", done: 0, rows: [] }));
    lane.rows.push(r);
    if (stageOfGroup(r.group) === "done") lane.done++;
  }
  const place = (l: CardLane) => (l.work ? (l.work.kind === "pdd" ? 0 : 1) : 2);
  return [...lanes.values()].sort((a, b) => place(a) - place(b) || (a.work?.key ?? "").localeCompare(b.work?.key ?? "", undefined, { numeric: true }));
}

/** `more`: o ME.PRO tem mais do que mandou. */
export type CardCount = { n: number; more: boolean };
/** O último comentário de um card meu e quantos comentários e anexos ele tem (`mepro_card_news`). */
export type CardNews = { key: string; author: string; at: string; comments: CardCount; files: CardCount };
/** `from`: desde quando o app acompanha; `cards`: a última vez que cada um foi aberto. */
export type SeenCards = { from: string; cards: Record<string, string> };

export function unseen(news: CardNews | undefined, me: string | null, seen: SeenCards, now: number): boolean {
  return !!news && news.author !== me && now - Date.parse(news.at) < WEEK && Date.parse(news.at) > Date.parse(seen.cards[news.key] ?? seen.from);
}

const SEEN = "cardsSeen";
export function loadSeen(): SeenCards {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN) ?? "") as SeenCards;
    if (saved.from && saved.cards) return saved;
  } catch { /* primeira vez */ }
  const first = { from: new Date().toISOString(), cards: {} };
  localStorage.setItem(SEEN, JSON.stringify(first));
  return first;
}
/** Só comentário da última semana é novidade: marca mais antiga que duas não serve mais. */
export function saveSeen(seen: SeenCards, key: string, now = Date.now()): SeenCards {
  const cards = Object.fromEntries(Object.entries(seen.cards).filter(([, at]) => now - Date.parse(at) < RECENT));
  const next = { ...seen, cards: { ...cards, [key]: new Date(now).toISOString() } };
  localStorage.setItem(SEEN, JSON.stringify(next));
  return next;
}
