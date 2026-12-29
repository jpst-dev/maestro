import { useLayoutEffect, useRef, useState } from "react";
import { isCodex } from "../lib/codex";
import type { Project, Session } from "../types";
import { statusLabel } from "../lib/attention";
import { glanceOf, railLabel } from "../lib/glance";
import { useNow } from "../lib/useNow";
import { revealPath, sidebarSummary, sidebarTree, type SidebarGroup, type SidebarMode, type SidebarTree } from "../lib/sidebar";
import type { WorkGroup } from "../lib/work";
import type { TaskState } from "../lib/taskState";
import { MAESTRO_PROJECT } from "../lib/maestro";
import { splitTags, taskTitle } from "../lib/projects";
import { taskKey, type MeproCard } from "../lib/mepro";
import { isMac, shortcutLabel } from "../lib/shortcuts";
import { EDITION } from "../lib/edition";
import { ActionMenu, ContextMenu, type MenuItem } from "./ActionMenu";
import { Brand, MeMark } from "./Brand";
import { PickMenu } from "./PickMenu";
import {
  AutomationIcon, BoardIcon, BranchIcon, BugIcon, CardNavIcon, ChatIcon, ChevronIcon, DropdownIcon,
  EditIcon, FailIcon, FolderIcon, FolderOpenIcon, FoldGroupsIcon, InboxNavIcon, LocateIcon, PauseIcon,
  PddIcon, PlusIcon, SearchIcon, SidebarIcon, SidebarPermissionIcon, SidebarQuestionIcon, SidebarReadyIcon,
  UnfoldGroupsIcon,
} from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { TaskGlyph } from "./TaskGlyph";
import { LOGO } from "../lib/logo";

type Props = {
  readNotice?: React.ReactNode;
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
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
  reviewLabel?: (id: string) => string | null;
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
  automationsPaused?: boolean;
  onAutomations: () => void;
  boardOpen: boolean;
  onBoard: () => void;
  onToggle: () => void;
  onRenameExpand: (expanded: boolean) => void;
  renameExpanded?: boolean;
  /** Abre a busca do app (Ctrl+K). */
  onSearch: () => void;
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
};

/** O maestro parado diz quantas tarefas coordena; fora disso, o que está fazendo. */
function maestroBrief(g: WorkGroup, state: TaskState): string {
  if (state.situation !== "idle") return state.brief;
  const n = g.direct.length + g.stories.reduce((t, h) => t + h.sessions.length, 0);
  return n === 0 ? "Nenhuma tarefa aberta" : n === 1 ? "Coordena 1 tarefa" : `Coordena ${n} tarefas`;
}

const sidebarIcons: Partial<Record<TaskState["icon"], typeof ChatIcon>> = {
  comments: ChatIcon, failed: FailIcon, permission: SidebarPermissionIcon,
  question: SidebarQuestionIcon, ready: SidebarReadyIcon,
};

function SidebarGlyph({ state }: { state: TaskState }) {
  const Icon = sidebarIcons[state.icon];
  return Icon
    ? <span className="task-glyph" data-tone={state.tone} data-icon={state.icon} aria-hidden="true"><Icon /></span>
    : <TaskGlyph state={state} />;
}

function ProjectMark({ project, rail = false }: { project: Project; rail?: boolean }) {
  const color = project === MAESTRO_PROJECT ? (rail ? "#c4b5fd" : "var(--accent)") : project.color;
  return <span aria-hidden="true" className="sidebar-mark" style={{ "--project-color": color } as React.CSSProperties}>{project.mono}</span>;
}

function focusRow(id: string, group = false) {
  const key = group ? "data-group" : "data-session";
  const el = document.querySelector<HTMLElement>(`.sidebar [${key}="${CSS.escape(id)}"]`);
  el?.scrollIntoView({ block: "nearest" });
  el?.focus({ preventScroll: true });
}

