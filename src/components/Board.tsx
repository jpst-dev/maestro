import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { LOOK_LABEL, lookOf } from "../lib/attention";
import { changesReason, STAGES, stageOf, type MrState, type Stage } from "../lib/board";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";

type Props = {
  projects: Project[];
  sessions: Session[];
  mrs: Record<string, MrState>;
  connected: boolean;
  updatedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onConnect: () => void;
};

const mrOf = (state: MrState | undefined) => (state && "mr" in state ? state.mr : null);

/** Sessões em colunas por estágio do MR no GitLab. */
export function Board(p: Props) {
  const byStage = (stage: Stage) => p.sessions.filter((s) => stageOf(mrOf(p.mrs[s.id])) === stage);
  const time = p.updatedAt ? new Date(p.updatedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : null;

  return (
    <div className="board">
      <div className="board-bar">
        <h1>Quadro</h1>
        <span className="muted small">
          {p.connected ? (time ? `Atualizado às ${time}, a cada minuto` : "Buscando os MRs…") : "Sem GitLab: as sessões ficam em Construindo"}
        </span>
        <span className="spacer" />
        {p.connected ? (
          <button type="button" className="btn btn-ghost btn-small" onClick={p.onRefresh} disabled={p.refreshing}>
            {p.refreshing ? "Atualizando…" : "Atualizar"}
          </button>
        ) : (
          <button type="button" className="btn btn-accent btn-small" onClick={p.onConnect}>
            Conectar o GitLab
          </button>
        )}
      </div>
      <div className="board-columns">
        {STAGES.map((stage) => {
          const items = byStage(stage.id);
          return (
            <section key={stage.id} className="board-column" aria-label={stage.label} data-stage={stage.id} data-empty={items.length === 0 || undefined}>
              <header title={stage.hint}>
                <span className="board-dot" />
                {stage.label}
                <span className="board-count">{items.length}</span>
              </header>
              {items.map((s) => {
                const project = p.projects.find((x) => x.id === s.projectId);
                return project ? <BoardCard key={s.id} session={s} project={project} state={p.mrs[s.id]} onOpen={() => p.onOpen(s.id)} /> : null;
              })}
              {items.length === 0 && <p className="muted small board-empty">Nada aqui</p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function BoardCard({ session, project, state, onOpen }: { session: Session; project: Project; state?: MrState; onOpen: () => void }) {
  const mr = mrOf(state);
  const look = lookOf(session);
  const reason = mr && mr.state === "opened" ? changesReason(mr) : null;
  return (
    <article className="board-card" style={{ borderLeftColor: project.color }}>
      <button type="button" className="board-card-main" onClick={onOpen} title="Abrir a sessão">
        <span className="board-card-head">
          <Monogram project={project} size={20} />
          <span className="board-card-title">{session.title}</span>
          <StatusIcon look={look} label={`Sessão: ${LOOK_LABEL[look]}`} />
        </span>
        <span className="mono small muted board-card-branch">
          {session.card ? `${session.card.key} · ` : ""}
          {session.branch ?? "sem git"}
        </span>
      </button>
      {mr ? (
        <div className="board-card-mr small">
          <button type="button" className="card-link mono" onClick={() => openUrl(mr.webUrl)} title={mr.title}>
            !{mr.iid}
          </button>
          <span className="muted">→ {mr.targetBranch}</span>
          {reason && <span className="tag tag-warn">{reason}</span>}
          {mr.approvedBy.length > 0 && (
            <span className="tag tag-ok" title={`Aprovado por ${mr.approvedBy.join(", ")}`}>
              ✓ {mr.approvedBy.length}
            </span>
          )}
          {mr.comments > 0 && (
            <span className="muted" title="Comentários no MR">
              {mr.comments} {mr.comments === 1 ? "comentário" : "comentários"}
            </span>
          )}
          {mr.state === "closed" && <span className="tag">MR fechado</span>}
        </div>
      ) : state && "error" in state ? (
        <div className="small board-card-error" title={state.error}>
          {state.error}
        </div>
      ) : state && "loading" in state ? (
        <div className="small muted">Buscando MR…</div>
      ) : null}
    </article>
  );
}
