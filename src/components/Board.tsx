import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { BUILD_NAME, buildsOf, cardStatus, crFooter, crOf, crKind, LANES, laneSessions, type Build, type BuildState, type ChangeState } from "../lib/board";
import { Monogram } from "./Monogram";
import { canSendNow, feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";
import { BranchIcon, CommentIcon } from "./Icons";
import { cardLine, meproKey, nextStatus, type MeproCard } from "../lib/mepro";

type Props = {
  projects: Project[];
  sessions: Session[];
  states: Record<string, ChangeState>;
  /** Builds do TeamCity/Jenkins de cada sessão. */
  builds: Record<string, BuildState>;
  /** Cards do ME.PRO pela chave (vazio sem token). */
  cards: Record<string, MeproCard>;
  /** Serviços conectados (GitHub, GitLab, TeamCity, Jenkins). Vazio = nenhum. */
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
const BUILD_STATE = { none: "sem resultado", running: "rodando", passed: "passou", failed: "falhou" } as const;
const mark = (ci: Build["ci"]) => (ci === "passed" ? "✓" : ci === "failed" ? "✗" : ci === "running" ? "…" : "–");

/** "GitHub, TeamCity e Jenkins" */
const joinNames = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`);

/**
 * Sessões em raias, do trabalho ao merge, juntando o estado do Claude com o
 * do PR/MR (CI, reviews, conflito). O que precisa de você fica numa raia só.
 */
export function Board(p: Props) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const withSessions = p.projects.filter((x) => p.sessions.some((s) => s.projectId === x.id));
  // PIs com subtarefas abertas: o filtro mostra a PI e as filhas, de qualquer projeto.
  const pis = [...new Set(p.sessions.map((s) => s.parent).filter((k): k is string => !!k))].sort();
  const ofPi = (key: string) => p.sessions.filter((s) => s.parent === key || (s.card?.key === key && !s.parent));
  const filter =
    projectId && (withSessions.some((x) => x.id === projectId) || pis.some((k) => `pi:${k}` === projectId)) ? projectId : null;
  const sessions = !filter
    ? p.sessions
    : filter.startsWith("pi:")
      ? ofPi(filter.slice(3))
      : p.sessions.filter((s) => s.projectId === filter);
  const time = p.updatedAt ? new Date(p.updatedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : null;
  const providers = joinNames(p.connected);

  return (
    <div className="board">
      <div className="board-bar">
        <h1>Quadro</h1>
        <span className="muted small">Sessões do trabalho à revisão e ao merge</span>
        <span className="spacer" />
        <span className="muted small">
          {p.connected.length > 0 ? (time ? `${providers} · atualizado às ${time}` : `Buscando no ${providers}…`) : "Sem GitHub, GitLab ou servidor de build, só o estado do Claude"}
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
      {(withSessions.length > 1 || pis.length > 0) && (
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
          {pis.map((k) => (
            <button key={k} type="button" className="mono" aria-pressed={filter === `pi:${k}`} onClick={() => setProjectId(filter === `pi:${k}` ? null : `pi:${k}`)} data-tip={`A PI ${k} e as subtarefas dela`}>
              {k}
              <span className="board-count">{ofPi(k).length}</span>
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
            const items = laneSessions(sessions, lane.id, p.states, p.builds);
            if (lane.id === "merged" && items.length === 0) return null;
            return (
              <section key={lane.id} className="board-column" aria-label={lane.label} data-lane={lane.id}>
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
                      builds={p.builds[s.id]}
                      card={meproKey(s) ? p.cards[meproKey(s)!] : undefined}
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
  builds?: BuildState;
  card?: MeproCard;
  feedbackMode: FeedbackMode;
  onOpen: () => void;
  onFeedback: (fb: Feedback) => void;
};

function BoardCard({ session, project, state, builds: buildState, card, feedbackMode, onOpen, onFeedback }: CardProps) {
  const cr = crOf(state);
  const builds = buildsOf(buildState);
  const buildError = buildState && "error" in buildState ? buildState.error : null;
  const fb = feedbackMode === "off" ? null : feedbackFor(cr, builds);
  const sent = fb && session.feedback?.key === fb.key ? session.feedback.at : null;
  const busy = !canSendNow(session);
  const status = cardStatus(session, cr, builds);
  const activity = session.status === "working" && session.tool ? `${session.tool}${session.summary ? ` · ${session.summary}` : ""}` : session.summary;
  const error = state && "error" in state ? state.error : null;
  // MR mergeado com o card ainda antes de Waiting for Build no ME.PRO.
  const stale = cr?.state === "merged" && nextStatus(card, "merged");
  // Aberta pela branch, a sessão se chama como ela: o título do card diz mais.
  const title = card?.titulo && session.title === session.branch ? card.titulo : session.title;
  const attention = status.tone === "attention" || status.tone === "danger";
  return (
    <article className="board-card" data-attention={attention || undefined}>
      <button type="button" className="board-card-main" onClick={onOpen} data-tip="Abrir a sessão">
        <span className="board-card-head">
          <span title={project.name}>
            <Monogram project={project} size={20} />
          </span>
          <span className="board-card-title">{title}</span>
        </span>
        <span className="board-card-meta">
          <span className="board-card-branch mono" title={session.branch ?? undefined}>
            <BranchIcon />
            {session.parent ? `${session.parent} › ` : ""}
            {session.branch ?? "sem git"}
          </span>
          {activity && (
            <span className="board-card-activity" title={activity}>
              {activity}
            </span>
          )}
          {card && (
            <span className={`board-card-mepro${stale ? " warning" : ""}`} title={card.titulo ?? undefined}>
              <span className="board-mepro-key mono">{card.key}</span>
              <span className="board-mepro-text">
                {cardLine(card)}
                {stale && ` · MR mergeado, mover para ${stale}`}
              </span>
            </span>
          )}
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
      <footer className="board-card-foot small">
        <div className="board-card-row">
          <span className="board-status" data-tone={status.tone}>
            {status.tone === "working" ? <span className="prep-spinner" aria-hidden="true" /> : <span className="board-status-dot" aria-hidden="true" />}
            {status.label}
          </span>
          <span className="spacer" />
          {cr?.state === "open" && cr.ci !== "none" && (
            <span className="board-ci mono" data-ci={cr.ci} title={CI_LABEL[cr.ci]}>
              CI {cr.ci === "passed" ? "✓" : cr.ci === "failed" ? "✗" : "…"}
            </span>
          )}
          {builds.map((b) => (
            <button
              key={`${b.provider}:${b.config}`}
              type="button"
              className="board-ci board-build mono"
              data-ci={b.ci}
              onClick={() => b.webUrl && openUrl(b.webUrl)}
              data-tip={`${b.name} #${b.number} no ${BUILD_NAME[b.provider]}: ${BUILD_STATE[b.ci]}${b.statusText ? ` · ${b.statusText}` : ""}`}
              data-tip-side="left"
            >
              {BUILD_NAME[b.provider]} {mark(b.ci)}
            </button>
          ))}
          {cr && cr.approvedBy.length > 0 && (
            <span className="tag tag-ok" title={`Aprovado por ${cr.approvedBy.join(", ")}`}>
              ✓ {cr.approvedBy.length}
            </span>
          )}
          {cr && cr.comments > 0 && (
            <span className="board-comments muted" title={`${cr.comments} ${cr.comments === 1 ? "comentário" : "comentários"}`}>
              <CommentIcon />
              {cr.comments}
            </span>
          )}
        </div>
        <div className="board-card-row mono">
          {cr ? (
            <button type="button" className="board-pr" onClick={() => openUrl(cr.webUrl)} data-tip={`Abrir o ${crKind(cr.provider)}: ${cr.title}`} data-state={cr.state}>
              {crFooter(cr)}
            </button>
          ) : error || (buildError && builds.length === 0) ? (
            <span className="board-card-error" title={error ?? buildError ?? undefined}>
              {error ?? buildError}
            </span>
          ) : (
            <span className="muted">{state && "loading" in state ? "buscando PR…" : crFooter(null)}</span>
          )}
        </div>
      </footer>
    </article>
  );
}
