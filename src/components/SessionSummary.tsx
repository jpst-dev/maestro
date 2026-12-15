import { useEffect, useMemo, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { invoke } from "../lib/diagnostics";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { statusLabel } from "../lib/attention";
import { BUILD_NAME, buildsOf, cardStatus, crKind, crOf, crRef, type BuildState, type Ci, type ChangeState } from "../lib/board";
import { canSendNow, feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";
import { CheckIcon, DropdownIcon, FailIcon, LinkIcon, PassIcon, PullRequestIcon, RunningIcon } from "./Icons";
import { footerShells, latestTodos } from "../lib/chat";
import { terminalScreen } from "../lib/terminals";
import { useChatItems, useTranscript } from "../lib/chatStore";
import { contextLevel, diffTotals, formatCost, formatDuration, formatTokens, recentActivity, backgroundShells, type BgShell, type BranchSummary } from "../lib/summary";
import type { MeproCard } from "../lib/mepro";
import { taskLines, type whereOf } from "../lib/work";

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
  /** Card da aba no ME.PRO (status). */
  card?: MeproCard;
  /** História e PDD/Bug da aba ("onde estou"). */
  where: ReturnType<typeof whereOf>;
  /** Aba maestro: a partitura do PDD (histórias e abas), logo depois do PDD. */
  score?: ReactNode;
  /** Aba maestro: a concessão do PDD, depois da partitura. */
  grant?: ReactNode;
  /** Digita um comando no Claude da aba (ex.: /compact). */
  onCommand: (command: string) => void;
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


/** Seções que você recolheu (vale para todas as abas e volta igual ao reabrir). */
const CLOSED_KEY = "summary.closed";
function readClosed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function useClosed(): [Set<string>, (id: string) => void] {
  const [closed, setClosed] = useState(() => new Set(readClosed()));
  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]));
      return next;
    });
  return [closed, toggle];
}

/** Seção do Resumo que abre e fecha pelo título; `meta` fica visível mesmo fechada. */
function Fold({ id, title, meta, closed, onToggle, children }: { id: string; title: string; meta?: ReactNode; closed: Set<string>; onToggle: (id: string) => void; children: ReactNode }) {
  const open = !closed.has(id);
  return (
    <section className="summary-fold" data-open={open}>
      <button type="button" className="summary-fold-h" aria-expanded={open} onClick={() => onToggle(id)} data-tip={open ? "Recolher" : "Mostrar"}>
        <DropdownIcon />
        <h3 className="summary-h">{title}</h3>
        {meta != null && <span className="summary-fold-meta">{meta}</span>}
      </button>
      {open && children}
    </section>
  );
}

/** `+12 −3`; `hideZero` tira o lado zerado (linha de arquivo). */
function Diff({ added, removed, hideZero }: { added: number; removed: number; hideZero?: boolean }) {
  return (
    <span className="summary-diff">
      {(!hideZero || added > 0) && <span className="summary-add">+{added}</span>}
      {(!hideZero || removed > 0) && <span className="summary-del">−{removed}</span>}
    </span>
  );
}

