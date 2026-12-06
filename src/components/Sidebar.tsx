import type { Project, Session } from "../types";
import { aggregateLook, LOOK_LABEL, lookOf, needsYou } from "../lib/attention";
import { shortcutLabel } from "../lib/shortcuts";
import { EditIcon, FolderIcon, PlusIcon } from "./Icons";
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
};

export function Sidebar(p: Props) {
  const pending = p.sessions.filter(needsYou).length;
  const visible = p.sessions.filter((s) => p.filter === "all" || needsYou(s));

  return (
    <nav className="sidebar" aria-label="Projetos e sessões">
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
          return (
            <section key={proj.id} className="project" aria-label={proj.name}>
              <header className="project-header" title={proj.path}>
                <Monogram project={proj} />
                <span className="project-name">{proj.name}</span>
                {look && <StatusIcon look={look} label={`${proj.name}: ${LOOK_LABEL[look]}`} />}
                <span className="muted small" aria-label={`${all.length} sessões`}>
                  {all.length}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Nova tarefa em ${proj.name}`}
                  data-tip={`Nova tarefa em ${proj.name}`}
                  onClick={() => p.onNewTaskIn(proj.id)}
                >
                  <PlusIcon />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Editar ${proj.name}`}
                  data-tip="Editar projeto"
                  onClick={() => p.onEditProject(proj.id)}
                >
                  <EditIcon />
                </button>
              </header>
              {shown.map((s) => {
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
