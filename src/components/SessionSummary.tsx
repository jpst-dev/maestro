import type { BaseDetails } from "../lib/useBaseNotices";
import { explicitBase, unknownBase } from "../lib/baseNotice";
import type { FeedbackOverride } from "../lib/useFeedback";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { OverlapState } from "../lib/useOverlap";
import { sameOrigin, summaryStage, type SummaryRequest } from "../lib/summaryStage";
import { useSummaryReveal } from "./useSummaryReveal";
import { SummaryCard } from "./SummaryCard";
import { SummaryReview } from "./SummaryReview";
import { invoke } from "../lib/diagnostics";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Session } from "../types";
import { statusLabel } from "../lib/attention";
import { agentName, codexEffortLabel, isCodex } from "../lib/codex";
import { buildsOf, reviewCardStatus, observedCr, crKind, crOf, crRef, type BuildState, type ChangeRequest, type ChangeState, type ReviewThread } from "../lib/board";
import { FeedbackControls, type FeedbackHandler } from "./FeedbackControls";
import { ModelMenu } from "./ModelMenu";
import { useHookPrompt, useRequests, useReceipts, receiptMap } from "../lib/permissions";
import { feedbacksFor, modeOf, type Feedback, type FeedbackModes } from "../lib/feedback";
import { CodexMark, FilesIcon, HistoryIcon, TodoIcon, PddIcon, DiffIcon, CheckIcon, CopyIcon, DropdownIcon, TerminalIcon, LinkIcon, PullRequestIcon, RunningIcon } from "./Icons";
import { activeCommand } from "../lib/chatPresentation";
import { footerShells, latestTodos, pendingTool } from "../lib/chat";
import { terminalScreen } from "../lib/terminals";
import { useChatItems, useTranscript } from "../lib/chatStore";
import { contextLevel, diffTotals, formatCost, formatDuration, formatTokens, isFoldOpen, readFolds, recentActivity, backgroundShells, toggleFold, type BgShell, type BranchSummary, type Folds } from "../lib/summary";
import type { lastWord } from "../lib/cardList";
import { currentReturn, meproKey, type MeproCard } from "../lib/mepro";
import type { whereOf } from "../lib/work";
import { unread, type SessionLog } from "../lib/sessionHistory";
import { SessionTimeline } from "./SessionHistory";

type Props = {
  onCode: (path: string, line: number) => void;
  /** Levam conteúdo ao rascunho do Chat. Sem Chat disponível, não há botão. */
  onCite?: { thread: (cr: ChangeRequest, thread: ReviewThread) => void; card: (card: MeproCard) => void };
  /** Do retorno do QA: o último comentário conhecido e o caminho para o card. */
  said?: ReturnType<typeof lastWord>;
  onCard?: () => void;
  qaScope?: string | null;
  onAnalyze?: () => void;
  onReply?: () => void;
  /** O que o Maestro viu mudar nesta sessão. */
  history: SessionLog | undefined;
  /** Abre o histórico completo, com o seletor das outras sessões. */
  onHistory: () => void;
  /** "Marcar como visto": avança a marca de leitura até a sequência que estava na tela. */
  onMarkRead: (through: number) => void;
  overlap: OverlapState;
  sessions: Session[];
  onPeer: (id: string) => void;
  reveal?: SummaryRequest;
  covered?: boolean;
  projectName?: string;
  verifiedCard?: MeproCard;
  onChanges: () => void;
  onShowTerminal?: () => void;
  baseDetails?: BaseDetails;
  showSummary?: (id:string|null) => void;
  retryBase?: (localChange?:boolean) => void;
  onRevealed: (shown: SummaryRequest) => void;
  session: Session;
  state: ChangeState | undefined;
  builds: BuildState | undefined;
  feedbackOverrides?: FeedbackOverride[];
  feedbackModes: FeedbackModes;
  /** Automações pausadas. */
  held?: boolean;
  onFeedbackAction: FeedbackHandler;
  onFeedback: (fb: Feedback) => void;
  /** Sem GitHub/GitLab conectado: o PR não aparece, e o resumo diz onde conectar. */
  connected: boolean;
  onConnect: () => void;
  /** Nome do pedido enquanto ele não existe. */
  request: "MR" | "PR";
  /** Card da aba no ME.PRO (status). */
  card?: MeproCard;
  /** História e PDD/Bug da aba ("onde estou"). */
  where: ReturnType<typeof whereOf>;
  /** Digita um comando no Claude da aba (ex.: /compact). */
  onCommand: (command: string) => void;
};

