/**
 * Página de Cards: os cards das tarefas abertas e os meus cards do ME.PRO,
 * separados pela etapa em que estão. O atraso do status usa a mesma regra de Tarefas
 * (`mrEvent` e `nextStatus`); sem ME.PRO, entram as issues que têm tarefa.
 */
import type { MeproBack, Session } from "../types";
import { lookOf, statusLabel } from "./attention";
import { crKind, crOf, crRef, observedCr, type ChangeRequest, type ChangeState } from "./board";
import { currentStep, type Step } from "./deliverySteps";
import {
  BACK_LABEL, CODE_REVIEW, currentReturn, IN_DEV, IN_REVIEW, meproKey, mrEvent, nextStatus, parentStatus, READY_TESTING, RETURN_QA, WAITING_BUILD,
  type MeproCard, type MeproEvent,
} from "./mepro";
import type { Cell } from "./mrList";
import { findCardTab, groupByWork, storyKeyIn, type Work } from "./work";

export type CardGroup = "back" | "ready" | "dev" | "review" | "qa" | "other" | "done";
export const CARD_GROUPS: [CardGroup, string][] = [
  ["back", "Voltaram do QA"], ["ready", "Prontos para começar"], ["dev", "Em desenvolvimento"], ["review", "Em revisão"], ["qa", "Com o QA"], ["other", "Outras etapas"], ["done", "Concluídos"],
];

/** O MR andou e o card não: para onde ele deve ir, e por quê. */
export type Late = { event: MeproEvent; to: string; why: string };

export type CardRow = {
  key: string;
  /** Lido do ME.PRO; ausente nas issues do Jira e enquanto a leitura não chega. */
  card: MeproCard | null;
  /** A tarefa deste card aqui (ou o maestro, num PDD). */
  session: Session | null;
  group: CardGroup;
  back: MeproBack | null;
  late: Late | null;
  /** O status pode ser mudado daqui: card do ME.PRO com tarefa aberta. */
  movable: boolean;
  /** Como a tarefa está aqui. */
  here: Cell | null;
  cr: ChangeRequest | null;
};

const STAGES: Partial<Record<string, CardGroup>> = {
  [RETURN_QA]: "back",
  [IN_DEV]: "dev", "Em Andamento": "dev",
  [IN_REVIEW]: "review", [CODE_REVIEW]: "review",
  [WAITING_BUILD]: "qa", [READY_TESTING]: "qa", "Preparação para QA": "qa",
};

function groupOf(card: MeproCard | null, back: MeproBack | null, session: Session | null, cr: ChangeRequest | null): CardGroup {
  if (back) return "back";
  if (!card) return cr?.state === "merged" ? "done" : cr?.state === "open" ? "review" : "dev";
  if (card.statusCategoria === "done") return "done";
  if (card.statusCategoria === "todo") return session ? "dev" : "ready";
  return STAGES[card.status ?? ""] ?? "other";
}

/** Etapa pelo status do card, sem olhar a tarefa: a cor dele. */
export const stageOf = (card: MeproCard) => groupOf(card, null, null, null);

const ICON: Record<NonNullable<Step["tone"]>, Cell["icon"]> = { danger: "failed", attention: "waiting", talk: "comments" };

function hereOf(s: Session, steps: Step[]): Cell {
  const step = currentStep(steps);
  if (step?.state === "you") return { tone: step.tone ?? "attention", icon: ICON[step.tone ?? "attention"], text: step.hint ?? step.label };
  if (step?.state === "run") return { tone: "working", icon: "running", text: step.hint ?? "Trabalhando" };
  const look = lookOf(s);
  if (look === "input" || look === "error") return { tone: look === "error" ? "danger" : "attention", icon: look === "error" ? "failed" : "waiting", text: statusLabel(s) };
  if (look === "working") return { tone: "working", icon: "running", text: statusLabel(s) };
  return { tone: "calm", icon: "waiting", text: step?.hint ?? statusLabel(s) };
}

function lateOf(s: Session, card: MeproCard, state: ChangeState | undefined): Late | null {
  const cr = crOf(state);
  const event = mrEvent(cr);
  const to = event && nextStatus(card, event);
  if (!cr || !to || s.kind) return null;
  const name = `${crKind(cr.provider)} ${crRef(cr)}`;
  return { event, to, why: event === "merged" ? `O ${name} já entrou, mas o card não mudou` : `O ${name} já está em revisão, mas o card não` };
}

type Input = {
  sessions: Session[];
  cards: Record<string, MeproCard>;
  /** Meus cards abertos (`mepro_my_cards`). */
  mine: MeproCard[];
  trees: Record<string, MeproCard[]>;
  states: Record<string, ChangeState>;
  stepsOf: (s: Session) => Step[];
  /** A última leitura dos cards falhou: mostra o que se sabia, sem oferecer mudança. */
  unverified?: boolean;
};

