import { useEffect, useRef, useState } from "react";
import { isCodex } from "../lib/codex";
import type { Project, Session } from "../types";
import { statusLabel } from "../lib/attention";
import { matchesSearch } from "../lib/search";
import { glanceOf, railLabel } from "../lib/glance";
import { useNow } from "../lib/useNow";
import { groupByWork, looseByProject, type WorkGroup } from "../lib/work";
import { isParked, type TaskState } from "../lib/taskState";
import { MAESTRO_PROJECT } from "../lib/maestro";
import { displayTitle } from "../lib/projects";
import { meproKey, type MeproCard } from "../lib/mepro";
import { isMac, shortcutLabel } from "../lib/shortcuts";
import { EDITION } from "../lib/edition";
import { ActionMenu, ContextMenu, type MenuItem } from "./ActionMenu";
import { Brand, MeMark } from "./Brand";
import { AutomationIcon, BoardIcon, BugIcon, CardNavIcon, ChevronIcon, CloseIcon, EditIcon, FolderIcon, InboxNavIcon, PddIcon, PlusIcon, SearchIcon, SidebarIcon, StoryIcon } from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { Monogram } from "./Monogram";
import { Ponto } from "./Ponto";
import { SidebarFoot } from "./SidebarFoot";
import { TaskGlyph } from "./TaskGlyph";
import { LOGO } from "../lib/logo";

type Props = {
  readNotice?: React.ReactNode;
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  query: string;
  onQuery: (query: string) => void;
  /** Página Precisa de você aberta no centro, e quantas pendências ela tem. */
  inboxOpen: boolean;
  pending: number;
  onInbox: () => void;
  /** "MRs no GitLab" ou "PRs no GitHub". */
  mrsTitle: string;
  mrsMark: "gitlab" | "github";
  /** MRs em aberto, sem os mergeados. */
  mrsCount: number;
  mrsOpen: boolean;
  onMrs: () => void;
  /** Página de Cards; ausente sem ME.PRO, sem Jira e sem issue em tarefa. */
  cardsPage?: { title: string; tracker: "ME.PRO" | "Jira"; count: number; open: boolean; onToggle: () => void };
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  /** Opções da sessão (as mesmas do "…" do cabeçalho). */
  menuFor: (s: Session) => MenuItem[];
  onNewTask: () => void;
  /** Nova tarefa já com o projeto escolhido. */
  onNewTaskIn: (projectId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onRevealProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  automationsOpen: boolean;
  onAutomations: () => void;
  boardOpen: boolean;
  onBoard: () => void;
  onToggle: () => void;
  /** Muda a cada atalho de busca: foca o campo. */
  searchSignal: number;
  /** Recolhida: só um trilho com a sigla e o estado de cada sessão. */
  railOnly?: boolean;
  width?: number;
  /** Cards do ME.PRO (título do PDD e das histórias). */
  cards: Record<string, MeproCard>;
  /** Filhos e netos de cada PDD no ME.PRO (histórias e tarefas para abrir). */
  trees: Record<string, MeproCard[]>;
  onOpenMaestro: (key: string, story?: string) => void;
  /** Como a tarefa está; quem precisa de você vem da mesma fila da página Precisa de você. */
  stateOf: (s: Session) => TaskState;
  onSettings: () => void;
};

/** O maestro parado diz quantas tarefas coordena; fora disso, o que está fazendo. */
function maestroBrief(g: WorkGroup, state: TaskState): string {
  if (state.situation !== "idle") return state.brief;
  const n = g.direct.length + g.stories.reduce((t, h) => t + h.sessions.length, 0);
  return n === 0 ? "Nenhuma tarefa aberta" : n === 1 ? "Coordena 1 tarefa" : `Coordena ${n} tarefas`;
}

const sessionsOf = (g: WorkGroup) => [...(g.maestro ? [g.maestro] : []), ...g.direct, ...g.stories.flatMap((h) => h.sessions)];

/**
 * A árvore da lateral: trabalhos e tarefas soltas de um lado, paradas há dias do
 * outro. A aba aberta nunca some da árvore, nem o maestro de um PDD com tarefa viva.
 */
function sidebarTree(p: Props, sessions: Session[], searching: boolean, now: number) {
  const still = new Set(searching ? [] : sessions.filter((s) => s.id !== p.selectedId && isParked(s, p.stateOf(s), now)).map((s) => s.id));
  const alive = new Set(sessions.filter((s) => !still.has(s.id)).map((s) => s.work?.key));
  for (const s of sessions) if (s.kind === "maestro" && alive.has(s.work?.key)) still.delete(s.id);
  const live = (l: Session[]) => l.filter((s) => !still.has(s.id));
  const groups = groupByWork(sessions, p.cards, p.trees, searching);
  const works = [...groups.pdds, ...groups.bugs]
    .filter((g) => live(sessionsOf(g)).length > 0)
    .map((g) => ({ ...g, direct: live(g.direct), stories: g.stories.map((h) => ({ ...h, sessions: live(h.sessions) })).filter((h) => h.sessions.length > 0 || h.toOpen > 0) }));
  const loose = looseByProject(live(groups.loose));
  return {
    works,
    loose: [...p.projects.flatMap((x) => loose.get(x.id) ?? [])],
    parked: sessions.filter((s) => still.has(s.id)).sort((a, b) => (b.statusAt ?? 0) - (a.statusAt ?? 0)),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** O que a pessoa dobrou, salvo entre aberturas do app: `w:CHAVE` (PDD ou Bug) e `h:CHAVE`
 *  (história) recolhidos; `open:parked` e `open:projects` são seções que começam fechadas. */
function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem("collapsedProjects") ?? "[]"));
  } catch {
    return new Set();
  }
}

