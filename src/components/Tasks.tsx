import { useEffect, useRef, useState, type ReactNode } from "react";
import { filterArchived, type ArchivedSession } from "../lib/archive";
import type { DecisionRow } from "../lib/decisionQueue";
import type { Step } from "../lib/deliverySteps";
import { EDITION } from "../lib/edition";
import { moveFocus } from "../lib/moveFocus";
import { matchesSearch } from "../lib/search";
import type { CardRow } from "../lib/cardList";
import { inboxKey, type InboxItem, type ReviewItem } from "../lib/reviewInbox";
import { BOARD, boardStage, inFilter, TASK_FILTERS, taskGroups, taskItems, type BoardStage, type GroupBy, type TaskGroup, type TaskItem, type TaskFilter } from "../lib/taskList";
import type { TaskState } from "../lib/taskState";
import { useNow } from "../lib/useNow";
import { groupByWork } from "../lib/work";
import type { MeproCard } from "../lib/mepro";
import type { Project, Session } from "../types";
import { ArchivedList, type ArchivedActions } from "./ArchivedList";
import { Brand, MeMark } from "./Brand";
import { BugIcon, CardNavIcon, ChevronIcon, FolderIcon, PddIcon, RefreshIcon, ReportIcon, SearchIcon, StageDevIcon, StageReadyIcon, StageReviewIcon, StoryIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { PageHeader } from "./PageHeader";
import { PickMenu, type PickOption } from "./PickMenu";
import { LocalInvestigations } from "./ReviewInvestigationDialog";
import { MergedTask, TaskCard, type TaskCardActions } from "./TaskCard";
import { nowShown, SinceLast, TasksNow, useSinceLast } from "./TasksNow";
import { RailBlock, reviewItems, startItems } from "./TasksRail";

export type TasksProps = Omit<TaskCardActions, "onMerge" | "onResolve"> & ArchivedActions & {
  hidden: boolean;
  /** Relatórios do ME.PRO abertos por cima: a página fica quieta embaixo. */
  reviewOpen?: boolean;
  onReports?: () => void;
  readNotice?: ReactNode;
  projects: Project[];
  /** Todas as abas; o maestro só conta para mostrar o PDD dele. */
  sessions: Session[];
  trees: Record<string, MeproCard[]>;
  /** A fila única de Precisa de você. */
  decisions: DecisionRow[];
  /** A mesma fila com as revisões e os lembretes, na ordem da página dela. */
  inbox: InboxItem[];
  /** Precisa de você, numa pendência se vier uma. */
  onInbox: (key?: string) => void;
  /** MRs de colegas que esperam a revisão da pessoa. */
  reviews: ReviewItem[];
  onReview: (id: string) => void;
  onMrs: () => void;
  /** Os nomes das páginas de MRs e de Cards: "MRs no GitLab", "Issues no Jira". */
  titles: { mrs: string; cards: string };
  /** Os cards da página de Cards; os que não têm tarefa entram em "Para começar". */
  cardRows: CardRow[];
  onStartCard: (key: string) => void;
  stepsOf: (s: Session) => Step[];
  stateOf: (s: Session) => TaskState;
  /** Algum serviço de código conectado (GitHub ou GitLab). */
  connected: boolean;
  checkedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  onConnect: () => void;
  onMerge?: (id: string) => void;
  /** Abre o maestro do PDD na história, para abrir as tarefas dela. */
  onOpenMaestro: (pdd: string, story: string) => void;
  onNewTask: () => void;
  archived: ArchivedSession[];
  /** Muda a cada pedido para mostrar as arquivadas. */
  archivedSignal: number;
  railOnly: boolean;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** O que há no grupo, em palavras: "6 tarefas · 4 precisam de você · 1 depois do merge · 1 para abrir". */
function groupSaid({ items, toOpen, split }: TaskGroup): ReactNode {
  const you = items.filter((t) => t.state.situation === "you").length;
  const merged = items.filter((t) => !boardStage(t)).length;
  return (
    <>
      {items.length > 0 ? plural(items.length, "tarefa", "tarefas") : "Sem tarefas"}
      {you > 0 && <> · <b>{you} {you === 1 ? "precisa" : "precisam"} de você</b></>}
      {merged > 0 && ` · ${merged} depois do merge`}
      {toOpen > 0 && !split && ` · ${toOpen} para abrir`}
    </>
  );
}
const clock = (ts: number) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

const GROUPS: PickOption[] = [{ id: "stage", label: "Etapa" }, ...(EDITION.mepro ? [{ id: "work", label: "PDD e história" }] : []), { id: "project", label: "Projeto" }];

/** O que a pessoa recolheu, salvo entre aberturas do app. */
function loadFolded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem("tasksFolded") ?? "[]"));
  } catch {
    return new Set();
  }
}

