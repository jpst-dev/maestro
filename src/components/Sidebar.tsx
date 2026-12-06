import type { Project, Session } from "../types";
import { aggregateLook, LOOK_LABEL, lookOf, needsYou } from "../lib/attention";
import { shortcutLabel } from "../lib/shortcuts";
import { useState } from "react";
import { ChevronIcon, FolderIcon, PlusIcon } from "./Icons";
import { ProjectMenu } from "./ProjectMenu";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";

export type Filter = "all" | "attention";

type Props = {
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  filter: Filter;
  onFilter: (f: Filter) => void;
  onSelect: (id: string) => void;
  onNewTask: () => void;
  /** Nova tarefa já com o projeto escolhido. */
  onNewTaskIn: (projectId: string) => void;
  onAddProject: () => void;
  onEditProject: (id: string) => void;
  onRevealProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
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

export function Sidebar(p: Props) {
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem("collapsedProjects", JSON.stringify([...next]));
      return next;
    });

  const pending = p.sessions.filter(needsYou).length;
  const visible = p.sessions.filter((s) => p.filter === "all" || needsYou(s));

  if (p.railOnly) return <SidebarRail {...p} />;

  return (
    <nav className="sidebar" aria-label="Projetos e sessões" style={p.width ? { width: p.width } : undefined}>
      <button type="button" className="btn btn-primary" onClick={p.onNewTask} disabled={p.projects.length === 0}>
        <PlusIcon /> Nova tarefa
      </button>

      <div className="segmented" role="group" aria-label="Filtro">
        <button type="button" aria-pressed={p.filter === "all"} onClick={() => p.onFilter("all")}>
          Todas
        </button>
        <button
          type="button"
          aria-pressed={p.filter === "attention"}
          onClick={() => p.onFilter("attention")}
          title={`Sessões que pediram algo ou terminaram e você ainda não viu (${shortcutLabel("E")})`}
        >
          Precisa de você{pending > 0 && <span className="count">{pending}</span>}
        </button>
      </div>

      <div className="project-list">
        {p.filter === "attention" && visible.length === 0 && (
          <p className="muted small empty-filter">Nada esperando por você agora.</p>
        )}
        {p.projects.map((proj) => {
          const all = p.sessions.filter((s) => s.projectId === proj.id);
          const shown = visible.filter((s) => s.projectId === proj.id);
          if (p.filter === "attention" && shown.length === 0) return null;
          const look = aggregateLook(all);
          // No filtro "Precisa de você" o projeto sempre abre.
          const folded = collapsed.has(proj.id) && p.filter === "all";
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
                  <Monogram project={proj} />
                  <span className="project-name">{proj.name}</span>
                  <span className="project-chevron">
                    <ChevronIcon open={!folded} />
                  </span>
                </button>
                {look && <StatusIcon look={look} label={`${proj.name}: ${LOOK_LABEL[look]}`} />}
                <span className="project-actions">
                  <ProjectMenu
                    name={proj.name}
                    sessions={all.length}
                    onEdit={() => p.onEditProject(proj.id)}
                    onReveal={() => p.onRevealProject(proj.id)}
                    onRemove={() => p.onRemoveProject(proj.id)}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Nova tarefa em ${proj.name}`}
                    data-tip={`Nova tarefa em ${proj.name}`}
                    onClick={() => p.onNewTaskIn(proj.id)}
                  >
                    <PlusIcon />
                  </button>
                </span>
                <span className="muted small project-count" aria-label={`${all.length} sessões`}>
                  {all.length > 0 ? all.length : null}
                </span>
              </header>
              {!folded && shown.map((s) => {
                const sLook = lookOf(s);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className="session-row"
                    data-attention={needsYou(s)}
                    aria-current={s.id === p.selectedId ? "page" : undefined}
                    onClick={() => p.onSelect(s.id)}
                  >
                    <span className="session-stripe" style={{ background: proj.color }} aria-hidden="true" />
                    <span className="session-text">
                      <span className="session-title">{s.title}</span>
                      {s.summary && (
                        <span className="session-summary small" title={s.summary}>
                          {s.summary}
                        </span>
                      )}
                      <span className="mono small muted">{s.branch ?? "sem git"}</span>
                    </span>
                    <StatusIcon look={sLook} size={16} label={s.status === "error" && s.error ? s.error : LOOK_LABEL[sLook]} />
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>

      <button type="button" className="btn btn-ghost" onClick={p.onAddProject}>
        <FolderIcon /> Adicionar projeto
      </button>
    </nav>
  );
}

/** Barra lateral recolhida: nova tarefa, uma sigla por sessão e adicionar projeto. */
function SidebarRail(p: Props) {
  return (
    <nav className="sidebar" data-collapsed aria-label="Projetos e sessões">
      <button
        type="button"
        className="icon-btn rail-new"
        aria-label="Nova tarefa"
        data-tip={`Nova tarefa (${shortcutLabel("T")})`}
        data-tip-side="right"
        onClick={p.onNewTask}
        disabled={p.projects.length === 0}
      >
        <PlusIcon />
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
                  aria-current={s.id === p.selectedId ? "page" : undefined}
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
      <button type="button" className="icon-btn" aria-label="Adicionar projeto" data-tip="Adicionar projeto" data-tip-side="right" onClick={p.onAddProject}>
        <FolderIcon />
      </button>
    </nav>
  );
}
