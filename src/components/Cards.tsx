import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cardNow, groupOf, lateParents, type CardRow } from "../lib/cardList";
import {
  CARD_SECTIONS, cardLanes, cardOrigin, categoryOf, currentSprint, inScope, loadSeen, saveSeen, sectionName, sectionOf, stageOfGroup, unseen,
  type CardLane, type CardNews, type CardOrigin, type CardSection, type CardStage,
} from "../lib/cardBoard";
import { historyOf, noteStatuses, readHistory, staleHistory } from "../lib/cardHistory";
import { wholePage, type CardComment, type CardTab, type Change, type Part } from "../lib/cardPage";
import { canWrite, forgetCards, nextCardRead, scopeOf, trustCards } from "../lib/cardScope";
import { needsRead, useKept, type KeptStore } from "../lib/kept";
import { meproReadError, type MeproCard } from "../lib/mepro";
import { moveFocus } from "../lib/moveFocus";
import { cardProject } from "../lib/newTask";
import { displayTitle } from "../lib/projects";
import { matchesSearch } from "../lib/search";
import { useListPlace } from "../lib/useListPlace";
import { useNow } from "../lib/useNow";
import { whereOf } from "../lib/work";
import type { MeproBack, Project, Session } from "../types";
import { openUrl } from "@tauri-apps/plugin-opener";
import { MeMark } from "./Brand";
import type { TextDraft } from "./CardEdit";
import { CardItem, CardLine } from "./CardLine";
import { CardPane, type CardActions, type CardDetails } from "./CardPane";
import type { CardView } from "./CardParts";
import { BugIcon, CardNavIcon, CloseIcon, FolderOpenIcon, MoreIcon, PddIcon, RefreshIcon, SearchIcon, StageBackIcon, StageDevIcon, StageDoneIcon, StageQaIcon, StageReviewIcon, StageTodoIcon } from "./Icons";
import { GroupHead } from "./MrRow";
import { PageHeader } from "./PageHeader";
import { PickMenu, type PickOption } from "./PickMenu";

export type CardsProps = Omit<CardActions, "attachFile"> & {
  /** `allowed`: conferido depois da escolha do arquivo, antes de enviar. */
  attachFile: (key: string, allowed: () => boolean) => ReturnType<CardActions["attachFile"]>;
  /** Lido só com a aba à vista. */
  readHistory: (key: string) => Promise<Part<Change>>;
  hidden: boolean;
  /** O que continua aberto ao trocar de página. */
  kept: KeptStore;
  /** Já separados e em ordem (`cardRows`). */
  rows: CardRow[];
  sessions: Session[];
  cards: Record<string, MeproCard>;
  trees: Record<string, MeproCard[]>;
  /** PDDs, histórias e Bugs acima dos meus cards. */
  parents: Record<string, MeproCard>;
  /** O último comentário de cada card meu. */
  news: Record<string, CardNews>;
  projects: Project[];
  title: string;
  /** Sem ME.PRO, a página mostra as issues que têm tarefa. */
  tracker: "ME.PRO" | "Jira";
  request?: "MR" | "PR";
  cardUrl: (key: string) => string;
  connected: boolean;
  loading: boolean;
  /** Falha ao ler os meus cards. */
  error: string | null;
  /** Quem eu sou no ME.PRO (`myName`). */
  me: string | null;
  /** O card aberto foi lido; a leitura começou em `at`. */
  onSeen?: (card: MeproCard, at: number, order: number) => void;
  checkedAt: number | null;
  /** A lista ainda é a guardada em disco. */
  saved?: boolean;
  onRefresh: () => void;
  onConnect: () => void;
  /** O Bug ou a história, quando todas as tarefas já avançaram. */
  onParent: (parent: string, child: string, status: string) => void;
  railOnly: boolean;
  readNotice?: ReactNode;
  /** Lê o card inteiro. `fresh`: a pessoa pediu para atualizar. */
  read: (key: string, jira: boolean, fresh?: boolean) => Promise<CardDetails>;
  publish: (key: string, text: string) => Promise<void>;
  /** O Chat desta tarefa pode receber algo agora. */
  canBring?: (session: Session) => boolean;
  /** Leva o comentário e o pedido ao Chat da tarefa, sem enviar. `now`: os comentários da última leitura do card; nenhum, se ela ainda está em andamento. */
  onAnalyze?: (sessionId: string, key: string, shown: CardComment, now: CardComment[] | undefined, back: MeproBack, turn: number) => void;
  /** Card que outra página pediu para abrir; atendido, `onAsked` limpa o pedido. */
  asked?: { key: string; reply?: boolean; epoch: number; origin: Element | null } | null;
  onAsked?: () => void;
};

