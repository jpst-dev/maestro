import { useRef, useState, type CSSProperties } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { BUILD_NAME, buildsOf, cardStatus, crFooter, crOf, crRef, LANES, laneSessions, type Build, type BuildState, type ChangeState } from "../lib/board";
import { Monogram } from "./Monogram";
import { canSendNow, feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";
import { ChevronIcon, ForwardIcon, CommentIcon } from "./Icons";
import { loadFlag, saveFlag } from "../lib/layout";
import { ago } from "../lib/glance";
import { meproKey, mrEvent, nextStatus, type MeproCard, type MeproEvent } from "../lib/mepro";
import { workChips } from "../lib/work";
import { displayTitle } from "../lib/projects";
import { describeTool, toolDetail } from "../lib/chat";
import { allowDecision, allowSessionDecision, approvalTitle, denyDecision, isArmed, respond, ruleText, useRequests, type OpenRequest } from "../lib/permissions";
import { NoteField, questionsOf } from "./PermissionCard";


type Props = {
  projects: Project[];
  sessions: Session[];
  states: Record<string, ChangeState>;
  /** Builds do TeamCity/Jenkins de cada sessão. */
  builds: Record<string, BuildState>;
  /** Cards do ME.PRO pela chave (vazio sem token). */
  cards: Record<string, MeproCard>;
  /** Filhos e netos de cada PDD no ME.PRO (progresso do filtro). */
  trees: Record<string, MeproCard[]>;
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
  /** Move o card no ME.PRO para o status que o MR pede (revisão ou merge). */
  onMoveCard: (key: string, event: MeproEvent) => void;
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
  const [idleFolded, setIdleFolded] = useState(() => loadFlag("boardIdleFolded"));
  const setIdle = (folded: boolean) => {
    setIdleFolded(folded);
    saveFlag("boardIdleFolded", folded);
  };
  const withSessions = p.projects.filter((x) => p.sessions.some((s) => s.projectId === x.id));
  // PDDs e Bugs com abas abertas: o filtro mostra as abas do trabalho, de qualquer projeto.
  const chips = workChips(p.sessions, p.trees);
  const filter =
    projectId && (withSessions.some((x) => x.id === projectId) || chips.some((c) => `w:${c.key}` === projectId)) ? projectId : null;
  const sessions = !filter
    ? p.sessions
    : filter.startsWith("w:")
      ? p.sessions.filter((s) => s.work?.key === filter.slice(2))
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
      {(withSessions.length > 1 || chips.length > 0) && (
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
          {chips.length > 0 && withSessions.length > 0 && <span className="board-filter-sep" aria-hidden="true" />}
          {chips.map((c) => (
            <button key={c.key} type="button" className="mono" aria-pressed={filter === `w:${c.key}`} onClick={() => setProjectId(filter === `w:${c.key}` ? null : `w:${c.key}`)} data-tip={c.tip}>
              {c.label}
              <span className="board-count">{c.count}</span>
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
            if ((lane.id === "merged" || lane.id === "idle") && items.length === 0) return null;
            if (lane.id === "idle" && idleFolded)
              return (
                <section key={lane.id} className="board-column" aria-label={lane.label} data-lane={lane.id} data-folded>
                  <button type="button" className="board-fold" onClick={() => setIdle(false)} aria-expanded={false} data-tip={`Mostrar as sessões paradas. ${lane.hint}`} data-tip-side="below-start">
                    <ChevronIcon open={false} />
                    <span className="board-lane-name">{lane.label}</span>
                    <span className="board-count">{items.length}</span>
                  </button>
                </section>
              );
            return (
              <section key={lane.id} className="board-column" aria-label={lane.label} data-lane={lane.id}>
                <header data-tip={lane.hint} data-tip-side="below-start">
                  <span className="board-dot" />
                  <span className="board-lane-name">{lane.label}</span>
                  <span className="board-count">{items.length}</span>
                  {lane.id === "idle" && (
                    <button type="button" className="icon-btn board-fold-btn" aria-label="Recolher a raia Parada" data-tip="Recolher" aria-expanded onClick={() => setIdle(true)}>
                      <ChevronIcon open />
                    </button>
                  )}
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
                      onMoveCard={p.onMoveCard}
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
  onMoveCard: (key: string, event: MeproEvent) => void;
};

const hhmm = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/**
 * Um card responde, de cima para baixo: de quem é (projeto e card do ME.PRO),
 * o que é (título), o que está acontecendo (último passo do Claude), como está
 * o MR (estado e sinais) e, só quando há, a ação a tomar. Cada informação
 * aparece uma vez; branch, responsável e aprovadores ficam no tooltip.
 */
function BoardCard({ session, project, state, builds: buildState, card, feedbackMode, onOpen, onFeedback, onMoveCard }: CardProps) {
  const cr = crOf(state);
  const builds = buildsOf(buildState);
  const buildError = buildState && "error" in buildState ? buildState.error : null;
  const fb = feedbackMode === "off" ? null : feedbackFor(cr, builds);
  const sent = fb && session.feedback?.key === fb.key ? session.feedback.at : null;
  const busy = !canSendNow(session);
  const status = cardStatus(session, cr, builds);
  const doing = session.status === "working" && session.tool ? `${session.tool}${session.summary ? ` · ${session.summary}` : ""}` : session.summary;
  const todos = session.todos && session.todos.total > 0 ? `${session.todos.done}/${session.todos.total}` : null;
  const activity = [todos, doing].filter(Boolean).join(" · ");
  const since = status.lane === "action" ? (session.attentionAt ?? session.statusAt) : session.status === "working" ? (session.workingSince ?? session.statusAt) : session.statusAt;
  const error = (state && "error" in state ? state.error : null) ?? (builds.length === 0 ? buildError : null);
  // O MR andou (revisão ou merge) e o card no ME.PRO ainda não acompanhou.
  const event = mrEvent(cr);
  const stale = event ? nextStatus(card, event) : null;
  // Aberta pela branch, a sessão se chama como ela: o título do card diz mais.
  const title = displayTitle(card?.titulo && session.title === session.branch ? card.titulo : session.title, card?.key, project.name);
  const attention = status.tone === "attention" || status.tone === "danger";
  const context = [
    project.name,
    session.branch ? `branch ${session.branch}` : "sem git",
    session.parent ? `tarefa de ${session.parent}` : null,
    card?.responsavelNome ? `responsável: ${card.responsavelNome}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <article className="board-card" data-attention={attention || undefined} data-working={session.status === "working" || undefined} style={{ "--pc": project.color } as CSSProperties}>
      <button type="button" className="board-card-main" onClick={onOpen} title={context}>
        <span className="board-card-ctx">
          <Monogram project={project} size={16} />
          {/* Com card, o ícone basta para o projeto (o nome fica no tooltip) e o espaço vai ao card. */}
          {!card && <span className="board-ctx-project">{project.name}</span>}
          {card && (
            <>
              <span className="board-ctx-key mono">{card.key}</span>
              {card.status && (
                <span className="board-pill" data-cat={stale ? "stale" : (card.statusCategoria ?? "")}>
                  {card.status}
                </span>
              )}
            </>
          )}
        </span>
        <span className="board-card-title">{title}</span>
        {activity && <span className="board-card-activity">{activity}</span>}
      </button>
      {session.status === "input" && <BoardAsk session={session} onOpen={onOpen} />}
      <footer className="board-card-foot small">
        <span className="board-status" data-tone={status.tone}>
          {status.tone === "working" ? <span className="prep-spinner" aria-hidden="true" /> : <span className="board-status-dot" aria-hidden="true" />}
          <span className="board-status-text">{status.label}</span>
          {since != null && <span className="board-status-age">{ago(since)}</span>}
        </span>
        <span className="board-signals mono">
          {cr ? (
            <button type="button" className="board-pr" data-state={cr.state} onClick={() => openUrl(cr.webUrl)} data-tip={`${crFooter(cr)}: ${cr.title}`} data-tip-side="left">
              {crRef(cr)}
            </button>
          ) : error ? (
            <span className="board-card-error" title={error}>
              erro
            </span>
          ) : (
            <span className="muted">{state && "loading" in state ? "…" : `sem ${session.branch ? "MR" : "git"}`}</span>
          )}
          {cr?.state === "open" && cr.ci !== "none" && (
            <span className="board-ci" data-ci={cr.ci} title={CI_LABEL[cr.ci]}>
              CI {cr.ci === "passed" ? "✓" : cr.ci === "failed" ? "✗" : "…"}
            </span>
          )}
          {builds.map((b) => (
            <button
              key={`${b.provider}:${b.config}`}
              type="button"
              className="board-ci board-build"
              data-ci={b.ci}
              onClick={() => b.webUrl && openUrl(b.webUrl)}
              data-tip={`${b.name} #${b.number} no ${BUILD_NAME[b.provider]}: ${BUILD_STATE[b.ci]}${b.statusText ? ` · ${b.statusText}` : ""}`}
              data-tip-side="left"
            >
              {BUILD_NAME[b.provider]} {mark(b.ci)}
            </button>
          ))}
          {cr && cr.approvedBy.length > 0 && (
            <span className="board-approved" title={`Aprovado por ${cr.approvedBy.join(", ")}`}>
              ✓ {cr.approvedBy.length}
            </span>
          )}
          {cr && cr.comments > 0 && (
            <span className="board-comments" title={`${cr.comments} ${cr.comments === 1 ? "comentário" : "comentários"}`}>
              <CommentIcon />
              {cr.comments}
            </span>
          )}
        </span>
      </footer>
      {fb ? (
        <button
          type="button"
          className="board-action"
          data-tone="attention"
          disabled={busy}
          onClick={() => onFeedback(fb)}
          title={busy ? "O Claude está ocupado; o botão volta quando ele parar." : "Escreve o pedido de correção no terminal do Claude e envia"}
        >
          <span className="board-action-text">
            {busy ? "O Claude está ocupado" : sent ? `Enviado às ${hhmm(sent)} · mandar de novo` : feedbackMode === "auto" ? `${fb.label}: vai ao Claude na próxima leitura` : `Mandar ao Claude: ${fb.label.toLowerCase()}`}
          </span>
          {!busy && <ForwardIcon />}
        </button>
      ) : (
        stale &&
        card && (
          <button type="button" className="board-action" onClick={() => onMoveCard(card.key, event!)} title={`Move ${card.key} de "${card.status}" para "${stale}" no ME.PRO`}>
            <span className="board-action-text">Mover no ME.PRO para {stale}</span>
            <ForwardIcon />
          </button>
        )
      )}
    </article>
  );
}

const ASK_LINES = 3;

/**
 * O que o Claude pede, respondido no próprio cartão, com os botões do cartão
 * do chat. Pergunta (AskUserQuestion) e plano abrem a sessão: as opções não
 * cabem no cartão. O terminal continua com a mesma caixa; quem responder
 * primeiro vale.
 */
function BoardAsk({ session, onOpen }: { session: Session; onOpen: () => void }) {
  const requests = useRequests(session.id);
  const req = requests[0];
  if (!req) return null;
  return questionsOf(req) ? <BoardQuestion req={req} onOpen={onOpen} /> : <BoardApproval key={req.id} req={req} more={requests.length - 1} root={session.cwd} />;
}

function BoardQuestion({ req, onOpen }: { req: OpenRequest; onOpen: () => void }) {
  const first = questionsOf(req)![0];
  return (
    <div className="board-ask">
      <span className="board-ask-title">{first.question}</span>
      <div className="board-ask-actions">
        <button type="button" className="btn btn-small btn-accent board-ask-wide" onClick={onOpen}>
          Abrir para responder
        </button>
      </div>
    </div>
  );
}

function BoardApproval({ req, more, root }: { req: OpenRequest; more: number; root: string }) {
  const mountedAt = useRef(Date.now());
  const [note, setNote] = useState("");
  const tool = { id: "", name: req.toolName, input: req.toolInput };
  const v = describeTool(tool, root);
  const detail = toolDetail(tool);
  const lines = detail.split("\n");
  const rules = req.suggestions?.length ? req.suggestions : null;
  const fileTarget = v.icon !== "run" && v.mono && v.target;
  // Clique logo depois do pedido aparecer não vale (evita aprovar sem ler).
  const answer = (d: Parameters<typeof respond>[1]) => isArmed(mountedAt.current, Date.now()) && respond(req, d);
  const allow = () => answer(allowDecision());
  const deny = () => answer(denyDecision(note));
  return (
    <div
      className="board-ask"
      role="group"
      aria-label={approvalTitle(req, root)}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") {
          e.preventDefault();
          allow();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          answer(denyDecision(""));
        }
      }}
    >
      <span className="board-ask-title">
        {approvalTitle(req, root)}
        {more > 0 && <span className="muted"> +{more}</span>}
      </span>
      {fileTarget && <span className="board-ask-target mono">{v.target}</span>}
      {detail && (
        <pre className="chat-pre board-ask-pre" title={lines.length > ASK_LINES ? detail : undefined}>
          {lines.length > ASK_LINES ? `${lines.slice(0, ASK_LINES).join("\n")}\n…` : detail}
        </pre>
      )}
      <NoteField value={note} onChange={setNote} onSubmit={deny} placeholder="Ou diga ao Claude o que fazer em vez disso…" />
      <div className="board-ask-actions">
        {note.trim() ? (
          <button type="button" className="btn btn-small btn-accent board-ask-wide" onClick={deny}>
            Recusar e enviar
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" onClick={allow}>
              Permitir
            </button>
            <button type="button" className="btn btn-small btn-primary" onClick={() => answer(denyDecision(""))} data-tip="O Claude para e espera você">
              Recusar
            </button>
            {rules && (
              <button type="button" className="btn btn-small btn-primary board-ask-wide" onClick={() => answer(allowSessionDecision(rules))} data-tip={`Não perguntar de novo nesta sessão: ${ruleText(rules)}`}>
                Permitir nesta sessão
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