/** Topo da barra: a marca e o botão de recolher (e espaço para os botões do macOS). */
function SidebarTop({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div className="sidebar-top" data-tauri-drag-region data-mac={isMac || undefined}>
      {open && (
        <div className="sidebar-brand" data-tauri-drag-region>
          <img src={LOGO} alt="" width={24} height={24} data-tauri-drag-region />
          <span data-tauri-drag-region>{EDITION.name}</span>
        </div>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label={open ? "Recolher a barra lateral" : "Mostrar a barra lateral"}
        data-tip={`${open ? "Recolher" : "Mostrar"} a barra lateral (${shortcutLabel("L")})`}
        data-tip-side={open ? undefined : "right"}
        onClick={onToggle}
      >
        <SidebarIcon open={open} />
      </button>
    </div>
  );
}

export function Sidebar(p: Props) {
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem("collapsedProjects", JSON.stringify([...next]));
      return next;
    });
  const { query, onQuery: setQuery } = p;
  const now = useNow();
  const [renaming, setRenaming] = useState<string | null>(null);
  const cancelRename = useRef(false);
  const startRename = (id: string) => {
    cancelRename.current = false;
    setRenaming(id);
  };
  const finishRename = (id: string, title: string) => {
    if (!cancelRename.current && title.trim()) p.onRename(id, title.trim());
    setRenaming(null);
  };
  const [menuAt, setMenuAt] = useState<{ id: string; x: number; y: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.searchSignal) searchRef.current?.focus();
  }, [p.searchSignal]);

  if (p.railOnly) return <SidebarRail {...p} parkedOpen={collapsed.has("open:parked")} now={now} />;

  const searching = query.trim() !== "";
  const projectOf = (s: Session) => (s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId));
  const visible = p.sessions.filter(s => matchesSearch(s, projectOf(s), query));
  const { works, loose, parked } = sidebarTree(p, visible, searching, now);
  // A busca sempre mostra as tarefas achadas, mesmo em grupo recolhido.
  const folded = (key: string) => collapsed.has(key) && !searching;
  const parkedOpen = collapsed.has("open:parked");
  const projectsOpen = collapsed.has("open:projects");

  /** Renomear (só aqui na lateral, onde o nome é editado) + as opções do cabeçalho. */
  const sessionItems = (s: Session): MenuItem[] => [
    ...(s.kind === "maestro" ? [] : [{ icon: <EditIcon />, label: "Renomear", hint: "F2", onClick: () => startRename(s.id) }]),
    ...p.menuFor(s),
  ];

  /** Tarefa em duas linhas: o título e, embaixo, o número do card e como ela está. */
  const row = (s: Session, work?: WorkGroup) => {
    const proj = projectOf(s);
    const state = p.stateOf(s);
    const maestro = s.kind === "maestro";
    const title = !maestro ? displayTitle(s.title, s.card?.key, proj?.name, s.card ? p.cards[s.card.key]?.titulo : null) : work ? "Maestro" : `Maestro do ${s.work?.key ?? "PDD"}`;
    const glyph = maestro ? <Ponto calm={state.icon === "paused" || state.icon === "exited"} size={18} /> : <TaskGlyph state={state} />;
    if (s.id === renaming) return (
      <div key={s.id} className="session-row" aria-current="page">
        {glyph}
        <input
          className="session-title"
          autoFocus
          defaultValue={s.title}
          aria-label="Nome da sessão"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => finishRename(s.id, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              cancelRename.current = true;
              e.currentTarget.blur();
            }
          }}
        />
      </div>
    );
    const { age } = glanceOf(s, now);
    const key = s.card?.key ?? meproKey(s);
    const how = state.situation === "idle" ? statusLabel(s) : state.label;
    return (
      <div key={s.id} className="session-row-wrap">
        <button
          type="button"
          className="session-row"
          data-kind={maestro ? "maestro" : undefined}
          aria-current={s.id === p.selectedId ? "page" : undefined}
          title={[s.title, age ? `${how} · ${age}` : how, s.summary, s.branch, proj?.name].filter(Boolean).join("\n")}
          onClick={() => p.onSelect(s.id)}
          onDoubleClick={() => startRename(s.id)}
          onKeyDown={(e) => e.key === "F2" && startRename(s.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuAt({ id: s.id, x: e.clientX, y: e.clientY });
          }}
        >
          {glyph}
          <span className="session-main">
            <span className="session-title">{title}</span>
            <span className="session-sub">
              {!maestro && <span className={key ? "session-key mono" : "session-key"}>{key ?? "Sem card"}</span>}
              {isCodex(s) && <span className="session-agent">Codex</span>}
              <span className="session-brief" data-tone={state.tone}>{work && maestro ? maestroBrief(work, state) : state.brief}</span>
            </span>
          </span>
          {!maestro && proj && <Monogram project={proj} size={18} />}
        </button>
        <span className="session-actions">
          <ActionMenu label="Opções da sessão" tip="Opções da sessão" items={sessionItems(s)} />
        </span>
        {menuAt?.id === s.id && <ContextMenu label="Opções da sessão" items={sessionItems(s)} at={menuAt} onClose={() => setMenuAt(null)} />}
      </div>
    );
  };

  /** No grupo recolhido: quantas ali dentro precisam de você, e se a aba aberta é uma delas. */
  const inside = (sessions: Session[]) => {
    const n = sessions.filter((s) => p.stateOf(s).situation === "you").length;
    return n > 0 && <span className="tree-count" role="img" aria-label={`${n} ${n === 1 ? "precisa" : "precisam"} de você`}>{n}</span>;
  };
  const holds = (sessions: Session[]) => sessions.some((s) => s.id === p.selectedId) || undefined;

  const workGroup = (g: WorkGroup) => {
    const { key, kind } = g.work;
    const type = kind === "pdd" ? "PDD" : "Bug";
    const fold = folded(`w:${key}`);
    const all = sessionsOf(g);
    const label = [type, key, g.title && `· ${g.title}`].filter(Boolean).join(" ");
    return (
      <section key={key} className="work-group" data-work={kind} aria-label={label}>
        <button type="button" className="tree-node work-toggle" aria-expanded={!fold} data-holds={fold ? holds(all) : undefined} title={label} onClick={() => toggle(`w:${key}`)}>
          <ChevronIcon open={!fold} />
          <span className="work-name">
            <span className="work-title">{g.title ?? key}</span>
            <span className="work-kind">{kind === "pdd" ? <PddIcon /> : <BugIcon />} {type} <span className="mono">{key}</span></span>
          </span>
          {fold && inside(all)}
        </button>
        {!fold && (
          <div className="work-kids">
            {g.maestro
              ? row(g.maestro, g)
              : kind === "pdd" && !searching && (
                <button type="button" className="tree-more" onClick={() => p.onOpenMaestro(key)} title={`Abrir a aba maestro de ${key}`}>
                  <PlusIcon /> Abrir o maestro
                </button>
              )}
            {g.stories.map((h) => {
              const hFold = folded(`h:${h.key}`);
              const hLabel = [`História ${h.key}`, h.title].filter(Boolean).join(" · ");
              return (
                <div key={h.key} className="tree-story" role="group" aria-label={hLabel}>
                  <button type="button" className="tree-node story-toggle" aria-expanded={!hFold} data-holds={hFold ? holds(h.sessions) : undefined} title={hLabel} onClick={() => toggle(`h:${h.key}`)}>
                    <ChevronIcon open={!hFold} />
                    <StoryIcon />
                    <span className="story-key mono">{h.key}</span>
                    <span className="story-title">{h.title ?? ""}</span>
                    {hFold && inside(h.sessions)}
                  </button>
                  {!hFold && (
                    <div className="story-kids">
                      {h.sessions.map((s) => row(s))}
                      {h.toOpen > 0 && !searching && (
                        <button type="button" className="tree-more" onClick={() => p.onOpenMaestro(key, h.key)} title={`O maestro de ${key} abre as tarefas da história`}>
                          <PlusIcon /> {plural(h.toOpen, "tarefa para abrir", "tarefas para abrir")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {g.direct.map((s) => row(s))}
          </div>
        )}
      </section>
    );
  };

  return (
    <nav className="sidebar" aria-label="Projetos e sessões" style={p.width ? { width: p.width } : undefined}>
      <SidebarTop open onToggle={p.onToggle} />

      <div className="sidebar-quick">
        <button type="button" className="btn btn-primary nav-new" aria-label="Nova tarefa" data-tip={`Nova tarefa (${shortcutLabel("T")})`} data-tip-side="below-start" onClick={p.onNewTask} disabled={p.projects.length === 0}>
          <PlusIcon /> <span>Nova tarefa</span>
        </button>
        <label className="sidebar-search">
          <SearchIcon />
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Buscar"
            aria-label="Buscar sessão por título, branch, chave ou projeto"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                e.currentTarget.blur();
              }
              if (e.key === "Enter" && visible[0]) {
                p.onSelect(visible[0].id);
                e.currentTarget.blur();
              }
            }}
          />
          {searching && (
            <button type="button" className="icon-btn" aria-label="Limpar a busca" onClick={() => setQuery("")}>
              <CloseIcon />
            </button>
          )}
        </label>
      </div>

      <div className="sidebar-nav">
        <button
          type="button"
          className="nav-row nav-attention"
          aria-pressed={p.inboxOpen}
          data-tip={`Decisões, revisões e resultados novos (${shortcutLabel("E")})`}
          data-tip-side="right"
          onClick={p.onInbox}
        >
          <InboxNavIcon /> Precisa de você
          {p.pending > 0 && <span className="nav-count">{p.pending}</span>}
        </button>
        <button
          type="button"
          className="nav-row"
          aria-pressed={p.boardOpen}
          data-tip={p.boardOpen ? "Fechar o Quadro e voltar à sessão" : `Todas as sessões por estado (${shortcutLabel("B")})`}
          data-tip-side="right"
          onClick={p.onBoard}
        >
          <BoardIcon /> Quadro
        </button>
        <button type="button" className="nav-row nav-mrs" aria-pressed={p.mrsOpen} data-tip="Quem precisa agir em cada um" data-tip-side="right" onClick={p.onMrs}>
          <Brand of={p.mrsMark} /> {p.mrsTitle}
          {p.mrsCount > 0 && <span className="nav-count" data-calm>{p.mrsCount}</span>}
        </button>
        {p.cardsPage && (
          <button type="button" className="nav-row nav-cards" aria-pressed={p.cardsPage.open} data-tip={p.cardsPage.tracker === "ME.PRO" ? "Seus cards e os das tarefas abertas" : "Issues que têm tarefa aberta"} data-tip-side="right" onClick={p.cardsPage.onToggle}>
            {p.cardsPage.tracker === "ME.PRO" ? <MeMark size={14} /> : <CardNavIcon />} {p.cardsPage.title}
            {p.cardsPage.count > 0 && <span className="nav-count" data-calm>{p.cardsPage.count}</span>}
          </button>
        )}
        <button type="button" className="nav-row nav-automations" aria-pressed={p.automationsOpen} onClick={p.onAutomations}>
          <AutomationIcon /> Automações
        </button>
      </div>

      <div className="project-list">
        {p.readNotice}
        {searching && visible.length === 0 && <p className="muted small empty-filter">Nenhuma tarefa com esse nome.</p>}
        {!searching && p.sessions.length === 0 && p.projects.length > 0 && <p className="muted small empty-filter">Nenhuma tarefa aberta.</p>}
        {works.map(workGroup)}
        {loose.length > 0 && (
          <section className="tree-section" aria-label={EDITION.mepro ? "Tarefas sem PDD ou Bug" : "Em andamento"}>
            <p className="tree-heading">{EDITION.mepro ? "Tarefas sem PDD ou Bug" : "Em andamento"}</p>
            {loose.map(({ session, depth }) => depth ? <div key={session.id} className="subtask">{row(session)}</div> : row(session))}
          </section>
        )}
        {parked.length > 0 && (
          <section className="tree-section">
            <button type="button" className="tree-heading" aria-expanded={parkedOpen} onClick={() => toggle("open:parked")}>
              <ChevronIcon open={parkedOpen} /> {plural(parked.length, "parada há dias", "paradas há dias")}
            </button>
            {parkedOpen && parked.map((s) => row(s))}
          </section>
        )}
        {!searching && (p.projects.length === 0 ? (
          <button type="button" className="nav-row" onClick={p.onAddProject}>
            <FolderIcon /> Adicionar projeto
          </button>
        ) : (
          <section className="tree-section" aria-label="Projetos">
            <div className="projects-head">
              <button type="button" className="tree-heading" aria-expanded={projectsOpen} onClick={() => toggle("open:projects")}>
                <ChevronIcon open={projectsOpen} /> Projetos <span className="tree-total">{p.projects.length}</span>
              </button>
              <button type="button" className="icon-btn" aria-label="Adicionar projeto" data-tip="Adicionar projeto" onClick={p.onAddProject}>
                <PlusIcon />
              </button>
            </div>
            {projectsOpen && p.projects.map((proj) => (
              <div key={proj.id} className="project-row" title={proj.path}>
                <Monogram project={proj} size={18} />
                <span className="project-name">{proj.name}</span>
                <span className="project-actions">
                  <button type="button" className="icon-btn" aria-label={`Nova tarefa em ${proj.name}`} data-tip={`Nova tarefa em ${proj.name}`} onClick={() => p.onNewTaskIn(proj.id)}>
                    <PlusIcon />
                  </button>
                  <ProjectMenu
                    name={proj.name}
                    sessions={p.sessions.filter((s) => s.projectId === proj.id).length}
                    onEdit={() => p.onEditProject(proj.id)}
                    onReveal={() => p.onRevealProject(proj.id)}
                    onRemove={() => p.onRemoveProject(proj.id)}
                  />
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <SidebarFoot sessions={p.sessions} onSettings={p.onSettings} />
    </nav>
  );
}

/** Barra lateral recolhida: as páginas, uma sigla por tarefa na ordem da árvore e Configurações. */
function SidebarRail(p: Props & { parkedOpen: boolean; now: number }) {
  const tree = sidebarTree(p, p.sessions, false, p.now);
  const groups = [
    ...tree.works.map((g) => ({ label: g.work.key, sessions: sessionsOf(g) })),
    { label: "Outras tarefas", sessions: tree.loose.map((r) => r.session) },
    { label: "Paradas há dias", sessions: p.parkedOpen ? tree.parked : [] },
  ].filter((g) => g.sessions.length > 0);
  return (
    <nav className="sidebar" data-collapsed aria-label="Projetos e sessões">
      <SidebarTop open={false} onToggle={p.onToggle} />
      <button
        type="button"
        className="icon-btn"
        aria-label="Nova tarefa"
        data-tip={`Nova tarefa (${shortcutLabel("T")})`}
        data-tip-side="right"
        onClick={p.onNewTask}
        disabled={p.projects.length === 0}
      >
        <PlusIcon />
      </button>
      <button type="button" className="icon-btn nav-attention" aria-label={p.pending ? `Precisa de você, ${p.pending}` : "Precisa de você"} aria-pressed={p.inboxOpen}
        data-tip={`Precisa de você (${shortcutLabel("E")})`} data-tip-side="right" onClick={p.onInbox}>
        <InboxNavIcon />
        {p.pending > 0 && <span className="nav-count" aria-hidden="true">{p.pending}</span>}
      </button>
      <button type="button" className="icon-btn" aria-label="Quadro" aria-pressed={p.boardOpen} data-tip={`Quadro (${shortcutLabel("B")})`} data-tip-side="right" onClick={p.onBoard}>
        <BoardIcon />
      </button>
      <button type="button" className="icon-btn nav-mrs" aria-label={p.mrsTitle} aria-pressed={p.mrsOpen} data-tip={p.mrsTitle} data-tip-side="right" onClick={p.onMrs}>
        <Brand of={p.mrsMark} />
      </button>
      {p.cardsPage && (
        <button type="button" className="icon-btn nav-cards" aria-label={p.cardsPage.title} aria-pressed={p.cardsPage.open} data-tip={p.cardsPage.title} data-tip-side="right" onClick={p.cardsPage.onToggle}>
          {p.cardsPage.tracker === "ME.PRO" ? <MeMark size={16} /> : <CardNavIcon />}
        </button>
      )}
      <button type="button" className="icon-btn nav-automations" aria-label="Automações" aria-pressed={p.automationsOpen}
        data-tip="Automações" data-tip-side="right" onClick={p.onAutomations}>
        <AutomationIcon />
      </button>
      <div className="rail-scroll">
        {groups.map(({ label, sessions }) => (
          <div key={label} className="rail-group" role="group" aria-label={label}>
            {sessions.map((s) => {
              const state = p.stateOf(s);
              const proj = s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId);
              if (!proj) return null;
              return (
                <button
                  key={s.id}
                  type="button"
                  className="rail-session"
                  aria-current={s.id === p.selectedId ? "page" : undefined}
                  aria-label={`${proj.name} · ${s.title}: ${state.label}`}
                  data-tip={[`${proj.name} · ${s.title}`, state.label].join("\n")}
                  data-tip-side="right"
                  onClick={() => p.onSelect(s.id)}
                >
                  <Monogram project={proj} size={24} />
                  <span className="rail-label mono" aria-hidden="true">{railLabel(s)}</span>
                  {state.icon !== "ready" && <TaskGlyph state={state} />}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <SidebarFoot sessions={p.sessions} rail onSettings={p.onSettings} />
    </nav>
  );
}
