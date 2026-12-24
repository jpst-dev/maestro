import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { filterArchived, type ArchivedSession } from "../lib/archive";
import type { DecisionRow } from "../lib/decisionQueue";
import type { Step } from "../lib/deliverySteps";
import { EDITION } from "../lib/edition";
import { matchesSearch } from "../lib/search";
import { STAGE_NAME, TASK_FILTERS, taskFilter, stagesFor, taskGroups, taskItems, type GroupBy, type Stage, type TaskGroup, type TaskItem, type TaskFilter } from "../lib/taskList";
import type { TaskState } from "../lib/taskState";
import { useNow } from "../lib/useNow";
import { groupByWork } from "../lib/work";
import type { MeproCard } from "../lib/mepro";
import type { Project, Session } from "../types";
import { ArchivedList, type ArchivedActions } from "./ArchivedList";
import { BoardIcon, BugIcon, ChevronIcon, FolderIcon, GroupRowsIcon, PddIcon, RefreshIcon, ReportIcon, SearchIcon, StoryIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { PageHeader } from "./PageHeader";
import { PickMenu, type PickOption } from "./PickMenu";
import { LocalInvestigations } from "./ReviewInvestigationDialog";
import { TaskCard, TaskRow, type TaskCardActions } from "./TaskCard";

export type TasksProps = Omit<TaskCardActions, "onMerge"> & ArchivedActions & {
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

/**
 * Setas entre as tarefas: vai para a mais próxima na direção, pela posição na
 * tela, então vale igual para colunas, grupos e lista.
 */
function moveFocus(e: ReactKeyboardEvent<HTMLElement>) {
  const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  const from = e.target as HTMLElement;
  if (!dir || !from.classList.contains("task-open") || e.altKey || e.ctrlKey || e.metaKey) return;
  const middle = (el: Element) => { const r = el.closest("article")!.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const [ax, ay] = middle(from);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of e.currentTarget.querySelectorAll<HTMLElement>(".task-open")) {
    const [bx, by] = middle(el);
    // Só o que está à frente na direção; o desvio lateral pesa mais que a distância.
    const along = (bx - ax) * dir[0] + (by - ay) * dir[1];
    const score = along + Math.abs(dir[0] ? by - ay : bx - ax) * 3;
    if (el === from || along <= 1 || score >= bestScore) continue;
    [best, bestScore] = [el, score];
  }
  if (!best) return;
  e.preventDefault();
  best.focus();
  best.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Abrir uma tarefa e voltar não desfaz a busca nem os filtros. Só enquanto o app está aberto. */
let kept: { situation: TaskFilter | "all" | "archived"; picked: string; query: string } = { situation: "all", picked: "", query: "" };
/** O último pedido de ver as arquivadas já atendido. */
let seenArchived = 0;

const TYPE = { pdd: { icon: <PddIcon />, name: "PDD" }, story: { icon: <StoryIcon />, name: "História" }, bug: { icon: <BugIcon />, name: "Bug" } };

/**
 * Tarefas: tudo que está aberto, na etapa da entrega em que está. Só mostra o
 * que o app já calcula e usa as ações das outras telas: a fila e as respostas
 * são as de Precisa de você.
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
  const [layout, setLayout] = useState(() => (localStorage.getItem("tasksLayout") === "list" ? "list" : "board"));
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
  const all = taskItems({ sessions: tasks, projects: p.projects, cards: p.cards, states: p.ask.states, decisions: p.decisions, stepsOf: p.stepsOf, stateOf: p.stateOf });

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
  const count = (id: typeof situation) => (id === "all" ? found.length : id === "archived" ? archived.length : found.filter((t) => taskFilter(t) === id).length);
  const tabs = ([["all", "Todas"], ...TASK_FILTERS, ["archived", "Arquivadas"]] as [typeof situation, string][]).filter(([id]) => id === "all" || id === situation || count(id) > 0);

  const showArchived = situation === "archived";
  const items = situation === "all" ? found : found.filter((t) => taskFilter(t) === situation);
  const narrowed = !!query || !!pick || situation !== "all";
  const stages = stagesFor(EDITION.mepro);
  const by: GroupBy = group;
  const groups = taskGroups(items, by, { cards: p.cards, trees: p.trees, projects: p.projects, stages, narrowed, maestros });
  const failed = tasks.filter((s) => { const x = p.ask.states[s.id]; return !!x && "error" in x; }).length;
  const clear = () => { setSituation("all"); setPicked(""); setQuery(""); };
  const choose = (key: string, value: string) => localStorage.setItem(key, value);
  const toggle = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    setFolded(next);
    choose("tasksFolded", JSON.stringify([...next]));
  };

  const actions: TaskCardActions = { ...p, onMerge: p.onMerge ?? p.onOpen };
  const card = (t: TaskItem) => <TaskCard key={t.id} {...actions} task={t} by={by} now={now} />;
  const rows = (list: TaskItem[]) => list.map((t) => <TaskRow key={t.id} {...actions} task={t} by={by} now={now} />);

  /** Um PDD, uma história, um Bug ou um projeto: o mesmo título no quadro e na lista. */
  const block = (g: TaskGroup, inside: (list: TaskItem[]) => ReactNode): ReactNode => {
    const shut = folded.has(g.id) && !narrowed;
    const type = g.kind === "pdd" || g.kind === "story" || g.kind === "bug" ? TYPE[g.kind] : null;
    return (
      <section key={g.id} aria-label={[type?.name, g.key, g.name].filter(Boolean).join(" ")}>
        <header className="task-group" data-kind={g.kind}>
          <button type="button" className="icon-btn" aria-expanded={!shut} aria-label={`${shut ? "Mostrar" : "Recolher"} ${g.name}`} onClick={() => toggle(g.id)}><ChevronIcon open={!shut} /></button>
          {g.project && <Monogram project={g.project} size={20} />}
          {type && <span className="task-type">{type.icon}{type.name} <span className="mono">{g.key}</span></span>}
          <h2 title={g.name}>{g.name}</h2>
          <span className="task-squares" role="img" aria-label={[g.items.length && plural(g.items.length, "tarefa aberta", "tarefas abertas"), g.toOpen && `${g.toOpen} para abrir`].filter(Boolean).join(", ")}>
            {g.items.map((t) => <i key={t.id} data-tone={t.state.tone} />)}
            {Array.from({ length: g.toOpen }, (_, i) => <i key={i} data-open />)}
          </span>
          <span className="spacer" />
          {g.kind === "story" && g.toOpen > 0 && <button type="button" className="btn btn-small btn-primary" data-tip="Leva o pedido à conversa do maestro" onClick={() => p.onOpenMaestro(g.work!, g.key!)}>{g.split ? "Dividir em tarefas" : `Abrir ${plural(g.toOpen, "tarefa", "tarefas")}`}</button>}
        </header>
        {!shut && (g.kids ? <>{!!g.direct?.length && inside(g.direct)}{g.kids.map((k) => block(k, inside))}</> : g.items.length > 0 && inside(g.items))}
      </section>
    );
  };

  const has = (stage: Stage) => items.some((t) => t.stage === stage);
  const columns = (list: TaskItem[]) => (
    <div className="task-columns">
      {stages.map((stage) => {
        const here = list.filter((t) => t.stage === stage);
        const still = here.filter((t) => t.state.situation === "idle");
        return (
          <section key={stage} className="task-column" data-stage={stage} aria-label={`${STAGE_NAME[stage]}, ${here.length ? plural(here.length, "tarefa", "tarefas") : "nenhuma tarefa"}`}>
            {here.filter((t) => t.state.situation !== "idle").map(card)}
            {by === "stage" && stage !== "done" && still.length > 0 && <h3 className="task-still">Paradas <span>{still.length}</span></h3>}
            {still.map(card)}
          </section>
        );
      })}
    </div>
  );
  const wide = stages.filter(has).length;
  // Etapa sem tarefa vira uma tira e devolve o espaço para as outras.
  const board = (
    <div className="task-board" style={{ "--cols": stages.map((s) => (has(s) ? "minmax(242px, 1fr)" : "84px")).join(" "), minWidth: wide * 242 + (stages.length - wide) * 84 + 40 } as CSSProperties}>
      <div className="task-columns task-heads" aria-hidden="true">
        {stages.map((s) => <span key={s} data-empty={!has(s) || undefined}>{STAGE_NAME[s]} <span>{items.filter((t) => t.stage === s).length}</span></span>)}
      </div>
      {by === "stage" ? columns(items) : groups.map((g) => block(g, columns))}
    </div>
  );
  const withQa = layout === "list" && items.some((item) => item.steps.some((s) => s.id === "qa"));
  const list = (
    <>
      <div className="task-row task-head" aria-hidden="true">
        <span /><span>Tarefa</span><span>Agora</span>
        <span className="task-track">
          <span>Código</span><span>{p.ask.request}</span><span>CI</span><span>Revisão</span><span>Merge</span>{withQa && <span>QA</span>}
        </span>
        <span className="task-when">Há</span><span />
      </div>
      {by === "stage" ? groups.map((g) => <section key={g.id} aria-label={g.name}><header className="task-group"><h2>{g.name} <span>{g.items.length}</span></h2></header>{rows(g.items)}</section>) : groups.map((g) => block(g, rows))}
    </>
  );
  const empty = showArchived ? !archived.length : !groups.length;

  return (
    <div className="list-page tasks" ref={page} style={p.hidden ? { display: "none" } : undefined} onKeyDown={moveFocus}>
      <PageHeader title="Tarefas" railOnly={p.railOnly}>
        {!showArchived && (
          <>
            <div className="segmented segmented-sm" role="group" aria-label="Visualização">
              {([["board", "Quadro", <BoardIcon key="i" />], ["list", "Lista", <GroupRowsIcon key="i" />]] as const).map(([id, name, icon]) => (
                <button key={id} type="button" aria-pressed={layout === id} onClick={() => { setLayout(id); choose("tasksLayout", id); }}>{icon}{name}</button>
              ))}
            </div>
            <PickMenu label="Agrupar por" options={GROUPS} value={group} onPick={(id) => { setGroup(id as GroupBy); choose("tasksGroup", id); }}>
              <span className="pick-label">Agrupar por</span>{GROUPS.find((g) => g.id === group)!.label}
            </PickMenu>
          </>
        )}
      </PageHeader>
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
        {picks.length > 1 && (
          <PickMenu label="PDD ou projeto" value={pick?.id ?? ""} active={!!pick} onPick={setPicked} options={[{ id: "", label: EDITION.mepro ? "Todos os PDDs e projetos" : "Todos os projetos", icon: <FolderIcon /> }, ...picks]}>
            {pick?.icon ?? <FolderIcon />}<span className="pick-value">{pick?.label ?? (EDITION.mepro ? "PDD ou projeto" : "Projeto")}</span>
          </PickMenu>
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
                const to = page.current?.querySelector<HTMLElement>(".task-open");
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
      <div className="list-scroll" data-qa={withQa || undefined}>
        {empty ? (
          <div className="empty">
            {narrowed ? <><h1>Nenhuma tarefa com esses filtros</h1><button type="button" className="btn btn-ghost btn-small" onClick={clear}>Limpar filtros</button></>
              : <><h1>Nenhuma tarefa aqui</h1><p className="muted">Abra uma tarefa e ela aparece na etapa em que está, do desenvolvimento à entrega.</p><button type="button" className="btn btn-accent" onClick={p.onNewTask}>Nova tarefa</button></>}
          </div>
        ) : showArchived ? <ArchivedList list={archived} projects={p.projects} onForget={p.onForget} onHistory={p.onHistory} /> : layout === "list" ? list : board}
      </div>
    </div>
  );
}