type Filter = "all" | "you" | "late" | "bugs";
/** `at`: quando a última leitura que terminou começou. `turn`: a que está em andamento. `order`: ordem da página exibida em relação às notícias. */
type Reading = { details: CardDetails; reading: boolean; error: string | null; at: number; whole: boolean; turn: number; order: number };
const UNREAD: Reading = { details: {}, reading: false, error: null, at: 0, whole: false, turn: 0, order: 0 };
const NO_READS = () => ({});
export const cachedCard = (store: KeptStore, key: string) => store.first<Record<string, Reading>>("read", NO_READS)[key];
type Toast = { text: string; undo?: { key: string; to: string } };
const GROUPS: PickOption[] = [{ id: "stage", label: "Etapa" }, { id: "work", label: "PDD e Bug" }];
const SCOPES: PickOption[] = [{ id: "sprint", label: "Sprint atual" }, { id: "all", label: "Todos os meus" }];
const SECTION_ICON: Record<CardSection, () => ReactNode> = {
  back: StageBackIcon, todo: StageTodoIcon, dev: StageDevIcon, review: StageReviewIcon, qa: StageQaIcon, other: MoreIcon, done: StageDoneIcon,
};
const clock = (ts: number) => {
  const d = new Date(ts), time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? `às ${time}` : `em ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, às ${time}`;
};
const keep = (key: string, value: string) => localStorage.setItem(key, value);
function loadClosed(): ReadonlySet<string> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem("cardsClosed") ?? "[]");
    return new Set(Array.isArray(all) ? all.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
/** O que a pessoa escreveu e não publicou, por card. */
type Kept<T> = Record<string, T>;
const putIn = <T,>(all: Kept<T>, key: string, next: T | null): Kept<T> => {
  const { [key]: _, ...rest } = all;
  return next ? { ...rest, [key]: next } : rest;
};

/**
 * Cards no ME.PRO: os meus e os das tarefas abertas, na etapa em que o ME.PRO
 * diz que estão, com o que acontece agora. O card abre ao lado, com o próximo
 * passo, e a lista encolhe.
 */
export function Cards(p: CardsProps) {
  const now = useNow();
  const mepro = p.tracker === "ME.PRO";
  const [group, setGroup] = useState(() => (localStorage.getItem("cardsGroup") === "work" ? "work" : "stage"));
  const [scope, setScope] = useState(() => (localStorage.getItem("cardsScope") === "all" ? "all" : "sprint"));
  const [tab, setTab] = useKept<Filter>(p.kept, "tab", () => "all");
  const [query, setQuery] = useKept(p.kept, "query", () => "");
  const [closed, setClosed] = useState<ReadonlySet<string>>(loadClosed);
  const [selected, setSelected] = useKept<string | null>(p.kept, "selected", () => null);
  const [part, setPart] = useKept<CardTab>(p.kept, "part", () => "summary");
  const [read, setRead] = useKept<Record<string, Reading>>(p.kept, "read", NO_READS);
  useKept(p.kept, "history", NO_READS);
  useKept(p.kept, "statuses", NO_READS);
  const [{ epoch, lists, stories }] = useKept(p.kept, "scope", () => scopeOf(p.kept));
  const allowed = (key: string) => canWrite(p.kept, key, epoch);
  const deniedLists = lists.length > 0;
  // A identidade distingue duas revisões mesmo que a pessoa volte ao mesmo texto.
  const [drafts, setDrafts] = useKept<Kept<{ text: string }>>(p.kept, "drafts", () => ({}));
  const [edits, setEdits] = useKept<Kept<TextDraft>>(p.kept, "edits", () => ({}));
  const [seen, setSeen] = useState(loadSeen);
  // Para onde cada card está indo, até o ME.PRO confirmar.
  const [moving, setMoving] = useState<Record<string, CardStage>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);

  const opened = useRef(selected);
  opened.current = selected;

  const known = useMemo(() => {
    const tree = new Map(Object.values(p.trees).flat().map((c) => [c.key, c]));
    const own = new Map(p.rows.flatMap((r) => (r.card ? [[r.key, r.card] as const] : [])));
    return (key: string) => p.cards[key] ?? own.get(key) ?? tree.get(key) ?? p.parents[key] ?? null;
  }, [p.cards, p.trees, p.parents, p.rows]);
  const projectOf = (r: CardRow) => {
    if (r.session?.kind === "maestro") return undefined;
    const id = r.session?.projectId ?? cardProject(r.card?.titulo ?? null, p.projects);
    return p.projects.find((x) => x.id === id);
  };
  // Aqui a página é do card: vale o título dele, não o que a tarefa ganhou no Maestro.
  const titleOf = (r: CardRow) => displayTitle(r.card?.titulo || (r.session?.kind === "maestro" ? null : r.session?.title) || r.key, r.key, projectOf(r)?.name, r.card?.titulo ?? undefined);
  const originOf = (r: CardRow): CardOrigin | null => {
    const own = r.card && cardOrigin(r.card, known);
    if (own) return own;
    // Enquanto os pais não chegam, vale o PDD ou Bug em que a tarefa foi aberta.
    const w = r.session && whereOf(r.session, p.cards, p.trees);
    return w ? { work: w.work, title: w.workTitle, story: w.story && w.story.key !== r.key ? w.story : null } : null;
  };
  const { me } = p;
  const freshOf = (key: string) => unseen(p.news[key], me, seen, now);
  const viewOf = (r: CardRow): CardView => ({
    row: r, title: titleOf(r), project: projectOf(r), origin: originOf(r), busy: r.key in moving, now: cardNow(r, { last: p.news[r.key], fresh: freshOf(r.key), me }),
  });

  const sprint = mepro ? currentSprint(p.rows) : null;
  const scoped = (id: string) => p.rows.filter((r) => inScope(r, id === "sprint" ? sprint : null, now));
  const scopeNow = sprint ? scope : "all";
  const isBug = (v: CardView) => v.row.card?.tipo === "Bug" || v.origin?.work.kind === "bug";
  const inView = scoped(scopeNow).map(viewOf);
  const onYou = ({ row: r }: CardView) => !!r.back || !!r.late || r.here?.situation === "you" || r.here?.situation === "merge" || freshOf(r.key);
  const fits = (v: CardView, id: Filter) => id === "all" || (id === "late" ? !!v.row.late : id === "bugs" ? isBug(v) : onYou(v));
  // Só o filtro que tem card; o escolhido que esvaziou volta para todos.
  const tabs = ([["you", "Precisam de você"], ["late", "Status a atualizar"], ...(mepro ? [["bugs", "Bugs"]] : [])] as [Filter, string][])
    .map(([id, name]) => ({ id, name, n: inView.filter((v) => fits(v, id)).length })).filter((t) => t.n > 0);
  const cur = tabs.some((t) => t.id === tab) ? tab : "all";
  const views = inView.filter((v) => {
    const from = [v.origin?.title, v.origin?.story?.title, v.origin?.work.key];
    return fits(v, cur)
      && (!query.trim() || matchesSearch({ title: [v.row.key, v.title, v.row.session?.title, v.row.card?.status, ...from].join(" ") } as Session, v.project, query));
  });
  const byKey = new Map(views.map((v) => [v.row.key, v]));
  const rows = views.map((v) => v.row);
  const narrowed = cur !== "all" || !!query.trim();
  const inLane = mepro && group === "work";
  const placeOf = (r: CardRow): CardSection => moving[r.key] ?? sectionOf(r.group);
  const lanes: CardLane[] = inLane ? cardLanes(rows, (r) => byKey.get(r.key)!.origin) : [];
  // Na ordem em que aparecem: é por ela que os botões do card aberto andam.
  const order = inLane ? lanes.flatMap((l) => l.rows) : CARD_SECTIONS.flatMap((id) => rows.filter((r) => placeOf(r) === id));

  // O PDD, a história ou um card ligado pode não ser meu.
  const outside = (key: string): CardRow => {
    const card = known(key) ?? read[key]?.details.page?.card ?? null;
    return { key, card, session: p.sessions.find((s) => s.kind === "maestro" && s.work?.key === key) ?? null, group: groupOf(card, null, null), back: null, late: null, movable: false, here: null, cr: null };
  };
  const row = selected ? latest(p.rows.find((r) => r.key === selected) ?? outside(selected)) : null;
  /** O card aberto acabou de ser lido: título e responsável vêm dele, não da última leitura da lista. */
  function latest(r: CardRow): CardRow {
    const card = read[r.key]?.details.page?.card;
    return card && r.card ? { ...r, card: { ...r.card, titulo: card.titulo, responsavelNome: card.responsavelNome } } : r;
  }
  const { list: pane, remember } = useListPlace(p.kept, { hidden: p.hidden, opened: row?.key ?? null, filter: [cur, query, scopeNow, group].join("\n"), attr: "data-card" });
  const calls = useRef(p);
  calls.current = p;
  /** O ME.PRO recusou este card: nada do que a página guarda continua valendo, e o card só volta com uma leitura nova. */
  const refuse = (key: string, error: string) => {
    forgetCards(p.kept, { key });
    setRead({ [key]: { ...UNREAD, error } });
  };
  const load = useCallback(async (key: string, jira: boolean, fresh?: boolean) => {
    const at = Date.now(), turn = nextCardRead(), began = scopeOf(p.kept).epoch;
    const reads = () => p.kept.first<Record<string, Reading>>("read", NO_READS);
    // O erro continua à mostra até a resposta: pedir de novo não é ter lido.
    setRead((all) => ({ ...all, [key]: { ...(all[key] ?? UNREAD), reading: true, turn } }));
    const { error, denied, ...details } = await calls.current.read(key, jira, fresh)
      .catch((e): CardDetails => ({ error: e instanceof Error ? e.message : String(e) }));
    const was = reads()[key];
    // Só vale a última pedida: a que começou antes de uma gravação traz o card antigo. Depois de uma recusa, nenhuma.
    if (was?.turn !== turn) return scopeOf(p.kept).epoch === began ? details.page ?? null : null;
    if (denied) {
      refuse(key, error ?? "");
      return null;
    }
    if (!jira && scopeOf(p.kept).lists.length) {
      setRead((all) => ({ ...all, [key]: UNREAD }));
      return null;
    }
    setRead((all) => ({ ...all, [key]: error ? { ...was, reading: false, error, whole: false } : { ...UNREAD, turn, order: turn, details, at, whole: !details.page || wholePage(details.page) } }));
    if (details.page) {
      trustCards(p.kept, { key }, began);
      calls.current.onSeen?.(details.page.card, at, turn);
    }
    return details.page ?? null;
  }, [p.kept, setRead]);
  const isJira = (key: string) => p.rows.find((r) => r.key === key)?.session?.card?.tracker === "jira";
  /** O que já foi lido aparece na hora. Só lê de novo se passou um minuto ou se o card mudou por aqui. */
  const check = (key: string) => {
    if (!read[key]?.reading && needsRead(key, read[key])) void load(key, isJira(key));
  };
  const open = (key: string) => {
    remember(key);
    if (key !== selected) setPart("summary");
    setSelected(key);
    setSeen((s) => saveSeen(s, key));
    check(key);
  };
  // De volta à página com um card aberto, ou com o acesso de volta.
  useEffect(() => {
    if (!p.hidden && !deniedLists && selected && !stories.includes(selected) && !p.asked) check(selected);
  }, [p.hidden, deniedLists]);
  useEffect(() => { setToast(null); }, [epoch]);
  const [asks, setAsks] = useState(0);
  const refresh = () => {
    p.onRefresh();
    setRead((all) => Object.fromEntries(Object.entries(all).map(([key, r]) => [key, { ...r, whole: false }])));
    staleHistory(p.kept);
    // O histórico vem depois do card: se o status mudou, uma leitura só já traz tudo.
    if (selected) void load(selected, isJira(selected), true).then(() => setAsks((n) => n + 1));
  };
  /** Sem acesso confirmado, o card aberto só mostra o aviso. As issues do Jira não dependem do ME.PRO. */
  const blocked = !!row && mepro && !isJira(row.key) && !allowed(row.key);
  const status = row?.card?.status ?? (row ? read[row.key]?.details.status : null);
  const history = row && !blocked ? historyOf(p.kept, row.key, status) : null;
  const askHistory = () => {
    if (row) void readHistory(p.kept, row.key, status, () => p.readHistory(row.key), (error) => refuse(row.key, error));
  };
  // Lido só com a aba à vista, uma vez para cada status.
  const showing = !!row && mepro && !isJira(row.key) && !blocked && !p.hidden && !p.asked && part === "history" && (!!status || !read[row.key]?.reading);
  useEffect(() => {
    if (!row) return;
    noteStatuses(p.kept, [{ key: row.key, status }]);
    if (showing && needsRead(row.key, historyOf(p.kept, row.key, status) ?? undefined)) askHistory();
  }, [showing, row?.key, status, !history, asks]);
  const handled = useRef<CardsProps["asked"]>(null);
  const openingReply = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const request = p.asked;
    if (request === handled.current) return;
    handled.current = request;
    if (!request) return;
    const { key, reply, origin } = request;
    p.onAsked?.();
    if (p.hidden || request.epoch !== scopeOf(p.kept).epoch) return;
    if (selected !== key) open(key);
    setPart(reply ? "talk" : "summary");
    // A página anterior ainda pode ter o foco na montagem. O painel também pode já estar aberto.
    requestAnimationFrame(() => {
      const panel = page.current?.querySelector<HTMLElement>(".card-pane");
      if (!panel?.isConnected || panel.closest("[inert]") || calls.current.hidden || opened.current !== key ||
          calls.current.kept !== p.kept || scopeOf(p.kept).epoch !== request.epoch || document.querySelector("dialog[open], .popover")) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== origin && active !== panel) return;
      const field = reply && panel.querySelector<HTMLTextAreaElement>(".card-say textarea");
      if (field) {
        field.focus();
        openingReply.current = field;
      } else panel.focus({ preventScroll: true });
    });
  }, [p.asked]);
  const close = useCallback(() => setSelected(null), [setSelected]);

  const select = (key: string) => (selected === key ? close() : open(key));

  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (page.current?.closest("[inert]")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.querySelector(".popover, dialog[open]")) return;
      const field = (e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]");
      if (e.key === "/" && !field) {
        e.preventDefault();
        search.current?.focus();
      }
      // Esc fecha primeiro o card; só depois a página.
      if (e.key === "Escape" && selected && !field?.matches(".board-search input, .card-link input, .card-edit :is(input, textarea)")) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.hidden, selected, close]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /** Pede a mudança e só mostra como feita quando o ME.PRO confirma. */
  const setStatus = async (key: string, to: string, undo?: boolean) => {
    const card = p.rows.find((r) => r.key === key)?.card;
    if (!card || key in moving || !allowed(key)) return;
    setToast(null);
    setMoving((all) => ({ ...all, [key]: stageOfGroup(groupOf({ ...card, status: to, statusCategoria: categoryOf(to) }, null, null)) }));
    const done = await p.onStatus(key, to);
    setMoving(({ [key]: _, ...rest }) => rest);
    if (!allowed(key)) return;
    if (done && opened.current === key) void load(key, false);
    if (done) setToast({ text: undo ? `${key} voltou para ${to}` : `${key} foi para ${to}`, undo: undo || !card.status ? undefined : { key, to: card.status } });
  };

  const things = mepro ? "card" : "issue";
  const canMove = (r: CardRow) => mepro && r.movable && allowed(r.key) && !(r.key in moving);
  /** A recusa suspende os gestos antes da conferência. Um erro passageiro não devolve o acesso. */
  const write = async <T,>(key: string, run: () => Promise<T>): Promise<T> => {
    if (!allowed(key)) throw new Error("O acesso ao ME.PRO mudou. Nada foi enviado");
    try {
      return await run();
    } catch (error) {
      const issue = meproReadError(error);
      if (allowed(key) && issue.denied) {
        refuse(key, issue.text);
        void load(key, isJira(key));
      }
      throw error;
    }
  };
  const actions: CardActions = {
    onOpen: p.onOpen, onAgent: p.onAgent, onStart: p.onStart, onMove: (id, event) => { if (row && allowed(row.key)) p.onMove(id, event); }, onStatus: async (key, to) => { void setStatus(key, to); return true; }, onEvidence: p.onEvidence, readStatuses: p.readStatuses,
    onMr: p.onMr, openFile: p.openFile, linkCard: (key, other) => write(key, () => allowed(other) ? p.linkCard(key, other) : Promise.reject(new Error("Falta confirmar o acesso ao outro card."))),
    editCard: (key, ...edit) => write(key, () => p.editCard(key, ...edit)), findPeople: p.findPeople, readSprints: p.readSprints,
    attachFile: (key) => write(key, () => p.attachFile(key, () => allowed(key))),
  };
  // O clique confere com a leitura guardada naquele momento, não com a que desenhou o botão.
  const analyze = ({ key, session: s, back }: CardRow) => (s && back && p.onAnalyze && p.canBring?.(s)
    ? (shown: CardComment) => {
      const last = cachedCard(p.kept, key);
      p.onAnalyze!(s.id, key, shown, last?.reading || !allowed(key) ? undefined : last?.details.comments?.list, back, last?.order ?? 0);
    }
    : undefined);
  const urlOf = (r: CardRow) => r.session?.card?.key === r.key ? r.session.card.url : p.cardUrl(r.key);
  const line = (r: CardRow) => {
    const view = byKey.get(r.key)!;
    if (row) return <CardItem key={r.key} view={view} selected={selected === r.key} onSelect={() => select(r.key)} />;
    const s = r.session, cr = r.cr;
    return (
      <CardLine key={r.key} view={view} inLane={inLane} now={now} onSelect={() => select(r.key)} onMr={cr ? () => (s && p.onMr ? p.onMr(s.id) : void openUrl(cr.webUrl)) : undefined}
        readStatuses={p.readStatuses} onStatus={canMove(r) ? (to) => void setStatus(r.key, to) : undefined} />
    );
  };
  // Com filtro ou busca, tudo o que foi achado fica à mostra.
  const isOpen = (id: string) => narrowed || !closed.has(id);
  const fold = (id: string) => {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    setClosed(next);
    keep("cardsClosed", JSON.stringify([...next]));
  };
  const heading = (id: string, name: string, count: number, icon: ReactNode) => <GroupHead icon={icon} name={name} count={count} open={isOpen(id)} locked={narrowed} onFold={() => fold(id)} />;
  /** O PDD ou o Bug: o que é, quanto já está pronto e se ficou para trás das tarefas. */
  const laneHead = (l: CardLane) => {
    const id = l.work?.key ?? "";
    const late = l.work ? lateParents(id, p.cards, p.trees[id] ?? []) : [];
    const type = l.work?.kind === "bug" ? "Bug" : "PDD";
    return (
      <header className="mr-group card-lane" data-kind={l.work?.kind}>
        {l.work && <button type="button" className="card-lane-key" aria-label={`Abrir ${type === "Bug" ? "o Bug" : "o PDD"} ${id}`} title={l.title} onClick={() => select(id)}>{type} <span className="mono">{id}</span></button>}
        {heading(id, l.title, l.rows.length, l.work ? type === "Bug" ? <BugIcon /> : <PddIcon /> : <FolderOpenIcon />)}
        <span className="spacer" />
        {late.filter((x) => allowed(x.key) && allowed(x.child)).map((x) => <button key={x.key} type="button" className="btn btn-ghost btn-small" data-tip={`As tarefas de ${x.title ?? x.key} já chegaram a ${x.to}`} onClick={() => p.onParent(x.key, x.child, x.to)}>Mover {x.key}</button>)}
        {l.work && <span className="card-lane-count"><progress max={l.rows.length} value={l.done} aria-hidden="true" />{l.done} de {l.rows.length} prontos</span>}
      </header>
    );
  };
  const small = (id: string, name: string, list: CardRow[]) => <section key={id} aria-label={name}><h2 className="mr-head-small">{name}</h2>{list.map(line)}</section>;
  const list = (
    <div className={row ? "mr-items" : "card-list"} data-plain={!mepro || undefined}>
      {!row && <div className="mr-row card-row mr-head" aria-hidden="true"><span>{mepro ? "Card" : "Issue"}</span><span className="card-stage">Status no ME.PRO</span><span className="card-here">Agora</span><span className="mr-when">Mudou</span><span /></div>}
      {inLane ? lanes.map((l) => row ? small(l.work?.key ?? "", l.title, l.rows) : <section key={l.work?.key ?? ""} aria-label={l.title}>{laneHead(l)}{isOpen(l.work?.key ?? "") && l.rows.map(line)}</section>)
        : CARD_SECTIONS.map((id) => {
          const here = rows.filter((r) => placeOf(r) === id);
          const name = sectionName(id), Icon = SECTION_ICON[id];
          if (!here.length) return null;
          if (row) return small(id, name, here);
          return (
            <section key={id} aria-label={name}>
              <header className="mr-group" data-stage={id}>{heading(`stage:${id}`, name, here.length, <Icon />)}</header>
              {isOpen(`stage:${id}`) && here.map(line)}
            </section>
          );
        })}
    </div>
  );
  const spot = row ? order.findIndex((r) => r.key === row.key) : -1;
  const go = (to: CardRow | undefined) => (to ? () => open(to.key) : undefined);
  const empty = !rows.length;
  const note = !mepro ? "Entram aqui as issues que têm tarefa aberta no Maestro."
    : scopeNow === "sprint" ? `Cards de ${sprint}, mais os que voltaram do QA.`
    : "Seus cards atualizados nos últimos 60 dias, com os concluídos das duas últimas semanas, e os cards das tarefas abertas aqui.";

  return (
    <div className="list-page cards-page" ref={page} style={p.hidden ? { display: "none" } : undefined}
      onKeyDownCapture={e => {
        // O Enter que abriu a resposta no Resumo ainda não foi solto.
        if (e.target === openingReply.current && e.key === "Enter" && e.repeat) e.preventDefault();
        else openingReply.current = null;
      }}
      onKeyUpCapture={() => { openingReply.current = null; }}
      onBlurCapture={() => { openingReply.current = null; }}>
      <PageHeader mark={mepro ? <MeMark size={20} /> : <CardNavIcon />} title={p.title} railOnly={p.railOnly}>
        {mepro && (
          <PickMenu label="Agrupar por" options={GROUPS} value={group} onPick={(id) => { setGroup(id); keep("cardsGroup", id); }}>
            <span className="pick-label">Agrupar por</span>{GROUPS.find((g) => g.id === group)!.label}
          </PickMenu>
        )}
        {sprint && (
          <PickMenu label="Quais cards" options={SCOPES} value={scope} tip={scope === "sprint" ? sprint : undefined} onPick={(id) => { setScope(id); keep("cardsScope", id); }}>
            {SCOPES.find((x) => x.id === scope)!.label}
          </PickMenu>
        )}
      </PageHeader>
      <div className="workspace-frame">
      {p.readNotice}
      <div className="list-tools">
        <div role="group" aria-label={mepro ? "Filtrar os cards" : "Filtrar as issues"}>
          {[{ id: "all" as Filter, name: mepro ? "Todos" : "Todas", n: inView.length }, ...tabs].map((t) => (
            <button key={t.id} type="button" className="btn btn-quiet btn-small" aria-pressed={cur === t.id} data-tip={t.id === "late" ? "O MR já andou, mas o card não" : undefined} onClick={() => setTab(t.id)}>{t.name} <span>{t.n}</span></button>
          ))}
        </div>
        <span className="spacer" />
        {mepro && p.connected && (
          <button type="button" className="icon-btn" aria-label={p.loading ? "Atualizando" : "Atualizar"} disabled={p.loading} data-spin={p.loading || undefined} onClick={refresh}
            data-tip={p.loading ? "Atualizando…" : p.checkedAt ? `Atualizar. Última leitura ${clock(p.checkedAt)}` : "Atualizar"}><RefreshIcon /></button>
        )}
        <label className="board-search" data-filled={!!query || undefined}>
          <SearchIcon />
          <input ref={search} type="search" value={query} placeholder={`Filtrar ${things}s`} aria-label={`Filtrar ${things}s por título, chave, status, projeto ou PDD`}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              if (query) setQuery("");
              else e.currentTarget.blur();
            }} />
          <kbd aria-hidden="true">/</kbd>
        </label>
      </div>
      {p.error && <p className="list-note" role="status">{p.error} {p.saved && p.checkedAt ? `Esta é a lista lida ${clock(p.checkedAt)}.` : "Os cards sem tarefa aqui podem faltar."} <button type="button" className="link-btn" disabled={p.loading} onClick={refresh}>Tentar de novo</button></p>}
      <div className="mrs-body cards-body" data-open={!!row || undefined}>
        <div className="list-scroll" ref={pane} onScroll={() => remember()} onKeyDown={(e) => moveFocus(e, "[data-card]")}>
          {!empty && list}
          {!empty && !narrowed && !row && <p className="list-note cards-scope">{note}</p>}
          {empty && (
            <div className="empty">
              {narrowed && p.rows.length ? <><h1>{mepro ? "Nenhum card" : "Nenhuma issue"} com {query.trim() ? `“${query.trim()}”` : "esses filtros"}</h1><button type="button" className="btn btn-ghost btn-small" onClick={() => { setQuery(""); setTab("all"); }}>Limpar os filtros</button></>
                : mepro && !p.connected ? <><h1>Conecte o ME.PRO</h1><p className="muted">Com a conexão, os seus cards aparecem aqui, na etapa em que cada um está.</p><button type="button" className="btn btn-primary" onClick={p.onConnect}>Abrir Conexões</button></>
                : p.loading ? <h1 role="status">Buscando seus cards…</h1>
                : mepro ? <><h1>Nenhum card aberto</h1><p className="muted">Aparecem aqui os seus cards atualizados nos últimos 60 dias e os das tarefas abertas.</p></>
                : <><h1>Nenhuma issue nas tarefas abertas</h1><p className="muted">Quando uma tarefa nascer de uma issue do Jira, ela aparece aqui.</p></>}
            </div>
          )}
        </div>
        {row && (
          <CardPane kept={p.kept} key={`${row.key} ${epoch}`} {...actions} row={row} title={titleOf(row)} project={projectOf(row)} tracker={p.tracker} request={p.request ?? "MR"} url={urlOf(row)}
            origin={originOf(row)} me={me} now={now} onCard={open} onUp={go(order[spot - 1])} onDown={spot >= 0 ? go(order[spot + 1]) : undefined}
            details={read[row.key]?.details ?? {}} reading={read[row.key]?.reading ?? false} error={read[row.key]?.error ?? (blocked ? p.error : null)}
            blocked={blocked} history={history} onHistory={askHistory}
            tab={part} onTab={setPart} onAnalyze={analyze(row)}
            draft={drafts[row.key] ?? null} onDraft={(text) => allowed(row.key) && setDrafts((all) => putIn(all, row.key, text ? { text } : null))}
            edit={edits[row.key] ?? null} onEdit={(next, sent) => {
              if (allowed(row.key)) setEdits((all) => sent && all[row.key] !== sent ? all : putIn(all, row.key, next));
            }}
            onRetry={() => {
              if (scopeOf(p.kept).epoch !== epoch) return Promise.resolve(null);
              if (blocked) p.onRefresh();
              return load(row.key, isJira(row.key));
            }} onClose={close}
            publish={async (key, text) => {
              await write(key, () => p.publish(key, text));
              if (!allowed(key)) return;
              setDrafts((all) => all[key] === drafts[key] ? putIn(all, key, null) : all);
              void load(key, false);
            }} />
        )}
      </div>
      </div>
      {toast && (
        <div className="card-toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button type="button" className="btn btn-small" onClick={() => void setStatus(toast.undo!.key, toast.undo!.to, true)}>Desfazer</button>}
          <button type="button" className="icon-btn" aria-label="Fechar aviso" onClick={() => setToast(null)}><CloseIcon /></button>
        </div>
      )}
    </div>
  );
}