function Tile({ label, value, sub, level, tip }: { label: string; value: ReactNode; sub: ReactNode; level?: string; tip?: string }) {
  return (
    <div className="summary-tile" data-level={level} data-tip={tip}>
      <span className="summary-tile-k">{label}</span>
      <span className="summary-tile-v">{value}</span>
      <span className="summary-tile-s">{sub}</span>
    </div>
  );
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const FILES_SHOWN = 8;

/** Branch comparada com a base, relida quando o Claude mexe e a cada 30 s. */
function useBranchSummary(cwd: string, base: string | null, enabled: boolean, tick: unknown): BranchSummary | null {
  const [sum, setSum] = useState<BranchSummary | null>(null);
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(() => setBeat((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return setSum(null);
    let alive = true;
    invoke<BranchSummary>("git_summary", { root: cwd, base })
      .then((s) => alive && setSum(s))
      .catch(() => alive && setSum(null));
    return () => {
      alive = false;
    };
  }, [cwd, base, enabled, tick, beat]);
  return sum;
}

const GENERIC = new Set(["Trabalhando", "Precisa de você", "Erro", "Terminou", "Parada"]);
const REVIEW_LABELS = new Set(["Esperando review", "Mudanças pedidas", "Aprovado", "Pronto", "Rascunho", "Mergeado"]);

/** Shells em paralelo, lidos no rodapé do terminal (os hooks do Claude não contam), e a hora de agora. */
function useShells(id: string): { count: number; now: number } {
  const [state, setState] = useState({ count: 0, now: Date.now() });
  useEffect(() => {
    const read = () => setState({ count: footerShells(terminalScreen(id)), now: Date.now() });
    read();
    const t = window.setInterval(read, 1000);
    return () => window.clearInterval(t);
  }, [id]);
  return state;
}

/** Falha de um shell fica na lista por este tempo depois de acabar. */
const FAILED_FOR = 10 * 60_000;

/** Linha de um shell em segundo plano; "Ver saída" mostra o fim do arquivo e relê enquanto ele roda. */
function ShellRow({ shell, now }: { shell: BgShell; now: number }) {
  const [open, setOpen] = useState(false);
  const [tail, setTail] = useState<string | null>(null);
  const running = shell.status === "running";
  useEffect(() => {
    if (!open || !shell.output) return;
    const read = () =>
      invoke<string>("shell_output_tail", { path: shell.output })
        .then((t) => setTail(t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "") || "(sem saída ainda)"))
        .catch((e) => setTail(String(e)));
    read();
    if (!running) return;
    const t = window.setInterval(read, 2000);
    return () => window.clearInterval(t);
  }, [open, shell.output, running]);
  const since = shell.at != null ? formatDuration(Math.max(0, now - shell.at)) : null;
  return (
    <li className="summary-shell" data-status={shell.status}>
      <div className="summary-shell-row">
        <span className="summary-dot" />
        <span className="summary-shell-label" data-tip={shell.command}>
          {shell.label}
        </span>
        <span className="summary-shell-meta">
          {running ? (since ? `há ${since}` : "rodando") : `falhou${shell.exitCode != null ? ` (código ${shell.exitCode})` : ""}`}
        </span>
        {shell.output && (
          <button type="button" className="btn btn-ghost btn-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Esconder" : "Ver saída"}
          </button>
        )}
      </div>
      {open && <pre className="summary-shell-out">{tail ?? "Lendo…"}</pre>}
    </li>
  );
}

/**
 * Aba "Resumo" do painel da direita: quatro números no topo (contexto, lista
 * de tarefas do Claude, alterações da branch e tempo/custo) e, embaixo, a
 * tarefa, o PR/MR com CI e review, os arquivos alterados e a atividade. Cada
 * seção recolhe pelo título.
 */