/** Abrir uma tarefa e voltar não desfaz a busca nem os filtros. Só enquanto o app está aberto. */
let kept: { situation: TaskFilter | "all" | "archived"; picked: string; query: string } = { situation: "all", picked: "", query: "" };
/** O último pedido de ver as arquivadas já atendido. */
let seenArchived = 0;

/** O mesmo desenho e a mesma cor de Cards. */
const STAGE_ICON: Record<BoardStage, () => ReactNode> = { code: StageDevIcon, review: StageReviewIcon, ready: StageReadyIcon };
const StageHead = ({ stage, name, n }: { stage: BoardStage; name: string; n: number }) => { const Icon = STAGE_ICON[stage]; return <><span className="stage-icon"><Icon /></span>{name} <span>{n}</span></>; };

const TYPE = { pdd: { icon: <PddIcon />, name: "PDD" }, story: { icon: <StoryIcon />, name: "História" }, bug: { icon: <BugIcon />, name: "Bug" } };

/**
 * Tarefas: o trabalho com o Claude de relance. Em cima, o que espera a pessoa e
 * o que está andando; no meio, cada tarefa na etapa da entrega; ao lado, o que
 * não está no quadro. Só mostra o que o app já calcula e leva às outras páginas:
 * o que pede uma resposta se resolve em Precisa de você.
 */
