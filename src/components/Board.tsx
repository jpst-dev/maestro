import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { cardStatus, crFooter, crOf, crKind, LANES, laneSessions, type ChangeState } from "../lib/board";
import { Monogram } from "./Monogram";
import { canSendNow, feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";

type Props = {
  projects: Project[];
  sessions: Session[];
  states: Record<string, ChangeState>;
  /** Provedores conectados (GitHub, GitLab). Vazio = nenhum. */
  connected: string[];
  updatedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onConnect: () => void;
  feedbackMode: FeedbackMode;
  /** Manda ao Claude o que o PR pede (CI, review, conflito). */
  onFeedback: (id: string, fb: Feedback) => void;
};

const CI_LABEL = { running: "CI rodando", passed: "CI passou", failed: "CI falhou" } as const;

/**
 * Sessões em raias, do trabalho ao merge, juntando o estado do Claude com o
 * do PR/MR (CI, reviews, conflito). O que precisa de você fica numa raia só.
 */
export function Board(p: Props) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const withSessions = p.projects.filter((x) => p.sessions.some((s) => s.projectId === x.id));
  const filter = projectId && withSessions.some((x) => x.id === projectId) ? projectId : null;
  const sessions = filter ? p.sessions.filter((s) => s.projectId === filter) : p.sessions;
  const time = p.updatedAt ? new Date(p.updatedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : null;
  const providers = p.connected.join(" e ");

  return (
    <div className="board">
      <div className="board-bar">
        <h1>Quadro</h1>
        <span className="muted small">Sessões do trabalho à revisão e ao merge</span>
        <span className="spacer" />
        <span className="muted small">
          {p.connected.length > 0 ? (time ? `${providers} · atualizado às ${time}` : `Buscando os PRs no ${providers}…`) : "Sem GitHub ou GitLab, só o estado do Claude"}
        </span>
        {p.connected.length > 0 ? (
          <button type="button" className="btn btn-ghost btn-small" onClick={p.onRefresh} disabled={p.refreshing}>
            {p.refreshing ? "Atualizando…" : "Atualizar"}
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-small" onClick={p.onConnect}>
            Conectar GitHub ou GitLab
          </button>
        )}
      </div>
      {withSessions.length > 1 && (
        <div className="board-filter" role="group" aria-label="Projeto">
          <button type="button" aria-pressed={!filter} onClick={() => setProjectId(null)}>
            Todos <span className="board-count">{p.sessions.length}</span>
          </button>
          {withSessions.map((x) => (
            <button key={x.id} type="button" aria-pressed={filter === x.id} onClick={() => setProjectId(filter === x.id ? null : x.id)}>
              <Monogram project={x} size={16} />
              {x.name}
              <span className="board-count">{p.sessions.filter((s) => s.projectId === x.id).length}</span>
            </button>
          ))}
        </div>
      )}
      {sessions.length === 0 ? (
        <div className="empty">
          <h1>Nenhuma sessão aberta</h1>
          <p className="muted">Abra uma tarefa e ela aparece aqui, andando de Trabalhando até Pronto para merge.</p>
        </div>
      ) : (
        <div className="board-columns">
          {LANES.map((lane) => {
            const items = laneSessions(sessions, lane.id, p.states);
            if (lane.id === "merged" && items.length === 0) return null;
            return (
              <section key={lane.id} className="board-column" aria-label={lane.label} data-lane={lane.id} data-empty={items.length === 0 || undefined}>
                <header data-tip={lane.hint} data-tip-side="below-start">
                  <span className="board-dot" />
                  <span className="board-lane-name">{lane.label}</span>
                  <span className="board-count">{items.length}</span>
                </header>
                {items.map((s) => {
                  const project = p.projects.find((x) => x.id === s.projectId);
                  return project ? (
                    <BoardCard
                      key={s.id}
                      session={s}
                      project={project}
                      state={p.states[s.id]}
                      feedbackMode={p.feedbackMode}
                      onOpen={() => p.onOpen(s.id)}
                      onFeedback={(fb) => p.onFeedback(s.id, fb)}
                    />
                  ) : null;
                })}
                {items.length === 0 && <p className="muted small board-empty">Nada aqui</p>}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

type CardProps = {
  session: Session;
  project: Project;
  state?: ChangeState;
  feedbackMode: FeedbackMode;
  onOpen: () => void;
  onFeedback: (fb: Feedback) => void;
};

function BoardCard({ session, project, state, feedbackMode, onOpen, onFeedback }: CardProps) {
  const cr = crOf(state);
  const fb = feedbackMode === "off" ? null : feedbackFor(cr);
  const sent = fb && session.feedback?.key === fb.key ? session.feedback.at : null;
  const busy = !canSendNow(session);
  const status = cardStatus(session, cr);
  const activity = session.status === "working" && session.tool ? `${session.tool}${session.summary ? ` · ${session.summary}` : ""}` : session.summary;
  const error = state && "error" in state ? state.error : null;
  return (
    <article className="board-card">
      <button type="button" className="board-card-main" onClick={onOpen} data-tip="Abrir a sessão">
        <span className="board-card-top">
          <span className="board-status" data-tone={status.tone}>
            <span className="board-status-dot" aria-hidden="true" />
            {status.label}
          </span>
          <span className="spacer" />
          <span className="board-card-project" title={project.name}>
            <Monogram project={project} size={16} />
            <span className="mono">{project.name}</span>
          </span>
        </span>
        <span className="board-card-title">{session.title}</span>
        {activity && (
          <span className="board-card-activity small" title={activity}>
            {activity}
          </span>
        )}
        <span className="mono small muted board-card-branch" title={session.branch ?? undefined}>
          {session.card ? `${session.card.key} · ` : ""}
          {session.branch ?? "sem git"}
        </span>
      </button>
      {fb && (
        <div className="board-feedback small">
          {sent ? (
            <span className="muted">
              Enviado ao Claude às {new Date(sent).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
            </span>
          ) : (
            <span className="muted">
              {busy ? "O Claude está ocupado; mande quando ele parar." : feedbackMode === "auto" ? "Vai para o Claude na próxima leitura." : `${fb.label}: o Claude pode corrigir.`}
            </span>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => onFeedback(fb)} data-tip="Escreve o pedido de correção no terminal do Claude e envia" data-tip-side="left">
            {sent ? "Mandar de novo" : "Mandar ao Claude"}
          </button>
        </div>
      )}
      <footer className="board-card-foot mono small">
        {cr ? (
          <button type="button" className="board-pr" onClick={() => openUrl(cr.webUrl)} data-tip={`Abrir o ${crKind(cr.provider)}: ${cr.title}`}>
            {crFooter(cr)}
          </button>
        ) : error ? (
          <span className="board-card-error" title={error}>
            {error}
          </span>
        ) : (
          <span className="muted">{state && "loading" in state ? "buscando PR…" : crFooter(null)}</span>
        )}
        <span className="spacer" />
        {cr?.state === "open" && cr.ci !== "none" && (
          <span className="board-ci" data-ci={cr.ci} title={CI_LABEL[cr.ci]}>
            CI {cr.ci === "passed" ? "✓" : cr.ci === "failed" ? "✗" : "…"}
          </span>
        )}
        {cr && cr.approvedBy.length > 0 && (
          <span className="tag tag-ok" title={`Aprovado por ${cr.approvedBy.join(", ")}`}>
            ✓ {cr.approvedBy.length}
          </span>
        )}
        {cr && cr.comments > 0 && (
          <span className="board-comments muted" title={`${cr.comments} ${cr.comments === 1 ? "comentário" : "comentários"}`}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            {cr.comments}
          </span>
        )}
      </footer>
    </article>
  );
}
