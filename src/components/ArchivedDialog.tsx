import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project } from "../types";
import { archiveGroup, cleanupText, filterArchived, type ArchivedSession } from "../lib/archive";
import { Monogram } from "./Monogram";
import { CloseIcon, LinkIcon } from "./Icons";
import { formatTempo } from "../lib/worktime";

type Props = {
  list: ArchivedSession[];
  projects: Project[];
  onForget: (id: string) => void;
  /** Abre o histórico observado da sessão; `undefined` quando ela não tem mais fatos guardados. */
  onHistory: (id: string) => (() => void) | undefined;
  onClose: () => void;
};

/** Sessões arquivadas depois do merge: busca, PR e card a um clique. */
export function ArchivedDialog({ list, projects, onForget, onHistory, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => ref.current?.showModal(), []);

  const found = filterArchived(list, query);
  const groups: [string, ArchivedSession[]][] = [];
  for (const a of found) {
    const g = archiveGroup(a.archivedAt);
    const last = groups[groups.length - 1];
    if (last?.[0] === g) last[1].push(a);
    else groups.push([g, [a]]);
  }

  return (
    <dialog ref={ref} className="dialog dialog-scroll archived-dialog" onClose={onClose} aria-label="Sessões arquivadas">
      <div className="archived-head">
        <h2>Arquivadas</h2>
        <span className="board-count">{list.length}</span>
        <span className="spacer" />
        <button type="button" className="icon-btn" aria-label="Fechar" data-tip="Esc" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      {list.length === 0 ? (
        <p className="muted">
          Nada arquivado ainda. Quando o PR de uma sessão entra, “Arquivar e limpar” aparece no cartão do Quadro e no menu “…” da sessão.
        </p>
      ) : (
        <>
          <input className="archived-search" type="search" placeholder="Buscar por título, card, branch ou PR" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          {found.length === 0 && <p className="muted">Nenhuma sessão arquivada com “{query.trim()}”.</p>}
          {groups.map(([label, items]) => (
            <section key={label} className="archived-group">
              <h3 className="archived-label">{label}</h3>
              {items.map((a) => {
                const project = projects.find((p) => p.id === a.projectId);
                const showHistory = onHistory(a.id);
                const time = new Date(a.archivedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
                const meta = [a.branch, a.workedMs ? `${formatTempo(Math.round(a.workedMs / 60_000))} de Claude` : null, `arquivada ${time}`].filter(Boolean).join(" · ");
                return (
                  <article key={a.id} className="archived-row">
                    {project ? <Monogram project={project} size={16} /> : <span className="archived-mono mono">{a.projectName.slice(0, 2).toUpperCase()}</span>}
                    <div className="archived-main">
                      <span className="archived-title" title={a.title}>
                        {a.title}
                      </span>
                      {a.summary && <span className="archived-summary">{a.summary}</span>}
                      <span className="archived-meta mono small">{meta}</span>
                      <span className="archived-meta small" data-kept={a.note ? true : undefined} title={a.note ?? undefined}>
                        {a.note ? `${cleanupText(a)} (${a.note})` : cleanupText(a)}
                      </span>
                    </div>
                    <div className="archived-links">
                      {showHistory && (
                        <button type="button" className="btn btn-ghost btn-small" onClick={showHistory} data-tip="O que o Maestro viu mudar nesta sessão">
                          Histórico
                        </button>
                      )}
                      {a.pr && (
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => openUrl(a.pr!.url)} data-tip={a.pr.title}>
                          <LinkIcon />
                          {a.pr.kind} {a.pr.ref}
                        </button>
                      )}
                      {a.card && (
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => openUrl(a.card!.url)} data-tip={a.card.tracker === "jira" ? "Abrir a issue no Jira" : "Abrir o card no ME.PRO"}>
                          <LinkIcon />
                          {a.card.key}
                        </button>
                      )}
                      <button type="button" className="icon-btn archived-forget" aria-label={`Tirar “${a.title}” da lista`} data-tip="Tirar da lista" onClick={() => onForget(a.id)}>
                        <CloseIcon />
                      </button>
                    </div>
                  </article>
                );
              })}
            </section>
          ))}
        </>
      )}
    </dialog>
  );
}