export function Tasks(p: TasksProps) {
  const now = useNow();
  const [situation, setSituation] = useState<TaskFilter | "all" | "archived">(kept.situation);
  useEffect(() => {
    if (p.archivedSignal === seenArchived) return;
    seenArchived = p.archivedSignal;
    setSituation("archived");
  }, [p.archivedSignal]);
  const [picked, setPicked] = useState(kept.picked);
  const [query, setQuery] = useState(kept.query);
  useEffect(() => { kept = { situation, picked, query }; }, [situation, picked, query]);
  const [allWorking, setAllWorking] = useState(false);
  const [group, setGroup] = useState<GroupBy>(() => (GROUPS.find((g) => g.id === localStorage.getItem("tasksGroup"))?.id ?? "stage") as GroupBy);
  const [folded, setFolded] = useState(loadFolded);
  const search = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open], .report-page, .review-session, .automations")) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p.hidden]);

  const tasks = p.sessions.filter((s) => s.kind !== "maestro");
  const maestros = p.sessions.filter((s) => s.kind === "maestro");
  const all = taskItems({ sessions: tasks, projects: p.projects, cards: p.cards, states: p.ask.states, decisions: p.decisions, stepsOf: p.stepsOf, stateOf: p.stateOf, request: p.ask.request });
  const news = useSinceLast(p.sessions, p.ask.states, now);

  // PDDs e Bugs com aba, depois os projetos com tarefa. A escolha que sumiu volta para todos.
  const works = EDITION.mepro ? groupByWork(p.sessions, p.cards, p.trees, false) : { pdds: [], bugs: [] };
  const used = p.projects.filter((x) => tasks.some((s) => s.projectId === x.id));
  const head = (list: PickOption[], heading: string) => list.map((o, i) => (i ? o : { ...o, heading }));
  const picks = [
    ...head(works.pdds.map((w) => ({ id: "w:" + w.work.key, label: w.title ?? w.work.key, code: w.title ? w.work.key : undefined, icon: <PddIcon /> })), "PDDs"),
    ...head(works.bugs.map((w) => ({ id: "w:" + w.work.key, label: w.title ?? w.work.key, code: w.title ? w.work.key : undefined, icon: <BugIcon /> })), "Bugs"),
    ...head(used.map((x) => ({ id: x.id, label: x.name, icon: <Monogram project={x} size={18} /> })), "Projetos"),
  ];
  const pick = picks.find((o) => o.id === picked);
  const inPick = (projectId: string, work?: string) => !pick || pick.id === projectId || pick.id === "w:" + work;
  const found = all.filter((t) => inPick(t.session.projectId, t.session.work?.key) && matchesSearch({ ...t.session, title: [t.session.title, t.title, t.key, t.origin?.title].join(" ") }, t.project, query));
  const archived = filterArchived(p.archived, query).filter((a) => inPick(a.projectId));
  const count = (id: typeof situation) => (id === "all" ? found.length : id === "archived" ? archived.length : found.filter((t) => inFilter(t, id)).length);
  const tabs = ([["all", "Todas"], ...TASK_FILTERS, ["archived", "Arquivadas"]] as [typeof situation, string][]).filter(([id]) => id === "all" || id === situation || count(id) > 0);

  const showArchived = situation === "archived";
  const items = situation === "all" ? found : found.filter((t) => inFilter(t, situation as TaskFilter));
  const narrowed = !!query || !!pick || situation !== "all";
  const by: GroupBy = group;
  const groups = by === "stage" ? [] : taskGroups(items, by, { cards: p.cards, trees: p.trees, projects: p.projects, narrowed, maestros });
  const failed = tasks.filter((s) => { const x = p.ask.states[s.id]; return !!x && "error" in x; }).length;
  const clear = () => { setSituation("all"); setPicked(""); setQuery(""); };
  const choose = (key: string, value: string) => localStorage.setItem(key, value);
  const toggle = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    setFolded(next);
    choose("tasksFolded", JSON.stringify([...next]));
  };

  const actions: TaskCardActions = { ...p, onMerge: p.onMerge ?? p.onOpen, onResolve: (id) => p.onInbox(inboxKey({ kind: "task", row: p.decisions.find((d) => d.sessionId === id)! })) };
  // Com filtro ou busca, a página é só o que foi pedido: o resumo e os outros blocos dão lugar a ele.
  const live = new Set(narrowed ? [] : nowShown(p.sessions, p.inbox, allWorking).map((s) => s.id));
  const card = (t: TaskItem) => <TaskCard key={t.id} {...actions} task={t} by={by} now={now} live={live.has(t.id)} />;

  const fold = (g: TaskGroup, shut: boolean) => <button type="button" className="icon-btn" aria-expanded={!shut} aria-label={`${shut ? "Mostrar" : "Recolher"} ${g.name}`} onClick={() => toggle(g.id)}><ChevronIcon open={!shut} /></button>;

  /** Um PDD, uma história, um Bug ou um projeto, com as colunas dele. */
  const block = (g: TaskGroup): ReactNode => {
    const shut = folded.has(g.id) && !narrowed;
    const type = g.kind === "pdd" || g.kind === "story" || g.kind === "bug" ? TYPE[g.kind] : null;
    return (
      <section key={g.id} aria-label={[type?.name, g.key, g.name].filter(Boolean).join(" ")}>
        <header className="task-group" data-kind={g.kind}>
          {fold(g, shut)}
          {g.project && <Monogram project={g.project} size={20} />}
          {type && <span className="task-type">{type.icon}{type.name} <span className="mono">{g.key}</span></span>}
          <h2 title={g.name}>{g.name}</h2>
          <span className="task-said">{groupSaid(g)}</span><span className="spacer" />
          {g.kind === "story" && g.toOpen > 0 && <button type="button" className="btn btn-small btn-primary" data-tip="Leva o pedido à conversa do maestro" onClick={() => p.onOpenMaestro(g.work!, g.key!)}>{g.split ? "Dividir em tarefas" : `Abrir ${plural(g.toOpen, "tarefa", "tarefas")}`}</button>}
        </header>
        {!shut && (g.kids ? <>{columns(g.direct ?? [])}{g.kids.map(block)}</> : columns(g.items))}
      </section>
    );
  };

  const at = (stage: BoardStage, list: TaskItem[]) => list.filter((t) => boardStage(t) === stage);
  function columns(list: TaskItem[]): ReactNode {
    if (by !== "stage" && !list.some(boardStage)) return null;
    return (
      <div className="task-columns">
        {BOARD.map(([stage, name]) => {
          const here = at(stage, list);
          return (
            <section key={stage} className="task-column" data-stage={stage} data-empty={!here.length || undefined} aria-label={`${name}, ${here.length ? plural(here.length, "tarefa", "tarefas") : "nenhuma tarefa"}`}>
              <h2 className="task-head"><StageHead stage={stage} name={name} n={here.length} /></h2>
              {here.map(card)}
              {by === "stage" && !here.length && <p className="task-none">{narrowed ? "Nada com esse filtro" : { code: "Nada em desenvolvimento", review: `Nenhum ${p.ask.request} em revisão`, ready: `Nenhum ${p.ask.request} aprovado` }[stage]}</p>}
            </section>
          );
        })}
      </div>
    );
  }
  const merged = items.filter((t) => !boardStage(t));
  const blank = !items.length && !groups.length;
  const empty = showArchived ? !archived.length : blank && narrowed;
  const board = blank ? (
    <div className="empty">
      <h1>Nenhuma tarefa aqui</h1><p className="muted">Abra uma tarefa e ela aparece na etapa em que está, do desenvolvimento ao merge.</p>
      <button type="button" className={`btn ${p.inbox.length ? "btn-primary" : "btn-accent"}`} onClick={p.onNewTask}>Nova tarefa</button>
    </div>
  ) : by === "stage" ? columns(items) : (
    <>
      <div className="task-columns task-heads" aria-hidden="true">{BOARD.map(([stage, name]) => <span key={stage} data-stage={stage}><StageHead stage={stage} name={name} n={at(stage, items).length} /></span>)}</div>
      {groups.map(block)}
    </>
  );
  const gitlab = p.ask.request === "MR";
  const mrsMark = <Brand of={gitlab ? "gitlab" : "github"} size={14} />;
  const { onCards } = p;
  const cardsMark = EDITION.mepro ? <MeMark size={14} /> : <CardNavIcon />;
  const cardsLink = onCards && { mark: cardsMark, label: p.titles.cards.split(" ")[0], title: p.titles.cards, onClick: () => onCards() };
  const rail = [
    !narrowed && <RailBlock key="review" name="Para você revisar" items={reviewItems(p.reviews, p.onReview)} link={{ mark: mrsMark, label: p.titles.mrs.split(" ")[0], title: p.titles.mrs, onClick: p.onMrs }} />,
    !narrowed && onCards && <RailBlock key="start" name="Para começar" items={startItems(p.cardRows, p.projects, now, onCards, p.onStartCard)} link={cardsLink} />,
    <RailBlock key="merged" name="Depois do merge" items={merged.map((t) => <MergedTask key={t.id} {...actions} task={t} now={now} />)} link={cardsLink} />,
  ];

  return (
    <div className="list-page tasks" ref={page} style={p.hidden ? { display: "none" } : undefined} onKeyDown={(e) => moveFocus(e, ".task-open")}>
      <PageHeader title="Tarefas" railOnly={p.railOnly}>
        {!showArchived && (
          <PickMenu label="Agrupar por" options={GROUPS} value={group} onPick={(id) => { setGroup(id as GroupBy); choose("tasksGroup", id); }}>
            <span className="pick-label">Agrupar por</span>{GROUPS.find((g) => g.id === group)!.label}
          </PickMenu>
        )}
        {picks.length > 1 && (
          <PickMenu label="PDD ou projeto" value={pick?.id ?? ""} active={!!pick} onPick={setPicked} options={[{ id: "", label: EDITION.mepro ? "Todos os PDDs e projetos" : "Todos os projetos", icon: <FolderIcon /> }, ...picks]}>
            {pick?.icon}<span className="pick-value">{pick?.label ?? (EDITION.mepro ? "PDD ou projeto" : "Projeto")}</span>
          </PickMenu>
        )}
      </PageHeader>
      <div className="workspace-frame">
        {p.readNotice}
        <div className="list-tools">
          <div role="group" aria-label="Situação">
            {tabs.map(([id, name], i) => <button key={id} ref={i ? undefined : first} type="button" className="btn btn-quiet btn-small" aria-pressed={situation === id} onClick={() => setSituation(id)}>{name} <span>{count(id)}</span></button>)}
          </div>
          <span className="spacer" />
          {EDITION.mepro && <button type="button" className="icon-btn task-reports" aria-label="Relatórios do ME.PRO" data-tip="Relatórios do ME.PRO" onClick={p.onReports}><ReportIcon /></button>}
          {p.connected && (
            <button type="button" className="icon-btn" aria-label={p.refreshing ? "Atualizando" : "Atualizar"} disabled={p.refreshing} data-spin={p.refreshing || undefined} onClick={p.onRefresh}
              data-tip={p.refreshing ? "Atualizando…" : p.checkedAt ? `Atualizar. Última consulta às ${clock(p.checkedAt)}` : "Atualizar"}><RefreshIcon /></button>
          )}
          <label className="board-search" data-filled={!!query || undefined}>
            <SearchIcon />
            <input ref={search} type="search" value={query} placeholder="Filtrar" aria-label="Filtrar tarefas por título, card, branch ou projeto"
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
                // Esc limpa; com o campo vazio, só sai dele. Seta para baixo ou Enter vai para a primeira tarefa.
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (query) setQuery("");
                  else e.currentTarget.blur();
                } else if (e.key === "ArrowDown" || e.key === "Enter") {
                  const to = page.current?.querySelector<HTMLElement>(":is(.task-card, .rail-item) .task-open");
                  if (!to) return;
                  e.preventDefault();
                  to.focus();
                }
              }} />
            <kbd aria-hidden="true">/</kbd>
          </label>
        </div>
        {!p.connected && tasks.length > 0 && <p className="list-note">Sem o GitHub ou o GitLab, a página não sabe em que etapa cada tarefa está. <button type="button" className="link-btn" onClick={p.onConnect}>Conectar</button></p>}
        {failed > 0 && <p className="list-note" role="status">Não consegui ler o {p.ask.request} de {plural(failed, "tarefa", "tarefas")}. <button type="button" className="link-btn" disabled={p.refreshing} onClick={p.onRefresh}>Tentar de novo</button></p>}
        {!p.hidden && !p.reviewOpen && <LocalInvestigations backRef={first} />}
        <div className="list-scroll" data-by={by}>
          {empty ? (
            <div className="empty"><h1>{showArchived && !query && !pick ? "Nenhuma tarefa arquivada" : "Nenhuma tarefa com esses filtros"}</h1><button type="button" className="btn btn-ghost btn-small" onClick={clear}>Limpar filtros</button></div>
          ) : showArchived ? <ArchivedList list={archived} projects={p.projects} onForget={p.onForget} onHistory={p.onHistory} /> : (
            <>
              {!narrowed && news && <SinceLast news={news} request={p.ask.request} mark={mrsMark} onMrs={p.onMrs} onCards={onCards} />}
              {!narrowed && <TasksNow inbox={p.inbox} sessions={p.sessions} projects={p.projects} cards={p.cards} stepsOf={p.stepsOf} now={now} all={allWorking} onAll={setAllWorking} onInbox={() => p.onInbox()} onOpen={p.onOpen} />}
              <div className="task-body">
                <div className="task-board">{board}</div>
                <aside className="task-rail" aria-label="Fora do quadro">{rail}</aside>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
