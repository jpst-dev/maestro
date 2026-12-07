import { Fragment, useEffect, useRef, useState } from "react";
import type { Limit, Project, Session } from "../types";
import { aggregateLook, latestLimits, LOOK_LABEL, lookOf, needsYou, resetLabel, statusLabel, usageLevel } from "../lib/attention";
import { matchesSearch } from "../lib/search";
import { groupSubtasks } from "../lib/board";
import { isMac, shortcutLabel } from "../lib/shortcuts";
import { EDITION } from "../lib/edition";
import { AttentionIcon, BoardIcon, ChevronIcon, CloseIcon, FolderIcon, GearIcon, NewTaskIcon, PlusIcon, SearchIcon, SidebarIcon } from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";
import logoPersonal from "../../src-tauri/icons/32x32.png";
import logoMe from "../../src-tauri/icons-me/32x32.png";

export type Filter = "all" | "attention";

const LOGO = EDITION.id === "me" ? logoMe : logoPersonal;

type Props = {
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  filter: Filter;
  onFilter: (f: Filter) => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onNewTask: () => void;
  /** Nova tarefa já com o projeto escolhido. */
  onNewTaskIn: (projectId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onRevealProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  /** Quadro aberto no centro. */
  boardOpen: boolean;
  onBoard: () => void;
  onSettings: () => void;
  onToggle: () => void;
  /** Muda a cada atalho de busca: foca o campo. */
  searchSignal: number;
  /** Recolhida: só um trilho com a sigla e o estado de cada sessão. */
  railOnly?: boolean;
  width?: number;
};

/** Projetos com as sessões recolhidas (fica salvo entre aberturas do app). */
function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem("collapsedProjects") ?? "[]"));
  } catch {
    return new Set();
  }
}

