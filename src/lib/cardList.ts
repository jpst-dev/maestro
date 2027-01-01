/**
 * Página de Cards: os cards das tarefas abertas e os meus cards do ME.PRO,
 * cada um na etapa em que o ME.PRO diz que está. O atraso do status usa a mesma regra de Tarefas
 * (`mrEvent` e `nextStatus`); sem ME.PRO, entram as issues que têm tarefa.
 */
import type { MeproBack, Session } from "../types";
import { crKind, crOf, crRef, observedCr, type ChangeRequest, type ChangeState } from "./board";
import {
  CODE_REVIEW, currentReturn, IN_DEV, IN_REVIEW, meproKey, mrEvent, nextStatus, parentStatus, READY_TESTING, RETURN_QA, taskKey, WAITING_BUILD,
  type MeproCard, type MeproEvent,
} from "./mepro";
import type { CardNews } from "./cardBoard";
import type { Cell } from "./mrList";
import type { TaskState } from "./taskState";
import { findCardTab } from "./work";

export type CardGroup = "back" | "ready" | "dev" | "review" | "qa" | "other" | "released" | "done";
/** Na ordem do trabalho; o que voltou do QA vem antes de tudo. */
const ORDER: CardGroup[] = ["back", "ready", "dev", "review", "qa", "other", "released", "done"];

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
  /** O status pode ser mudado daqui. O PDD com maestro fica de fora: ele anda pelas histórias. */
  movable: boolean;
  /** Como a tarefa está aqui: o mesmo estado da lateral e de Tarefas. */
  here: TaskState | null;
  cr: ChangeRequest | null;
};

const STAGES: Record<string, CardGroup> = {
  [RETURN_QA]: "back",
  [IN_DEV]: "dev", "Em Andamento": "dev", "Em andamento": "dev", "Em Execução": "dev",
  [IN_REVIEW]: "review", [CODE_REVIEW]: "review",
  ...Object.fromEntries([
    WAITING_BUILD, READY_TESTING, "Preparação para QA", "Ready For Testing QA", "Tests", "Tests QA", "QA", "EM TESTES", "Integrated Tests", "Testes Integrados/Hml (STG)",
  ].map((s) => [s, "qa"])),
  ...Object.fromEntries(["Preparação para STG", "LIBERADO EM STG", "Deployment", "Preparation For Production"].map((s) => [s, "released"])),
};

export function groupOf(card: MeproCard | null, back: MeproBack | null, cr: ChangeRequest | null): CardGroup {
  if (back) return "back";
  if (!card) return cr?.state === "merged" ? "done" : cr?.state === "open" ? "review" : "dev";
  if (card.statusCategoria === "done") return "done";
  if (card.statusCategoria === "todo") return "ready";
  return STAGES[card.status ?? ""] ?? "other";
}

/** Etapa pelo status do card, sem olhar a tarefa: a cor dele. */
export const stageOf = (card: MeproCard) => groupOf(card, null, null);

function lateOf(s: Session, card: MeproCard, state: ChangeState | undefined): Late | null {
  const cr = crOf(state);
  const event = mrEvent(cr);
  const to = event && nextStatus(card, event);
  if (!cr || !to || s.kind) return null;
  const name = `${crKind(cr.provider)} ${crRef(cr)}`;
  return { event, to, why: event === "merged" ? `O ${name} já entrou` : `O ${name} já está em revisão` };
}

type Input = {
  sessions: Session[];
  cards: Record<string, MeproCard>;
  /** Meus cards (`mepro_my_cards`), com os concluídos. */
  mine: MeproCard[];
  trees: Record<string, MeproCard[]>;
  states: Record<string, ChangeState>;
  stateOf: (s: Session) => TaskState;
  /** A última leitura dos cards falhou: mostra o que se sabia, sem oferecer mudança. */
  unverified?: boolean;
  /** `mine` veio do disco: mostra, sem oferecer mudança. */
  saved?: boolean;
};

/** As linhas na ordem das etapas; em cada uma, primeiro o atrasado e depois o que mudou por último. */
export function cardRows({ sessions, cards, mine, trees, states, stateOf, unverified, saved }: Input): CardRow[] {
  const rows = new Map<string, CardRow>();
  const row = (key: string, card: MeproCard | null, s: Session | null) => {
    const back: MeproBack | null = s && currentReturn(s, cards) ? s.mepro!.back ?? null : card?.status === RETURN_QA ? "qa" : null;
    const cr = s ? observedCr(states[s.id]) : null;
    const own = s?.kind !== "maestro" ? s : null;
    rows.set(key, {
      key, card, session: s, back, cr, group: groupOf(card, back, cr),
      late: own && card && !unverified ? lateOf(own, card, states[own.id]) : null,
      movable: !unverified && !!card && !(saved && !cards[key]) && (s ? !s.kind && !s.opening : true),
      here: s && stateOf(s),
    });
  };
  const known = (key: string) => cards[key] ?? Object.values(trees).flat().find((c) => c.key === key) ?? null;
  for (const c of mine) {
    // A aba aberta pela branch também é a tarefa do card: sem ela, a página ofereceria começar de novo.
    const s = findCardTab(sessions, c.key) ?? sessions.find((x) => meproKey(x) === c.key) ?? sessions.find((x) => x.kind === "maestro" && x.work?.key === c.key) ?? null;
    // Cancelado não é entrega; só fica se ainda tem tarefa aqui.
    const now = cards[c.key];
    const card = now ? { ...now, sprint: c.sprint, updatedAt: c.updatedAt } : c;
    if (card.status === "Cancelado" && !s) continue;
    row(c.key, card, s);
  }
  for (const s of sessions) {
    if (s.kind === "maestro") continue;
    const key = taskKey(s);
    if (!key || rows.has(key)) continue;
    // Chave só no nome da branch vale quando o ME.PRO a conhece.
    if (s.card || cards[key]) row(key, s.card?.tracker === "jira" ? null : known(key), s);
  }
  const at = (r: CardRow) => Date.parse(r.card?.updatedAt ?? "") || 0;
  const all = [...rows.values()].sort((a, b) => Number(!!b.late) - Number(!!a.late) || at(b) - at(a));
  return ORDER.flatMap((group) => all.filter((r) => r.group === group));
}

