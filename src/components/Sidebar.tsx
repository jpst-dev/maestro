import type { Project, Session } from "../types";
import { CloseIcon, FolderIcon, PlusIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { StatusBadge } from "./StatusBadge";

type Props = {
  projects: Project[];
  sessions: Session[];
  selectedId: string | null;
  filter: "all" | "waiting";
  onFilter: (f: "all" | "waiting") => void;
  onSelect: (id: string) => void;
  onNewTask: () => void;
  onAddProject: () => void;
  onRemoveProject: (id: string) => void;
};

export function Sidebar(p: Props) {
  const waiting = p.sessions.filter((s) => s.status === "waiting").length;
  const visible = p.sessions.filter((s) => p.filter === "all" || s.status === "waiting");

  return (
    <nav className="sidebar" aria-label="Projetos e sessões">
      <button type="button" className="btn btn-primary" onClick={p.onNewTask} disabled={p.projects.length === 0}>
        <PlusIcon /> Nova tarefa
      </button>

      <div className="segmented" role="group" aria-label="Filtro">
        <button type="button" aria-pressed={p.filter === "all"} onClick={() => p.onFilter("all")}>
          Todas
        </button>
        <button type="button" aria-pressed={p.filter === "waiting"} onClick={() => p.onFilter("waiting")}>
          Esperando você ({waiting})
        </button>
      </div>

      <div className="project-list">
        {p.projects.map((proj) => {
          const all = p.sessions.filter((s) => s.projectId === proj.id);
          const shown = visible.filter((s) => s.projectId === proj.id);
          if (p.filter === "waiting" && shown.length === 0) return null;
          return (
            <section key={proj.id} className="project" aria-label={proj.name}>
              <header className="project-header" title={proj.path}>
                <Monogram project={proj} />
                <span className="project-name">{proj.name}</span>
                <span className="muted small">{all.length}</span>
                {all.length === 0 && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remover ${proj.name}`}
                    onClick={() => p.onRemoveProject(proj.id)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </header>
              {shown.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="session-row"
                  aria-current={s.id === p.selectedId ? "page" : undefined}
                  onClick={() => p.onSelect(s.id)}
                >
                  <span className="session-stripe" style={{ background: proj.color }} aria-hidden="true" />
                  <span className="session-text">
                    <span className="session-title">{s.title}</span>
                    <span className="mono small muted">{s.branch ?? "sem git"}</span>
                  </span>
                  <StatusBadge status={s.status} />
                </button>
              ))}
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