/** Topo da barra: botão de recolher (e espaço para os botões do macOS). */
function SidebarTop({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div className="sidebar-top" data-tauri-drag-region data-mac={isMac || undefined}>
      <button
        type="button"
        className="icon-btn"
        aria-label={open ? "Recolher a barra lateral" : "Mostrar a barra lateral"}
        data-tip={`${open ? "Recolher" : "Mostrar"} a barra lateral (${shortcutLabel("L")})`}
        data-tip-side={open ? "below-start" : "right"}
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
  const [query, setQuery] = useState("");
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
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.searchSignal) searchRef.current?.focus();
  }, [p.searchSignal]);

  if (p.railOnly) return <SidebarRail {...p} />;

  const pending = p.sessions.filter(needsYou).length;
  const searching = query.trim() !== "";
  const projectOf = (s: Session) => p.projects.find((x) => x.id === s.projectId);
  const visible = p.sessions.filter((s) => (p.filter === "all" || needsYou(s)) && matchesSearch(s, projectOf(s), query));
  const narrowed = p.filter === "attention" || searching;
  // Subtarefas de uma PI aparecem embaixo da sessão da PI, com a sigla do projeto delas.
  const subtasks = groupSubtasks(visible);
  const nested = new Set([...subtasks.values()].flat().map((s) => s.id));

  const row = (s: Session, child = false) => {
    const proj = projectOf(s);
    return s.id === renaming ? (
      <div key={s.id} className="session-row" data-child={child || undefined} aria-current="page">
        <StatusIcon look={lookOf(s)} size={12} label={statusLabel(s)} />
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
    ) : (
      <button
        key={s.id}
        type="button"
        className="session-row"
        data-child={child || undefined}
        data-attention={needsYou(s)}
        aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
        title={[s.title, s.summary, s.branch, child && proj ? `Subtarefa de ${s.parent} em ${proj.name}` : "", "Duplo clique ou F2 para renomear"].filter(Boolean).join("\n")}
        onClick={() => p.onSelect(s.id)}
        onDoubleClick={() => startRename(s.id)}
        onKeyDown={(e) => e.key === "F2" && startRename(s.id)}
      >
        <StatusIcon look={lookOf(s)} size={12} label={statusLabel(s)} />
        {child && proj && <Monogram project={proj} size={14} />}
        <span className="session-title">{s.title}</span>
        {s.card && <span className="session-key mono">{s.card.key}</span>}
      </button>
    );
  };

  return (
    <nav className="sidebar" aria-label="Projetos e sessões" style={p.width ? { width: p.width } : undefined}>
      <SidebarTop open onToggle={p.onToggle} />
      <div className="sidebar-brand">
        <img src={LOGO} alt="" width={20} height={20} />
        <span>{EDITION.name}</span>
      </div>

      <label className="sidebar-search">
        <SearchIcon />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder="Buscar sessão"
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
        {searching ? (
          <button type="button" className="icon-btn" aria-label="Limpar a busca" onClick={() => setQuery("")}>
            <CloseIcon />
          </button>
        ) : (
          <kbd>{shortcutLabel("K")}</kbd>
        )}
      </label>

      <div className="sidebar-nav">
        <button type="button" className="nav-row" onClick={p.onNewTask} disabled={p.projects.length === 0}>
          <NewTaskIcon /> Nova tarefa <kbd>{shortcutLabel("T")}</kbd>
        </button>
        <button type="button" className="nav-row" aria-pressed={p.boardOpen} onClick={p.onBoard}>
          <BoardIcon /> Quadro <kbd>{shortcutLabel("B")}</kbd>
        </button>
        <button
          type="button"
          className="nav-row"
          aria-pressed={p.filter === "attention"}
          data-tip={`Sessões que pediram algo ou terminaram e você ainda não viu (${shortcutLabel("E")})`}
          data-tip-side="right"
          onClick={() => p.onFilter(p.filter === "all" ? "attention" : "all")}
        >
          <AttentionIcon /> Precisa de você
          {pending > 0 && <span className="nav-count">{pending}</span>}
        </button>
      </div>

      <div className="sidebar-section">
        <span>Projetos</span>
        <button type="button" className="icon-btn" aria-label="Adicionar projeto" data-tip="Adicionar projeto" onClick={p.onAddProject}>
          <PlusIcon />
        </button>
      </div>

      <div className="project-list">
        {narrowed && visible.length === 0 && (
          <p className="muted small empty-filter">{searching ? "Nenhuma sessão com esse nome." : "Nada esperando por você agora."}</p>
        )}
        {p.projects.length === 0 && (
          <button type="button" className="nav-row" onClick={p.onAddProject}>
            <FolderIcon /> Adicionar projeto
          </button>
        )}
        {p.projects.map((proj) => {
          const all = p.sessions.filter((s) => s.projectId === proj.id);
          const shown = visible.filter((s) => s.projectId === proj.id && !nested.has(s.id));
          if (narrowed && shown.length === 0) return null;
          const look = aggregateLook(all);
          // Filtro ou busca sempre mostram as sessões achadas.
          const folded = collapsed.has(proj.id) && !narrowed;
          return (
            <section key={proj.id} className="project" aria-label={proj.name}>
              <header className="project-header" data-folded={folded || undefined}>
                <button
                  type="button"
                  className="project-toggle"
                  aria-expanded={!folded}
                  title={`${proj.path}\n${folded ? "Mostrar" : "Recolher"} as sessões`}
                  onClick={() => toggle(proj.id)}
                >
                  <Monogram project={proj} size={18} />
                  <span className="project-name">{proj.name}</span>
                  <span className="project-chevron">
                    <ChevronIcon open={!folded} />
                  </span>
                </button>
                {folded && look && <StatusIcon look={look} size={12} label={`${proj.name}: ${LOOK_LABEL[look]}`} />}
                <span className="project-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Nova tarefa em ${proj.name}`}
                    data-tip={`Nova tarefa em ${proj.name}`}
                    onClick={() => p.onNewTaskIn(proj.id)}
                  >
                    <PlusIcon />
                  </button>
                  <ProjectMenu
                    name={proj.name}
                    sessions={all.length}
                    onEdit={() => p.onEditProject(proj.id)}
                    onReveal={() => p.onRevealProject(proj.id)}
                    onRemove={() => p.onRemoveProject(proj.id)}
                  />
                </span>
              </header>
              {!folded &&
                shown.map((s) => (
                  <Fragment key={s.id}>
                    {row(s)}
                    {subtasks.get(s.id)?.map((c) => row(c, true))}
                  </Fragment>
                ))}
            </section>
          );
        })}
      </div>

      <SidebarFooter sessions={p.sessions} onSettings={p.onSettings} />
    </nav>
  );
}