/** O que ainda depende de alguém do time: a contagem da barra lateral. */
export const countCards = (rows: CardRow[]) => rows.filter((r) => r.group !== "done" && r.group !== "released").length;

const PARENT_STEPS = [IN_DEV, IN_REVIEW, CODE_REVIEW, WAITING_BUILD, READY_TESTING];

/** O Bug ou a história ficou para trás das próprias tarefas: o status em que todas já estão, e uma filha que está nele. */
export function lateParent(parent: MeproCard | null, children: MeproCard[]): { child: string; to: string } | null {
  if (!parent) return null;
  const at = children.find((c) => c.status && PARENT_STEPS.includes(c.status) && parentStatus(parent, children, c.status));
  return at ? { child: at.key, to: at.status! } : null;
}

export type LateParent = { key: string; title: string | null; child: string; to: string };
/** O PDD ou o Bug de uma faixa e as histórias dele que ficaram para trás das próprias tarefas. */
export function lateParents(key: string, cards: Record<string, MeproCard>, tree: MeproCard[]): LateParent[] {
  const list = tree.length ? tree : Object.values(cards);
  const kids = (parent: string) => list.filter((c) => c.paiKey === parent);
  return [cards[key], ...kids(key).filter((c) => kids(c.key).length > 0)].flatMap((c) => {
    const late = c && lateParent(c, kids(c.key));
    return late ? [{ key: c.key, title: c.titulo, ...late }] : [];
  });
}

/** Quem eu sou no ME.PRO: o responsável da lista dos meus cards, como ela chegou. Um card de tarefa pode já ser de outra pessoa. Na dúvida, `null`. */
export function myName(mine: MeproCard[]): string | null {
  const count = new Map<string, number>();
  for (const { responsavelNome: name } of mine) if (name) count.set(name, (count.get(name) ?? 0) + 1);
  const [most, next] = [...count].sort((a, b) => b[1] - a[1]);
  return most && most[1] !== next?.[1] ? most[0] : null;
}

/** O último comentário do card, se é de outra pessoa. O ME.PRO não diz qual comentário devolveu o card. */
export function lastWord(news: CardNews | undefined, me: string | null): { author: string; at: string; body: string } | null {
  return news?.body && news.author && me && news.author !== me ? { author: news.author, at: news.at, body: news.body } : null;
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

/** O que acontece com o card, em uma frase. Sem `icon`, o desenho é o da tarefa (`task`) ou o de quem ainda não tem uma. */
export type CardNow = {
  tone: Cell["tone"] | TaskState["tone"];
  icon: Cell["icon"] | null;
  task?: TaskState;
  text: string;
  said?: string;
  /** O MR de que a frase fala. */
  ref?: string;
};
const counted = (n: { n: number; more: boolean }, one: string) => (n.n ? `${n.n}${n.more ? " ou mais" : ""} ${one}${n.n === 1 ? "" : "s"}` : "");

/** Primeiro quem falou, depois a tarefa daqui, o MR e, sem nada disso, o que o ME.PRO diz. `last`: o último comentário do card. */
export function cardNow({ back, here, cr, group }: CardRow, { last, fresh, me }: { last?: CardNews; fresh?: boolean; me: string | null }): CardNow | null {
  const first = last?.author.split(" ")[0];
  if (last && first && (fresh || (back && last.author !== me))) return { tone: back ? "danger" : "talk", icon: "comments", text: `${first} comentou`, said: last.body };
  const ref = cr ? crRef(cr) : undefined;
  const said = last && [counted(last.files, "anexo"), counted(last.comments, "comentário")].filter(Boolean).join(", ");
  // Return QA já é o próprio status.
  if (here && !(back && here.icon === "qa") && (here.situation === "you" || here.situation === "work" || here.situation === "merge")) return { tone: here.tone, icon: null, task: here, text: here.brief, ref, said };
  if (cr?.state === "merged") return { tone: "calm", icon: "merged", text: `Entrou em ${cr.targetBranch}`, ref };
  if (cr) {
    const { tone, text } = crState(cr);
    return { tone, text, ref, icon: tone === "danger" ? "failed" : tone === "talk" ? "comments" : tone === "working" ? "running" : tone === "success" ? "passed" : "review" };
  }
  if (group === "released") return { tone: "success", icon: "passed", text: "O QA aprovou", said: last?.body && first ? `${first}: ${last.body}` : said };
  if (group === "done") return null;
  // "Pronta", a palavra das outras telas, aqui se leria como card pronto.
  if (here) return { tone: here.tone, icon: null, task: here, text: here.icon === "ready" ? "Aberta, parada" : here.brief, said };
  return { tone: "calm", icon: null, text: "Sem tarefa no Maestro", said };
}