/** As linhas na ordem das etapas; em cada uma, os meus sem tarefa e depois as tarefas daqui. */
export function cardRows({ sessions, cards, mine, trees, states, stepsOf, unverified }: Input): CardRow[] {
  const rows = new Map<string, CardRow>();
  const row = (key: string, card: MeproCard | null, s: Session | null) => {
    const back: MeproBack | null = s && currentReturn(s, cards) ? s.mepro!.back ?? null : card?.status === RETURN_QA ? "qa" : null;
    const cr = s ? observedCr(states[s.id]) : null;
    const own = s?.kind !== "maestro" ? s : null;
    rows.set(key, {
      key, card, session: s, back, cr, group: groupOf(card, back, own, cr),
      late: own && card && !unverified ? lateOf(own, card, states[own.id]) : null,
      movable: !unverified && !!card && !!own && !own.kind && !own.opening,
      here: s && (back ? { tone: "danger", icon: "failed", text: BACK_LABEL[back] } : hereOf(s, stepsOf(s))),
    });
  };
  const known = (key: string) => cards[key] ?? Object.values(trees).flat().find((c) => c.key === key) ?? null;
  for (const c of mine) {
    const s = findCardTab(sessions, c.key) ?? sessions.find((x) => x.kind === "maestro" && x.work?.key === c.key) ?? null;
    row(c.key, cards[c.key] ?? c, s);
  }
  for (const s of sessions) {
    if (s.kind === "maestro") continue;
    const key = meproKey(s) ?? s.card?.key;
    if (!key || rows.has(key)) continue;
    // Chave só no nome da branch vale quando o ME.PRO a conhece.
    if (s.card || cards[key]) row(key, s.card?.tracker === "jira" ? null : known(key), s);
  }
  const all = [...rows.values()];
  return CARD_GROUPS.flatMap(([group]) => all.filter((r) => r.group === group));
}

/** Cards em aberto: a contagem da barra lateral. */
export const countCards = (rows: CardRow[]) => rows.filter((r) => r.group !== "done").length;

export type StoryCards = {
  key: string; title: string | null; card: MeproCard | null; rows: CardRow[];
  /** Tarefas da história que não são minhas nem estão abertas aqui. */
  left: number;
  children: MeproCard[];
};
export type WorkCards = { work: Work; title: string | null; card: MeproCard | null; direct: CardRow[]; stories: StoryCards[]; children: MeproCard[] };

/** Os mesmos cards por PDD, história e Bug. `narrowed` (filtro ou busca): só o que tem card à mostra. */
export function cardTree(rows: CardRow[], sessions: Session[], cards: Record<string, MeproCard>, trees: Record<string, MeproCard[]>, narrowed: boolean): { works: WorkCards[]; loose: CardRow[]; free: CardRow[] } {
  const groups = groupByWork(sessions, cards, trees, false);
  const placed = new Set<string>();
  const kids = (key: string, list: MeproCard[]) => list.filter((c) => c.paiKey === key);
  const works = [...groups.pdds, ...groups.bugs].map((g): WorkCards => {
    const tree = trees[g.work.key] ?? [];
    const own = rows.filter((r) => r.key !== g.work.key && (r.session?.work?.key === g.work.key || tree.some((c) => c.key === r.key) || r.card?.paiKey === g.work.key));
    for (const r of own) placed.add(r.key);
    if (rows.some((r) => r.key === g.work.key)) placed.add(g.work.key);
    const storyOf = (r: CardRow) => storyKeyIn(tree, g.work.key, r.key) ?? (r.session?.parent && r.session.parent !== g.work.key ? r.session.parent : null);
    const known = Object.values(cards);
    return {
      work: g.work, title: g.title ?? rows.find((r) => r.key === g.work.key)?.card?.titulo ?? null, card: cards[g.work.key] ?? null, children: kids(g.work.key, tree.length ? tree : known),
      direct: own.filter((r) => !storyOf(r)),
      stories: g.stories.map((h) => {
        const mine = own.filter((r) => storyOf(r) === h.key);
        const children = kids(h.key, tree);
        return {
          key: h.key, title: h.title, card: tree.find((c) => c.key === h.key) ?? cards[h.key] ?? null, rows: mine, children,
          left: narrowed ? 0 : children.filter((c) => c.statusCategoria === "todo" && !mine.some((r) => r.key === c.key)).length,
        };
      }).filter((h) => !narrowed || h.rows.length > 0),
    };
  }).filter((w) => !narrowed || w.direct.length > 0 || w.stories.length > 0);
  const rest = rows.filter((r) => !placed.has(r.key));
  return { works, loose: rest.filter((r) => r.session), free: rest.filter((r) => !r.session) };
}

const PARENT_STEPS = [IN_DEV, IN_REVIEW, CODE_REVIEW, WAITING_BUILD, READY_TESTING];

/** O Bug ou a história ficou para trás das próprias tarefas: o status em que todas já estão, e uma filha que está nele. */
export function lateParent(parent: MeproCard | null, children: MeproCard[]): { child: string; to: string } | null {
  if (!parent) return null;
  const at = children.find((c) => c.status && PARENT_STEPS.includes(c.status) && parentStatus(parent, children, c.status));
  return at ? { child: at.key, to: at.status! } : null;
}

/** O MR em uma cor e uma palavra, para o link ao lado do card. */
export function crState(cr: ChangeRequest): Pick<Cell, "tone" | "text"> {
  if (cr.state !== "open") return cr.state === "merged" ? { tone: "success", text: "Mergeado" } : { tone: "calm", text: "Fechado" };
  if (cr.ci === "failed") return { tone: "danger", text: "CI falhou" };
  if (cr.threads?.length) return { tone: "talk", text: cr.threads.length === 1 ? "1 comentário" : `${cr.threads.length} comentários` };
  if (cr.review === "changes") return { tone: "talk", text: "Mudanças pedidas" };
  if (cr.ci === "running") return { tone: "working", text: "CI rodando" };
  if (cr.review === "approved") return { tone: "success", text: "Aprovado" };
  return { tone: "calm", text: cr.draft ? "Rascunho" : "Esperando revisão" };
}