/** Anel pequeno de uso do plano, com o detalhe na dica. */
function UsageRing({ label, name, limit }: { label: string; name: string; limit: Limit }) {
  const pct = Math.min(100, Math.max(0, limit.usedPercentage));
  const tip = [`${name}: ${Math.round(pct)}% usado`, resetLabel(limit.resetsAt)].filter(Boolean).join(" · ");
  return (
    <span className="usage-ring" data-level={usageLevel(pct)} data-tip={tip} data-tip-side="above-start" aria-label={tip} role="img">
      <span className="usage-ring-dial" style={{ "--pct": pct } as React.CSSProperties} aria-hidden="true" />
      <span className="usage-ring-label">{label}</span>
      <span className="usage-ring-value">{Math.round(pct)}%</span>
    </span>
  );
}

/** Rodapé: uso do plano (5 horas e semana) e as Configurações só como ícone. */
function SidebarFooter({ sessions, onSettings }: { sessions: Session[]; onSettings: () => void }) {
  const limits = latestLimits(sessions);
  return (
    <div className="sidebar-footer">
      {limits?.fiveHour && <UsageRing label="5 h" name="Limite de 5 horas" limit={limits.fiveHour} />}
      {limits?.sevenDay && <UsageRing label="sem." name="Limite semanal" limit={limits.sevenDay} />}
      <span className="spacer" />
      <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="above-end" onClick={onSettings}>
        <GearIcon />
      </button>
    </div>
  );
}

/** Barra lateral recolhida: nova tarefa, quadro, uma sigla por sessão e configurações. */
function SidebarRail(p: Props) {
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
        <NewTaskIcon />
      </button>
      <button type="button" className="icon-btn" aria-label="Quadro" aria-pressed={p.boardOpen} data-tip={`Quadro (${shortcutLabel("B")})`} data-tip-side="right" onClick={p.onBoard}>
        <BoardIcon />
      </button>
      {p.projects.map((proj) => {
        const own = p.sessions.filter((s) => s.projectId === proj.id && (p.filter === "all" || needsYou(s)));
        if (own.length === 0) return null;
        return (
          <div key={proj.id} className="rail-group" role="group" aria-label={proj.name}>
            {own.map((s) => {
              const look = lookOf(s);
              return (
                <button
                  key={s.id}
                  type="button"
                  className="rail-session"
                  aria-current={s.id === p.selectedId && !p.boardOpen ? "page" : undefined}
                  aria-label={`${proj.name} · ${s.title}: ${LOOK_LABEL[look]}`}
                  data-tip={`${proj.name} · ${s.title}`}
                  data-tip-side="right"
                  onClick={() => p.onSelect(s.id)}
                >
                  <Monogram project={proj} size={24} />
                  {look !== "ready" && <StatusIcon look={look} size={12} label="" />}
                </button>
              );
            })}
          </div>
        );
      })}
      <span className="spacer" />
      <button type="button" className="icon-btn" aria-label="Configurações" data-tip="Configurações" data-tip-side="right" onClick={p.onSettings}>
        <GearIcon />
      </button>
    </nav>
  );
}