function navigate(e: React.KeyboardEvent<HTMLElement>) {
  const el = e.target as HTMLElement;
  const selector = ".tree-node, button.session-row, .tree-more, .rail-session, .project-list button.tree-heading";
  if (!el.matches(selector) || e.altKey || e.ctrlKey || e.metaKey) return;
  if (el.hasAttribute("aria-expanded") && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
    e.preventDefault();
    if ((e.key === "ArrowRight") !== (el.getAttribute("aria-expanded") === "true")) el.click();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const i = rows.indexOf(el);
  const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
  rows[next]?.focus();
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
  const [mode, setMode] = useState<SidebarMode>(EDITION.mepro ? "work" : "project");
  const now = useNow();
  const tree = sidebarTree(p, now, mode);
  const { groups, parked } = tree;
  const save = (next: Set<string>) => {
    setCollapsed(next);
    localStorage.setItem("collapsedProjects", JSON.stringify([...next]));
  };
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (!next.delete(id)) next.add(id);
    save(next);
  };
  const locate = (id: string) => {
    save(revealPath(tree, id, collapsed));
    requestAnimationFrame(() => focusRow(id));
  };
  const shut = groups.every(g => collapsed.has(g.key));
  const foldAll = () => {
    const next = new Set(collapsed);
    for (const g of groups) {
      if (shut) next.delete(g.key);
      else next.add(g.key);
    }
    save(next);
  };
  const foldLabel = shut ? "Expandir grupos" : "Recolher grupos";
  const showProject = (id: string) => {
    const key = "p:" + id;
    const next = new Set(collapsed);
    next.delete(key);
    next.delete("open:projects");
    save(next);
    setMode("project");
    requestAnimationFrame(() => focusRow(key, true));
  };
  // A árvore desmonta ao passar para o trilho. O rascunho continua vinculado à sessão.
  const [renaming, setRenaming] = useState<{ id: string; title: string; restored?: boolean; paused?: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!p.railOnly || !renaming || renaming.paused) return;
    if (!renaming.restored) setRenaming({ ...renaming, restored: true });
    // Se a pessoa voltou à conversa, só retomar a edição com outro F2.
    const pause = (e: FocusEvent) => {
      if (e.target instanceof Element && !e.target.closest(".sidebar")) {
        setRenaming(prev => prev && { ...prev, paused: true });
      }
    };
    document.addEventListener("focusin", pause);
    return () => document.removeEventListener("focusin", pause);
  }, [p.railOnly, renaming]);
  const restoreRow = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (renaming || !restoreRow.current) return;
    focusRow(restoreRow.current);
    restoreRow.current = null;
  }, [renaming]);
  const startRename = (id: string) => {
    const session = p.sessions.find(s => s.id === id);
    if (!session || session.kind === "maestro") return;
    if (p.railOnly) {
      save(revealPath(tree, id, collapsed));
      p.onRenameExpand(true);
    }
    setRenaming(prev => prev?.id === id ? { ...prev, paused: false } : { id, title: session.title });
  };
  // O blur vem antes do clique. Manter o alvo no lugar até soltar o ponteiro,
  // mesmo que a pessoa segure o botão por vários quadros.
  const renamePress = useRef<"down" | "closing" | null>(null);
  useLayoutEffect(() => {
    if (!p.renameExpanded) return;
    let frame = 0;
    const down = () => { renamePress.current = "down"; };
    const release = () => {
      if (renamePress.current === "closing") frame = requestAnimationFrame(() => p.onRenameExpand(false));
      renamePress.current = null;
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      cancelAnimationFrame(frame);
      renamePress.current = null;
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, [p.renameExpanded, p.onRenameExpand]);
  const finishRename = (id: string, title: string, key?: "Enter" | "Escape" | "Tab") => {
    if (key) restoreRow.current = id;
    if ((key === "Enter" || (key !== "Escape" && !renaming?.restored)) && title.trim()) p.onRename(id, title.trim());
    setRenaming(null);
    if (!key && renamePress.current === "down") renamePress.current = "closing";
    else p.onRenameExpand(false);
  };
  const [menuAt, setMenuAt] = useState<{ id: string; x: number; y: number } | null>(null);

  const projectOf = (s: Session) => (s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId));

  const folded = (key: string) => collapsed.has(key);
  const parkedOpen = collapsed.has("open:parked");
  const projectsOpen = collapsed.has("open:projects");

  /** Renomear (só aqui na lateral, onde o nome é editado) + as opções do cabeçalho. */
  const sessionItems = (s: Session): MenuItem[] => [
    ...(s.kind === "maestro" ? [] : [{ icon: <EditIcon />, label: "Renomear", hint: "F2", onClick: () => startRename(s.id) }]),
    ...p.menuFor(s),
  ];

  const menu = (s: Session) => menuAt?.id === s.id && (
    <ContextMenu label="Opções da sessão" items={sessionItems(s)} at={menuAt} onClose={() => setMenuAt(null)} />
  );
  const events = (s: Session) => ({
    "data-session": s.id,
    onClick: () => p.onSelect(s.id),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        startRename(s.id);
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      setMenuAt({ id: s.id, x: e.clientX, y: e.clientY });
    },
  });

  if (p.railOnly) return <SidebarRail {...p} parkedOpen={parkedOpen} tree={tree} events={events} menu={menu} />;

  /** Tarefa em duas linhas: o título e, embaixo, o número do card e como ela está. */
  const row = (s: Session, work?: WorkGroup, showProjectMark = true) => {
    const proj = projectOf(s);
    const state = p.stateOf(s);
    const maestro = s.kind === "maestro";
    const title = !maestro ? taskTitle(s, p.cards, proj?.name) : work ? "Maestro" : `Maestro do ${s.work?.key ?? "PDD"}`;
    const glyph = <SidebarGlyph state={state} />;
    if (s.id === renaming?.id && !renaming.paused) return (
      <div key={s.id} className="session-row" aria-current={s.id === p.selectedId ? "page" : undefined}>
        {glyph}
        <input
          className="session-title"
          autoFocus
          value={renaming.title}
          onChange={e => setRenaming({ ...renaming, title: e.currentTarget.value })}
          aria-label="Nome da sessão"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => finishRename(s.id, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Escape" || (p.renameExpanded && e.key === "Tab")) {
              e.preventDefault();
              e.stopPropagation();
              finishRename(s.id, e.currentTarget.value, e.key);
            }
          }}
        />
      </div>
    );
    const { age } = glanceOf(s, now);
    const { name, tags } = splitTags(title);
    const key = taskKey(s);
    const how = work && maestro && state.situation === "idle" ? maestroBrief(work, state) : state.situation === "idle" ? statusLabel(s) : state.label;
    return (
      <div key={s.id} className="session-row-wrap">
        <button
          type="button"
          className="session-row"
          data-kind={maestro ? "maestro" : undefined}
          data-lead={maestro && !!work || undefined}
          aria-current={s.id === p.selectedId ? "page" : undefined}
          aria-label={[name, tags, key, proj?.name, how].filter(Boolean).join(" · ")}
          title={[s.title, age ? `${how} · ${age}` : how, s.summary, s.branch, proj?.name].filter(Boolean).join("\n")}
          {...events(s)}
          onDoubleClick={() => startRename(s.id)}
        >
          {glyph}
          <span className="session-main">
            <span className="session-name"><span className="session-title">{name}</span>{tags && <span className="session-tags">{tags}</span>}</span>
            {maestro && work ? <span className="session-coord">Coordenação</span> : <span className="session-sub">
              {!maestro && <span className="session-key">{key ?? "Sem card"}</span>}
              {isCodex(s) && <span className="session-agent">Codex</span>}
              <span className="session-brief" data-tone={state.tone}>{state.brief}</span>
            </span>}
          </span>
          {!maestro && proj && showProjectMark && <ProjectMark project={proj} />}
        </button>
        <span className="session-actions">
          <ActionMenu label="Opções da sessão" tip="Opções da sessão" items={sessionItems(s)} />
        </span>
        {menu(s)}
      </div>
    );
  };

  const summary = (items: Session[], closed: boolean, label: string) => {
    const { total, holds, pending, errors, attention } = sidebarSummary(items, p.selectedId, p.stateOf);
    const count = plural(total, "sessão", "sessões");
    const requests = plural(pending, "precisa de você", "precisam de você");
    const failures = plural(errors, "erro", "erros");
    const name = [label, count, closed && holds && "Contém a sessão atual", closed && pending && requests, closed && errors && failures].filter(Boolean).join(" · ");
    return {
      attrs: { "aria-expanded": !closed, "aria-label": name, "data-holds": (closed && holds) || undefined, title: name },
      count,
      badge: closed && pending + errors > 0 && (
        <span className="tree-count" aria-hidden="true" data-error={errors > 0 && !attention || undefined}>{pending + errors}</span>
      ),
    };
  };

  const needsMonograms = (items: Session[]) => items.length === 1 || new Set(items.map(s => s.projectId)).size > 1;
  const group = ({ key: groupKey, label: title, sessions, work: g, project, nested }: SidebarGroup) => {
    const fold = folded(groupKey);
    if (!g) {
      const info = summary(sessions, fold, title);
      return (
        <section key={groupKey} className="work-group" aria-label={title}>
          <button type="button" className="tree-node project-toggle" data-group={groupKey} {...info.attrs} onClick={() => toggle(groupKey)}>
            <ChevronIcon open={!fold} />
            {project ? <ProjectMark project={project} /> : <FolderIcon />}
            <span className="work-name">
              <span className="work-title">{title}</span>
              {fold && <span className="work-kind">{info.count}</span>}
            </span>
            {info.badge}
            {!fold && project && <span className="tree-total">{sessions.length}</span>}
          </button>
          {!fold && <div className="work-kids">{sessions.map(s => nested?.has(s.id)
            ? <div key={s.id} className="subtask">{row(s)}</div>
            : row(s, undefined, !project))}</div>}
        </section>
      );
    }
    const { key, kind } = g.work;
    const type = kind === "pdd" ? "PDD" : "Bug";
    const label = [type, key, g.title && `· ${g.title}`].filter(Boolean).join(" ");
    const info = summary(sessions, fold, label);
    const directMarks = needsMonograms(g.direct);
    return (
      <section key={key} className="work-group" data-work={kind} aria-label={label}>
        <button type="button" className="tree-node work-toggle" {...info.attrs} onClick={() => toggle(`w:${key}`)}>
          <ChevronIcon open={!fold} />
          {kind === "pdd" ? <PddIcon /> : <BugIcon />}
          <span className="work-name">
            <span className="work-title">{g.title ?? key}</span>
            <span className="work-kind">{type} {key}{fold && ` · ${info.count}`}</span>
          </span>
          {info.badge}
        </button>
        {!fold && (
          <div className="work-kids">
            {g.maestro
              ? row(g.maestro, g)
              : kind === "pdd" && (
                <button type="button" className="tree-more" onClick={() => p.onOpenMaestro(key)} title={`Abrir a aba maestro de ${key}`}>
                  <PlusIcon /> Abrir o maestro
                </button>
              )}
            {g.stories.map((h) => {
              const hFold = folded(`h:${h.key}`);
              const hLabel = [`História ${h.key}`, h.title].filter(Boolean).join(" · ");
              const story = summary(h.sessions, hFold, hLabel);
              const marks = needsMonograms(h.sessions);
              return (
                <div key={h.key} className="tree-story" role="group" aria-label={hLabel}>
                  <button type="button" className="tree-node story-toggle" {...story.attrs} onClick={() => toggle(`h:${h.key}`)}>
                    <ChevronIcon open={!hFold} />
                    <span className="story-title">{h.title ?? h.key}</span>
                    {h.title && <span className="story-key">{h.key}</span>}
                    {hFold && <span className="tree-total">{h.sessions.length}</span>}
                    {story.badge}
                  </button>
                  {!hFold && (
                    <div className="story-kids">
                      {h.sessions.map((s) => row(s, undefined, marks))}
                      {h.toOpen > 0 && (
                        <button type="button" className="tree-more" onClick={() => p.onOpenMaestro(key, h.key)} title={`Leva o pedido à conversa do maestro de ${key}`}>
                          <PlusIcon /> {h.split ? "Dividir em tarefas" : plural(h.toOpen, "tarefa para abrir", "tarefas para abrir")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {g.direct.map((s) => row(s, undefined, directMarks))}
          </div>
        )}
      </section>
    );
  };

  return (
    <nav onKeyDown={navigate} className="sidebar" aria-label="Projetos e sessões" style={p.width ? { width: p.width } : undefined}>
      <SidebarTop open onToggle={p.onToggle} />

      <div className="sidebar-quick">
        <button type="button" className="btn btn-primary nav-new" aria-label="Nova tarefa" data-tip={`Nova tarefa (${shortcutLabel("T")})`} data-tip-side="below-start" onClick={p.onNewTask} disabled={p.projects.length === 0}>
          <PlusIcon /> <span>Nova tarefa</span>
        </button>
        <button type="button" className="btn btn-quiet sidebar-search" aria-label="Buscar" aria-haspopup="dialog" data-tip="Buscar tarefa, MR, card ou ação" onClick={p.onSearch}>
          <SearchIcon /> <span>Buscar</span> <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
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
          data-tip={p.boardOpen ? "Fechar Tarefas e voltar à tarefa aberta" : `Todas as tarefas por etapa da entrega (${shortcutLabel("B")})`}
          data-tip-side="right"
          onClick={p.onBoard}
        >
          <BoardIcon /> Tarefas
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
          {p.automationsPaused && <span className="nav-paused"><PauseIcon /> pausadas</span>}
        </button>
      </div>

      <div className="session-tools">
        <strong>Sessões</strong>
        {EDITION.mepro && (
          <PickMenu label="Agrupar sessões" tip="Agrupar sessões" value={mode}
            onPick={(id) => setMode(id === "project" ? "project" : "work")}
            options={[{ id: "work", label: "PDD e bug", icon: <PddIcon /> }, { id: "project", label: "Projeto", icon: <FolderIcon /> }]}>
            <span className="sr-only">Agrupar sessões por </span>{mode === "work" ? "PDD e bug" : "Projeto"}
          </PickMenu>
        )}
        <button type="button" className="icon-btn" aria-label="Localizar sessão atual" data-tip="Localizar sessão atual"
          disabled={!p.selectedId} onClick={() => p.selectedId && locate(p.selectedId)}><LocateIcon /></button>
        <button type="button" className="icon-btn" aria-label={foldLabel} data-tip={foldLabel}
          disabled={!groups.length} onClick={foldAll}>{shut ? <UnfoldGroupsIcon /> : <FoldGroupsIcon />}</button>
      </div>
      <div className="project-list">
        {p.readNotice}
        {p.sessions.length === 0 && p.projects.length > 0 && <p className="muted small empty-filter">Nenhuma tarefa aberta.</p>}
        {groups.map(group)}
        {parked.length > 0 && (
          <section className="tree-section">
            <button type="button" className="tree-heading" aria-expanded={parkedOpen} onClick={() => toggle("open:parked")}>
              <ChevronIcon open={parkedOpen} /> {plural(parked.length, "parada há dias", "paradas há dias")}
            </button>
            {parkedOpen && parked.map((s) => row(s))}
          </section>
        )}
      </div>
      <div className="sidebar-projects">
        {p.projects.length === 0 ? (
          <button type="button" className="nav-row" onClick={p.onAddProject}>
            <FolderIcon /> Adicionar projeto
          </button>
        ) : (
          <section className="tree-section" aria-label="Projetos">
            <div className="projects-head">
              <button type="button" className="tree-heading" aria-expanded={projectsOpen} onClick={() => toggle("open:projects")}>
                <FolderOpenIcon /> Projetos <span className="tree-total">{p.projects.length}</span> <DropdownIcon />
              </button>
            </div>
            {projectsOpen && p.projects.map((proj) => (
              <div key={proj.id} className="project-row" title={proj.path}>
                <ProjectMark project={proj} />
                {p.sessions.some(s => s.projectId === proj.id && !parked.includes(s))
                  ? <button type="button" className="project-name" aria-label={`Ver sessões de ${proj.name}`} onClick={() => showProject(proj.id)}>{proj.name}</button>
                  : <span className="project-name">{proj.name}</span>}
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
            {projectsOpen && <button type="button" className="tree-heading" onClick={p.onAddProject}><PlusIcon /> Adicionar projeto</button>}
          </section>
        )}
      </div>
    </nav>
  );
}

/** Barra lateral recolhida: as páginas e uma sigla por tarefa na ordem da árvore. */
function SidebarRail(p: Props & {
  parkedOpen: boolean;
  tree: SidebarTree;
  events: (s: Session) => React.ButtonHTMLAttributes<HTMLButtonElement>;
  menu: (s: Session) => React.ReactNode;
}) {
  const groups = [...p.tree.groups];
  if (p.parkedOpen && p.tree.parked.length) groups.push({ key: "parked", label: "Paradas há dias", sessions: p.tree.parked });
  useLayoutEffect(() => {
    document.querySelector('.rail-session[aria-current]')?.scrollIntoView({ block: "nearest" });
  }, [p.selectedId]);
  return (
    <nav onKeyDown={navigate} className="sidebar" data-collapsed aria-label="Projetos e sessões">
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
      <button type="button" className="icon-btn" aria-label="Buscar" aria-haspopup="dialog" data-tip={`Buscar (${shortcutLabel("K")})`} data-tip-side="right" onClick={p.onSearch}>
        <SearchIcon />
      </button>
      <button type="button" className="icon-btn nav-attention" aria-label={p.pending ? `Precisa de você, ${p.pending}` : "Precisa de você"} aria-pressed={p.inboxOpen}
        data-tip={`Precisa de você (${shortcutLabel("E")})`} data-tip-side="right" onClick={p.onInbox}>
        <InboxNavIcon />
        {p.pending > 0 && <span className="nav-count" aria-hidden="true">{p.pending}</span>}
      </button>
      <button type="button" className="icon-btn" aria-label="Tarefas" aria-pressed={p.boardOpen} data-tip={`Tarefas (${shortcutLabel("B")})`} data-tip-side="right" onClick={p.onBoard}>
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
      <button type="button" className="icon-btn nav-automations" aria-label={p.automationsPaused ? "Automações, pausadas" : "Automações"} aria-pressed={p.automationsOpen}
        data-tip={p.automationsPaused ? "Automações pausadas" : "Automações"} data-tip-side="right" onClick={p.onAutomations}>
        {p.automationsPaused ? <PauseIcon /> : <AutomationIcon />}
      </button>
      <div className="rail-scroll">
        {groups.map(({ key, label, sessions }) => (
          <div key={key} className="rail-group" role="group" aria-label={label}>
            {sessions.map((s) => {
              const state = p.stateOf(s);
              const proj = s.kind === "maestro" ? MAESTRO_PROJECT : p.projects.find((x) => x.id === s.projectId);
              const title = taskTitle(s, p.cards, proj?.name);
              const { name, tags } = splitTags(title);
              const detail = [taskKey(s), proj?.name, p.reviewLabel?.(s.id)].filter(Boolean).join(" · ");
              const tip = [title, detail, state.label, s.branch].filter(Boolean).join("\n");
              return (
                <div key={s.id}>
                  <button
                    {...p.events(s)}
                    type="button"
                    className="rail-session"
                    aria-current={s.id === p.selectedId ? "page" : undefined}
                    aria-label={`${proj?.name ?? "Projeto indisponível"} · ${s.title}: ${state.label}`}
                    aria-description={tip}
                    data-tip={tip}
                    data-tip-side="right"
                  >
                    {proj ? <ProjectMark project={proj} rail /> : <FolderIcon />}
                    <span className="rail-label mono" aria-hidden="true">{railLabel(s)}</span>
                    <SidebarGlyph state={state} />
                    <span hidden data-tip-content>
                      <span className="rail-preview">
                        <span><SidebarGlyph state={state} /><strong>{name}</strong>{tags && <b>{tags}</b>}</span>
                        {detail && <small>{detail}</small>}
                        <span className="rail-status">{state.label}</span>
                        {s.branch && <small><BranchIcon />{s.branch}</small>}
                      </span>
                    </span>
                  </button>
                  {p.menu(s)}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}