/** Seções que você abriu ou recolheu (vale para todas as abas e volta igual ao reabrir). */
const FOLDS_KEY = "summary.folds";
/** Formato antigo: só a lista das recolhidas. */
const CLOSED_KEY = "summary.closed";

function useFolds(request?: SummaryRequest, reveal?: string): [Folds, (id: string, wasOpen?: boolean) => void] {
  const [folds, setFolds] = useState(() => readFolds(localStorage.getItem(FOLDS_KEY), localStorage.getItem(CLOSED_KEY)));
  // Abrir um destino da fila não altera a preferência salva pelo usuário.
  useEffect(() => {
    if (!reveal) return;
    setFolds(prev => request?.section === "pr" && request.part === "comments"
      ? { ...prev, pr: true, comments: true } : { ...prev, [reveal]: true, ...(reveal === "overlap" ? { data: true } : {}) });
  }, [request, reveal]);
  const toggle = (id: string, wasOpen?: boolean) =>
    setFolds((prev) => {
      const next = toggleFold({ ...prev, [id]: wasOpen ?? isFoldOpen(prev, id) }, id);
      // Só a seção clicada é gravada: a que a fila abriu continua como estava no disco.
      const saved = readFolds(localStorage.getItem(FOLDS_KEY), localStorage.getItem(CLOSED_KEY));
      localStorage.setItem(FOLDS_KEY, JSON.stringify({ ...saved, [id]: next[id] }));
      return next;
    });
  return [folds, toggle];
}

const FOLD_ICONS: Record<string, () => ReactElement> = {
  pr: PullRequestIcon, task: TodoIcon, data: PddIcon, changes: DiffIcon, overlap: FilesIcon, activity: HistoryIcon, history: HistoryIcon,
};

/** Seção dos Detalhes que abre e fecha pelo título; `meta` fica visível mesmo fechada. */
function Fold({ id, title, meta, hint, folds, onToggle, children }: { id: string; title: string; meta?: ReactNode; hint?: string; folds: Folds; onToggle: (id: string) => void; children: ReactNode }) {
  const open = isFoldOpen(folds, id);
  const Icon = FOLD_ICONS[id];
  return (
    <section className="summary-fold" data-fold={id} data-open={open}>
      <button type="button" className="summary-fold-h" aria-expanded={open} onClick={() => onToggle(id)} data-tip={hint ?? (open ? "Recolher" : "Mostrar")}>
        <DropdownIcon />
        {Icon && <Icon />}
        <h3 className="summary-h">{title}</h3>
        {meta != null && <span className="summary-fold-meta">{meta}</span>}
      </button>
      {open && children}
    </section>
  );
}

/** `+12 −3`; `hideZero` tira o lado zerado (linha de arquivo). */
export function Diff({ added, removed, hideZero }: { added: number; removed: number; hideZero?: boolean }) {
  return (
    <span className="summary-diff">
      {(!hideZero || added > 0) && <span className="summary-add">+{added}</span>}
      {(!hideZero || removed > 0) && <span className="summary-del">−{removed}</span>}
    </span>
  );
}

/** Uma linha dos Detalhes: rótulo à esquerda, valor (e a ação dele) à direita. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

/** Chave de um card com o título dele ao lado. */
const Keyed = ({ id, title }: { id: string; title: string | null }) => (
  <span className="details-keyed" title={title ?? undefined}>
    <span className="mono">{id}</span> {title && <span className="muted">{title}</span>}
  </span>
);

/** Some sozinha quando não há aviso nem limite para mostrar (CSS). */
const Fix = ({ children }: { children: ReactNode }) => (
  <section className="details-fix" tabIndex={-1} aria-label="Correção automática">
    <h3 className="summary-h">Correção automática</h3>
    {children}
  </section>
);

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const FILES_SHOWN = 8;
const HISTORY_SHOWN = 6;

