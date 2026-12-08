import type { ReactElement } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { statusLabel } from "../lib/attention";
import { BUILD_NAME, buildsOf, cardStatus, crKind, crOf, crRef, type BuildState, type Ci, type ChangeState } from "../lib/board";
import { canSendNow, feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";
import { FailIcon, FolderIcon, LinkIcon, PassIcon, PullRequestIcon, RunningIcon } from "./Icons";
import { isMac } from "../lib/shortcuts";

type Props = {
  session: Session;
  project: Project;
  state: ChangeState | undefined;
  builds: BuildState | undefined;
  feedbackMode: FeedbackMode;
  onFeedback: (fb: Feedback) => void;
  /** Sem GitHub/GitLab conectado: o PR não aparece, e o resumo diz onde conectar. */
  connected: boolean;
  onConnect: () => void;
};

const CI_TEXT: Record<Ci, string> = { none: "Sem CI", running: "CI rodando", passed: "CI passou", failed: "CI falhou" };
const CI_ICON: Record<Ci, () => ReactElement> = { none: RunningIcon, running: RunningIcon, passed: PassIcon, failed: FailIcon };

function CiLine({ ci, text }: { ci: Ci; text: string }) {
  const Icon = CI_ICON[ci];
  return (
    <div className="summary-ci" data-ci={ci}>
      <Icon />
      <span>{text}</span>
    </div>
  );
}

const GENERIC = new Set(["Trabalhando", "Precisa de você", "Erro", "Terminou", "Parada"]);
const REVIEW_LABELS = new Set(["Esperando review", "Mudanças pedidas", "Aprovado", "Pronto", "Rascunho", "Mergeado"]);

/**
 * Aba "Resumo" do painel da direita: a tarefa, o PR/MR com CI e review, o que
 * o Claude está fazendo e o uso de contexto, como no agent-orchestrator.
 */
export function SessionSummary({ session, project, state, builds: buildState, feedbackMode, onFeedback, connected, onConnect }: Props) {
  const cr = crOf(state);
  const builds = buildsOf(buildState);
  const status = cardStatus(session, cr, builds);
  const fb = feedbackMode === "off" ? null : feedbackFor(cr, builds);
  const sent = fb && session.feedback?.key === fb.key ? session.feedback.at : null;
  const busy = !canSendNow(session);
  const error = state && "error" in state ? state.error : null;
  const loading = state && "loading" in state;
  // Estado do Claude já aparece em "Atividade"; aqui só o que vem do PR.
  const prStatus = status.tone === "working" && !status.label.startsWith("Corrigindo") ? null : GENERIC.has(status.label) ? null : status.label;
  const ctx = session.usage?.contextPercent;
  // A aba maestro não é repositório: sem branch nem PR, e a pasta é a do PDD.
  const maestro = session.kind === "maestro";
  const review = cr?.review === "approved" ? `Aprovado${cr.approvedBy.length ? ` por ${cr.approvedBy.join(", ")}` : ""}` : cr?.review === "changes" ? "Mudanças pedidas" : "Esperando review";

  return (
    <div className="summary">
      <section>
        <h3 className="summary-h">{maestro ? "PDD" : "Tarefa"}</h3>
        <div className="summary-box">
          <div className="summary-title">{session.title}</div>
          {session.card && (
            <button type="button" className="summary-sub summary-link" onClick={() => openUrl(session.card!.url)}>
              <LinkIcon /> {session.card.key} · {session.card.tracker === "jira" ? "Jira" : "ME.PRO"}
            </button>
          )}
          <div className="summary-sub mono" title={session.cwd}>
            {maestro
              ? "Pasta do PDD (PDD.md e contrato.md)"
              : `${session.branch ?? "sem git"} · ${session.worktreePath ? "worktree própria" : `pasta principal de ${project.name}`}`}
          </div>
        </div>
      </section>

      {!maestro && (
      <section>
        <h3 className="summary-h">{cr ? crKind(cr.provider) : "Pull request"}</h3>
        {cr ? (
          <div className="summary-box">
            <button type="button" className="summary-title summary-link" onClick={() => openUrl(cr.webUrl)} data-tip={`Abrir no ${cr.provider === "gitlab" ? "GitLab" : "GitHub"}`}>
              {cr.title}
            </button>
            <div className="summary-sub mono">
              <PullRequestIcon /> {crRef(cr)} → {cr.targetBranch}
              {cr.comments > 0 && ` · ${cr.comments} comentário${cr.comments > 1 ? "s" : ""}`}
            </div>
            <div className="summary-sep" />
            {prStatus && (
              <div className="summary-status" data-tone={status.tone}>
                {status.label}
              </div>
            )}
            {cr.state === "open" && (
              <>
                {!REVIEW_LABELS.has(prStatus ?? "") && <div className="summary-sub">{cr.draft ? "Rascunho" : review}</div>}
                {cr.conflict && <div className="summary-sub summary-warn">Conflito com {cr.targetBranch}</div>}
                {cr.ci !== "none" && <CiLine ci={cr.ci} text={CI_TEXT[cr.ci]} />}
              </>
            )}
            {builds.map((b) => (
              <button type="button" key={b.config} className="summary-link" onClick={() => openUrl(b.webUrl)}>
                <CiLine ci={b.ci} text={`${b.name} · ${BUILD_NAME[b.provider]} #${b.number}`} />
              </button>
            ))}
            {fb && (
              <div className="summary-feedback">
                <span className="muted small">
                  {sent
                    ? `Enviado ao Claude às ${new Date(sent).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                    : busy
                      ? "O Claude está ocupado; mande quando ele parar."
                      : feedbackMode === "auto"
                        ? "Vai para o Claude na próxima leitura."
                        : `${fb.label}: o Claude pode corrigir.`}
                </span>
                <button type="button" className="btn btn-ghost btn-xs" disabled={busy} onClick={() => onFeedback(fb)}>
                  {sent ? "Mandar de novo" : "Mandar ao Claude"}
                </button>
              </div>
            )}
          </div>
        ) : (
          <p className="summary-empty">
            {!session.branch
              ? "Sessão fora de um repositório git."
              : loading
                ? "Procurando o PR da branch…"
                : error
                  ? error
                  : connected
                    ? "Nenhum PR aberto para esta branch ainda."
                    : (
                      <>
                        Conecte o GitHub ou GitLab para ver o PR, o CI e a revisão aqui.{" "}
                        <button type="button" className="link-btn" onClick={onConnect}>
                          Conectar
                        </button>
                      </>
                    )}
          </p>
        )}
      </section>
      )}

      <section>
        <h3 className="summary-h">Atividade</h3>
        <div className="summary-activity" data-status={session.status}>
          <span className="summary-dot" />
          <span>
            {statusLabel(session)}
            {session.status === "working" && session.tool ? ` · ${session.tool}` : ""}
            {session.subagents ? ` · ${session.subagents} subagente${session.subagents > 1 ? "s" : ""}` : ""}
          </span>
        </div>
        {session.summary && <p className="summary-note">{session.summary}</p>}
        {session.error && <p className="summary-note summary-warn">{session.error}</p>}
      </section>

      {session.usage && (
        <section>
          <h3 className="summary-h">Uso</h3>
          <div className="summary-sub">
            {[session.usage.model, session.usage.effort].filter(Boolean).join(" · ")}
          </div>
          {ctx != null && (
            <div className="summary-meter">
              <span>Contexto {Math.round(ctx)}%</span>
              <div className="summary-bar" data-level={ctx >= 85 ? "high" : ctx >= 65 ? "warn" : "ok"}>
                <i style={{ width: `${Math.min(100, ctx)}%` }} />
              </div>
            </div>
          )}
        </section>
      )}

      <button type="button" className="btn btn-ghost btn-xs summary-folder" onClick={() => revealItemInDir(session.cwd)}>
        <FolderIcon /> Abrir a pasta no {isMac ? "Finder" : "Explorer"}
      </button>
    </div>
  );
}