export function SessionSummary({ session, project, state, builds: buildState, feedbackMode, onFeedback, connected, onConnect, card, where, score, grant, onCommand }: Props) {
  const [closed, toggle] = useClosed();
  const items = useChatItems(session.id);
  const entries = useTranscript(session.id);
  const todos = latestTodos(items);
  const activity = recentActivity(entries, session.cwd);
  const cr = crOf(state);
  const builds = buildsOf(buildState);
  const status = cardStatus(session, cr, builds);
  const fb = feedbackMode === "off" ? null : feedbackFor(cr, builds, session.mepro);
  const sent = fb && session.feedback?.key === fb.key ? session.feedback.at : null;
  const busy = !canSendNow(session);
  const error = state && "error" in state ? state.error : null;
  const loading = state && "loading" in state;
  // Estado do Claude já aparece em "Atividade"; aqui só o que vem do PR.
  const prStatus = status.tone === "working" && !status.label.startsWith("Corrigindo") ? null : GENERIC.has(status.label) ? null : status.label;
  // A aba maestro não é repositório: sem branch nem PR, e a pasta é a do PDD.
  const maestro = session.kind === "maestro";
  const lines = taskLines(session, project.name, card, where);
  const u = session.usage;
  const { count: shells, now } = useShells(session.id);
  // A lista vem da conversa; o número do rodapé confirma quantos ainda rodam.
  const bg = useMemo(() => backgroundShells(entries), [entries]);
  const running = shells > 0 ? bg.filter((s) => s.status === "running").slice(-shells) : [];
  const failed = bg.filter((s) => s.status === "failed" && s.endedAt != null && now - s.endedAt < FAILED_FOR);
  const branchSum = useBranchSummary(session.cwd, cr?.targetBranch ?? null, !maestro && !!session.branch, `${session.status}:${session.tool ?? ""}:${session.statusAt ?? 0}`);
  const totals = branchSum ? diffTotals(branchSum.files) : u?.linesAdded != null ? { added: u.linesAdded, removed: u.linesRemoved ?? 0 } : null;
  const ctx = u?.contextPercent ?? null;
  const level = ctx == null ? undefined : contextLevel(ctx);
  const todoDone = todos?.filter((t) => t.status === "completed").length ?? 0;
  const doing = todos?.find((t) => t.status === "in_progress");
  const canCompact = session.status === "idle" || session.status === "finished";
  const review = cr?.review === "approved" ? `Aprovado${cr.approvedBy.length ? ` por ${cr.approvedBy.join(", ")}` : ""}` : cr?.review === "changes" ? "Mudanças pedidas" : "Esperando review";

  return (
    <div className="summary">
      <Fold id="numbers" title="Visão geral" closed={closed} onToggle={toggle}>
        <div className="summary-tiles">
          <Tile
            label="Contexto"
            level={level}
            tip="Quanto da conversa cabe antes de o Claude compactar sozinho"
            value={
              ctx == null ? (
                "—"
              ) : (
                <>
                  <span className="usage-ring" data-level={level} aria-hidden="true">
                    <span className="usage-ring-dial summary-ring" style={{ "--pct": ctx } as CSSProperties} />
                  </span>
                  {Math.round(ctx)}%
                </>
              )
            }
            sub={ctx == null ? "Aparece depois da primeira resposta" : u?.contextTokens ? `${formatTokens(u.contextTokens)}${u.contextSize ? ` de ${formatTokens(u.contextSize)}` : ""} tokens` : "até a compactação"}
          />
          <Tile
            label="Tarefas"
            value={todos?.length ? `${todoDone} de ${todos.length}` : "—"}
            sub={!todos?.length ? "Sem lista do Claude" : doing ? (doing.activeForm ?? doing.content) : todoDone === todos.length ? "Tudo feito" : "Parado"}
          />
          <Tile
            label="Alterações"
            value={totals ? <Diff {...totals} /> : "—"}
            sub={
              branchSum
                ? `${branchSum.files.length} arquivo${branchSum.files.length === 1 ? "" : "s"}${branchSum.base ? ` · ↑${branchSum.ahead} ↓${branchSum.behind}` : ""}`
                : totals
                  ? "nesta conversa"
                  : "Nada alterado"
            }
            tip={branchSum?.base ? `${branchSum.ahead} commit(s) à frente e ${branchSum.behind} atrás de ${branchSum.base}` : undefined}
          />
          <Tile
            label="Tempo do Claude"
            value={u?.apiDurationMs != null ? formatDuration(u.apiDurationMs) : "—"}
            sub={u?.costUsd != null ? `${formatCost(u.costUsd)} estimado` : u?.durationMs != null ? `aberta há ${formatDuration(u.durationMs)}` : "Aparece depois da primeira resposta"}
            tip={
              u?.apiDurationMs != null
                ? `Tempo do Claude respondendo${u.durationMs != null ? `; sessão aberta há ${formatDuration(u.durationMs)}` : ""}${u.costUsd != null ? ". Custo estimado com preço de API; no plano, não é cobrado à parte" : ""}`
                : undefined
            }
          />
        </div>
        {level && level !== "ok" && (
          <div className="summary-ctx-warn" data-level={level}>
            <span>Perto da compactação automática. Compacte agora para escolher o momento.</span>
            <button type="button" className="btn btn-ghost btn-xs" disabled={!canCompact} data-tip={canCompact ? "Rodar /compact" : "Espere o Claude parar"} onClick={() => onCommand("/compact")}>
              Compactar
            </button>
          </div>
        )}
      </Fold>

      <Fold id="task" title={maestro ? "PDD" : "Tarefa"} meta={todos?.length ? `${todoDone} de ${todos.length}` : undefined} closed={closed} onToggle={toggle}>
        <div className="summary-box">
          <div className="summary-title" title={session.title}>
            {lines.title}
          </div>
          {session.card && (
            <button type="button" className="summary-sub summary-link" onClick={() => openUrl(session.card!.url)} data-tip={session.card.tracker === "jira" ? "Abrir no Jira" : "Abrir no ME.PRO"}>
              <LinkIcon /> {session.card.key} · {lines.status ?? (session.card.tracker === "jira" ? "Jira" : "ME.PRO")}
            </button>
          )}
          {lines.place && (
            <div className="summary-sub" title={maestro ? session.cwd : undefined}>
              {lines.place}
            </div>
          )}
          {!!todos?.length && (
            <>
              <div className="summary-sep" />
              <ul className="summary-todos">
                {todos.map((t, i) => (
                  <li key={i} data-s={t.status}>
                    <span className="summary-todo-box">{t.status === "completed" ? <CheckIcon /> : t.status === "in_progress" ? <RunningIcon /> : null}</span>
                    <span>{t.status === "in_progress" ? (t.activeForm ?? t.content) : t.content}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Fold>

      {score && (
        <Fold id="score" title="Partitura do PDD" closed={closed} onToggle={toggle}>
          {score}
        </Fold>
      )}

      {grant}

      {!maestro && (
      <Fold id="pr" title={cr ? crKind(cr.provider) : "Pull request"} meta={cr ? crRef(cr) : undefined} closed={closed} onToggle={toggle}>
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
      </Fold>
      )}

      {branchSum && (
        <Fold id="changes" title="Alterações" meta={totals && branchSum.files.length > 0 ? <Diff {...totals} /> : undefined} closed={closed} onToggle={toggle}>
          <div className="summary-branch mono" title={session.branch ?? undefined}>
            <span className="summary-branch-name">{session.branch}</span>
            {branchSum.base && (
              <span className="summary-branch-ab">
                ↑{branchSum.ahead} ↓{branchSum.behind} → {branchSum.base}
              </span>
            )}
          </div>
          {branchSum.files.length === 0 ? (
            <p className="summary-empty">Nenhum arquivo alterado {branchSum.base ? `em relação a ${branchSum.base}` : "desde o último commit"}.</p>
          ) : (
            <ul className="summary-files">
              {branchSum.files.slice(0, FILES_SHOWN).map((f) => {
                const parts = f.path.split("/");
                return (
                  <li key={f.path} title={f.path}>
                    <span className="summary-file-name">{parts.pop()}</span>
                    <span className="summary-file-dir">{parts.join("/")}</span>
                    {f.added == null ? <span className="summary-file-bin">binário</span> : <Diff added={f.added} removed={f.removed ?? 0} hideZero />}
                  </li>
                );
              })}
              {branchSum.files.length > FILES_SHOWN && <li className="summary-files-more">e mais {branchSum.files.length - FILES_SHOWN} na aba Arquivos</li>}
            </ul>
          )}
        </Fold>
      )}

      <Fold id="activity" title="Atividade" closed={closed} onToggle={toggle}>
        <div className="summary-activity" data-status={session.status}>
          <span className="summary-dot" />
          <span>
            {statusLabel(session)}
            {session.status === "working" && session.tool ? ` · ${session.tool}` : ""}
            {session.subagents ? ` · ${session.subagents} subagente${session.subagents > 1 ? "s" : ""}` : ""}
            {shells > 0 && (
              <span data-tip="Comandos que o Claude deixou rodando em segundo plano. No terminal, ↓ mostra e para cada um.">
                {` · ${shells} shell${shells > 1 ? "s" : ""} em paralelo`}
              </span>
            )}
          </span>
        </div>
        {running.length + failed.length > 0 && (
          <ul className="summary-shells" aria-label="Shells em segundo plano">
            {[...running, ...failed].map((s) => (
              <ShellRow key={s.id} shell={s} now={now} />
            ))}
          </ul>
        )}
        {session.summary && <p className="summary-note">{session.summary}</p>}
        {session.error && <p className="summary-note summary-warn">{session.error}</p>}
        {activity.length > 0 && (
          <ol className="summary-timeline">
            {activity.map((a) => (
              <li key={a.key}>
                <span className="summary-time">{a.at ? hhmm(a.at) : ""}</span>
                <span>{a.text}</span>
              </li>
            ))}
          </ol>
        )}
      </Fold>
    </div>
  );
}