/** Branch comparada com a base, relida quando o Claude mexe e a cada 30 s. */
function useBranchSummary(cwd: string, base: string | null, enabled: boolean, tick: unknown): BranchSummary | null | undefined {
  const [sum, setSum] = useState<{cwd:string; base:string|null; value:BranchSummary|null}>();
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const t = window.setInterval(() => setBeat((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return setSum(undefined);
    let alive = true;
    invoke<BranchSummary>("git_summary", { root: cwd, base })
      .then((value) => alive && setSum({cwd,base,value}))
      .catch(() => alive && setSum({cwd,base,value:null}));
    return () => {
      alive = false;
    };
  }, [cwd, base, enabled, tick, beat]);
  return !enabled ? null : sum?.cwd === cwd && sum.base === base ? sum.value : undefined;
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
 * Revisão e CI antes do plano. Dados do projeto recolhidos, modelo e contexto sempre à mão.
 */
export function SessionSummary({ onCode, onCite, said, onCard, qaScope, onAnalyze, onReply, verifiedCard, projectName, onChanges, onShowTerminal, baseDetails, showSummary, retryBase, history, onHistory, onMarkRead, overlap, sessions, onPeer, reveal, covered, onRevealed, session, state, builds: buildState, feedbackModes, held, feedbackOverrides, onFeedbackAction, onFeedback, connected, onConnect, request, card, where, onCommand }: Props) {
  useEffect(() => {
    showSummary?.(session.id);
    return () => showSummary?.(null);
  }, [showSummary, session.id]);
  const cr = observedCr(state);
  const stage = summaryStage(session, state, verifiedCard);
  const hasCard = !!card && card.key === meproKey(session);
  const confirmedReturn = !!verifiedCard && currentReturn(session, { [verifiedCard.key]: verifiedCard });
  const own = crOf(state);
  const builds = buildsOf(buildState);
  const overrideOf = (f: Feedback | null) => feedbackOverrides?.find((o) => o.key === f?.key);
  const track = confirmedReturn || session.kind === "maestro" ? session.mepro : undefined;
  const fb = feedbacksFor(own, builds, track).find((f) => modeOf(feedbackModes, f) !== "off" || overrideOf(f)) ?? null;
  const feedbackOverride = overrideOf(fb);
  // O aviso ao Claude fica junto do que o motiva: o PR, ou a tarefa quando é a volta do card (e no maestro, que não tem PR).
  const feedbackInTask = session.kind === "maestro" || fb?.kind === "mepro";
  const feedbackControls = <FeedbackControls draftInstead={stage === "qa" && fb?.kind === "mepro"} override={feedbackOverride} session={session} feedback={fb} modes={feedbackModes} held={held} onSend={onFeedback} onAction={onFeedbackAction} />;
  const valid = !reveal || sameOrigin(reveal, session, cr);
  const part = valid && reveal?.section === "pr" ? reveal.part : undefined;
  // Keep an explicitly requested empty section mounted after focus is delivered.
  const [lastRequest, setLastRequest] = useState<SummaryRequest>();
  useEffect(() => { if (reveal) setLastRequest(reveal); }, [reveal]);
  const inspection = reveal ?? lastRequest;
  const inspectedPart = inspection?.section === "pr" && sameOrigin(inspection, session, cr) ? inspection.part : undefined;
  const target = reveal?.section === "task" ? (hasCard && session.kind !== "maestro" ? "card" : "data") : reveal?.section;
  const [folds, toggle] = useFolds(reveal, valid ? target : undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const fresh = unread(history);
  // A marca vai só até o que estava na tela no clique.
  const lastSeq = history?.events[history.events.length - 1]?.seq ?? 0;
  const selector = target === "feedback" ? ".details-fix"
    : target === "card" ? ".stage-card" : target === "base" ? ".base-notice"
    : part === "comments" || part === "ci" ? `[data-part="${part}"]` : `[data-fold="${target}"] > button`;
  const ready = !valid || (!!target && isFoldOpen(folds, target) && (part !== "comments" || isFoldOpen(folds, "comments")));
  const { root, notice: revealNotice, dismiss } = useSummaryReveal(reveal, valid, ready && !covered, selector, onRevealed);
  // O card inteiro pode ser substituído ao sair ou voltar ao QA. O retorno também pode sair sozinho.
  const lostCardFocus = useRef(false);
  const trackCardFocus = useCallback((section: HTMLElement | null) => {
    if (!section) return;
    return () => {
      if (section.contains(document.activeElement)) lostCardFocus.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!lostCardFocus.current) return;
    lostCardFocus.current = false;
    const panel = root.current;
    if (covered || !panel?.isConnected || panel.closest("[hidden], [inert]") || document.activeElement !== document.body ||
        document.querySelector("dialog[open], [role=dialog], [role=alertdialog], .popover")) return;
    // Ainda no layout da mesma sessão, antes que o Chat possa focar uma permissão recém-chegada.
    panel.focus({ preventScroll: true });
  });
  const items = useChatItems(session.id);
  const entries = useTranscript(session.id);
  const todos = latestTodos(items);
  const activity = session.kind === "maestro" ? recentActivity(entries, session.cwd) : [];
  const requests = useRequests(session.id);
  const hookPrompt = useHookPrompt(session.id);
  const receipts = useReceipts(session.id);
  const tool = session.status === "working" && session.tool === "Bash" && !requests.length && !hookPrompt ? pendingTool(items) : null;
  const command = tool && !receiptMap(receipts, items).get(tool.id)?.startsWith("recusado")
    ? activeCommand(tool, session) : null;
  const { comparison, busy, stale, count, compare } = overlap;
  const matches = comparison?.pairs.filter(p => p.left === session.id || p.right === session.id) ?? [];
  const base = comparison?.bases.get(session.id);
  const status = reviewCardStatus(session.mepro?.back ? { ...session, mepro: undefined } : session, state, buildState);
  const error = state && "error" in state ? state.error : null;
  const loading = state && "loading" in state;
  // A execução e o retorno do card têm linhas próprias.
  const prStatus = status.tone === "working" && !status.label.startsWith("Corrigindo") ? null : GENERIC.has(status.label) ? null : status.label;
  // A aba maestro não é repositório: sem branch nem PR, e a pasta é a do PDD. O card e o status estão no cabeçalho dela.
  const maestro = session.kind === "maestro";
  const u = session.usage;
  const agent = agentName(session);
  const { count: shells, now } = useShells(session.id);
  // A lista vem da conversa; o número do rodapé confirma quantos ainda rodam.
  const bg = useMemo(() => backgroundShells(entries), [entries]);
  const running = shells > 0 ? bg.filter((s) => s.status === "running").slice(-shells) : [];
  const failed = bg.filter((s) => s.status === "failed" && s.endedAt != null && now - s.endedAt < FAILED_FOR);
  const [baseRetry, retry] = useState(0);
  const branchSum = useBranchSummary(session.cwd, cr?.targetBranch ?? explicitBase(session) ?? null, !maestro && !!session.branch, `${session.status}:${session.tool ?? ""}:${session.statusAt ?? 0}:${baseRetry}`);
  const notice = baseDetails?.notice;
  const baseReading = baseDetails?.comparison;
  const changed = baseReading && (!branchSum?.counted || branchSum.branch !== baseReading.branch ||
    branchSum.headSha !== baseReading.headSha || branchSum.baseSha !== baseReading.baseSha || branchSum.baseRef !== baseReading.baseRef);
  const showCounts = branchSum?.counted && (!baseDetails || (notice?.kind !== "unknown" && !changed && !baseDetails.temporary));
  const pair = branchSum?.counted && branchSum.branch === session.branch && branchSum.base === notice?.target
    ? JSON.stringify([session.id,branchSum.branch,branchSum.baseRef,branchSum.headSha,branchSum.baseSha]) : null;
  const requested = useRef<string | null>(null);
  const recheck = !!(changed && pair && requested.current !== pair);
  useEffect(() => {
    if (recheck) {
      requested.current = pair;
      retryBase?.(true);
    } else if (!changed && baseReading) requested.current = null;
  },[recheck,pair,retryBase,changed,baseReading]);
  const totals = branchSum ? diffTotals(branchSum.files) : u?.linesAdded != null ? { added: u.linesAdded, removed: u.linesRemoved ?? 0 } : null;
  const ctx = u?.contextPercent ?? null;
  const level = ctx == null ? undefined : contextLevel(ctx);
  const todoDone = todos?.filter((t) => t.status === "completed").length ?? 0;
  const canCompact = session.status === "idle" || session.status === "finished";
  const doneBase = !!notice && !baseDetails.noBase && notice.kind === "current" && !changed;
  const branchDiff = totals ? <Diff {...totals} /> : null;
  const model = isCodex(session)
    ? <span data-tip="Troque modelo e esforço no terminal do Codex, com /model.">{[u?.model ?? session.launch?.model ?? "Modelo padrão", codexEffortLabel(u?.effort ?? session.launch?.effort)].filter(Boolean).join(" · ")}</span>
    : session.status === "exited"
      ? <span>{u?.model ?? "Encerrado"}</span>
      : <ModelMenu session={session} onCommand={onCommand} compact up={!maestro} />;

  const context = ctx == null ? (
    <span className="muted" data-tip="Aparece depois da primeira resposta">—</span>
  ) : (
    <>
      <span className="details-meter" data-level={level} data-tip={`${u?.contextTokens ? `${formatTokens(u.contextTokens)}${u.contextSize ? ` de ${formatTokens(u.contextSize)}` : ""} tokens. ` : ""}Quanto da conversa cabe antes de o ${agent} compactar sozinho`}>
        {maestro ? <span className="usage-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, ctx)}%` }} /></span>
          : <span className="stage-context" aria-hidden="true" style={{ background: `conic-gradient(currentColor ${Math.min(100, ctx)}%, var(--border-strong) 0)` }} />}
        {Math.round(ctx)}%
      </span>
      {level && level !== "ok" && !isCodex(session) && (
        <button type="button" className="link-btn" disabled={!canCompact} data-tip={canCompact ? "Resumir a conversa agora, antes da compactação automática" : `Espere o ${agent} parar`} onClick={() => onCommand("/compact")}>
          Compactar
        </button>
      )}
    </>
  );
  const data = (
    <dl className="details-rows" tabIndex={-1}>
      {!maestro && !hasCard && session.card && (
        <Row label="Card">
          <button type="button" className="details-link mono" onClick={() => openUrl(session.card!.url)} data-tip={session.card.tracker === "jira" ? "Abrir no Jira" : "Abrir no ME.PRO"}>
            {session.card.key} <LinkIcon />
          </button>
        </Row>
      )}
      {!maestro && session.branch && (
        <Row label={cr ? crKind(cr.provider) : request}>
          {cr ? (
              <button type="button" className="details-link mono" onClick={() => openUrl(cr.webUrl)} data-tip={`Abrir no ${cr.provider === "gitlab" ? "GitLab" : "GitHub"}`}>
                <span>{crRef(cr)} → {cr.targetBranch}</span> <LinkIcon />
              </button>
          ) : loading ? (
            <span className="muted">Procurando…</span>
          ) : error ? (
            <span className="muted">Consulta indisponível</span>
          ) : state && "unsupported" in state ? (
            <span className="muted">Sem integração para este repositório</span>
          ) : connected ? (
            <span className="muted">Ainda não aberto</span>
          ) : (
            <button type="button" className="link-btn" data-tip="Conecte o GitHub ou o GitLab para ver o CI e a revisão aqui" onClick={onConnect}>Conectar GitHub ou GitLab</button>
          )}
        </Row>
      )}
      {!hasCard && where && where.work.key !== session.card?.key && (
        <Row label={where.work.kind === "bug" ? "Bug" : "PDD"}><Keyed id={where.work.key} title={where.workTitle} /></Row>
      )}
      {!hasCard && where?.story && where.story.key !== session.card?.key && <Row label="História"><Keyed id={where.story.key} title={where.story.title} /></Row>}
      {!maestro && (
        <Row label="Branch">
          {session.branch ? (
            <button type="button" className="details-link mono" title={session.branch} aria-label={`Copiar a branch ${session.branch}`} onClick={() => void navigator.clipboard.writeText(session.branch!).then(() => setCopied(true), () => {})}>
              <span>{session.branch}</span> {copied ? <CheckIcon /> : <CopyIcon />}
            </button>
          ) : (
            <span className="muted">Sem git</span>
          )}
        </Row>
      )}
      {!maestro && session.summary && <Row label="Último pedido"><span>{session.summary}</span></Row>}
      <Row label="Pasta"><span className="muted" title={session.cwd}>{maestro ? "Pasta do PDD" : session.worktreePath ? "Worktree própria" : "Principal do projeto"}</span></Row>
      {maestro && <Row label={agent}>{model}</Row>}
      {session.launch?.profileName && <Row label="Perfil inicial"><span>{session.launch.profileName}</span></Row>}
      {maestro && <Row label="Contexto">{context}</Row>}
      <Row label="Tempo">
        {u?.apiDurationMs == null && u?.durationMs == null ? (
          <span className="muted" data-tip="Aparece depois da primeira resposta">—</span>
        ) : (
          <span data-tip={`${u.apiDurationMs != null ? `Tempo do ${agent} respondendo` : "Tempo com a sessão aberta"}${u.apiDurationMs != null && u.durationMs != null ? `; sessão aberta há ${formatDuration(u.durationMs)}` : ""}${u.costUsd != null ? ". Custo estimado com preço de API; no plano, não é cobrado à parte" : ""}`}>
            {formatDuration(u.apiDurationMs ?? u.durationMs!)} {u.costUsd != null && <span className="muted">{formatCost(u.costUsd)}</span>}
          </span>
        )}
      </Row>
      {!maestro && (branchDiff || branchSum) && (
        <Row label="Código">
          <span data-tip={showCounts && branchSum?.base ? `${branchSum.ahead} commit(s) à frente e ${branchSum.behind} atrás de ${branchSum.base}` : branchSum ? undefined : "Nesta conversa"}>
            {branchDiff} {showCounts && <span className="muted">↑{branchSum!.ahead} ↓{branchSum!.behind}</span>}
          </span>
        </Row>
      )}
    </dl>
  );

  const planFolds = stage === "qa" && todos?.length && todoDone === todos.length ? { task: false, ...folds } : folds;
  const showExecution = !["finished", "idle"].includes(session.status) || !!session.error || !!session.subagents || shells > 0 || failed.length > 0;
  const overlapSection = count > 1 && (
    <Fold id="overlap" title="Arquivos em comum" meta={matches.length ? `com ${matches.length} ${matches.length === 1 ? "tarefa" : "tarefas"}` : undefined} folds={folds} onToggle={toggle}>
      <div className="overlap-actions">
        <button className="btn btn-ghost btn-xs" type="button" disabled={busy} onClick={compare}>
          {busy ? "Comparando…" : comparison || stale ? "Atualizar comparação" : "Comparar alterações"}
        </button>
        <span>{count} {count === 1 ? "sessão" : "sessões"}</span>
      </div>
      <div role="status" className="summary-empty">
        {stale ? "As sessões mudaram. Atualize a comparação." : comparison ? (
          <>
            {new Date(comparison.at).toLocaleTimeString("pt-BR")} · {base ? "Base " + base : "Base desconhecida"}
            {comparison.estimated && <div>Há bases estimadas pela branch padrão.</div>}
            {!!comparison.partial && <div className="overlap-warning">Comparação parcial em {comparison.partial} de {count} sessões. Pode haver outros arquivos em comum.</div>}
            {!matches.length && !comparison.partial && <div>Nenhum arquivo em comum com esta sessão.</div>}
            <div>Atualize após novas alterações.</div>
          </>
        ) : "Verifique se outras sessões alteraram os mesmos arquivos."}
      </div>
      {matches.map(pair => {
        const peer = sessions.find(s => s.id === (pair.left === session.id ? pair.right : pair.left));
        if (!peer) return null;
        return (
          <div key={peer.id} className="overlap-peer">
            <button type="button" onClick={() => onPeer(peer.id)} title={peer.branch ?? peer.title}>{peer.title} →</button>
            {pair.shared ? <span className="overlap-warning">Pasta compartilhada</span> : (
              <details open={pair.paths.length <= 3}>
                <summary>{pair.paths.length === 1 ? "1 arquivo em comum" : pair.paths.length + " arquivos em comum"}</summary>
                {pair.paths.map(path => <code key={path}>{path}</code>)}
              </details>
            )}
          </div>
        );
      })}
    </Fold>
  );
  const showOverlap = !!matches.length || stale;
  const execution = <>
    <div className="summary-activity" data-status={session.status}>
      <span className="summary-dot" />
      <span>
        {command && !maestro && onShowTerminal ? <button className="stage-run" type="button" onClick={onShowTerminal} data-tip="Ver no terminal"><TerminalIcon />{command}</button> : statusLabel(session)}
        {(!command || maestro) && session.status === "working" && session.tool ? ` · ${session.tool}` : ""}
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
    {maestro && session.summary && <p className="summary-note">{session.summary}</p>}
    {!maestro && session.error && session.status !== "error" && <p className="summary-note summary-warn">{session.error}</p>}
  </>;

  const inlineReturn = !maestro && feedbackInTask && hasCard && confirmedReturn;
  const activeStep = !maestro && showExecution && isFoldOpen(planFolds, "task")
    ? todos?.findIndex(t => t.status === "in_progress") ?? -1 : -1;
  const sections = (
    <div className="summary" ref={root} tabIndex={-1}>
      {revealNotice && <div role="status" className="summary-sub" data-reveal-notice tabIndex={-1}>
        {revealNotice} <button type="button" className="link-btn" onClick={dismiss}>Fechar</button>
      </div>}
      {maestro && session.error && <p className="summary-note summary-warn">{session.error}</p>}
      {hasCard && <SummaryCard key={card.key + stage} focusRef={trackCardFocus} session={session} stage={stage} card={card} stale={!verifiedCard} onCite={onCite?.card} said={said} onCard={onCard} qaScope={qaScope} onAnalyze={onAnalyze} onReply={onReply}
        returnControls={inlineReturn && <Fix>{feedbackControls}</Fix>}
        where={where} projectName={projectName} reopened={confirmedReturn && session.mepro?.back === "reopened"} />}
      {!maestro && loading && session.branch && <div role="status" className="summary-sub">Procurando {request}…</div>}
      {!maestro && error && <div role="status" className="summary-sub summary-warn">{error}</div>}
      {feedbackInTask && !inlineReturn && <Fix>{feedbackControls}</Fix>}

      {!maestro && (cr || builds.length > 0 || (buildState && "error" in buildState && buildState.error)) && (
          <SummaryReview part={inspectedPart} expanded={isFoldOpen(folds, "pr")} onExpand={() => toggle("pr")} cr={cr} own={!!own} builds={builds} onCode={onCode} onCite={onCite?.thread}
            loading={buildState && "loading" in buildState} error={buildState && "error" in buildState ? buildState.error : null}
            status={prStatus && !REVIEW_LABELS.has(prStatus) && !["Conflito", "Build falhou", "CI falhou"].includes(prStatus) ? status : undefined}
            conflictShown={notice?.kind === "conflict" && !changed}
            commentsOpen={isFoldOpen(folds, "comments")} onToggle={() => toggle("comments")} />
      )}

      {!maestro && !feedbackInTask && <Fix>{feedbackControls}</Fix>}

      {baseDetails && notice && (
        <dl className="details-rows task-base">
          <Row label="Base">
            <div className="base-notice" data-fold="base" data-ok={doneBase || undefined} tabIndex={-1} role="group" aria-label="Base da minha branch">
              {baseDetails.noBase ? <span className="summary-sub">Sem MR e sem base definida</span>
                : baseDetails.loading || recheck || (baseReading && branchSum === undefined) ? <span className="summary-sub">Conferindo a base…</span>
                : changed || baseDetails.temporary || notice.kind === "unknown" ? <>
                  <span className="summary-sub summary-warn">{unknownBase}</span>
                  <span className="summary-sub">{baseDetails.temporary ? "Falha temporária ao consultar o GitLab."
                    : notice.stale && !changed ? `A ${notice.target} avançou no GitLab. Rode git fetch para contar os commits`
                    : "Confira a branch, o destino e a referência local do GitLab."}</span>
                  {notice.stale && notice.key && !changed && <span className="summary-sub">{notice.label}</span>}
                  <button className="btn btn-small" onClick={() => { retry(n=>n+1); retryBase?.(); }}>Conferir novamente</button>
                </> : <>
                  <span className={notice.kind === "current" ? "summary-sub" : "summary-sub summary-warn"}>{notice.kind === "current" ? "Em dia com " + notice.target : notice.label}</span>
                  {notice.kind !== "current" && <span className="summary-sub">Revise as alterações antes de atualizar sua branch.</span>}
                </>}
              {baseDetails.automatic && <span className="summary-sub">O retorno de conflitos está em Automático e pode gerar push. Este aviso só abre os Detalhes.</span>}
            </div>
          </Row>
        </dl>
      )}

      {!!todos?.length && (
        <Fold id="task" title={`Plano do ${maestro ? "Maestro" : agent}`} meta={<>{todoDone === todos.length ? <span className="stage-done"><CheckIcon /></span> : <span className="stage-progress" aria-hidden="true">{todos.length <= 6 && todos.map((t, i) => <i key={i} data-s={t.status} />)}</span>}{todoDone} de {todos.length}</>} folds={planFolds} onToggle={id => toggle(id, isFoldOpen(planFolds, id))}>
          <ul className="summary-todos">
            {todos.map((t, i) => (
              <li key={i} data-s={t.status} aria-current={t.status === "in_progress" ? "step" : undefined}>
                <span className="summary-todo-box">{t.status === "completed" ? <CheckIcon /> : t.status === "in_progress" ? <RunningIcon /> : null}</span>
                <div>{t.status === "in_progress" ? (t.activeForm ?? t.content) : t.content}
                  {activeStep === i && <div className="stage-execution">{execution}</div>}
                </div>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {!maestro && showExecution && activeStep < 0 && <div className="stage-execution">{execution}</div>}

      {!maestro && showOverlap && overlapSection}
      {!maestro && session.branch && <button type="button" className="stage-changes" onClick={onChanges}>
        <DiffIcon /> Alterações locais <LinkIcon />
      </button>}
      <Fold id="history" title="Histórico" hint="O que o Maestro viu mudar nesta sessão: Claude, PR, CI, QA e avisos" meta={fresh ? `${fresh} ${fresh === 1 ? "novidade" : "novidades"}` : undefined} folds={folds} onToggle={toggle}>
        <SessionTimeline log={history} limit={HISTORY_SHOWN} newAfter={history?.read} />
        <div className="history-actions">
          <button type="button" className="link-btn" onClick={onHistory}>Histórico completo</button>
          {fresh > 0 && <button type="button" className="btn btn-ghost btn-xs" onClick={() => onMarkRead(lastSeq)}>Marcar como visto</button>}
        </div>
      </Fold>

      <Fold id="data" title="Dados da sessão" folds={folds} onToggle={toggle}>
        {data}
        {maestro && execution}
        {activity.length > 0 && (
          <ol className="summary-timeline" aria-label="Atividade">
            {activity.map((a) => (
              <li key={a.key}>
                <span className="summary-time">{a.at ? hhmm(a.at) : ""}</span>
                <span>{a.text}</span>
              </li>
            ))}
          </ol>
        )}
        {!maestro && !showOverlap && overlapSection}
        {!!branchSum?.files.length && (
          <Fold id="changes" title="Arquivos da branch" meta={branchSum.files.length} hint={branchSum.base ? `Tudo que mudou em relação a ${branchSum.base}, com o que já foi commitado` : undefined} folds={folds} onToggle={toggle}>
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
              {branchSum.files.length > FILES_SHOWN && <li className="summary-files-more">e mais {branchSum.files.length - FILES_SHOWN}</li>}
            </ul>
          </Fold>
        )}
      </Fold>
    </div>
  );
  if (maestro) return sections;

  return (
    <div className="task-summary">
      {sections}
      <div className="task-summary-footer">
        {isCodex(session) ? <CodexMark size={16} /> : <span className="session-star" aria-hidden="true">✳</span>}
        {model}
        <div className="task-context">{context} Contexto</div>
      </div>
    </div>
  );
}
