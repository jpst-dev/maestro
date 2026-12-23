import type { Project, Session } from "../types";
import { LOOK_LABEL, lookOf } from "../lib/attention";
import { meproKey } from "../lib/mepro";
import { storyState, type WorkGroup } from "../lib/work";
import { Monogram } from "./Monogram";

/**
 * O PDD como partitura, nos Detalhes da aba maestro: cada história é uma pauta e
 * cada aba é uma nota no estado dela. Clicar numa nota abre a aba.
 */
export function Partitura({ group, projects, onSelect }: { group: WorkGroup; projects: Project[]; onSelect: (id: string) => void }) {
  if (group.stories.length === 0) return <p className="summary-empty">Nenhuma história no ME.PRO ainda.</p>;
  return (
    <div className="score">
      {group.stories.map((h) => {
        const state = storyState(h);
        const meta = state === "open" ? "a abrir" : h.total > 0 ? `dev ${h.done}/${h.total}` : `${h.sessions.length} ${h.sessions.length === 1 ? "aba" : "abas"}`;
        return (
          <section key={h.key} className="score-staff" data-state={state} aria-label={[h.key, h.title].filter(Boolean).join(" · ")}>
            <header className="score-head">
              <span className="score-key mono">{h.key}</span>
              <span className="score-title">{h.title ?? ""}</span>
              <span className="score-meta" title={h.total > 0 ? `${h.done} de ${h.total} tarefas com o dev concluído` : undefined}>{meta}</span>
            </header>
            <div className="score-lines">
              {h.sessions.length === 0 ? (
                <span className="score-empty">Peça ao maestro para abrir as abas desta história</span>
              ) : (
                h.sessions.map((s, i) => <Note key={s.id} session={s} index={i} project={projects.find((p) => p.id === s.projectId)} onSelect={onSelect} />)
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Note({ session, index, project, onSelect }: { session: Session; index: number; project: Project | undefined; onSelect: (id: string) => void }) {
  const look = lookOf(session);
  const key = meproKey(session) ?? session.title;
  return (
    <button type="button" className="score-note" data-look={look} style={{ marginLeft: `${(index % 4) * 6}%` }} onClick={() => onSelect(session.id)} title={`${session.title}\n${LOOK_LABEL[look]}`}>
      <span className="score-dot" aria-hidden="true" />
      <span className="score-label">
        {project && <Monogram project={project} size={14} />}
        <span className="mono">{key}</span>
        <span className="score-look">{LOOK_LABEL[look]}</span>
      </span>
    </button>
  );
}
