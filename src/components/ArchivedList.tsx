import { openUrl } from "@tauri-apps/plugin-opener";
import { cleanupText, type ArchivedSession } from "../lib/archive";
import { formatTempo } from "../lib/worktime";
import type { Project } from "../types";
import { CloseIcon, LinkIcon } from "./Icons";
import { Monogram } from "./Monogram";

export type ArchivedActions = {
  onForget: (id: string) => void;
  /** Abre o histórico observado da tarefa; `undefined` quando ela não tem mais fatos guardados. */
  onHistory: (id: string) => (() => void) | undefined;
};

/** Tarefas arquivadas depois do merge, por projeto: MR, card e histórico a um clique. */
export function ArchivedList({ list, projects, onForget, onHistory }: ArchivedActions & { list: ArchivedSession[]; projects: Project[] }) {
  // Projeto que já saiu do app continua com o nome que tinha.
  const groups = [...new Set(list.map((a) => a.projectId))].map((id) => ({ id, project: projects.find((p) => p.id === id), items: list.filter((a) => a.projectId === id) }));
  const place = (id: string) => { const at = projects.findIndex((p) => p.id === id); return at < 0 ? projects.length : at; };
  return groups.sort((a, b) => place(a.id) - place(b.id)).map(({ id, project, items }) => {
    const name = project?.name ?? items[0].projectName;
    return (
      <section key={id} aria-label={name}>
        <header className="task-group">{project && <Monogram project={project} size={20} />}<h2>{name}</h2><span className="task-count">{items.length}</span></header>
        {items.map((a) => {
          const showHistory = onHistory(a.id);
          const time = new Date(a.archivedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
          const meta = [a.branch, a.workedMs ? `${formatTempo(Math.round(a.workedMs / 60_000))} de Claude` : null, `arquivada ${time}`].filter(Boolean).join(" · ");
          return (
            <article key={a.id} className="archived-row" data-anchor={`archive:${a.id}`}>
              <div className="archived-main">
                <span className="archived-title" title={a.title}>{a.title}</span>
                {a.summary && <span className="archived-summary">{a.summary}</span>}
                <span className="archived-meta mono small">{meta}</span>
                <span className="archived-meta small" data-kept={a.note ? true : undefined} title={a.note ?? undefined}>{a.note ? `${cleanupText(a)} (${a.note})` : cleanupText(a)}</span>
              </div>
              <div className="archived-links">
                {showHistory && <button type="button" className="btn btn-ghost btn-small" onClick={showHistory} data-tip="O que o Maestro viu mudar nesta tarefa">Histórico</button>}
                {a.pr && <button type="button" className="btn btn-ghost btn-small" onClick={() => void openUrl(a.pr!.url)} data-tip={a.pr.title}><LinkIcon />{a.pr.kind} {a.pr.ref}</button>}
                {a.card && <button type="button" className="btn btn-ghost btn-small" onClick={() => void openUrl(a.card!.url)} data-tip={a.card.tracker === "jira" ? "Abrir a issue no Jira" : "Abrir o card no ME.PRO"}><LinkIcon />{a.card.key}</button>}
                <button type="button" className="icon-btn archived-forget" aria-label={`Tirar “${a.title}” da lista`} data-tip="Tirar da lista" onClick={() => onForget(a.id)}><CloseIcon /></button>
              </div>
            </article>
          );
        })}
      </section>
    );
  });
}
