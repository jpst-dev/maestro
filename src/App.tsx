import { states as routineStates, useRoutineSchedule } from "./lib/useRoutineSchedule";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "./lib/diagnostics";
import { listen } from "@tauri-apps/api/event";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ActivityPayload, Project, Session, SessionView, TaskTarget, Usage, Worktree } from "./types";
import { cardUrl, firstMessage, parseSource, reuseTarget, type IssueDetails, type TaskPlan } from "./lib/source";
import { backgroundMeproApi, bugTaskPlan, classifyCard, findCardTab, findInvestigation, groupByWork, meproApi, restoreWork, whereOf } from "./lib/work";
import { findMaestro, maestroFirstPrompt, maestroLaunch, once, MAESTRO_PROJECT, MAESTRO_PROJECT_ID, pddMarkdown, type MaestroExtra } from "./lib/maestro";
import { pddReads, pddTreeReads, samePddStory, visiblePddCards } from "./lib/pddAccess";
import { citeTask, columnsFor, pddPage, storyRequest, taskText, type PddFilter, type PddStory } from "./lib/pddPage";
import { taskItems } from "./lib/taskList";
import type { PaletteAction, PaletteItem, PaletteLink } from "./lib/palette";
import { CommandPalette } from "./components/CommandPalette";
import { TaskGlyph } from "./components/TaskGlyph";
import { childrenOf } from "./lib/maestroNews";
import { Brand, MeMark } from "./components/Brand";
import { handleCall, type Call } from "./lib/mcpCalls";
import { findSession, handleThreadReplyError, type CheckCall, type McpContext, type ThreadReplyInput } from "./lib/mcpTools";
import { ThreadReplyDialog } from "./components/ThreadReplyDialog";
import { backendRecipe, hasPrepareSteps, recipeEnv, recipeFromRepo, type RecipeVars, type RepoConfig } from "./lib/recipe";
import type { PrepState } from "./types";
import { approvalText, EMPTY_ORCA, hasOrcaSteps, isTrusted, trustScript, type OrcaConfig } from "./lib/orca";
import { displayTitle, samePath, projectsFromPaths, splitTags, taskTitle } from "./lib/projects";
import { failOpening, openingSteps, setStep, type Opening, type OpeningStep, type StepKey } from "./lib/opening";
import { applyActivity, notificationFor, statusLabel } from "./lib/attention";
import { setUpdateChannel, useUpdateCheck } from "./lib/update";
import { applyTheme, THEMES } from "./lib/theme";
import { settingsWrites } from "./lib/settingsWrites";
import { DEFAULT_SETTINGS, loadArchived, loadProjects, loadSessions, loadSettings, saveArchived, saveProjects, saveSessions, saveSettings, type Settings } from "./lib/storage";
import { ArchiveScriptError, type ArchiveDecision, addArchived, canArchive, toArchived, type ArchivedSession, type ArchivePlan } from "./lib/archive";
import { ArchiveSessionDialog } from "./components/ArchiveSessionDialog";
import { claudeLaunch, followupStarted, resumeRequest, sessionsOnOpen } from "./lib/restore";
import { unsavedBySession, unsavedMessage } from "./lib/editorSync";
import { loadProblemMessage, saveDelay, type LoadPart } from "./lib/persistence";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMac, matchShortcut, shortcutLabel } from "./lib/shortcuts";
import { disposeTerminal, killTerminal, onLocalLink, terminalDraft, terminalExited, terminalLaunch, terminalScreen, writeToTerminal } from "./lib/terminals";
import { StatusBar } from "./components/StatusBar";
import { Sidebar } from "./components/Sidebar";
import { PublicationReceipt } from "./components/ReviewPublishDialog";
import type { Outcome as PublicationOutcome } from "./lib/reviewPublication";
import { ReviewSession } from "./components/ReviewSession";
import { useIncomingReviews } from "./lib/useIncomingReviews";
import { composeInbox, inboxKey, needsReview, nextItem, type InboxItem } from "./lib/reviewInbox";
import { useBaseNotices } from "./lib/useBaseNotices";
import { decisionQueue, type DecisionRow } from "./lib/decisionQueue";
import { finishReveal, requestSummary, type SummaryPart, type SummaryRequest } from "./lib/summaryStage";
import { useOverlap } from "./lib/useOverlap";
import { SessionSummary } from "./components/SessionSummary";
import { GrantMenu } from "./components/GrantPanel";
import { canRelaunch, needsTerminalStop, grantDiffers, grantFor, grantStamp, grantStarted, type Grant } from "./lib/grant";
import { BrowserPane, disposeBrowser, openInBrowser } from "./components/BrowserPane";
import { normalizeUrl, readServers } from "./lib/browser";
import type { FileRequest, FileTab } from "./components/code/CodePanel";
import { TaskHeader } from "./components/TaskHeader";
import { TaskTabs, ToolTabs } from "./components/TaskTabs";
import { explicitBase } from "./lib/baseNotice";
import { diffTab } from "./lib/changes";
import { addShell, centerTabs, cycleTab, dropShell as withoutShell, NEW_CENTER, parseShellId, renameShell, revealEditor, selectTab, selectTool, shellId, shellName, type Center, type Place, type Tool } from "./lib/centerTabs";
import { deliverySteps, type Step } from "./lib/deliverySteps";
import { taskState } from "./lib/taskState";
import { nextAction, type NextAction } from "./lib/nextAction";
import { TerminalView } from "./components/TerminalView";
import { RenameTerminalDialog } from "./components/RenameTerminalDialog";
import { ChatView } from "./components/ChatView";
import { commitPrefix, markCommitted, roundedMinutes, trackWork, workedMs } from "./lib/worktime";
import { prTitle, sendBlock } from "./lib/ship";
import { EDITION } from "./lib/edition";
import { useConsultations } from "./lib/useConsultations";
import { opinionOf, opinionSignals, tabPlace } from "./lib/consultations";
import { OpinionPanel } from "./components/OpinionPanel";
import type { OpinionTabs } from "./components/OpinionCard";
import type { LeaveGuard } from "./components/PromptTemplates";
import { AsksMenu } from "./components/AsksMenu";
import { PddDialogs, restOnPdd, type PddAccess, type PddOpen, type Shown } from "./components/PddDialogs";
import { PddHeader, PddProgress, PddSide, spotOf } from "./components/PddPage";
import { endsInterrupted, todoProgress } from "./lib/glance";
import { appendTranscript, disposeTranscript, transcriptItems } from "./lib/chatStore";
import { addRequest, beginPermissionWait, clearReceipts, closeRequest, endPermissionWait, isPermissionPending, openRequests, settle, useDecisionRequests, type PermissionRequest } from "./lib/permissions";
import { bringBlock, cardRef, changeDraft, cleanExternal, dropDraft, returnRef, returnRequest, summaryReturnRef, gitlabAccount, newRefusal, otherGitlab, setDraftAccount, terminalQuote, threadRef, withText, withRef, type ChatDraft } from "./lib/chatDraft";
import { agentPaste, hasTrustCue, isModelSwitch, parseTerminalPrompt, opensTerminal, slashItems, typedText, type QueueEntry, type TranscriptEntry } from "./lib/chat";
import { NewTaskDialog } from "./components/NewTaskDialog";
import { CardReadNotice } from "./components/NewTaskParts";
import { captureTask, stopTask, type CloseTarget } from "./lib/sessionClose";
import { CloseSessionDialog, type CloseOptions } from "./components/CloseSessionDialog";
import { newRisks, RISK_CHANGED, type Safety } from "./lib/safety";
import { OpeningView } from "./components/OpeningView";
import { EditProjectDialog } from "./components/EditProjectDialog";
import { ImportReposDialog } from "./components/ImportReposDialog";
import { SECTIONS as SETTINGS_SECTIONS, SettingsDialog, type Section as SettingsSection } from "./components/SettingsDialog";
import { Onboarding } from "./components/Onboarding";
import { shouldOnboard } from "./lib/onboarding";
import { launchArgs } from "./lib/model";
import { agentName, codexLaunch, isCodex } from "./lib/codex";
import { PrepInfo } from "./components/PrepInfo";
import { Inbox, type InboxPosition } from "./components/Inbox";
import type { AskPage } from "./components/InboxFocus";
import { MergeRequests } from "./components/MergeRequests";
import { cachedCard, Cards, type CardsProps } from "./components/Cards";
import type { CardDetails } from "./components/CardPane";
import type { CardPage } from "./lib/cardPage";
import { cardRows, countCards, lastWord, myName } from "./lib/cardList";
import { keepReads, keptStore, useKept, writeCard, writtenSince, type KeptStore } from "./lib/kept";
import { noteStatuses } from "./lib/cardHistory";
import { canWrite, forgetCards, nextCardRead, scopeOf, trustCards } from "./lib/cardScope";
import { cardFeed, keptAnd, touchesTree, type Changes } from "./lib/cardFeed";
import { latestStatuses, useMyCards } from "./lib/useMyCards";
import { changeRows, countOpen } from "./lib/mrList";
import type { MrPage } from "./lib/mrPage";
import { useLooseMrs } from "./lib/useLooseMrs";
import { Tasks } from "./components/Tasks";
import { resolveDeliveryStep, type DeliveryIntent } from "./components/taskDelivery";
import { useTaskMoves } from "./lib/useTaskMoves";
import { useRules } from "./lib/automationApi";
import { Automations, type AutomationsTab } from "./components/Automations";
import { heldMode, useAutomationPause } from "./lib/automationPause";
import type { FixedReport } from "./lib/teamReport";
import { MeproReports } from "./components/MeproReports";
import { listAutomations, modePatch, recentActivity, reportActivity, REPORTS, waitingActivity, type Activity, type ReviewTarget } from "./lib/automations";
import { clearReportFilters, type ReportDraft } from "./lib/reportFilters";
import { currentReturn, evidencePrompt, meproKey, taskKey, meproReadError, trackCard, type MeproCard } from "./lib/mepro";
import { WindowControls } from "./components/WindowControls";
import { useFeedback } from "./lib/useFeedback";
import { RuleRequestDialog, type FeedbackHandler } from "./components/FeedbackControls";
import { applyFeedbackAction } from "./lib/feedback";
import { flushSync } from "react-dom";
import { deliverDelegation, DRAFT_MESSAGE, noteUserInput, typeLine, NotSent } from "./lib/feedbackDelivery";
import { useReviewPoll } from "./lib/useReviewPoll";
import { useSessionHistory } from "./lib/useSessionHistory";
import { describeFact, eventsOf, lastFact } from "./lib/sessionHistory";
import { HistoryDialog } from "./components/SessionHistory";
import { completeReplyThread, crKind, crOf, crRef, observedCr, sameReplyTarget, type ChangeRequest, expiryWarning, threadNotice, type TokenInfo } from "./lib/board";
import { ArchiveIcon, AttentionIcon, AutomationIcon, BoardIcon, CardNavIcon, CloseIcon, CommentIcon, CopyIcon, FolderIcon, GearIcon, InboxNavIcon, LinkIcon, PauseIcon, PddIcon, PlayIcon, PlusIcon, ReportIcon, ThemeIcon } from "./components/Icons";
import { clamp, DETAILS, keyStep, loadFlag, loadNumber, saveFlag, sessionLayout, SIDEBAR, sidebarOverlay, startDrag, storedFlag } from "./lib/layout";
import type { MenuItem } from "./components/ActionMenu";

// O editor só é baixado quando o painel de código abre pela primeira vez.
const CodePanel = lazy(() => import("./components/code/CodePanel"));
const disposeCodePanel = (id: string) => import("./components/code/CodePanel").then((m) => m.disposeCodePanel(id));
const saveUnsaved = (id: string, root: string) => import("./components/code/CodePanel").then((m) => m.saveUnsaved(id, root));

function restartSession(s: Session): Session {
  return {
    ...s, status: "paused", interrupted: false, prompt: null, context: null, tool: null, subagents: 0,
    error: null, grantRetry: undefined, grantOpening: undefined, restarts: (s.restarts ?? 0) + 1,
  };
}

function sidebarLayout() {
  return !sidebarOverlay(window.innerWidth) ? "wide" : window.innerWidth >= 800 ? "compact" : "overlay";
}

function canRestoreFocus() {
  return document.activeElement === document.body && !document.querySelector("dialog[open], [role=dialog], [role=alertdialog], .popover");
}

type ReadIssue = ReturnType<typeof meproReadError>;
const NO_CARDS: Record<string, MeproCard> = {};
/** Árvores dos PDDs, com a conexão do ME.PRO que as leu. `denied`: PDDs que ela não pode ver. */
const NO_TREES: Record<string, MeproCard[]> = {};
/** Nome do terminal comum no rodapé. */
const SHELL_NAME = /^Win/i.test(navigator.platform) ? "PowerShell" : "Shell";

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  /** Projetos mais o interno das abas maestro, para achar o projeto de qualquer sessão. */
  const allProjects = [...projects, MAESTRO_PROJECT];
  const [loaded, setLoaded] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [summaryRequest, setSummaryRequest] = useState<SummaryRequest | null>(null);
  const onRevealed = useCallback((shown: SummaryRequest) => setSummaryRequest(current => finishReveal(current, shown)), []);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Projeto já escolhido ao abrir a nova tarefa pelo "+" do projeto.
  const [dialogProjectId, setDialogProjectId] = useState<string | null>(null);
  // Card já escolhido, vindo da página de Cards.
  const [dialogSource, setDialogSource] = useState<string | null>(null);
  useEffect(() => {
    if (!dialogOpen) setDialogProjectId(null);
    if (!dialogOpen) setDialogSource(null);
  }, [dialogOpen]);
  type Closing = {
    target: CloseTarget;
    check: () => Promise<void>;
    origin?: Call;
    archiveAttempt?: { script: string; outcome: "done" | "failed" | "timeout" };
    identity?: unknown;
    running?: boolean;
    resolve?: (result: string) => void;
    reject?: (error: unknown) => void;
  };
  const closeRequestRef = useRef<Closing | null>(null);
  const [closing, setClosing] = useState<Session | null>(null);
  /** Pedido de busca pelo atalho: em qual terminal, e um número que só cresce. */
  const [terminalFind, setTerminalFind] = useState({ id: "", n: 0 });
  const [renaming, setRenaming] = useState<{ id: string; n: number } | null>(null);
  /** Sessão com PR mergeado sendo arquivada (diálogo aberto). */
  const [archiving, setArchiving] = useState<Session | null>(null);
  const [archived, setArchived] = useState<ArchivedSession[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [writer] = useState(() => settingsWrites(DEFAULT_SETTINGS, saveSettings, setSettings));
  const [savingSettings, setSavingSettings] = useState<string[]>([]);
  const [settingsFailures, setSettingsFailures] = useState<string[]>([]);
  const persist = async (label: string, operation: Promise<void>) => {
    setSavingSettings(list => [...list, label]);
    try {
      await operation;
    } catch {
      setSettingsFailures(list => list.includes(label) ? list : [...list, label]);
    } finally {
      setSavingSettings(list => list.filter((_, i) => i !== list.indexOf(label)));
    }
  };
  const formSettings = writer.formView();
  const saveForm = (next: Settings) => { void persist("Configurações", writer.form(next, formSettings)); };
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Seção pedida pelo Ctrl+K; sem pedido, as Configurações abrem em Geral. */
  const [settingsStart, setSettingsStart] = useState<{ section: SettingsSection; n: number }>({ section: "general", n: 0 });
  useEffect(() => { if (!settingsOpen) setSettingsStart(({ n }) => ({ section: "general", n })); }, [settingsOpen]);
  // As Configurações registram aqui a pergunta de saída (alterações não salvas em Prompts).
  const settingsLeave = useRef<LeaveGuard | null>(null);
  // Configuração inicial: na primeira abertura sem projetos, ou pelas Configurações.
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // O tema já entrou em main.tsx pela cópia do localStorage; aqui vale o que está salvo.
  useEffect(() => {
    if (loaded) applyTheme(settings.theme);
  }, [loaded, settings.theme]);
  // Canal de atualização (Estável/Beta): trocar nas Configurações procura de novo.
  useEffect(() => {
    if (loaded) setUpdateChannel(settings.updateChannel);
  }, [loaded, settings.updateChannel]);
  const [baseView, setBaseView] = useState<"sessions" | "board" | "inbox" | "mrs" | "cards">("sessions");
  /** Pendência escolhida em Precisa de você (`inboxKey`). */
  const [inboxItem, setInboxItem] = useState<string | null>(null);
  const [reviewRoute, setReviewRoute] = useState<string | ReviewTarget | null>(null);
  const openedReview = typeof reviewRoute === "string" ? reviewRoute : reviewRoute?.review ?? null;
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const restoreReviewFocus = useRef(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [automationsTab, setAutomationsTab] = useState<AutomationsTab>("rules");
  /** O que abrir ao chegar em Relatórios; `n` muda a cada pedido. */
  const [reportStart, setReportStart] = useState<{ n: number; kind?: FixedReport["kind"]; intent?: "schedule" | "write" }>({ n: 0 });
  const [createRule, setCreateRule] = useState(false);
  const pause = useAutomationPause();
  const view = openedReview ? "review" : automationsOpen ? "automations" : baseView;
  const closeAutomations = () => {
    setOverlayRail(true);
    setAutomationsOpen(false);
    // A volta da sobreposição para uma sessão tem tratamento comum após os efeitos do centro.
    if (returnFromSidebar && baseView === "sessions" && current) {
      // O trilho salvo preserva o botão montado. Libere-o para a sessão recuperar o foco.
      document.querySelector<HTMLButtonElement>(".sidebar .nav-automations:focus")?.blur();
      return;
    }
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && !document.querySelector("dialog[open], [role=alertdialog]")) {
        document.querySelector<HTMLButtonElement>(".sidebar .nav-automations")?.focus();
      }
    });
  };
  // A seleção pode mudar ao fechar uma sessão em segundo plano.
  // Só uma navegação explícita deve sair da revisão e cancelar sua análise.
  const setView: typeof setBaseView = next => {
    // Remover inert na mesma renderização que reativa a sessão, antes dos efeitos de foco.
    if (next === "sessions") setOverlayRail(true);
    setAutomationsOpen(false);
    setReviewRoute(null);
    setBaseView(next);
  };
  const focusReview = (target: string | ReviewTarget | null) => {
    if (target && document.activeElement instanceof HTMLElement) reviewTrigger.current = document.activeElement;
    restoreReviewFocus.current = !target && !!openedReview;
    setReviewRoute(target);
  };
  // O terminal agenda o próprio foco ao voltar a ficar visível.
  // Restaurar a linha que abriu a revisão depois desse efeito dos filhos.
  useEffect(() => {
    if (openedReview || !restoreReviewFocus.current) return;
    restoreReviewFocus.current = false;
    const trigger = reviewTrigger.current;
    const frame = requestAnimationFrame(() => {
      if (trigger?.isConnected && !trigger.matches(":disabled") && trigger.getClientRects().length) trigger.focus();
      else document.querySelector<HTMLElement>(".inbox-item[aria-current='true'], .incoming header .incoming-text, .nav-row[aria-pressed='true']")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [openedReview]);

  // GitLab: token guardado (undefined = ainda conferindo) e MR de cada sessão.
  const [publicationReceipt,setPublicationReceipt]=useState<PublicationOutcome[]>();
  const [gitlab, setGitlab] = useState<TokenInfo | null | undefined>(undefined);
  const [gitlabFailed, setGitlabFailed] = useState(false);
  const [checkingGitlab, setCheckingGitlab] = useState(false);
  const gitlabAttempt = useRef(0);
  const checkGitlab = (baseUrl: string) => {
    const attempt = ++gitlabAttempt.current;
    setCheckingGitlab(true);
    void invoke<TokenInfo | null>("gitlab_status", { baseUrl }).then(info => {
      if (gitlabAttempt.current !== attempt) return;
      setCheckingGitlab(false);
      setGitlabFailed(false);
      setGitlab(info);
    }, () => {
      if (gitlabAttempt.current !== attempt) return;
      setCheckingGitlab(false);
      setGitlabFailed(true);
      setGitlab(null);
    });
  };
  const [githubProfile, setGithubProfile] = useState<TokenInfo | null | "failed">();
  const github = githubProfile === "failed" ? null : githubProfile;
  const githubAttempt = useRef(0);
  const [jira, setJira] = useState<TokenInfo | null | undefined>(undefined);
  const [teamcity, setTeamcity] = useState<TokenInfo | null | undefined>(undefined);
  const [jenkins, setJenkins] = useState<TokenInfo | null | undefined>(undefined);
  // ME.PRO: token guardado e os cards das sessões (status e responsável).
  const [meproStored, setMepro] = useState(false);
  const meproEnabled = EDITION.mepro || !!settings.meproUrl;
  const mepro = meproEnabled && meproStored;
  const [cardsAt, setCardsAt] = useState(0);
  const [cardError, setCardError] = useState<ReadIssue | null>(null);
  const [treeError, setTreeError] = useState<ReadIssue | null>(null);
  const [retryTrees, setRetryTrees] = useState(0);
  const manualTreeRead = useRef(false);
  const [meproAccount, setMeproAccount] = useState(0);
  const reports = useMemo<{ draft?: ReportDraft; runs: Activity[] }>(() => ({ runs: [] }),
    [meproAccount, mepro, settings.meproUrl]);
  // Só na memória, e só desta conexão: trocar de conta ou desconectar começa do zero.
  const keptCards = useMemo(() => ({ page: keptStore(), people: keepReads<string[]>(3_600_000), sprints: keepReads<string[]>(3_600_000) }), [meproAccount, mepro]);
  /** Filtro, busca, dobras e rolagem do Andamento de cada PDD. */
  const keptPdds = useMemo(() => new Map<string, KeptStore>(), [meproAccount]);
  const keptPdd = (key: string) => keptPdds.get(key) ?? keptPdds.set(key, keptStore()).get(key)!;
  const [batchConnection, setCardConnection] = useState(0);
  const cardRead = useRef(0);
  const [batchCards, setMeproCards] = useState<Record<string, MeproCard>>({});
  // A primeira resposta diz qual é a conexão. Outra, sem passar por Conexões, é outra conta: nada se junta, e tudo recomeça.
  const connectionSeen = useMemo(() => ({ connection: 0, gone: false }), [meproAccount, mepro]);
  const newestConnection = useRef(0);
  const onOtherConnection = useRef(() => {});
  const activeConnection = useRef(connectionSeen);
  useLayoutEffect(() => { activeConnection.current = connectionSeen; }, [connectionSeen]);
  const sameConnection = useCallback((connection?: number) => {
    const seen = connectionSeen;
    if (seen.gone || seen !== activeConnection.current) return false;
    if (connection === undefined) return true;
    // A geração do Rust só cresce. Uma resposta antiga não inicia outra troca de conta.
    if (!connection || connection < newestConnection.current) return false;
    newestConnection.current = connection;
    if (!seen.connection || seen.connection === connection) {
      seen.connection ||= connection;
      return true;
    }
    seen.gone = true;
    onOtherConnection.current();
    return false;
  }, [connectionSeen]);
  const feed = useMemo(() => cardFeed(async (cursor, skip) => {
    if (!sameConnection()) return null;
    const found = await invoke<Changes>("mepro_changes", { cursor, skip, polling: true });
    return sameConnection(found.connection) ? found : null;
  }), [meproAccount, mepro, sameConnection]);
  // A troca observada no feed invalida o lote anterior mesmo que o novo demore ou falhe.
  const feedConnection = useSyncExternalStore(feed.subscribe, feed.connection);
  const cardConnection = feedConnection > batchConnection ? 0 : batchConnection;
  const descriptions = useMemo(() => {
    const reads = pddReads(key => {
      if (sameConnection() && currentReads.current === reads && cardReads.current.connection === cardConnection) {
        forgetCards(keptCards.page, key ? { story: key } : { list: "pdd" });
      }
    });
    return reads;
  }, [feed, cardConnection, keptCards, sameConnection]);
  const treeCache = useMemo(() => pddTreeReads(), [feed, cardConnection]);
  const { trees, denied: deniedTrees } = useSyncExternalStore(treeCache.subscribe, treeCache.snapshot);
  const refused = useSyncExternalStore(descriptions.subscribe, descriptions.snapshot);
  const currentReads = useRef(descriptions);
  useLayoutEffect(() => { currentReads.current = descriptions; }, [descriptions]);
  /** Tempo para o feed, ordem de início para comparar o lote com o detalhe e a árvore. */
  const cardReads = useRef<{ connection: number; at: Record<string, number>; order: Record<string, number> }>({ connection: 0, at: {}, order: {} });
  // Confere também depois de uma espera e antes da próxima renderização.
  // Uma história irmã recusada sai do documento sem cancelar o pedido da história autorizada.
  const pddAllowed = (key: string) => {
    const scope = scopeOf(keptCards.page);
    return sameConnection() && !scope.lists.length && !scope.refused.includes(key);
  };
  const canPrepareStory = (root: string, story: string) => {
    const blocked = descriptions.snapshot();
    return pddAllowed(root) && pddAllowed(story) && currentReads.current === descriptions && cardConnection > 0 &&
      feed.connection() <= cardConnection && cardReads.current.connection === cardConnection &&
      !!blocked && !blocked.has(root) && !blocked.has(story) && !treeCache.snapshot().denied.includes(root);
  };
  const myCards = useMyCards(mepro, keptCards.page, feed, sameConnection);
  const meproCards = useMemo(() => cardConnection ? latestStatuses(batchCards, myCards.moves) : NO_CARDS,
    [cardConnection, batchCards, myCards.moves]);
  useLayoutEffect(() => {
    treeCache.sync((key, order) => {
      const seen = myCards.moves.get(key);
      if (seen && seen.at > order && canWrite(keptCards.page, key)) return { status: seen.status, statusCategoria: seen.category };
    });
  }, [treeCache, myCards.moves, keptCards]);
  const [cardScope] = useKept(keptCards.page, "scope", () => scopeOf(keptCards.page));
  const cardsDenied = mepro && cardScope.lists.length > 0;
  const currentCard = (key: string) => sameConnection() && canWrite(keptCards.page, key, cardScope.epoch);
  // Quem ainda espera uma resposta da conta anterior descobre aqui que ela não vale mais.
  const lastKept = useRef(keptCards);
  useLayoutEffect(() => {
    if (lastKept.current !== keptCards) forgetCards(lastKept.current.page);
    lastKept.current = keptCards;
  }, [keptCards]);
  // Conservar os cards na tela, mas suspender ações até confirmar a leitura.
  const verifiedCards = cardError ? NO_CARDS : meproCards;
  const reviewSource = useMemo(() => ({
    connected: !!(github || gitlab), githubUrl: settings.githubUrl, gitlabUrl: settings.gitlabUrl,
    teamcity: !!teamcity, jenkins: !!jenkins, teamcityUrl: settings.teamcityUrl, jenkinsUrl: settings.jenkinsUrl,
  }), [github, gitlab, teamcity, jenkins, settings.githubUrl, settings.gitlabUrl, settings.teamcityUrl, settings.jenkinsUrl]);
  const { mrs: polledMrs, builds, checkedAt, refreshing, refreshMrs } = useReviewPoll(sessions, projects, reviewSource, selectedId, setSessions);
  // O rascunho só guarda o que a conta de agora pode ver. Uma falha passageira não tira nada.
  const [gitlabRefusals, setGitlabRefusals] = useState(0);
  const refusedMrs = useRef(new Set<string>());
  // Um MR pode identificar outra conta antes de Configurações. Só uma reconferência
  // por divergência, mesmo se o perfil continuar antigo ou a consulta falhar.
  const [conflict, setConflict] = useState(false);
  // Sem perfil, uma identidade positiva anterior ainda prova uma troca. Não autoriza citar.
  const [lastReader, setLastReader] = useState<{ userId: number; url: string }>();
  const identity = useMemo(() => {
    const reads = Object.values(polledMrs).map(observedCr);
    const url = settings.gitlabUrl;
    const seen = reads.find(cr => cr?.gitlab && cr.gitlab.accountId > 0)?.gitlab;
    const userId = gitlab?.userId || (lastReader?.url === url && lastReader.userId) || seen?.accountId;
    if (!userId) return null;
    if (reads.some(cr => otherGitlab(cr, { userId, url }))) return "other";
    return seen ? userId : null;
  }, [gitlab, settings.gitlabUrl, polledMrs, lastReader]);
  const suspended = conflict || identity === "other";
  const mrs = useMemo(() => suspended
    ? Object.fromEntries(Object.entries(polledMrs).filter(([, state]) => observedCr(state)?.provider !== "gitlab"))
    : polledMrs, [suspended, polledMrs]);
  useLayoutEffect(() => {
    const changed = identity === "other" && !conflict;
    if (newRefusal(refusedMrs.current, polledMrs) || changed) {
      // Mesmo sem perfil conhecido, não aceitar a volta de uma referência antiga.
      setDraftAccount("gitlab", null);
      setGitlabRefusals(n => n + 1);
    }
    if (changed) {
      setConflict(true);
      checkGitlab(settings.gitlabUrl);
    } else if (typeof identity === "number") {
      if (lastReader?.userId !== identity || lastReader.url !== settings.gitlabUrl) {
        setLastReader({ userId: identity, url: settings.gitlabUrl });
      }
      if (conflict && gitlab?.userId === identity && !checkingGitlab) setConflict(false);
    }
  }, [polledMrs, identity, conflict, checkingGitlab, settings.gitlabUrl, lastReader, gitlab]);
  const gitlabWho = !suspended && gitlab?.userId ? { userId: gitlab.userId, url: settings.gitlabUrl, refusals: gitlabRefusals } : null;
  /** `null`: sem acesso. `undefined`: ainda não se sabe. */
  const gitlabKey = gitlabWho ? gitlabAccount(gitlabWho) : suspended || (gitlab === null && !gitlabFailed) ? null : undefined;
  useLayoutEffect(() => {
    if (gitlabKey !== undefined) setDraftAccount("gitlab", gitlabKey);
  }, [gitlabKey]);
  // Uma recuperação tardia do Chat também precisa pertencer à versão atual do acesso.
  const meproDraft = mepro && !cardsDenied ? `${meproAccount}:${cardScope.epoch}` : null;
  useLayoutEffect(() => setDraftAccount("mepro", meproDraft), [meproDraft]);
  const custom = useRules(gitlab, settings.gitlabUrl, gitlabFailed, () => checkGitlab(settings.gitlabUrl),
    reason => { incoming.connectionLost(reason); }, projects.some(p=>settings.reviewProjects?.includes(p.id)));
  const taskMoves = useTaskMoves({
    book: custom.book,
    connected: mepro, account: meproAccount, access: keptCards.page, cardsAt, connection: cardConnection, source: reviewSource, flow: settings.meproFlow, sessions, mrs, cards: verifiedCards, batch: batchCards, mine: myCards, held: pause.held,
  }, setMeproCards, myCards.moved);
  // Detalhes à direita da tarefa, em qualquer aba. Sem escolha salva, abre quando sobra espaço.
  const [detailsChoice, setDetailsOpen] = useState<boolean | null>(() => window.innerWidth >= DETAILS.narrow ? storedFlag("detailsOpen") !== false : null);
  const [savedDetailsWidth, setDetailsWidth] = useState(() => loadNumber("detailsWidth", 0));
  // Na janela estreita, a abertura inicial depende do espaço da conversa.
  useEffect(() => {
    const narrow = window.matchMedia(`(max-width: ${DETAILS.narrow - 1}px)`);
    const follow = () => setDetailsOpen(narrow.matches ? null : storedFlag("detailsOpen") !== false);
    narrow.addEventListener("change", follow);
    return () => narrow.removeEventListener("change", follow);
  }, []);
  /** Navegador aberto uma vez continua montado enquanto a tarefa está na tela: a página não recarrega. */
  const [browserFor, setBrowserFor] = useState<string | null>(null);
  // Centro de cada tarefa: a aba na tela e os terminais do "+".
  const [centers, setCenters] = useState<Record<string, Center>>({});
  const opinions = useConsultations(loaded, sessions, projects, settings, (id) => automationHeld.current || relaunching.current.has(id));
  const [revealOpinion, setRevealOpinion] = useState<string>();
  const [fileTabs, setFileTabs] = useState<Record<string, FileTab[]>>({});
  const fileTabsRef = useRef(fileTabs);
  fileTabsRef.current = fileTabs;
  // Falha ao gravar aparece uma vez (até uma gravação dar certo de novo).
  const persistWarned = useRef(false);
  const persisted = () => {
    persistWarned.current = false;
  };
  const persistFailed = (what: string, e: unknown) => {
    if (persistWarned.current) return;
    persistWarned.current = true;
    void message(`Não deu para gravar ${what}: ${String(e).replace(/^Error: /, "")}. O Maestro tenta de novo na próxima mudança. Se continuar, confira o espaço e a permissão da pasta de dados.`, {
      title: "Dados do Maestro",
      kind: "error",
    }).catch(() => {});
  };
  /** Arquivos alterados e ainda não commitados, por tarefa. */
  const [changeCounts, setChangeCounts] = useState<Record<string, number>>({});
  const [fileRequest, setFileRequest] = useState<(FileRequest & { sessionId: string }) | null>(null);
  const [editorHost, setEditorHost] = useState<HTMLDivElement | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  /** Descanso do foco quando some o que recebia a digitação: as teclas seguintes não vão a programa nenhum. */
  const focusRest = useRef<HTMLSpanElement>(null);
  const restFocus = (within: string) => {
    const focused = document.activeElement?.closest(within);
    if (!focused) return;
    // Com o diálogo aberto, o resto da janela não aceita foco.
    focused.closest("dialog")?.close();
    focusRest.current?.focus({ preventScroll: true });
  };
  const [frameWidth, setFrameWidth] = useState(window.innerWidth);
  useLayoutEffect(() => {
    const frame = workspace.current!;
    const measure = () => { if (frame.clientWidth) setFrameWidth(frame.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const [localUrls, setLocalUrls] = useState<Record<string, string[]>>({});
  /** Último endereço local de cada terminal. Vale só para a abertura em que apareceu. */
  const [servers, setServers] = useState<Record<string, { url: string; launch: string }>>({});
  const [findSignal, setFindSignal] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [archivedSignal, setArchivedSignal] = useState(0);

  useEffect(() => {
    // Uma parte que não abre segue vazia, mas com aviso e com o arquivo anterior guardado.
    const problems: { part: LoadPart; error: string }[] = [];
    const part = <T,>(name: LoadPart, read: Promise<T>, fallback: T) =>
      read.catch((e) => {
        problems.push({ part: name, error: String(e) });
        return fallback;
      });
    Promise.all([part("projetos", loadProjects(), []), part("configurações", loadSettings(), DEFAULT_SETTINGS)]).then(async ([p, st]) => {
      // Abas da última vez voltam pausadas; o Claude retoma cada conversa com --resume.
      const notes: string[] = [];
      const restored = await sessionsOnOpen(
        st.resumeMode,
        () => part("abas", loadSessions([...p.map((x) => x.id), MAESTRO_PROJECT_ID]), []),
        () => invoke<string[]>("consultation_tabs").catch(() => {
          notes.push("Não foi possível conferir quais abas têm consultas. As abas salvas voltaram pausadas para preservar o trabalho.");
          return null;
        }),
      );
      notes.push(...((await invoke<string[] | null>("workspace_recovery").catch(() => null)) ?? []));
      if (problems.length) {
        const kept = await invoke<string>("workspace_preserve", { file: "workspace.json" }).catch(() => null);
        notes.push(loadProblemMessage(problems, kept));
      }
      if (notes.length) void message(notes.join("\n\n"), { title: "Dados do Maestro", kind: "warning" }).catch(() => {});
      const lastSelected = localStorage.getItem("selectedSession");
      setProjects(p);
      if (shouldOnboard(st.onboarded, p.length)) setOnboardingOpen(true);
      else if (!st.onboarded) {
        // Quem já usava o app antes da tela de primeiro uso não a vê.
        st = { ...st, onboarded: true };
        void persist("Configuração inicial", writer.write(() => ({ onboarded: true })));
      }
      writer.load(st);
      setSessions(restored);
      setSelectedId(st.resumeMode === "off" ? null : restored.find((s) => s.id === lastSelected)?.id ?? restored[0]?.id ?? null);
      setLoaded(true);
      loadArchived().then(setArchived).catch(() => {});
      checkGitlab(st.gitlabUrl);
      const attempt = ++githubAttempt.current;
      invoke<TokenInfo | null>("github_status", { baseUrl: st.githubUrl }).then(info => {
        if (githubAttempt.current === attempt) setGithubProfile(info);
      }, () => {
        if (githubAttempt.current === attempt) setGithubProfile("failed");
      });
      if (st.jiraUrl)
        invoke<TokenInfo | null>("jira_status", { baseUrl: st.jiraUrl })
          .then(setJira)
          .catch(() => setJira(null));
      else setJira(null);
      for (const [cmd, url, set] of [
        ["teamcity_status", st.teamcityUrl, setTeamcity],
        ["jenkins_status", st.jenkinsUrl, setJenkins],
      ] as const) {
        if (url)
          invoke<TokenInfo | null>(cmd, { baseUrl: url })
            .then(set)
            .catch(() => set(null));
        else set(null);
      }
    });
  }, []);

  const savedOrigins = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const paths = JSON.stringify(projects.map(p => [p.id, p.path]));
    const changed = savedOrigins.current !== null && paths !== savedOrigins.current;
    let current = true;
    void saveProjects(projects).then(() => {
      if (!current) return;
      savedOrigins.current = paths;
      if (changed && custom.book?.rules.some(r => r.mode === "ask" && (r.trigger === "qa" || r.trigger === "taskFlow"))) {
        custom.reload();
      }
    });
    return () => { current = false; };
  }, [projects, loaded]);

  // Abas abertas e a conversa de cada uma, para retomar ao reabrir o app.
  // Os hooks mudam as sessões a toda hora: espera meio segundo de calma, mas
  // nunca mais de 2 s desde a primeira mudança. Grava no disco de verdade, para
  // uma falha aparecer em vez de sumir no autosave do plugin.
  const pendingSince = useRef<number | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const now = Date.now();
    pendingSince.current ??= now;
    const timer = window.setTimeout(() => {
      pendingSince.current = null;
      saveSessions(sessionsRef.current, true).then(persisted, (e) => persistFailed("as abas abertas", e));
    }, saveDelay(now, pendingSince.current));
    return () => window.clearTimeout(timer);
  }, [sessions, loaded]);
  useEffect(() => {
    if (!loaded) return;
    if (selectedId) localStorage.setItem("selectedSession", selectedId);
    else localStorage.removeItem("selectedSession");
  }, [selectedId, loaded]);

  // Sessão na tela: os eventos chegam fora do ciclo do React.
  const pageOpen = settingsOpen || onboardingOpen;
  const current = sessions.find((s) => s.id === selectedId) ?? null;
  const center = (selectedId && centers[selectedId]) || NEW_CENTER;
  const currentTab = center.active;
  const layout = sessionLayout(frameWidth, savedDetailsWidth, current?.kind === "maestro");
  // Os ouvintes de notificações são registrados uma vez, antes dos redimensionamentos.
  const toolOverlay = useRef(layout.overlay);
  toolOverlay.current = layout.overlay;
  const hasTools = !!current && !current.opening && currentTab !== "score";
  const detailsOpen = detailsChoice ?? (view === "sessions" && hasTools && !layout.overlay && storedFlag("detailsOpen") !== false);
  const panelOpen = hasTools && (detailsOpen || center.wide);
  const wide = panelOpen && center.wide;
  const covered = wide || (panelOpen && layout.overlay);
  const inspecting = center.inspecting && current?.status === "paused" && currentTab === "agent";
  const onClaude = currentTab === "agent" && !covered && !inspecting;
  const chatMode = !!current && !inspecting && !current.opening && current.view === "chat" && !isCodex(current);
  const visibleClaude = selectedId && view === "sessions" && !pageOpen && onClaude
    ? selectedId : null;
  const visibleClaudeRef = useRef(visibleClaude);
  visibleClaudeRef.current = visibleClaude;
  const centersRef = useRef(centers);
  centersRef.current = centers;
  // O fim de um terminal comum fecha a aba dele (lido pelo listener de pty://exit).
  const dropShellRef = useRef<(id: string, n: number) => void>(() => {});
  // Abas reabertas para aplicar a concessão do PDD: o fim do Claude velho
  // reabre a aba (com --resume) em vez de marcá-la como encerrada.
  const relaunching = useRef(new Set<string>());
  const grantPending = useRef(new Set<string>());
  const [delegations, setDelegations] = useState<{ from: string; to: string }[]>([]);

  // Abrir a sessão (ou voltar para a janela com ela na tela) conta como ver.
  useEffect(() => {
    const markSeen = () => {
      const id = visibleClaudeRef.current;
      if (!id || !document.hasFocus()) return;
      setSessions((prev) => (prev.some((s) => s.id === id && s.unseen) ? prev.map((s) => (s.id === id ? { ...s, unseen: false } : s)) : prev));
    };
    markSeen();
    window.addEventListener("focus", markSeen);
    return () => window.removeEventListener("focus", markSeen);
  }, [visibleClaude]);

  // Saída dos terminais, estado vindo dos hooks e da statusLine, fim dos processos.
  useEffect(() => {
    // Toda mudança de estado passa pela contagem do tempo trabalhado.
    const update = (id: string, fn: (s: Session) => Session) =>
      setSessions((prev) => prev.map((s) => (s.id === id ? trackWork(s, fn(s), Date.now()) : s)));
    const lastStatus = new Map<string, Session["status"]>();
    /** Fim da última saída de cada terminal: um endereço pode chegar em dois pedaços. */
    const cut = new Map<string, { launch: string; tail: string; open?: string }>();
    const unlisteners = [
      getCurrentWindow().listen<{ id: string; data: string; n?: number } & { launch: string }>("pty://output", ({ payload }) => {
        writeToTerminal(payload.id, payload.data, payload.launch, payload.n);
        if (!payload.launch || terminalLaunch(payload.id) !== payload.launch) return;
        // Servidor local no terminal (do Claude ou do "+") vira atalho no Navegador.
        const last = cut.get(payload.id);
        const { urls, open, tail } = readServers(last?.launch === payload.launch ? last.tail : "", payload.data);
        cut.set(payload.id, { launch: payload.launch, tail, open });
        const url = urls[urls.length - 1];
        if (url) {
          const owner = parseShellId(payload.id)?.sessionId ?? payload.id;
          setServers((prev) => prev[payload.id]?.url === url && prev[payload.id].launch === payload.launch ? prev : { ...prev, [payload.id]: { url, launch: payload.launch } });
          setLocalUrls((prev) => {
            // O que estava pela metade dá lugar ao endereço inteiro.
            const known = (prev[owner] ?? []).filter((u) => u !== last?.open || urls.includes(u));
            const add = urls.filter((u) => !known.includes(u));
            return add.length ? { ...prev, [owner]: [...known, ...add].slice(-5) } : prev;
          });
        }
      }),
      getCurrentWindow().listen<ActivityPayload & { launch: string }>("pty://activity", ({ payload }) => {
        if (!payload.launch || terminalLaunch(payload.id) !== payload.launch) return;
        if (payload.status !== "finished") noteUserInput(payload.id, payload.status === "working");
        const watching = payload.id === visibleClaudeRef.current && document.hasFocus();
        // Estado anterior guardado aqui: dois eventos seguidos (pedido de
        // permissão + aviso) chegam antes do React atualizar a lista.
        const session = sessionsRef.current.find((s) => s.id === payload.id);
        const previous = lastStatus.get(payload.id) ?? session?.status;
        if (payload.status === "input") beginPermissionWait(payload.id);
        else endPermissionWait(payload.id);
        lastStatus.set(payload.id, payload.status);
        if (session && previous && settingsRef.current.notify) {
          const project = projectsRef.current.find((p) => p.id === session.projectId);
          const note = notificationFor({ ...session, status: previous }, payload, watching, project?.name);
          if (note) invoke("notify_session", { sessionId: payload.id, ...note }).catch(() => {});
        }
        update(payload.id, (s) => applyActivity(s, payload, watching));
      }),
      // Clique numa notificação: abre a sessão dela.
      listen<string>("notification://opinion", async ({ payload }) => {
        const { book } = opinions;
        const page = await book.refresh(payload);
        if (!page) return;
        const show = () => {
          const entry = book.snapshot().get(payload);
          if (!entry || !opinionOf(entry).decision || !sessionsRef.current.some(s => s.id === payload)) return;
          setSettingsOpen(false);
          setOnboardingOpen(false);
          setSelectedId(payload);
          setView("sessions");
          openTab(payload, "opinion");
        };
        if (settingsLeave.current) settingsLeave.current(show);
        else show();
      }),
      listen<string>("notification://open", ({ payload }) => {
        const show = () => {
          if (!sessionsRef.current.some(s => s.id === payload)) return;
          setSettingsOpen(false);
          setOnboardingOpen(false);
          setSelectedId(payload);
          setView("sessions");
          showAgent(payload);
        };
        if (settingsLeave.current) settingsLeave.current(show);
        else show();
      }),
      getCurrentWindow().listen<Omit<Usage, "receivedAt"> & { id: string } & { launch: string }>("pty://usage", ({ payload }) => {
        if (!payload.launch || terminalLaunch(payload.id) !== payload.launch) return;
        const { id, ...usage } = payload;
        update(id, (s) => ({ ...s, usage: { ...usage, receivedAt: Date.now() } }));
      }),
      listen<PrepState & { id: string }>("worktree://prepare", ({ payload }) => {
        const { id, ...prep } = payload;
        update(id, (s) => ({ ...s, prep }));
      }),
      // Histórico da conversa para a visão de chat (chega desde o começo da sessão).
      getCurrentWindow().listen<{ id: string; reset: boolean; replay?: boolean; entries: (TranscriptEntry | QueueEntry)[] } & { launch: string }>("pty://transcript", ({ payload }) => {
        if (!payload.launch || terminalLaunch(payload.id) !== payload.launch) return;
        if (payload.reset) clearReceipts(payload.id);
        appendTranscript(payload.id, payload.entries, payload.reset, payload.replay);
        const said = payload.entries.filter((e): e is TranscriptEntry => e.type !== "queue");
        // O histórico também sinaliza Esc em versões sem o hook Interrupt.
        const todos = todoProgress(said);
        const stopped = !payload.reset && !payload.replay && endsInterrupted(said);
        if (todos || payload.reset || stopped) {
          if (stopped) {
            lastStatus.set(payload.id, "idle");
            endPermissionWait(payload.id);
            for (const { id } of openRequests(payload.id)) {
              closeRequest(id);
              invoke("permission_release", { id }).catch(() => {});
            }
          }
          update(payload.id, (s) => {
            let next = todos ? { ...s, todos } : payload.reset ? { ...s, todos: null } : s;
            if (stopped && (s.status === "working" || s.status === "input")) next = { ...next, status: "idle", tool: null, subagents: 0, unseen: false, attentionAt: undefined, statusAt: Date.now() };
            return next;
          });
        }
        // Pedido já respondido no terminal: o resultado apareceu na conversa.
        for (const id of settle(payload.id, payload.replay)) invoke("permission_release", { id }).catch(() => {});
      }),
      // Pedido de permissão segurado pelo app: vira cartão no chat.
      getCurrentWindow().listen<PermissionRequest & { launch: string }>("chat://permission", ({ payload }) => {
        if (!payload.launch || terminalLaunch(payload.session) !== payload.launch) {
          void invoke("permission_release", { id: payload.id }).catch(() => {});
          return;
        }
        noteUserInput(payload.session);
        if (!addRequest(payload)) invoke("permission_release", { id: payload.id }).catch(() => {});
      }),
      getCurrentWindow().listen<{ id: number }>("chat://permission-closed", ({ payload }) => closeRequest(payload.id)),
      getCurrentWindow().listen<{ id: string } & { launch: string }>("pty://exit", ({ payload }) => {
        if (!payload.launch || terminalLaunch(payload.id) !== payload.launch) return;
        noteUserInput(payload.id);
        endPermissionWait(payload.id);
        terminalExited(payload.id, payload.launch);
        const shell = parseShellId(payload.id);
        if (shell) return dropShellRef.current(shell.sessionId, shell.n);
        if (relaunching.current.delete(payload.id)) {
          // Terminal novo (a chave do TerminalView muda); o primeiro pedido não se repete.
          if (payload.id === visibleClaudeRef.current) restFocus(".terminal-foot");
          disposeTerminal(payload.id);
          lastStatus.set(payload.id, "paused");
          update(payload.id, restartSession);
          return;
        }
        lastStatus.set(payload.id, "exited");
        update(payload.id, (s) => ({ ...s, status: "exited", tool: null, subagents: 0, unseen: false }));
      }),
    ];
    return () => {
      unlisteners.forEach((p) => p.then((off) => off()));
    };
  }, []);

  /** Muda e salva parte das configurações (integrações, configuração inicial). */
  const patchSettings = (patch: Partial<Settings>) => { void persist("Configurações", writer.write(() => patch)); };
  const onGitlab = (info: TokenInfo | null, url: string) => {
    setConflict(false);
    setLastReader(undefined);
    gitlabAttempt.current++;
    setCheckingGitlab(false);
    setGitlabFailed(false);
    patchSettings({ gitlabUrl: url });
    setGitlab(info);
  };
  const onGithub = (info: TokenInfo | null, url: string) => {
    patchSettings({ githubUrl: url });
    githubAttempt.current++;
    setGithubProfile(info);
  };
  const onJira = (info: TokenInfo | null, url: string) => {
    patchSettings({ jiraUrl: url });
    setJira(info);
  };
  useEffect(() => {
    if (!loaded || !meproEnabled) return;
    let active = true;
    invoke<boolean>("mepro_status").then(connected => { if (active) setMepro(connected); }).catch(() => {});
    return () => { active = false; };
  }, [loaded, meproEnabled, meproAccount]);
  const onMepro = (connected: boolean) => {
    connectionSeen.gone = true;
    setAskedCard(null);
    forgetCards(keptCards.page);
    clearReportFilters();
    setMepro(connected);
    cardRead.current++;
    triedWorkRef.current = new Map();
    setMeproAccount(n => n + 1);
    setCardError(null);
    setTreeError(null);
    setCardConnection(0);
    setCardsAt(0);
    setMeproCards({});
    cardReads.current = { connection: 0, at: {}, order: {} };
  };
  onOtherConnection.current = () => onMepro(true);

  // Pasta escolhida em "Adicionar projeto": um repositório vira projeto na hora;
  // uma pasta com vários (a "www") abre a lista para escolher.
  const [importRoot, setImportRoot] = useState<string | null>(null);
  const addProject = async () => {
    const path = await open({ directory: true, multiple: false, title: "Escolha um projeto ou a pasta com seus projetos" });
    if (typeof path !== "string") return;
    setImportRoot(path);
  };
  const addProjects = (paths: string[]) => {
    setImportRoot(null);
    setProjects((prev) => [...prev, ...projectsFromPaths(prev, paths)]);
  };

  const removeProject = (id: string) => setProjects((prev) => prev.filter((p) => p.id !== id));

  /** Abre uma sessão. Pelo diálogo ela vai para a tela; pelo MCP, só aparece na lista. */
  /** Aba provisória da Nova tarefa: `id` dela e o aviso de cada etapa (a aba pronta toma o lugar dela). */
  type OpeningHooks = { id: string; step: (key: StepKey, patch: Partial<OpeningStep>) => void };
  const createSession = async (projectId: string, plan: TaskPlan, target: TaskTarget, select = true, opening?: OpeningHooks, check?: CheckCall): Promise<Session> => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new Error("Projeto não encontrado");
    let cwd = project.path;
    let branch: string | null;
    let worktreePath: string | undefined;
    let root: string | undefined;
    let wtWarning: string | undefined;
    let taskBase: Session["taskBase"];
    // Receita do repositório (.claude-workspace.json) vale mais que a do app.
    const repoConfig = await invoke<RepoConfig | null>("repo_config_read", { repo: project.path }).catch(() => null);
    const fromRepo = recipeFromRepo(repoConfig);
    const recipe = fromRepo ?? project.recipe;
    // Card que já tem branch ou worktree: abre nelas em vez de criar outras.
    if (target.kind === "new-worktree" && plan.card) {
      const [known, wts] = await Promise.all([
        invoke<string[]>("git_branches", { repo: project.path }).catch(() => []),
        invoke<Worktree[]>("worktree_list", { repo: project.path }).catch(() => []),
      ]);
      target = reuseTarget(target, known, wts);
    }
    if (target.kind === "new-worktree") {
      opening?.step("worktree", { state: "run", at: Date.now(), detail: target.branch });
      await check?.();
      const wt = await invoke<Worktree>("worktree_create", {
        repo: project.path,
        name: target.dirName,
        branch: target.branch,
        existing: target.existing,
        pathTemplate: recipe?.worktreePath.trim() || settings.worktreeTemplate,
        task: plan.card?.key ?? target.dirName,
        base: target.base ?? null,
      });
      cwd = worktreePath = wt.path;
      branch = wt.branch;
      root = wt.root;
      wtWarning = wt.warning;
      if (!target.existing && branch && wt.base) taskBase = {branch, target:wt.base};
      opening?.step("worktree", { state: "done", label: "Worktree criada", detail: wt.branch ?? target.branch });
    } else if (target.kind === "existing") {
      cwd = worktreePath = target.path;
      branch = target.branch;
    } else {
      branch = await invoke<string | null>("git_branch", { path: project.path }).catch(() => null);
    }
    opening?.step("claude", { state: "run", at: Date.now() });
    const id = opening?.id ?? crypto.randomUUID();
    const { title, card, parent, work } = plan;
    // Sem modo escolhido (MCP, quadro, ME.PRO), vale o padrão das Configurações.
    const launch = { ...plan.launch, mode: plan.launch?.mode ?? settings.permissionMode };
    // Texto do editor da Nova tarefa, se houver; apagado de propósito, nem o arquivo da origem vai.
    const { prompt, context } = firstMessage(plan);
    const vars: RecipeVars = { worktree: cwd, main: project.path, raiz: root ?? cwd, tarefa: plan.card?.key ?? plan.title };
    const env = recipeEnv(recipe, vars);
    // Formato do Orca: o que copiar/ligar vem do checkout principal; o setup,
    // da worktree nova (segue a branch), como no Orca.
    const isNew = target.kind === "new-worktree";
    const created = isNew ? { kind: "worktree" as const, path: cwd } : undefined;
    const orcaMain = isNew ? await invoke<OrcaConfig>("orca_config_read", { repo: project.path }).catch(() => EMPTY_ORCA) : EMPTY_ORCA;
    const orcaWt = isNew ? await invoke<OrcaConfig>("orca_config_read", { repo: cwd }).catch(() => EMPTY_ORCA) : EMPTY_ORCA;
    const orca = { ...orcaMain, setup: orcaWt.setup, waitForSetup: orcaWt.waitForSetup };
    const base = recipe ? backendRecipe(recipe, vars) : { copy: [], link: [], setup: [], env: {} };
    const notes = [...new Set([...(wtWarning ? [wtWarning] : []), ...orcaMain.warnings, ...orcaWt.warnings])];
    // Comandos versionados no repositório pedem aprovação (o texto aprovado fica guardado).
    let setupLines = base.setup;
    let script = orca.setup;
    const shared = [fromRepo ? setupLines.join("\n") : "", script ?? ""].filter(Boolean).join("\n");
    if (isNew && shared && !isTrusted(project.path, shared)) {
      await check?.(created);
      const ok = await ask(approvalText(project.name, "para preparar a worktree", shared), {
        title: "Comandos de preparo do repositório",
        kind: "warning",
        okLabel: "Rodar",
        cancelLabel: "Pular",
      }).catch(() => false);
      await check?.(created);
      if (ok) trustScript(project.path, shared);
      else {
        if (fromRepo) setupLines = [];
        script = null;
        notes.push("Comandos de preparo do repositório pulados (não aprovados)");
      }
    }
    const backend = { ...base, setup: setupLines, include: orca.include, shared: orca.sharedDirectories, script, notes };
    // A receita prepara só worktrees novas; as variáveis valem para todas.
    const prepare = isNew && ((recipe && hasPrepareSteps(recipe)) || hasOrcaSteps(orca) || notes.length > 0);
    const allLinks = [...base.link, ...orca.sharedDirectories];
    const links = worktreePath && allLinks.length ? allLinks : undefined;
    const prep: PrepState | undefined = prepare ? { step: "Preparando a worktree", done: false, problems: [] } : undefined;
    const waitForSetup = prepare && !!script && orca.waitForSetup;
    const session: Session = { id, projectId, title, branch, taskBase, cwd, worktreePath, status: "idle", card, parent, work, prompt, context, env, links, root, prep, waitForSetup, view: launch?.agent === "codex" ? "terminal" : settings.defaultView, launch, permissionMode: launch?.mode ?? undefined, ...(launch?.agent === "codex" && { agent: "codex" as const }), ...(plan.investigation && { kind: "investigation" as const }) };
    // A aba provisória vira a de verdade (mesmo id); se ela foi fechada no meio, nada abre.
    await check?.(created);
    if (opening) {
      if (!sessionsRef.current.some((s) => s.id === id)) return session;
      setSessions((prev) => prev.map((s) => (s.id === id ? session : s)));
    } else setSessions((prev) => [...prev, session]);
    taskMoves.opened(session, plan.investigation ? "investigation" : target.kind === "new-worktree" && !target.existing ? "new" : "reused");
    if (prepare) invoke("worktree_prepare", { id, main: project.path, worktree: cwd, recipe: backend });
    if (select) {
      setSelectedId(id);
      setDialogOpen(false);
    }
    return session;
  };

  /**
   * Nova tarefa: a aba aparece na hora e mostra as etapas (tarefa do Bug no
   * ME.PRO, worktree, Claude) até a de verdade tomar o lugar dela. Com erro, a
   * aba fica com a etapa em vermelho e "Tentar de novo" roda tudo outra vez
   * (a tarefa do Bug é reusada, não duplicada).
   */
  const openingTasks = useRef(new Map<string, { projectId: string; plan: TaskPlan; target: TaskTarget }>());
  const patchOpening = (id: string, f: (o: Opening) => Opening) =>
    setSessions((prev) => prev.map((s) => (s.id === id && s.opening ? { ...s, opening: f(s.opening) } : s)));
  const runOpening = async (id: string) => {
    const task = openingTasks.current.get(id);
    if (!task) return;
    let { plan, target } = task;
    const step = (key: StepKey, patch: Partial<OpeningStep>) => patchOpening(id, (o) => setStep(o, key, patch));
    try {
      // Bug: a aba abre na tarefa do projeto sob o Bug (criada ou reusada).
      if (plan.bug) {
        const project = projects.find((p) => p.id === task.projectId);
        if (!project) throw new Error("Projeto não encontrado");
        step("mepro", { state: "run", at: Date.now() });
        const card = await invoke<MeproCard>("mepro_bug_task", { bug: plan.bug.key, project: project.name, title: plan.bug.title });
        plan = bugTaskPlan(card, plan, settings.meproUrl);
        if (target.kind === "new-worktree") target = { ...target, dirName: plan.dirName, branch: plan.branch, existing: false };
        step("mepro", { state: "done", label: `Tarefa ${card.key} pronta no ME.PRO`, detail: card.titulo ?? undefined });
        step("worktree", { detail: target.kind === "new-worktree" ? target.branch : undefined });
        setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title: plan.title, card: plan.card, parent: plan.parent, work: plan.work } : s)));
      }
      // Card que já tem aba: foca ela, em vez de abrir um segundo Claude na mesma pasta.
      const open = plan.card && findCardTab(sessionsRef.current.filter((s) => s.id !== id), plan.card.key);
      if (open) {
        openingTasks.current.delete(id);
        setSessions((prev) => prev.filter((s) => s.id !== id));
        setSelectedId(open.id);
        return;
      }
      await createSession(task.projectId, plan, target, false, { id, step });
      openingTasks.current.delete(id);
    } catch (e) {
      patchOpening(id, (o) => failOpening(o, String(e)));
    }
  };
  const startTask = (projectId: string, plan: TaskPlan, target: TaskTarget) => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new Error("Projeto não encontrado");
    const id = crypto.randomUUID();
    const opening = openingSteps({ bug: plan.bug?.key ?? null, worktree: target.kind === "new-worktree" ? target.branch : null });
    const title = plan.bug ? `[${project.name}] ${displayTitle(plan.bug.title, null, project.name)}` : plan.title;
    const work = plan.bug ? { key: plan.bug.key, kind: "bug" as const } : plan.work;
    const placeholder: Session = { id, projectId, title, status: "idle", branch: null, cwd: project.path, card: plan.card, parent: plan.parent ?? plan.bug?.key, work, view: settings.defaultView, opening };
    openingTasks.current.set(id, { projectId, plan, target });
    setSessions((prev) => [...prev, placeholder]);
    setSelectedId(id);
    setDialogOpen(false);
    void runOpening(id);
  };
  const retryOpening = (id: string) => {
    patchOpening(id, (o) => ({ steps: o.steps.map((s) => (s.state === "done" ? s : { ...s, state: "wait", detail: s.key === "worktree" ? s.detail : undefined })) }));
    void runOpening(id);
  };

  /**
   * Abre (ou foca) a aba maestro do PDD. O PDD.md é reescrito sempre, para o
   * maestro reaberto ver o ME.PRO e as abas de agora. Não move o card do PDD.
   */
  const openingMaestro = useRef(new Map<string, Promise<void>>());
  // Sair da página ou selecionar outra sessão abandona o pedido pendente,
  // mesmo que a pessoa volte antes de a leitura terminar.
  const maestroOrigin = useRef(0);
  const maestroReturn = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { maestroOrigin.current++; }, [view, selectedId, settingsOpen, onboardingOpen, dialogOpen]);
  const settleCards = myCards.settle, observeStatuses = myCards.observe;
  const treeReads = useRef<Record<string, number>>({});
  // A leitura da lateral também informa todas as telas. Só a resposta vigente
  // pode substituir a árvore, tirar o acesso ou devolvê-lo.
  const readPddTree = useCallback(async (key: string, polling: boolean, active: () => boolean = () => true) => {
    const started = Date.now(), order = nextCardRead(), epoch = scopeOf(keptCards.page).epoch;
    const current = () => active() && sameConnection() && currentReads.current === descriptions &&
      feed.connection() <= cardConnection && cardReads.current.connection === cardConnection;
    if (!current()) throw "A leitura do PDD ficou desatualizada.";
    const finish = treeCache.begin(key, order);
    try {
      const cards = await invoke<MeproCard[]>("mepro_tree", { key, polling });
      const tree = settleCards(cards, order);
      if (!current()) throw "A leitura do PDD ficou desatualizada.";
      if (finish(tree)) {
        treeReads.current[key] = started;
        const blocked = descriptions.snapshot();
        if (blocked && !blocked.has(key)) observeStatuses(visiblePddCards(tree, blocked), order, epoch);
      } else if (!polling) {
        // Uma atualização idêntica mantém a versão que motivou o pedido.
        const confirmed = treeCache.confirmed(key, tree);
        if (!confirmed) throw "A leitura do PDD ficou desatualizada.";
        return confirmed;
      }
      return tree;
    } catch (error) {
      if (current() && meproReadError(error).denied && finish(null)) descriptions.treeError(error);
      throw error;
    }
  }, [feed, cardConnection, descriptions, treeCache, sameConnection, settleCards, observeStatuses, keptCards]);
  // `extra`: texto do editor, anexos, modelo e esforço escolhidos na Nova tarefa (só vale ao criar a aba).
  const openMaestro = (key: string, focus: string | null, extra?: MaestroExtra) => once(openingMaestro.current, key, async () => {
    // Lateral e Tarefas oferecem uma ação específica da árvore exibida. Uma resposta
    // manual antiga nunca pode restaurá-la depois de uma troca, recusa ou remoção.
    const origin = maestroOrigin.current;
    const existing = findMaestro(sessions, key);
    const action = extra ? null : focus;
    const shown = trees[key];
    const request = (tree: MeproCard[] | undefined, list: Session[]) => {
      if (!tree || !action) return null;
      const group = groupByWork(list, {}, { [key]: tree }, false).pdds.find(g => g.work.key === key);
      const story = pddPage(group ?? null, []).stories.find(h => h.key === action);
      return story && (story.split || story.todo.length) ? storyRequest(story) : null;
    };
    const wanted = request(shown, sessions);
    const valid = (tree = shown) => {
      if (origin !== maestroOrigin.current || !pddAllowed(key)) return false;
      const blocked = descriptions.snapshot();
      const current = treeCache.snapshot();
      if (!blocked || blocked.has(key) || (focus && blocked.has(focus)) || current.denied.includes(key) ||
          currentReads.current !== descriptions || findMaestro(sessionsRef.current, key)?.id !== existing?.id) return false;
      if (cardConnection && (feed.connection() > cardConnection || cardReads.current.connection !== cardConnection)) return false;
      return !action || (!!wanted && canPrepareStory(key, action) && current.trees[key] === shown &&
        samePddStory(action, shown, tree) && request(tree, sessionsRef.current) === wanted);
    };
    const changed = action ? "Não foi possível confirmar a história. Confira o PDD e tente de novo." : "Confira o PDD e tente de novo.";
    if (!valid()) throw changed;
    const [pdd, docs, tree] = await Promise.all([
      descriptions.read(key, () => invoke<MeproCard>("mepro_issue", { key, connection: cardConnection || undefined })),
      invoke<string>("mepro_docs", { key }).catch(() => ""),
      readPddTree(key, false),
    ]);
    const blocked = descriptions.snapshot();
    if (pdd.key !== key || !blocked) throw changed;
    const visible = visiblePddCards(tree, new Set([...blocked, ...scopeOf(keptCards.page).refused]));
    if (!valid(visible)) throw changed;
    // Descrição e docs são texto livre. Não dá para separar trechos da história recusada.
    const restricted = visible.length !== tree.length || descriptions.refusedStories(key).length > 0;
    const content = pddMarkdown(restricted ? { ...pdd, descricao: null } : pdd, restricted ? "" : docs, visible, sessionsRef.current);
    const cwd = await invoke<string>("pdd_prepare", { key, content });
    // Só a criação da aba precisa preparar o primeiro pedido.
    let prompt: string | null = null;
    if (!existing) {
      if (!valid(visible)) throw changed;
      const refs = extra?.files.length ? await invoke<string[]>("pdd_attach", { key, paths: extra.files }) : [];
      // Barra lateral e Tarefas não passam pelo editor: vale o modelo salvo em Configurações › Prompts.
      const template = extra?.firstPrompt === undefined ? (await invoke<Record<string, string>>("templates_read").catch(() => ({}) as Record<string, string>)).maestro : null;
      prompt = maestroFirstPrompt(key, focus, { template, firstPrompt: extra?.firstPrompt, refs });
    }
    const session: Session = findMaestro(sessionsRef.current, key) ?? {
      id: crypto.randomUUID(),
      projectId: MAESTRO_PROJECT_ID,
      title: `${key} · Maestro`,
      branch: null,
      cwd,
      status: "idle",
      card: { key, url: cardUrl(key, settings.meproUrl) },
      kind: "maestro",
      work: { key, kind: "pdd" },
      prompt,
      // A página do PDD é a conversa com o maestro; o terminal dele fica na aba ao lado.
      view: "chat",
      launch: maestroLaunch(settings, extra),
    };
    if (!valid(visible)) throw changed;
    const select = () => {
      if (!sessionsRef.current.some((s) => s.id === session.id)) setSessions((prev) => [...prev, session]);
      else {
        openMode(session.id, "chat");
        // Veio de uma história: o pedido fica escrito na conversa, e a pessoa confere e envia.
        if (wanted) {
          changeDraft(session.id, d => withText(d, wanted));
          focusCenter(session.id);
        }
      }
      // Só revelar a área de sessões junto com a seleção confirmada. Antes disso
      // ela ainda pertence à tarefa anterior, que pode estar em modo Terminal.
      setSelectedId(session.id);
      setView("sessions");
      if (settingsOpen) setSettingsOpen(false);
      if (onboardingOpen) setOnboardingOpen(false);
      setDialogOpen(false);
    };
    if (settingsOpen && settingsLeave.current) {
      // A confirmação de saída pode ter demorado. Só fechar junto com a seleção.
      settingsLeave.current(() => {
        if (valid(visible)) select();
        else if (origin === maestroOrigin.current) void message(changed, { title: "ME.PRO" }).catch(() => {});
      });
    } else select();
  });

  const visitMaestro = (key: string, story?: string) => {
    // Uma única tentativa por PDD, inclusive para o aviso e a devolução do foco.
    if (openingMaestro.current.has(key)) return;
    const origin = maestroOrigin.current;
    const trigger = document.activeElement;
    if (overlayOpen) returnFocus.current = null;
    const failed = async (error: unknown) => {
      if (origin !== maestroOrigin.current) return;
      await message(String(error), { title: "ME.PRO", kind: "error" }).catch(() => {});
      if (origin !== maestroOrigin.current || (document.activeElement !== trigger && !canRestoreFocus() &&
          !document.activeElement?.closest(".tree-more, .task-group"))) return;
      // A história pode ter sumido. Deixar o teclado em um controle estável da página.
      setOverlayRail(true);
      requestAnimationFrame(() => {
        if (origin !== maestroOrigin.current || document.querySelector("dialog[open], .popover")) return;
        const list = [...document.querySelectorAll<HTMLElement>(".tasks .pick, .cards-page .pick")].find(el => el.getClientRects().length);
        const target = list ?? document.querySelector<HTMLElement>(".sidebar-top button");
        if (!target) return;
        target.focus({ preventScroll: true });
        maestroReturn.current = target;
        target.addEventListener("blur", () => { maestroReturn.current = null; }, { once: true });
      });
    };
    const proceed = () => {
      // A resposta de Salvar pode chegar depois de outra navegação ou de outro clique.
      if (origin !== maestroOrigin.current || openingMaestro.current.has(key)) return;
      void openMaestro(key, story ?? null).catch(failed);
    };
    if (settingsOpen && settingsLeave.current) {
      // A decisão vem antes das leituras e da escrita de PDD.md. A página continua
      // aberta até o sucesso e pode precisar proteger outra edição feita na espera.
      setOverlayRail(true);
      settingsLeave.current(proceed);
    } else proceed();
  };

  // Ferramentas do MCP do app, chamadas pelo Claude das sessões. O listener
  // é registrado uma vez; o estado atual vem por esta ref.
  const nextReplyId = useRef(0);
  const activeReplyId = useRef<number | null>(null);
  const [replying, setReplying] = useState<{ id: number; check: () => Promise<void>; sessionId: string; cr: ChangeRequest; source: typeof reviewSource; replies: ThreadReplyInput[]; resolve: (text: string) => void; reject: (text: string) => void } | null>(null);
  const automationHeld = useRef(pause.held);
  automationHeld.current = pause.held;
  const mcpRef = useRef<(check: CheckCall, call: Call) => Omit<McpContext, "sessionId">>(null!);
  mcpRef.current = (check, call) => ({
    projects: allProjects,
    sessions,
    meproUrl: settings.meproUrl,
    sourceOptions: { meproUrl: settings.meproUrl, jiraUrl: settings.jiraUrl, keys: settings.keySource },
    worktreeTemplate: settings.worktreeTemplate,
    addProject: (path) => {
      const added = projectsFromPaths(projects, [path]);
      if (added.length) setProjects((prev) => [...prev, ...added]);
      return added[0] ?? null;
    },
    cloneRepo: (url, dest) => invoke<string>("git_clone", { url, dest }),
    gitBranch: (path) => invoke<string | null>("git_branch", { path }).catch(() => null),
    worktrees: (repo) => invoke<Worktree[]>("worktree_list", { repo }),
    readRepoConfig: (repo) => invoke<RepoConfig | null>("repo_config_read", { repo }),
    writeRepoConfig: (repo, config) => invoke("repo_config_write", { repo, config }),
    branches: (repo) => invoke<string[]>("git_branches", { repo }),
    createTask: async (projectId, plan, target) => {
      let checkTask = check;
      // Bug (pedido pela aba de investigação): cria ou reusa a tarefa do projeto sob ele, como a Nova tarefa.
      if (plan.bug) {
        const project = projects.find((p) => p.id === projectId);
        if (!project) throw new Error("Projeto não encontrado");
        const card = await invoke<MeproCard>("mepro_bug_task", { bug: plan.bug.key, project: project.name, title: plan.bug.title });
        checkTask = (created) => check(created ?? { kind: "card", key: card.key });
        await checkTask();
        plan = bugTaskPlan(card, plan, settings.meproUrl);
        if (target.kind === "new-worktree") target = { ...target, dirName: plan.dirName, branch: plan.branch, existing: false };
        const open = findCardTab(sessionsRef.current, card.key);
        if (open && open.projectId !== sessionsRef.current.find(s => s.id === call.sessionId)?.projectId) throw Error("Tarefa indisponível neste escopo.");
        if (open) throw new Error(`a tarefa ${card.key} deste Bug em ${project.name} já tem a aba "${open.title}" (id ${open.id}). Use send_to_session.`);
      }
      return createSession(projectId, plan, target, false, undefined, checkTask);
    },
    classify: mepro ? (key) => classifyCard(key, meproApi) : undefined,
    saveProjectRecipe: (projectId, recipe) => setProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, recipe } : p))),
    renameSession: (id, title) => setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s))),
    changes: mrs,
    builds,
    teamTag: settings.teamTag,
    markCommitted: (id) => setSessions((prev) => prev.map((s) => (s.id === id ? markCommitted(s, Date.now()) : s))),
    transcript: transcriptItems,
    currentSessions: () => sessionsRef.current,
    confirmRead: async (target, count) => {
      const from = sessions.find(s => s.id === call.sessionId);
      if (!from || from.projectId !== target.projectId) return false;
      const source = capture(from);
      const dest = capture(target);
      const approved = await ask(`Permitir que “${from.title}” leia o estado e até ${count} itens da conversa de “${target.title}” em ${dest.root ?? target.cwd}?`, {
        title: "Leitura entre abas", okLabel: "Permitir uma vez", cancelLabel: "Não permitir",
      }).catch(() => false);
      if (!approved) return false;
      await check();
      source.check();
      dest.check();
      return true;
    },
    sendText: async (id, text, from) => {
      const launch = terminalLaunch(id);
      const transfer = { from, to: id };
      setDelegations((list) => [...list, transfer]);
      try {
        if (!launch) throw Error("Terminal indisponível.");
        const result = await deliverDelegation(from, id, text, () => sessionsRef.current,
          () => automationHeld.current || terminalLaunch(id) !== launch || relaunching.current.has(id) || relaunching.current.has(from) ||
            isPermissionPending(id) || !!openRequests(id).length || hasTrustCue(terminalScreen(id)) || !!parseTerminalPrompt(terminalScreen(id)),
          (data) => invoke("pty_write", { id, launch, data, automatic: true, origin: callerIdentity(call) }), () => terminalDraft(id, true), check);
        if (result === "sent") return;
        if (result === "draft") throw new Error(`${DRAFT_MESSAGE} Nada foi enviado.`);
        if (result === "uncertain") {
          setSessions((prev) => prev.map((s) => s.id === id ? { ...s, deliveryIssue: "uncertain" } : s));
          throw new Error("O texto pode ter chegado ao terminal. Confira a aba antes de repetir.");
        }
        throw new Error("Envio interrompido. Confira a sessão e a concessão antes de tentar novamente.");
      } finally {
        setDelegations((list) => list.filter((d) => d !== transfer));
      }
    },
    // Comentário no card: sempre passa pelo usuário, com o texto à vista.
    postComment: mepro
      ? async (key, body) => {
          const preview = body.length > 1200 ? `${body.slice(0, 1200)}…` : body;
          const ok = await ask(`Enviar este comentário ao card ${key} no ME.PRO? Depois de enviado, não dá para editar nem apagar.\n\n${preview}`, {
            title: "ME.PRO",
            okLabel: "Enviar",
            cancelLabel: "Não enviar",
          }).catch(() => false);
          if (!ok) return `O usuário não aprovou o envio ao ${key}. Pergunte o que ajustar.`;
          await check();
          await writeCard("mepro_comment", { key, body });
          return `Comentário enviado ao card ${key}.`;
        }
      : undefined,
    // Resposta aos fios do MR: sempre passa pela janela, com o texto editável.
    replyThreads: gitlab
      ? (sessionId, replies) =>
          new Promise<string>((resolve, reject) => {
            // Dois eventos MCP podem chegar antes da próxima renderização.
            if (activeReplyId.current !== null) {
              reject("Já há uma resposta de MR pendente. Este pedido não foi aberto. Aguarde a conclusão e confira o MR antes de solicitar de novo.");
              return;
            }
            const id = ++nextReplyId.current;
            activeReplyId.current = id;
            setReplying({ id, check, sessionId, cr: crOf(mrs[sessionId])!, source: reviewSource, replies, resolve, reject });
          })
      : undefined,
    requestClose: id => beginClose(id, call, check),
  });
  useEffect(() => {
    const off = getCurrentWindow().listen<Call>("mcp://call", ({ payload }) => {
      const { requestId, instance } = payload;
      void handleCall(payload, mcpRef.current, terminalLaunch,
        (command) => invoke<boolean>(command, { requestId, instance }),
        (result) => invoke("mcp_respond", { requestId, instance, ...result }),
        (text) => void message(text, { title: "Pedido interrompido", kind: "warning" }).catch(() => {}),
      ).catch(() => {});
    });
    return () => {
      off.then((f) => f());
    };
  }, []);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const sendTerminalLine = (id: string, data: string) => {
    const launch = terminalLaunch(id);
    return typeLine(id, data, {
      exited: () => !launch || terminalLaunch(id) !== launch || sessionsRef.current.find((s) => s.id === id)?.status === "exited",
      screenDraft: () => terminalDraft(id, true),
      blocked: () => isPermissionPending(id) || hasTrustCue(terminalScreen(id)) || isModelSwitch(parseTerminalPrompt(terminalScreen(id))),
      write: (text) => invoke("pty_write", { id, launch, data: text }),
    });
  };
  /** Só uma recusa certa devolve o texto diretamente ao campo. */
  const sendLine = (id: string, text: string): Promise<boolean | "uncertain"> =>
    sendTerminalLine(id, text).then(() => true, (e) => {
      void message(e instanceof Error ? e.message : String(e), { title: "Maestro" });
      return e instanceof NotSent ? false : "uncertain";
    });
  const sendChatText = (id: string, text: string) => sendLine(id, typedText(text));
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  // Cards do ME.PRO das sessões (e das PIs mães) a cada 2 minutos: só os que mudaram, segundo o feed.
  const meproKeys = [...new Set(sessions.flatMap((s) => [meproKey(s), s.parent, s.work?.key]).filter((k): k is string => !!k))].sort().join(",");
  /** Volta do QA ou card reaberto: marca a sessão, que vai para "Precisa de você". */
  const trackCards = useCallback((byKey: Record<string, MeproCard>) => setSessions((prev) => {
    let changed = false;
    const next = prev.map((s) => {
      const card = byKey[meproKey(s) ?? ""];
      if (!card) return s;
      const mepro = trackCard(s.mepro, card);
      if (mepro === s.mepro) return s;
      changed = true;
      return { ...s, mepro, ...(mepro.back && !s.mepro?.back ? { attentionAt: Date.now() } : {}) };
    });
    return changed ? next : prev;
  }), []);
  const refreshCards = useCallback(async (polling = true): Promise<void> => {
    if (!mepro || !meproKeys || !sameConnection()) return;
    const read = ++cardRead.current, began = scopeOf(keptCards.page).epoch;
    const wanted = meproKeys.split(",");
    if (polling) {
      await feed.check();
      if (read !== cardRead.current || !sameConnection()) return;
    }
    const known = cardReads.current;
    const keys = polling && feed.connection() <= known.connection ? wanted.filter((k) => !feed.fresh(k, known.at[k])) : wanted;
    if (!keys.length) {
      setCardError(null);
      setCardsAt((at) => Math.max(at, feed.checkedAt()));
      setMeproCards((prev) => keptAnd(prev, wanted, [], {}));
      return;
    }
    const started = Date.now(), order = nextCardRead();
    const batch = await invoke<{ connection: number; cards: MeproCard[] }>("mepro_cards", { keys, polling }).catch(error => {
      if (read !== cardRead.current || !sameConnection()) return null;
      const issue = meproReadError(error);
      setCardError(issue);
      if (issue.denied) {
        forgetCards(keptCards.page, { list: "tasks" });
        setMeproCards({});
        setCardConnection(0);
        setCardsAt(0);
        cardReads.current = { connection: 0, at: {}, order: {} };
      }
      return null;
    });
    if (!batch || read !== cardRead.current || !sameConnection(batch.connection)) return;
    // Parte de uma conta não se junta com parte de outra.
    if (keys.length < wanted.length && batch.connection !== known.connection) return refreshCards(false);
    const marks = (before: Record<string, number>, now: number) => Object.fromEntries(wanted.map(k => [k, keys.includes(k) ? now : before[k]]));
    cardReads.current = { connection: batch.connection, at: marks(known.at, started), order: marks(known.order, order) };
    setCardError(null);
    trustCards(keptCards.page, { list: "tasks" }, began);
    setCardConnection(batch.connection);
    setCardsAt((at) => (keys.length < wanted.length ? Math.max(at, feed.checkedAt()) : Date.now()));
    observeStatuses(batch.cards, order, began);
    const byKey = Object.fromEntries(settleCards(batch.cards, order).map((c) => [c.key, c]));
    setMeproCards((prev) => keptAnd(prev, wanted, keys, byKey));
    trackCards(byKey);
  }, [mepro, meproKeys, keptCards, feed, sameConnection, settleCards, observeStatuses, trackCards]);
  useEffect(() => {
    refreshCards();
    const timer = window.setInterval(() => refreshCards(), 120_000);
    return () => window.clearInterval(timer);
  }, [refreshCards]);
  // Árvore de cada PDD com sessões (histórias "a abrir" e progresso na barra lateral): a cada 2 minutos, se algo nela mudou.
  // Cada leitura vale só para a conexão que a fez: as histórias de uma conta não aparecem com os cards de outra.
  const pddKeys = [...new Set(sessions.flatMap((s) => (s.work?.kind === "pdd" ? [s.work.key] : [])))].sort().join(",");
  useEffect(() => {
    treeCache.keep(pddKeys.split(","));
    if (!mepro || !pddKeys) { setTreeError(null); return; }
    if (!cardConnection) return;
    let active = true;
    const load = async () => {
      const polling = !manualTreeRead.current;
      manualTreeRead.current = false;
      let warning: ReadIssue | null = null;
      if (polling) await feed.check();
      // A conta mudou e os cards dela ainda não chegaram: a leitura espera por eles.
      if (!active || !sameConnection() || feed.connection() > cardConnection) return;
      for (const key of pddKeys.split(",")) {
        const tree = treeCache.snapshot().trees[key];
        if (polling && tree && feed.settled(treeReads.current[key] ?? 0, touchesTree(key, tree))) continue;
        try {
          await readPddTree(key, polling, () => active);
        } catch (error) {
          const issue = meproReadError(error);
          if (!warning || warning.deferred || issue.denied) warning = issue;
        }
        if (!active || !sameConnection() || feed.connection() > cardConnection) return;
      }
      setTreeError(warning);
    };
    load();
    const timer = window.setInterval(load, 120_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [mepro, pddKeys, meproAccount, cardConnection, retryTrees, feed, treeCache, readPddTree, sameConnection]);
  const retryMepro = () => {
    if (!sameConnection()) return;
    void refreshCards(false);
    manualTreeRead.current = true;
    setRetryTrees(n => n + 1);
  };
  const readIssue = cardError && !cardError.deferred ? cardError : treeError ?? cardError;
  const readNotice = mepro && readIssue ? <CardReadNotice
    deferred={readIssue.deferred}
    error={readIssue.text + (cardsAt && Object.keys(meproCards).length ? " Os dados anteriores podem estar desatualizados." : "")}
    retry={retryMepro} /> : null;

  // Sessões de antes do maestro (sem `work`): o PDD ou Bug vem da hierarquia do
  // ME.PRO. Uma leitura adiada só volta a concorrer após a atualização do quadro.
  const triedWorkRef = useRef(new Map<string, number>());
  const workKey = (s: Session) => (s.work || s.kind === "maestro" ? null : (s.parent ?? meproKey(s)));
  const missingWork = [...new Set(sessions.map(workKey).filter((k): k is string => !!k))].sort().join(",");
  useEffect(() => {
    if (!mepro || !missingWork) return;
    const tried = triedWorkRef.current;
    const current = () => tried === triedWorkRef.current;
    const reader = backgroundMeproApi(current);
    (async () => {
      for (const key of missingWork.split(",")) {
        if (!current()) return;
        const work = await restoreWork(key, reader, tried, cardsAt);
        if (!current()) return;
        if (work) setSessions((prev) => prev.map((s) => (workKey(s) === key ? { ...s, work } : s)));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mepro, missingWork, meproAccount, cardsAt]);

  const { sendFeedback, overrides, request, submitRequest, cancelRequest } = useFeedback({ book: custom.book, sessions, settings, meproAccount, cardsAt, cards: verifiedCards, reviewSource, mrs, builds, gitlabReply: !!gitlab?.scopes.includes("api"), held: pause.held }, setSessions);

  // Comentário novo de revisão: aviso do sistema, como quando o Claude termina.
  const threadSeen = useRef(new Map<string, string | null>());
  useEffect(() => {
    for (const s of sessions) {
      const state = mrs[s.id];
      if (!state || !("cr" in state)) continue;
      const watching = s.id === visibleClaudeRef.current && document.hasFocus();
      const project = projects.find((p) => p.id === s.projectId);
      const note = threadNotice(threadSeen.current, s, crOf(state), watching, project?.name);
      if (note && settings.notify) invoke("notify_session", { sessionId: s.id, ...note }).catch(() => {});
    }
  }, [mrs, sessions, projects, settings.notify]);

  /**
   * Antes de fechar sessões (pelo atalho, menu, quadro, arquivar ou ao sair do
   * app): arquivo com alteração só no editor pede salvar, descartar ou cancelar.
   * Falha ao salvar mantém a sessão aberta.
   */
  const confirmUnsaved = async (ids: string[], action: string, guard?: () => Promise<void>): Promise<boolean> => {
    const pending = unsavedBySession(fileTabsRef.current, ids);
    if (!pending.length) return true;
    const choice = await message(unsavedMessage(pending.flatMap((p) => p.paths), action), {
      title: "Arquivos não salvos",
      kind: "warning",
      buttons: { yes: "Salvar", no: "Descartar", cancel: "Cancelar" },
    }).catch(() => "Cancel");
    if (choice === "Descartar" || choice === "No") return true;
    if (choice !== "Salvar" && choice !== "Yes") return false;
    try {
      for (const { id } of pending) {
        const s = sessionsRef.current.find((x) => x.id === id);
        await guard?.();
        if (s) await saveUnsaved(id, s.cwd);
      }
      return true;
    } catch (e) {
      await message(String(e).replace(/^Error: /, ""), { title: "Arquivos não salvos", kind: "error" }).catch(() => {});
      return false;
    }
  };

  // Sair do app (botão da janela, Alt+F4) passa pelo mesmo aviso.
  const confirmUnsavedRef = useRef(confirmUnsaved);
  confirmUnsavedRef.current = confirmUnsaved;
  useEffect(() => {
    const off = getCurrentWindow().onCloseRequested(async (event) => {
      const ok = await confirmUnsavedRef.current(sessionsRef.current.map((s) => s.id), "Sair do Maestro");
      if (!ok) event.preventDefault();
    });
    return () => void off.then((f) => f());
  }, []);

  const removeSession = (id: string, stopped = false) => {
    noteUserInput(id);
    if (!stopped) killTerminal(id).catch(() => {});
    disposeTerminal(id);
    for (const n of centersRef.current[id]?.shells ?? []) {
      if (!stopped) killTerminal(shellId(id, n)).catch(() => {});
      disposeTerminal(shellId(id, n));
    }
    disposeCodePanel(id);
    disposeBrowser(id);
    dropDraft(id);
    disposeTranscript(id);
    clearReceipts(id);
    endPermissionWait(id);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      setSelectedId((sel) => (sel === id ? (next[next.length - 1]?.id ?? null) : sel));
      return next;
    });
  };

  const callerIdentity = ({ requestId, instance }: Call) => ({ requestId, instance });

  const capture = (session: Session) => captureTask(session,
    () => sessionsRef.current.find(s => s.id === session.id),
    () => projectsRef.current.find(p => p.id === session.projectId)?.path,
    () => centersRef.current[session.id]?.shells ?? [], terminalLaunch);

  const beginClose = async (id: string, origin?: Call, authorize?: CheckCall, archive = false): Promise<string> => {
    const session = sessionsRef.current.find(s => s.id === id);
    if (!session || closeRequestRef.current || relaunching.current.has(id))
      throw Error("Sessão indisponível ou fechamento em andamento.");
    const target = capture(session);
    const source = origin && sessionsRef.current.find(s => s.id === origin.sessionId);
    if (origin && (!source || source.projectId !== session.projectId || session.opening)) throw Error("Destino indisponível.");
    const caller = source && capture(source);
    let files = fileTabsRef.current[id];
    const pending: Closing = { target, origin, check: async () => {
      await authorize?.();
      caller?.check();
      target.check();
      if (closeRequestRef.current !== pending || relaunching.current.has(id) ||
          (files !== fileTabsRef.current[id] && fileTabsRef.current[id]?.some(f => f.dirty)))
        throw Error("A tarefa mudou. Confira os arquivos e a sessão.");
    }};
    closeRequestRef.current = pending;
    const kept = "A sessão foi mantida.";
    try {
      if (session.worktreePath && target.root) {
        pending.identity = await invoke("worktree_identity", {
          repo: target.root, path: session.worktreePath, branch: session.branch,
        }).catch(() => null);
      }
      await pending.check();
      if (!await confirmUnsaved([id], archive ? "Arquivar a sessão" : "Fechar a sessão", pending.check)) return kept;
      await pending.check();
      files = fileTabsRef.current[id];
      if (archive || session.worktreePath) {
        return await new Promise<string>((resolve, reject) => {
          pending.resolve = resolve;
          pending.reject = reject;
          if (archive) setArchiving(session);
          else setClosing(session);
        });
      }
      if (origin || session.status === "working" || session.status === "input") {
        const label = source ? `A aba “${source.title}” pediu para fechar “${session.title}” (${session.cwd}).`
          : `Fechar “${session.title}” interrompe o que ${agentName(session)} está fazendo.`;
        if (!await ask(label, { title: "Fechar sessão?", kind: "warning", okLabel: "Fechar", cancelLabel: "Manter" }).catch(() => false)) return kept;
      }
      await finishClose(pending, false);
      return "Sessão fechada.";
    } finally {
      if (closeRequestRef.current === pending) closeRequestRef.current = null;
    }
  };

  const closeSession = (id: string, archive = false) => {
    void beginClose(id, undefined, undefined, archive).catch(e => message(String(e), { title: "Fechar sessão", kind: "warning" }));
  };
  const cancelClose = () => {
    const request = closeRequestRef.current;
    if (request?.running) return;
    request?.resolve?.("A sessão foi mantida.");
    setClosing(null);
    setArchiving(null);
  };

  const finishClose = async (pending: Closing, remove: boolean, opts?: CloseOptions) => {
    const { target, check, identity } = pending;
    const origin = pending.origin && callerIdentity(pending.origin);
    const { session, terminals, root: repo } = target;
    const path = session.worktreePath;
    const project = projectsRef.current.find(p => p.id === session.projectId);
    if (pending.running) throw Error("Encerramento em andamento.");
    pending.running = true;
    let token: string | undefined;
    try {
      await check();
      const recheck = async () => {
        const now = await invoke<Safety>("worktree_safety", { main: repo, path });
        await check();
        const risks = newRisks(opts?.confirmed ?? null, now);
        if (risks.length) throw Error(`${RISK_CHANGED}: ${risks.join("; ")}. Nada foi removido.`);
      };
      if (remove) {
        if (!identity || !opts || !project || !path || !repo ||
            sessionsRef.current.some(s => s.id !== session.id && samePath(s.cwd, path)))
          throw Error("Não foi possível confirmar o uso exclusivo da worktree. A pasta foi mantida.");
        await recheck();
        token = await invoke<string>("worktree_reserve", { repo, path, identity, terminals, origin });
        await check();
        const { archive } = opts;
        const previous = pending.archiveAttempt;
        const verifyScript = async () => {
          const current = await invoke<OrcaConfig>("orca_config_read", { repo });
          await check();
          if ((previous && archive !== previous.script) || current.archive !== archive)
            throw Error("O script de arquivamento mudou. Cancele e abra o pedido de novo.");
        };
        await verifyScript();
        if (previous && previous.outcome !== "done" && opts.decision !== "skip" &&
            !(previous.outcome === "failed" && opts.decision === "retry"))
          throw new ArchiveScriptError(previous.outcome, "Confira o resultado do script antes de remover a pasta.");
        if (archive && (!previous || (previous.outcome === "failed" && opts.decision === "retry"))) {
          let run = isTrusted(repo, archive);
          if (!run) {
            run = await ask(approvalText(project.name, "antes de remover a worktree", archive), {
              title: "Script de arquivamento do repositório", kind: "warning", okLabel: "Rodar", cancelLabel: "Pular",
            });
            await verifyScript();
            if (run) trustScript(repo, archive);
          }
          if (run) {
            // Treat an interrupted call as uncertain until the script reports completion.
            pending.archiveAttempt = { script: archive, outcome: "timeout" };
            try {
              await invoke("worktree_archive", { token, main: repo, worktree: path, script: archive, env: session.env ?? null });
              pending.archiveAttempt.outcome = "done";
            } catch (error) {
              const timedOut = String(error).startsWith("ARCHIVE_TIMEOUT:");
              const outcome = timedOut ? "timeout" : "failed";
              pending.archiveAttempt = { script: archive, outcome };
              throw new ArchiveScriptError(outcome, String(error).replace(/^ARCHIVE_TIMEOUT:/, ""));
            }
          }
        }
      }
      await stopTask(target, check, (id, launch) => invoke("pty_kill", { id, launch, origin, keepWorktree: !remove }));
      if (remove && token && opts) {
        await invoke("worktree_wait", { token, path });
        const orca = await invoke<OrcaConfig>("orca_config_read", { repo });
        if (orca.archive !== opts.archive) throw Error("O script de arquivamento mudou. A pasta foi mantida.");
        const links = [...new Set([...(session.links ?? []), ...orca.sharedDirectories])];
        await recheck();
        await invoke("worktree_remove", { token, repo, path, force: opts.force, links, root: session.root ?? null });
        token = undefined;
      }
      target.check();
    } catch (error) {
      pending.running = false;
      const issue = pending.archiveAttempt?.outcome;
      if (issue && issue !== "done" && !(error instanceof ArchiveScriptError))
        throw new ArchiveScriptError(issue, error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      if (token) await invoke("worktree_release", { token }).catch(() => {});
    }
    removeSession(session.id, true);
  };

  const confirmClose = async (remove: boolean, opts: CloseOptions) => {
    const request = closeRequestRef.current;
    if (!closing || request?.target.session !== closing) throw Error("Confirmação vencida.");
    try {
      await finishClose(request, remove, opts);
      request.resolve?.(remove ? "Sessão fechada e worktree removida." : "Sessão fechada. Worktree mantida.");
      setClosing(null);
    } catch (e) {
      if (request.origin) {
        request.reject?.(e);
        setClosing(null);
        void message(String(e), { title: "Fechamento interrompido", kind: "warning" });
      }
      throw e;
    }
  };

  /**
   * Arquivar e limpar depois do merge: remove a worktree e apaga a branch local
   * só quando o plano permite (nada se perde), guarda o registro e fecha a
   * sessão. O card no ME.PRO não é tocado: depois do merge é com o QA.
   */
  const confirmArchive = async (plan: ArchivePlan, decision?: ArchiveDecision) => {
    const s = archiving;
    if (!s) return;
    const project = projects.find((p) => p.id === s.projectId);
    const cr = crOf(mrs[s.id]);
    const notes = plan.note ? [plan.note] : [];
    let worktree: ArchivedSession["worktree"] = s.worktreePath ? "kept" : "none";
    let branch: ArchivedSession["branchState"] = s.worktreePath && s.branch ? "kept" : "none";
    const request = closeRequestRef.current;
    if (request?.target.session !== s) throw Error("Confirmação vencida.");
    const orca = project && plan.removeWorktree ? await invoke<OrcaConfig>("orca_config_read", { repo: project.path }) : EMPTY_ORCA;
    await finishClose(request, plan.removeWorktree, { force: false, decision, archive: orca.archive, confirmed: null });
    if (plan.removeWorktree) worktree = "removed";
    if (project && plan.deleteBranch && s.branch && cr) {
      // A worktree já saiu: se a branch não puder ser apagada, arquiva assim mesmo e anota.
      try {
        branch = (await invoke<boolean>("branch_delete_merged", { repo: project.path, branch: s.branch, head: cr.headSha })) ? "deleted" : "none";
      } catch (e) {
        notes.push(String(e));
      }
    }
    const entry = toArchived(s, project?.name ?? "", cr, { worktree, branch, note: notes.join("; ") || null });
    setArchived((prev) => {
      const next = addArchived(prev, entry);
      saveArchived(next).then(persisted, (e) => persistFailed("o arquivo de sessões", e));
      return next;
    });
    request.resolve?.("Sessão arquivada.");
    setArchiving(null);
  };
  const forgetArchived = (id: string) =>
    setArchived((prev) => {
      const next = prev.filter((a) => a.id !== id);
      saveArchived(next).catch(() => {});
      return next;
    });

  const onStarting = useCallback((id: string, generation: number, stamp: string) => {
    setSessions((prev) => prev.map((s) => s.id === id && (s.restarts ?? 0) === generation
      ? { ...s, grantOpening: stamp } : s));
  }, []);
  const onStarted = useCallback((id: string, generation: number, stamp: string) => {
    const at = Date.now();
    setSessions((prev) => prev.map((s) => s.id === id ? followupStarted(grantStarted(s, generation, stamp), generation, at) : s));
  }, []);
  const onSpawnError = useCallback((id: string, generation: number, message: string) => {
    const retry = grantPending.current.has(id);
    setSessions((prev) => prev.map((s) => s.id === id && (s.restarts ?? 0) === generation
      ? { ...s, status: "error", error: message, grantOpening: undefined, grantRetry: retry ? "start" : undefined,
          followup: undefined, deliveryIssue: s.followup ? "failed" : s.deliveryIssue } : s));
  }, []);

  // Não interromper uma mensagem entre o texto e o Enter, nem uma aprovação.
  useUpdateCheck();
  const requests = useDecisionRequests();
  const relaunch = (s: Session) => {
    const { id } = s;
    if (closeRequestRef.current?.target.session.id === id || !canRelaunch(s) || relaunching.current.has(id) || isPermissionPending(id) || openRequests(id).length ||
        delegations.some((d) => d.from === id || d.to === id)) return;
    if (!needsTerminalStop(s, terminalLaunch(id))) {
      // Sem processo, pty_kill não produziria outro evento de saída.
      if (id === selectedId) restFocus(".terminal-foot");
      disposeTerminal(id);
      setSessions((prev) => prev.map((tab) => tab.id === id ? restartSession(tab) : tab));
      return;
    }
    noteUserInput(id);
    relaunching.current.add(id);
    killTerminal(id).catch(() => {
      if (!relaunching.current.delete(id)) return;
      setSessions((prev) => prev.map((tab) => tab.id === id && tab.restarts === s.restarts
        ? { ...tab, grantRetry: "stop" } : tab));
    });
  };

  // A pendência só termina com a configuração confirmada pelo PTY.
  useEffect(() => {
    for (const id of grantPending.current) {
      const s = sessions.find((x) => x.id === id);
      if (!s) grantPending.current.delete(id);
      else if (s.grantOpening !== undefined || s.grantRetry || s.status === "paused" || s.status === "exited") continue;
      else if (!grantDiffers(s, sessions)) grantPending.current.delete(id);
      else relaunch(s);
    }
  }, [sessions, requests, delegations]);

  const retryGrant = (maestro: Session, id: string) => {
    const list = sessionsRef.current;
    const s = list.find((tab) => tab.id === id);
    if (!s || !maestro.work || s.work?.key !== maestro.work.key || (!s.grantRetry && !grantDiffers(s, list))) return;
    grantPending.current.add(id);
    relaunch(s);
  };

  /** Concessão do PDD (null = revoga): guarda no maestro e reabre as abas em que ela mudou (as ocupadas, quando pararem). */
  const applyGrant = (maestroId: string, grant: Grant | null) => {
    const prev = sessionsRef.current;
    const next = prev.map((s) => (s.id === maestroId ? { ...s, grant } : s));
    for (const s of next) {
      if (grantStamp(grantFor(s, prev)) !== grantStamp(grantFor(s, next))) {
        grantPending.current.add(s.id);
        noteUserInput(s.id);
      }
    }
    setSessions((list) => list.map((s) => (s.id === maestroId ? { ...s, grant } : s)));
  };

  const overlap = useOverlap(sessions, mrs);
  const { history, unsaved: historyUnsaved, clear: clearHistory, mark: markHistoryRead } = useSessionHistory({ ready: loaded, sessions, mrs, builds, cards: meproCards, heads: overlap.comparison?.heads, visible: visibleClaude });
  /** Histórico aberto no diálogo: `id` da sessão escolhida (null = a primeira da lista). */
  const [historyOf, setHistoryOf] = useState<{ id: string | null } | null>(null);
  const lastHistoryFact = (id: string) => {
    const fact = lastFact(history, id);
    return fact && { text: describeFact(fact).text, at: fact.at };
  };
  const confirmClearHistory = async () => {
    const ok = await ask("Apaga os fatos observados de todas as sessões, inclusive das arquivadas. As conversas do Claude, as preferências e a automação dos avisos continuam como estão.", {
      title: "Limpar todo o histórico?",
      kind: "warning",
      okLabel: "Limpar",
      cancelLabel: "Cancelar",
    }).catch(() => false);
    if (ok) clearHistory();
  };
  const bases = useBaseNotices(custom.book, sessions, mrs, checkedAt, heldMode(settings.feedbackModes.conflict, pause.held), view === "sessions" && !pageOpen ? selectedId : null, pause.held);
  const previousRows = useRef<DecisionRow[]>([]);
  const signals = useMemo(() => opinionSignals(opinions.entries), [opinions.entries]);
  const decisions = useMemo(() =>
    decisionQueue({ sessions, mrs: bases.board, builds, checkedAt, requests, opinions: signals, comparison: overlap.comparison, previous: previousRows.current, now: Date.now() }),
    [sessions, bases.board, builds, checkedAt, requests, signals, overlap.comparison]);
  useEffect(() => { previousRows.current = decisions; }, [decisions]);

  const openDecision = (id: string, key: string) => {
    const row = decisions.find(item => item.sessionId === id);
    const reason = row?.reasons.find(r => r.key === key);
    if (!reason || !sessionsRef.current.some(s => s.id === id)) return;
    const go = () => {
      setSettingsOpen(false);
      setOnboardingOpen(false);
      setSelectedId(id);
      setView("sessions");
      const { target } = reason;
      if (target === "opinion") {
        setRevealOpinion(reason.kind === "opinionResult" ? reason.key : undefined);
        openTab(id, "opinion");
        return;
      }
      if (target === "base") bases.acknowledge(reason.key);
      if (target === "pr") revealReview(id, reason.kind === "ci" ? "ci" : "review");
      else if (target === "base" || target === "task" || target === "feedback" || target === "overlap") revealSummary({ id, section: target });
      else {
        showAgent(id);
        if (target === "terminal" || target === "chat") setSessionView(id, target);
      }
    };
    // Configurações abertas com um modelo de prompt não salvo: pergunta antes de sair de lá.
    if (settingsOpen && settingsLeave.current) settingsLeave.current(go);
    else go();
  };
  const incoming = useIncomingReviews({
    book: custom.book, held: pause.held,
    sessions, projects, settings, states: mrs, gitlab, mepro, meproAccount, cards: meproCards, trees, cardsAt,
    save: reviewProjects => patchSettings({ reviewProjects }),
    opened: openedReview, open: focusReview, onDenied: () => {
      setView("mrs");
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".incoming header .btn")?.focus());
    },
  });
  const agenda=useRoutineSchedule(mepro,meproAccount,custom.book,incoming.batches,projects,
    JSON.stringify([settings.model,settings.effort,settings.meproUrl,settings.reviewProjects]),pause.held);
  const receipt=agenda.receipt;
  const [requestedResult, setRequestedResult] = useState<string>();
  const viewResult=(id:string)=>{
    const open=()=>{
      setSettingsOpen(false);
      setOnboardingOpen(false);
      setReviewRoute(null);
      setAutomationsTab("rules");
      setReportStart(({ n }) => ({ n }));
      setAutomationsOpen(true);
      agenda.closeReceipt();
      setRequestedResult(id);
    };
    if(settingsOpen && settingsLeave.current)settingsLeave.current(open);
    else open();
  };
  const automationActivity = automationsOpen ? recentActivity(eventsOf(history), [
    ...reports.runs,
    ...waitingActivity(agenda.proposals),
    ...agenda.jobs.filter(j=>j.at && j.state!=="ask").map((j): Activity =>({at:j.at,title:"Relatório Meus cards",state:routineStates[j.state],source:j.id,failed:!["ready","running","done","partial","dismissed"].includes(j.state)||undefined})),
    ...incoming.items.flatMap(mr => mr.stale ? [] : incoming.activity.get(mr.id) ?? []),
  ]).flatMap(row => {
    const target = row.target;
    if (!target || "inbox" in target) return [row];
    if ("review" in target) {
      const mr = incoming.items.find(m => m.id === target.review && m.revision === target.revision && !m.stale);
      return mr ? [{ ...row, location: mr.projectName + " · !" + mr.iid }] : [];
    }
    const session = sessions.find(s => s.id === target.session);
    const project = projects.find(p => p.id === session?.projectId);
    if (!session || !project || history.sessions[session.id]?.projectId !== project.id) return [];
    const key = session.card?.key;
    const title = displayTitle(session.title, key, project.name);
    return [{ ...row, location: [project.name, key !== title && key, title].filter(Boolean).join(" · ") }];
  }) : [];
  const pendingReviews = incoming.items.filter(needsReview);
  const inbox = composeInbox(decisions, pendingReviews, agenda.proposals);
  const [askedCard, setAskedCard] = useState<CardsProps["asked"]>(null);
  const [askedMr, setAskedMr] = useState<string | null>(null);
  const [lastReview, setLastReview] = useState<string | null>(null);
  useEffect(() => setLastReview(null), [visibleClaude]);
  /** Sai das Configurações, que perguntam antes se houver texto não salvo, e só então segue. */
  const leaveSettings = (then: () => void) => {
    // Liberar o foco antes de mostrar o destino ou o aviso de alterações não salvas.
    setOverlayRail(true);
    const fromNav = (overlayOpen || renameExpanded) && document.activeElement?.closest(".sidebar-nav");
    setRenameExpanded(false);
    const go = () => {
      setSettingsOpen(false);
      setOnboardingOpen(false);
      then();
      // A fila e os diálogos escolhem o próprio foco. Nas outras páginas, seguir no trilho.
      if (fromNav) requestAnimationFrame(() => {
        if (canRestoreFocus()) {
          document.querySelector<HTMLElement>(".sidebar[data-collapsed] > button[aria-pressed=true]")?.focus();
        }
      });
    };
    if (settingsOpen && settingsLeave.current) settingsLeave.current(go);
    else go();
  };
  /** Abre as Configurações na seção pedida, também com elas já abertas em outra. */
  const settingsOrigin = useRef<HTMLElement | null>(null);
  const openSettings = (section: SettingsSection = "general") => {
    const open = () => {
      setSettingsStart(({ n }) => ({ section, n: n + 1 }));
      setSettingsOpen(true);
    };
    if (settingsOpen) open();
    else {
      settingsOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      leaveSettings(open);
    }
  };
  const closeSettings = () => {
    setSettingsOpen(false);
    const trigger = settingsOrigin.current;
    requestAnimationFrame(() => {
      if (document.querySelector(".pref-hub, dialog[open]")) return;
      if (trigger?.isConnected && trigger.getClientRects().length && !trigger.closest("[inert], .xterm")) trigger.focus();
      else document.querySelector<HTMLButtonElement>('.statusbar [aria-label="Configurações"]')?.focus();
    });
  };
  const openReview = (target: string | ReviewTarget) => {
    setLastReview(typeof target === "string" ? target : target.review);
    leaveSettings(() => focusReview(target));
  };
  /** Abre uma página no lugar da tarefa. */
  const showPage = (page: "inbox" | "mrs" | "cards" | "board") => leaveSettings(() => setView(page));
  const showAutomations = (tab: AutomationsTab = "rules", start?: Omit<typeof reportStart, "n">, afterOpen?: () => void) => leaveSettings(() => {
    afterOpen?.();
    setReviewRoute(null);
    setAutomationsTab(tab);
    // Sem pedido, o anterior não se repete ao voltar.
    setReportStart(({ n }) => ({ ...start, n: start ? n + 1 : n }));
    setAutomationsOpen(true);
    // Trocar o trilho pela lateral completa substitui o botão de origem.
    if (document.activeElement?.matches(".nav-automations")) requestAnimationFrame(() => {
      if (canRestoreFocus()) document.querySelector<HTMLButtonElement>(".sidebar .nav-automations[aria-pressed=true]")?.focus();
    });
  });
  // Quantos usos do Claude restam hoje: relê ao abrir a página e quando uma análise ou redação avança.
  const spending = JSON.stringify([agenda.jobs.map((j) => [j.id, j.state]), incoming.schedule]);
  useEffect(() => { if (automationsOpen) void pause.read(); }, [automationsOpen, spending, pause.read]);
  /** Precisa de você, numa pendência se vier uma. */
  const inboxPosition = useMemo<InboxPosition>(() => ({}), [meproAccount, gitlab?.userId, github?.username]);
  const showInbox = (key?: string) => {
    inboxPosition.target = key;
    showPage("inbox");
    if (key) setInboxItem(key);
  };
  const toggleTasks = () => (view === "board" && !pageOpen ? setView("sessions") : showPage("board"));
  const toggleInbox = () => (view === "inbox" && !pageOpen ? setView("sessions") : showInbox());
  const openInboxItem = (item: InboxItem) => {
    if (item.kind==="routine") {
      showInbox(inboxKey(item));
    } else if (item.kind === "review") openReview(item.mr.id);
    else {
      setLastReview(null);
      openDecision(item.row.sessionId, item.row.reasons[0].key);
    }
  };
  const next = nextItem(inbox, visibleClaude, openedReview ?? lastReview);
  const goToNext = () => {
    // Na própria página, "próxima" anda na fila sem sair dela.
    if (view === "inbox" && !pageOpen) {
      const at = inbox.findIndex(item => inboxKey(item) === inboxItem);
      if (inbox.length) setInboxItem(inboxKey(inbox[(at + 1) % inbox.length]));
    } else if (next) openInboxItem(next);
  };

  /** Troca a aba entre o terminal e o chat (o Claude é o mesmo). */
  const setSessionView = (id: string, v: SessionView) => {
    setView("sessions");
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, view: v } : s)));
  };
  const toggleChat = () => {
    const cur = sessionsRef.current.find((s) => s.id === selectedId);
    if (cur && !isCodex(cur)) {
      openMode(cur.id, cur.view === "chat" ? "terminal" : "chat");
      focusCenter(cur.id);
    }
  };
  /** Mensagem do chat; comandos que abrem tela interativa mostram o terminal. */
  const sendFromChat = (id: string, text: string) => {
    if (opensTerminal(text, slashItems([]))) setSessionView(id, "terminal");
    return sendChatText(id, text);
  };
  /** Pedido do chat para abrir um arquivo (ou a diferença dele) no editor. */
  const [codeRequest, setCodeRequest] = useState<{ sessionId: string; path: string; diff: boolean; line?: number; n: number } | null>(null);
  /** "Ver alterações": abre a tarefa na aba Alterações, já na lista do que mudou. */
  const [changesRequest, setChangesRequest] = useState<{ sessionId: string; n: number } | null>(null);
  // O painel nasce de novo a cada troca de sessão: o pedido vale só até sair dela.
  useEffect(() => {
    if (changesRequest && changesRequest.sessionId !== selectedId) setChangesRequest(null);
    if (codeRequest && codeRequest.sessionId !== selectedId) setCodeRequest(null);
  }, [selectedId, changesRequest, codeRequest]);
  const openFromChat = (sessionId: string, path: string, diff: boolean, line?: number) => {
    openTool(sessionId, "changes");
    setCodeRequest((r) => ({ sessionId, path, diff, line, n: (r?.n ?? 0) + 1 }));
  };

  const centerOf = (id: string): Center => centers[id] ?? NEW_CENTER;
  // O terminal pode encerrar com o diálogo aberto: o diálogo sai junto.
  const renamingShell = renaming && centerOf(renaming.id).shells.includes(renaming.n) ? renaming : null;
  const currentOpinion = current && opinions.entries.get(current.id);
  const opinion = opinionOf(currentOpinion ?? undefined);
  const files = current ? fileTabs[current.id] ?? [] : [];
  const tabs = centerTabs(center, current?.kind === "maestro", files.map(f => f.path), opinion.visible);
  useEffect(() => {
    if (!current || currentTab !== "opinion" || opinion.visible) return;
    // Uma consulta encerrada não retoma o agente pausado em segundo plano.
    if (current.status === "paused") {
      patchCenter(current.id, c => ({ ...c, active: "agent", tool: "changes", wide: true, inspecting: true }));
    } else showAgent(current.id);
  }, [current, currentTab, opinion.visible]);
  useLayoutEffect(() => {
    if (summaryRequest && (summaryRequest.id !== selectedId || view !== "sessions"))
      setSummaryRequest(current => current === summaryRequest ? null : current);
  }, [summaryRequest, selectedId, view]);
  /** Barra lateral: largura arrastável e recolhível, as duas salvas. */
  const [savedWidth, setSavedWidth] = useState(() => clamp(loadNumber("sidebarWidth", SIDEBAR.initial), SIDEBAR.min, SIDEBAR.max));
  const [savedRail, setSavedRail] = useState(() => loadFlag("sidebarCollapsed"));
  // Na fila, em Tarefas e na tarefa, ganhar espaço sem mudar a escolha para as demais telas.
  const [narrowLists, setNarrowLists] = useState(() => window.innerWidth <= 1140);
  const [sidebarSize, setSidebarSize] = useState(sidebarLayout);
  const pinnedAutomations = sidebarSize === "compact" && view === "automations" && !pageOpen;
  const overlayMode = sidebarSize !== "wide" && !pinnedAutomations;
  const [overlayRail, setOverlayRail] = useState(true);
  useEffect(() => {
    const resize = () => setSidebarSize(sidebarLayout());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => setOverlayRail(true), [overlayMode, view, pageOpen, selectedId, paletteOpen, dialogOpen]);
  const [listRail, setListRail] = useState(true);
  const [taskRail, setTaskRail] = useState(true);
  const [compactWidth, setCompactWidth] = useState<number | null>(null);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1140px)");
    const follow = () => {
      setNarrowLists(narrow.matches);
      setListRail(true);
      setTaskRail(true);
      setCompactWidth(null);
    };
    narrow.addEventListener("change", follow);
    return () => narrow.removeEventListener("change", follow);
  }, []);
  const regularTask = view === "sessions" && !!current && current.kind !== "maestro";
  const compactRail = regularTask ? taskRail : listRail;
  const setCompactRail = regularTask ? setTaskRail : setListRail;
  const compactList = narrowLists && !pageOpen && (view === "inbox" || view === "board" || regularTask);
  const showDetails = (open: boolean) => {
    setDetailsOpen(open);
    if (window.innerWidth >= DETAILS.narrow) saveFlag("detailsOpen", open);
  };
  /** Abre ou recolhe os Detalhes da tarefa. */
  const toggleDetails = () => {
    if (view === "review") return showDetails(!detailsOpen);
    setView("sessions");
    if (current && wide) patchCenter(current.id, c => ({ ...c, wide: false }));
    const before = document.activeElement;
    showDetails(view !== "sessions" || !panelOpen);
    requestAnimationFrame(() => {
      if (document.activeElement !== before && document.activeElement !== document.body) return;
      const bar = workspace.current;
      if (!bar || bar.closest("[inert]") || document.querySelector("dialog[open], .popover")) return;
      const target = bar.querySelector<HTMLElement>(".session-tool-tabs [aria-selected=true]") ?? bar.querySelector<HTMLElement>(".task-details-btn");
      target?.focus();
    });
  };
  const startDetailsDrag = (e: React.MouseEvent) => {
    const start = e.currentTarget.parentElement?.offsetWidth ?? layout.width;
    let width = start;
    startDrag(
      e,
      (dx) => setDetailsWidth((width = clamp(start - dx, DETAILS.min, DETAILS.max))),
      () => localStorage.setItem("detailsWidth", String(width)),
    );
  };

  /** O que está no centro de uma tarefa. */
  const patchCenter = (id: string, fn: (c: Center) => Center) =>
    setCenters((prev) => ({ ...prev, [id]: fn(prev[id] ?? NEW_CENTER) }));
  const requestFile = (sessionId: string, path: string, action: FileRequest["action"]) =>
    setFileRequest(r => ({ sessionId, path, action, n: (r?.n ?? 0) + 1 }));

  const focusCenter = (id: string) => {
    const before = document.activeElement;
    requestAnimationFrame(() => {
      const area = workspace.current;
      if (!area || area.dataset.sessionId !== id || area.closest("[inert]") || document.querySelector("dialog[open], .popover")) return;
      if (document.activeElement !== before && document.activeElement !== document.body) return;
      const section = area.querySelector<HTMLElement>(".session-center:not([inert])");
      const field = section?.querySelector<HTMLElement>(".chat-composer:not([data-locked]) textarea, .session-editor:not([hidden]) .code-mount:not([hidden]) .code-editor .cm-content, .session-editor:not([hidden]) .diff-scroll");
      const input = section?.querySelector<HTMLElement>(".terminal-stack:not([inert]) .terminal-view:not([hidden]) .xterm-helper-textarea");
      const target = section?.querySelector<HTMLElement>("[data-inspection]") ??
        (field?.getClientRects().length ? field : input?.getClientRects().length ? input : section?.querySelector<HTMLElement>(".session-tab [aria-selected=true]"));
      target?.focus({ preventScroll: true });
    });
  };

  const openTab = (id: string, tab: Place, resume = false) => {
    if (toolOverlay.current) setDetailsOpen(false);
    if (tab.startsWith("file:")) requestFile(id, tab.slice(5), "select");
    patchCenter(id, c => selectTab(c, tab, resume));
  };
  const showAgent = (id: string) => openTab(id, "agent", true);
  const openMode = (id: string, mode: SessionView) => {
    showAgent(id);
    setSessionView(id, mode);
  };
  /** Por que o Chat da sessão não pode receber nada agora (null = pode). Conferido também no clique. */
  const chatBlock = (id: string): string | null => {
    const s = sessionsRef.current.find((x) => x.id === id);
    if (!s || s.opening || isCodex(s)) return "O Chat desta sessão não está disponível.";
    const screen = terminalScreen(id);
    return bringBlock(isPermissionPending(id) || openRequests(id).length || hasTrustCue(screen) || parseTerminalPrompt(screen) ? "input" : s.status);
  };
  /** Inclui algo no rascunho e mostra o Chat. Nunca envia. Devolve false, sem mudar nada, quando ele não pode receber. */
  const bringToChat = (id: string, change: (d: ChatDraft) => ChatDraft): boolean => {
    if (chatBlock(id)) return false;
    changeDraft(id, change);
    openMode(id, "chat");
    focusCenter(id);
    return true;
  };
  const cite = (id: string, ref: ReturnType<typeof cardRef>) => {
    const why = ref ? chatBlock(id) : "O conteúdo mudou desde que apareceu na tela. Confira e cite de novo.";
    if (why) void message(why, { title: "Maestro" });
    else bringToChat(id, (d) => withRef(d, ref!));
  };
  /** O que a tela já sabe, para mostrar os botões. A tela do terminal só é lida no clique. */
  const shownBlock = (s: Session) => bringBlock(requests.has(s.id) ? "input" : s.status);
  const canBring = (s: Session) => !s.opening && !isCodex(s) && !shownBlock(s);
  const quoteFoot = (s: Session, name: string) => ({
    onQuote: canBring(s) ? (text: string) => {
      const why = chatBlock(s.id);
      if (why) void message(why, { title: "Maestro" });
      return !why && bringToChat(s.id, (d) => withText(d, terminalQuote(name, text)));
    } : undefined,
  });
  const openTool = (id: string, tool: Tool) => {
    const session = sessionsRef.current.find(s => s.id === id);
    if (!session || session.opening || (tool === "browser" && session.kind === "maestro")) return;
    if (tool === "browser") setBrowserFor(id);
    setDetailsOpen(true);
    const paused = session.status === "paused" && visibleClaudeRef.current !== id;
    patchCenter(id, c => {
      const next = selectTool(c, tool, paused);
      return c.active === "score" ? selectTab(next, "agent") : next;
    });
  };
  /** Servidor local no painel Navegador. Devolve false quando a sessão não tem Navegador. */
  const openServer = (terminalId: string, address: string) => {
    const id = parseShellId(terminalId)?.sessionId ?? terminalId;
    const url = normalizeUrl(address, window.location.origin);
    const session = sessionsRef.current.find(s => s.id === id);
    if (!url || !session || session.opening || session.kind === "maestro") return false;
    openInBrowser(id, url);
    openTool(id, "browser");
    // Quem abriu pode ficar coberto pelo painel: o foco vai ao endereço, nunca solto na janela.
    requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>(".browser-url")?.focus({ preventScroll: true }));
    return true;
  };
  const openServerRef = useRef(openServer);
  openServerRef.current = openServer;
  useEffect(() => onLocalLink((terminalId, url) => openServerRef.current(terminalId, url)), []);
  /** O endereço some do rodapé quando o programa daquele terminal encerra ou recomeça. */
  const serverFoot = (s: Session, terminalId: string) => ({
    url: s.kind !== "maestro" && servers[terminalId]?.launch === terminalLaunch(terminalId) ? servers[terminalId]?.url : undefined,
    onUrl: (url: string) => void openServer(terminalId, url),
  });
  const findFile = (id: string) => {
    openTool(id, "changes");
    setFindSignal(n => n + 1);
  };
  const onFeedbackAction: FeedbackHandler = (id, action) => {
    if (action === "open") {
      setSelectedId(id);
      showAgent(id);
      setSessionView(id, "terminal");
      return;
    }
    if (action === "pause") noteUserInput(id);
    flushSync(() => setSessions((prev) => prev.map((s) => s.id === id ? applyFeedbackAction(s, action) : s)));
    saveSessions(sessionsRef.current, true).catch(() => {
      setSessions((prev) => prev.map((s) => s.id === id ? applyFeedbackAction(s, "pause") : s));
      void message("Não foi possível salvar a alteração. A automação ficou pausada nesta execução.", { title: "Retorno ao Claude", kind: "error" });
    });
  };

  /** "+" da aba Terminal: terminal comum na pasta da tarefa. */
  const newTerminal = (id: string) => {
    setView("sessions");
    if (layout.overlay) setDetailsOpen(false);
    patchCenter(id, addShell);
    focusCenter(id);
  };
  const dropShell = (id: string, n: number) => {
    patchCenter(id, (c) => withoutShell(c, n));
    disposeTerminal(shellId(id, n));
  };
  // Só depois de remover a aba sabemos se o controle que tinha foco ainda existe.
  const exitingShell = useRef(false);
  useLayoutEffect(() => {
    if (!exitingShell.current) return;
    exitingShell.current = false;
    const el = document.activeElement;
    if (!el || el === document.body || !el.getClientRects().length || el.closest("[inert]")) {
      focusRest.current?.focus({ preventScroll: true });
    }
  });
  dropShellRef.current = (id, n) => {
    if (renaming?.id === id && renaming.n === n) restFocus(".rename-terminal");
    if (id === selectedId) exitingShell.current = true;
    dropShell(id, n);
  };
  const closeShell = (id: string, n: number) => {
    killTerminal(shellId(id, n)).catch(() => {});
    dropShell(id, n);
  };
  const closeTab = (id: string, tab: Place) => {
    if (tab.startsWith("diff:")) {
      patchCenter(id, c => {
        const diffs = c.diffs?.filter(d => d !== tab) ?? [];
        const next = c.active === tab ? selectTab(c, diffs[diffs.length - 1] ?? "agent") : c;
        return { ...next, diffs };
      });
      if (currentTab === tab) focusCenter(id);
      return;
    }
    if (tab.startsWith("sh:")) return closeShell(id, Number(tab.slice(3)));
    if (tab.startsWith("file:")) requestFile(id, tab.slice(5), "close");
  };
  const closeCurrent = (id: string) => {
    if (covered) return toggleDetails();
    if (currentTab.startsWith("diff:") || currentTab.startsWith("file:") || currentTab.startsWith("sh:")) return closeTab(id, currentTab);
    closeSession(id);
  };

  const onFiles = (id: string, items: FileTab[], active: string | null, reveal: boolean) => {
    setFileTabs(prev => ({ ...prev, [id]: items }));
    const previous = centersRef.current[id]?.active;
    const closed = previous?.startsWith("file:") && !items.some(f => f.path === previous.slice(5));
    if (!reveal && !closed) return;
    if (layout.overlay) setDetailsOpen(false);
    patchCenter(id, c => revealEditor(c, active));
    focusCenter(id);
  };

  const temporary = compactList || overlayMode;
  const sidebarWidth = temporary ? compactWidth ?? savedWidth : savedWidth;
  const setSidebarWidth = temporary ? setCompactWidth : setSavedWidth;
  // F2 revela a árvore sem gravar uma escolha nova para a janela ou para a página.
  const [renameExpanded, setRenameExpanded] = useState(false);
  useEffect(() => setRenameExpanded(false), [overlayMode, compactList, view, pageOpen, selectedId, paletteOpen, dialogOpen]);
  const sidebarCollapsed = !renameExpanded && (overlayMode ? overlayRail : compactList ? compactRail : savedRail);
  const setSidebarCollapsed = overlayMode ? setOverlayRail : compactList ? setCompactRail : setSavedRail;
  const overlayOpen = overlayMode && !sidebarCollapsed;
  const centerRail = overlayMode || sidebarCollapsed;
  const setCollapsedSaved = (value: boolean) => {
    setRenameExpanded(false);
    setSidebarCollapsed(value);
    if (!temporary) saveFlag("sidebarCollapsed", value);
  };
  const returnFocus = useRef<HTMLElement | null>(null);
  const toggleSidebar = () => {
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && active.closest(".sidebar");
    if (overlayMode && sidebarCollapsed) {
      returnFocus.current = active instanceof HTMLElement && !inside && !active.closest(".chat-perm") ? active : null;
    }
    // Recolher durante F2 é uma interrupção. Devolver o foco ao Chat ou ao
    // xterm aqui faria a edição parecer abandonada antes de qualquer escolha.
    if (overlayOpen && active?.matches(".sidebar input")) returnFocus.current = null;
    const collapse = !sidebarCollapsed;
    setCollapsedSaved(collapse);
    if (inside || overlayMode) requestAnimationFrame(() => {
      // Uma linha escolhida depois do atalho tem prioridade sobre o topo.
      if (document.activeElement !== document.body && document.activeElement !== active) return;
      if (document.querySelector(".sidebar input, dialog[open], [role=dialog], [role=alertdialog], .popover")) return;
      if (Boolean(document.querySelector(".sidebar[data-collapsed]")) !== collapse) return;
      const target = overlayOpen && returnFocus.current?.isConnected ? returnFocus.current : document.querySelector<HTMLElement>(".sidebar-top button");
      target?.focus();
    });
  };
  // O foco pode passar ao xterm antes de soltar Enter ou Esc na interface.
  useEffect(() => {
    const startedIn: Record<"Enter" | "Escape", Element | null> = { Enter: null, Escape: null };
    const guard = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.key !== "Enter") return;
      // Cada execução monta seu próprio xterm. A repetição não acompanha a troca de aba.
      const terminal = e.target instanceof Element ? e.target.closest(".xterm") : null;
      // A janela pode perder o keyup. Uma nova pressão sempre inicia outra sequência.
      if (e.type === "keyup") startedIn[e.key] = null;
      else if (!e.repeat) startedIn[e.key] = terminal;
      else if (terminal && startedIn[e.key] !== terminal) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", guard, true);
    window.addEventListener("keyup", guard, true);
    return () => {
      window.removeEventListener("keydown", guard, true);
      window.removeEventListener("keyup", guard, true);
    };
  }, []);
  useEffect(() => {
    if (!overlayOpen) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || e.defaultPrevented || document.querySelector(".popover, dialog[open], .sidebar input")) return;
      e.preventDefault();
      e.stopPropagation();
      toggleSidebar();
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [overlayOpen]);
  const resizeSidebar = (width: number) => {
    const next = clamp(width, SIDEBAR.min, SIDEBAR.max);
    setSidebarWidth(next);
    if (!temporary) localStorage.setItem("sidebarWidth", String(next));
  };
  const startSidebarDrag = (e: React.MouseEvent) => {
    const start = sidebarCollapsed ? 0 : sidebarWidth;
    let raw = start;
    startDrag(
      e,
      (dx) => {
        raw = start + dx;
        // Arrastar até quase sumir recolhe; puxar o trilho para fora abre.
        if (raw < SIDEBAR.collapseBelow) {
          setSidebarCollapsed(true);
        } else {
          setSidebarCollapsed(false);
          setSidebarWidth(clamp(raw, SIDEBAR.min, SIDEBAR.max));
        }
      },
      () => {
        const collapse = raw < SIDEBAR.collapseBelow;
        setCollapsedSaved(collapse);
        if (!collapse) resizeSidebar(raw);
      },
    );
  };

  /** Janela de detalhes da página do PDD. */
  const [pddDialog, setPddDialog] = useState<PddOpen & { maestro: string } | null>(null);
  /** De qual PDD a pessoa saiu, e para onde: só ali aparece o caminho de volta. */
  const [fromPdd, setFromPdd] = useState<{ maestro: string; to: string; task: string } | null>(null);
  const anyDialog = pddDialog !== null || dialogOpen || paletteOpen || closing !== null || editingId !== null || onboardingOpen || importRoot !== null || renamingShell !== null;

  // Atalhos de teclado (Cmd no macOS, Ctrl+Shift no Windows/Linux).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented && e.code === "KeyP") return;
      const action = matchShortcut(e, isMac, !!(e.target as Element | null)?.closest?.(".xterm"));
      // A busca vale também nas Configurações, mas nunca por cima de outro diálogo.
      if (action?.type === "search") {
        e.preventDefault();
        if (!onboardingOpen && !document.querySelector("dialog[open]")) setPaletteOpen(true);
        return;
      }
      // No macOS é o ⌘F, que também busca na conversa e no editor: só age com um terminal na tela.
      if (action?.type === "find-terminal") {
        const target = !taskPage || !current || current.opening || covered || inspecting ? null
          : currentTab === "agent" ? (chatMode ? null : current.id)
          : currentTab.startsWith("sh:") ? shellId(current.id, Number(currentTab.slice(3))) : null;
        if (!target || e.defaultPrevented || anyDialog || document.querySelector("dialog[open], .popover") || document.activeElement?.closest(".session-side")) return;
        e.preventDefault();
        setTerminalFind(f => ({ id: target, n: f.n + 1 }));
        return;
      }
      if (!action || anyDialog || document.querySelector(".changes-modal[open], .grant-pop[open], .incoming-dialog[open], .investigation-dialog[open], .auto-dialog[open], .rule-editor[open], .routine-editor[open]")) return;
      if (settingsOpen && !(overlayOpen && action.type === "toggle-sidebar" && !document.querySelector("dialog[open], [role=alertdialog], .popover"))) return;
      e.preventDefault();
      if (view === "review" || view === "automations") {
        if (action.type === "close-session") {
          if (view === "review") focusReview(null);
          else closeAutomations();
          return;
        }
        if (action.type === "toggle-board") { setView("board"); return; }
        if (action.type === "toggle-code" && view === "review") { toggleDetails(); return; }
        if (["new-terminal","cycle-tab","toggle-code","toggle-chat","find-file"].includes(action.type)) return;
      }
      if (action.type === "new-task" && projects.length > 0) setDialogOpen(true);
      if (action.type === "close-session" && selectedId) {
        if (view === "sessions") closeCurrent(selectedId);
        else if (view === "inbox" || view === "mrs" || view === "cards") setView("sessions");
        else closeSession(selectedId);
      }
      if (action.type === "new-terminal" && selectedId) newTerminal(selectedId);
      if (action.type === "cycle-tab" && selectedId && view === "sessions") {
        openTab(selectedId, cycleTab(tabs, currentTab, action.step));
        focusCenter(selectedId);
      }
      if (action.type === "toggle-attention") toggleInbox();
      if (action.type === "next-attention") goToNext();
      if (action.type === "toggle-board") setView(view === "board" ? "sessions" : "board");
      if (action.type === "toggle-code") toggleDetails();
      if (action.type === "toggle-chat") toggleChat();
      if (action.type === "toggle-sidebar") toggleSidebar();
      if (action.type === "find-file" && selectedId) {
        setView("sessions");
        findFile(selectedId);
      }
      if (action.type === "select-tab") {
        const target = sessions[action.index];
        if (target) { setView("sessions"); setSelectedId(target.id); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const editingProject = projects.find((p) => p.id === editingId);

  const currentProject = current ? allProjects.find((p) => p.id === current.projectId) : undefined;
  const pending = inbox.length;
  const nextLabel = next?.kind === "review" ? next.mr.projectName + " · !" + next.mr.iid
    : next?.kind==="routine" ? next.proposal.title : next ? (allProjects.find(p => p.id === next.row.session.projectId)?.name ?? "") + " · " + next.row.session.title : "";
  const tokenWarning =
    (gitlab ? expiryWarning(gitlab.expiresAt, Date.now(), "GitLab") : null) ?? (github ? expiryWarning(github.expiresAt, Date.now(), "GitHub") : null);
  const currentMr = current ? crOf(mrs[current.id]) : null;
  const currentCr = current ? observedCr(mrs[current.id]) : null;
  const currentWhere = current ? whereOf(current, meproCards, trees) : null;
  const requestName = EDITION.id === "me" || currentCr?.provider === "gitlab" || (gitlab && !github) ? "MR" : "PR";
  // A aba do maestro e a pasta sem git não entregam nada: sem linha do tempo.
  const stepsOf = (s: Session): Step[] => s.branch && s.kind !== "maestro"
    ? deliverySteps({ session: s, opinion: !!signals.get(s.id)?.request, state: mrs[s.id], builds: builds[s.id], card: meproCards[meproKey(s) ?? ""], qa: mepro && !!meproKey(s), request: requestName })
    : [];
  const states = new Map(sessions.map((s) => [s.id, taskState({ session: s, steps: stepsOf(s), decision: decisions.find((d) => d.sessionId === s.id) })]));
  const steps = current ? stepsOf(current) : [];
  const action = current && !current.opening
    ? nextAction({
        opinion: decisions.find(d => d.sessionId === current.id)?.reasons[0].kind === "opinion",
        status: current.status, onAgent: onClaude, onOpinion: currentTab === "opinion" && !covered, changesVisible: panelOpen && center.tool === "changes", steps,
        provider: currentMr?.state === "open" ? currentMr.provider : null, changes: changeCounts[current.id] ?? 0,
        canShip: !!current.branch && current.kind !== "maestro", canArchive: canArchive(current, currentMr), request: requestName,
      })
    : null;
  // Enter inspection in the same render as selection. After selection a paused
  // agent can already be visible, making a deferred openTool resume it.
  const revealSummary = (request: SummaryRequest) => {
    openTool(request.id, "summary");
    setSummaryRequest(request);
  };
  const revealReview = (id: string, part?: SummaryPart) => {
    const session = sessions.find(s => s.id === id);
    if (session) revealSummary(requestSummary(session, observedCr(mrs[id]), part));
  };
  const revealReturn = (id: string) => revealSummary({ id, section: "task" });
  const onAction = async (s: Session, { id }: NextAction) => {
    if (id === "opinion") openTab(s.id, "opinion");
    if (id === "agent") showAgent(s.id);
    if (id === "changes") openTool(s.id, "changes");
    if (id === "review") revealReview(s.id);
    if (id === "return") revealReturn(s.id);
    if (id === "merge" && currentMr) void openUrl(currentMr.webUrl);
    if (id === "archive") closeSession(s.id, true);
  };
  /** Tarefa na tela, na aba em que ela estava ou na que `show` escolher. */
  const openTask = (id: string, show?: (id: string) => void) => {
    if (!show) {
      const first = decisions.find(d => d.sessionId === id)?.reasons[0];
      if (first?.target === "opinion") return openDecision(id, first.key);
      const entry = opinions.entries.get(id);
      if (!first && entry && (entry.problem || opinionOf(entry).running || entry.page?.requests.some(r => r.stage === "approved" || r.content?.answer)))
        openTab(id, "opinion");
    }
    setSelectedId(id);
    setView("sessions");
    show?.(id);
  };
  const tabTitle = (s: Session) => taskTitle(s, meproCards, projects.find(x => x.id === s.projectId)?.name);
  const opinionTabs: OpinionTabs = {
    title: (id) => {
      const s = sessions.find(x => x.id === id);
      return s && tabTitle(s);
    },
    place: (id) => tabPlace(sessions, id, tabTitle),
    open: (id) => openTask(id, showAgent),
  };
  const openChanges = (id: string) => {
    openTask(id, (x) => openTool(x, "changes"));
    setChangesRequest((r) => ({ sessionId: id, n: (r?.n ?? 0) + 1 }));
  };
  /** Cada etapa leva ao que existe nela. */
  const onStep = (s: Session, step: Step, part?: SummaryPart) => {
    const cr = observedCr(mrs[s.id]);
    if (step.id === "code" && decisions.find(d => d.sessionId === s.id)?.target === "opinion") return openTask(s.id);
    if (step.id === "code") return step.state === "you" || step.state === "run" ? openTask(s.id, showAgent) : openChanges(s.id);
    if (step.id === "qa" && s.card) return void openUrl(s.card.url);
    if (!cr) return openChanges(s.id);
    if (step.id === "mr" || step.id === "merge") return void openUrl(cr.webUrl);
    openTask(s.id, id => revealReview(id, part));
  };
  const onDelivery = (intent: DeliveryIntent) => {
    const session = sessionsRef.current.find(s => s.id === intent.session.id);
    const step = session && resolveDeliveryStep(intent, session, mrs[session.id], stepsOf(session), {
      github: githubProfile,
      gitlab: checkingGitlab || gitlab === undefined ? undefined : gitlabFailed ? "failed" : gitlab?.userId ?? null,
    });
    if (session && step) return onStep(session, step, intent.part);
    void message("Não foi possível confirmar a tarefa, a revisão ou a conta atual. Confira a conexão e tente novamente.", {
      title: "Tarefas", kind: "warning",
    }).catch(() => {});
  };
  /** A caixa de resposta de uma pendência: a mesma em Precisa de você e na página Tarefas. */
  const askPage: AskPage = {
    states: bases.board, builds, feedbackModes: settings.feedbackModes, held: pause.held, overrides, request: requestName,
    onOpen: openDecision, onTerminal: (id) => openTask(id, (x) => { showAgent(x); setSessionView(x, "terminal"); }), onChanges: openChanges, onRetry: retryOpening, onFeedback: sendFeedback, onFeedbackAction,
    onSeen: (id) => setSessions((prev) => prev.map((s) => (s.id === id && s.unseen ? { ...s, unseen: false } : s))),
  };
  const taskPage = view === "sessions" && !pageOpen && !!current;
  // Ao sair da moldura fixa para uma sessão estreita, dar ao terminal o mesmo
  // quadro de foco da sobreposição. Com pedido pendente, o trilho é o destino neutro.
  const returnFromSidebar = overlayOpen || pinnedAutomations;
  const wasOverlayOpen = useRef(false);
  useEffect(() => {
    const closed = wasOverlayOpen.current && !returnFromSidebar;
    wasOverlayOpen.current = returnFromSidebar;
    if (!closed || !overlayMode || !taskPage || anyDialog) return;
    // O xterm agenda o foco no próximo quadro. Um pedido que interrompeu a digitação
    // pode recusá-lo. Nesse caso, voltar à sessão no trilho sem focar nenhuma decisão.
    const frame = requestAnimationFrame(() => {
      if (!canRestoreFocus()) return;
      document.querySelector<HTMLButtonElement>(".rail-session[aria-current]")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [returnFromSidebar, overlayMode, taskPage, anyDialog, selectedId]);
  // Ao voltar sem controle focado, deixar o teclado em um destino neutro.
  useEffect(() => {
    if (!taskPage || !selectedId || covered || currentTab !== "agent" || overlayOpen || anyDialog) return;
    if (!inspecting && !(chatMode && openRequests(selectedId).length)) return;
    // Um diálogo nativo pode ter restaurado o foco no próprio pedido.
    const restored = document.activeElement?.closest(".session-area .chat-perm") ? document.activeElement : null;
    const frame = requestAnimationFrame(() => {
      if (!canRestoreFocus() && (!restored || restored !== document.activeElement)) return;
      const target = inspecting ? "[data-inspection]" : '.session-tab [aria-selected="true"]';
      workspace.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [taskPage, selectedId, currentTab, covered, inspecting, chatMode, overlayOpen, anyDialog]);
  // Página do PDD: a aba do maestro com as histórias e as tarefas dele.
  const maestro = current?.kind === "maestro" && current.work ? { session: current, key: current.work.key } : null;
  // A árvore e o lote podem dar título à mesma história. Uma recusa individual
  // tira ambas as fontes e as tarefas derivadas, preservando as sessões locais.
  const { cards: pddCards, trees: pddTrees } = useMemo(() => {
    if (!refused || cardsDenied) return { cards: NO_CARDS, trees: NO_TREES };
    if (!refused.size && !cardScope.refused.length) return { cards: meproCards, trees };
    const blocked = new Set([...refused, ...cardScope.refused]);
    return {
      cards: Object.fromEntries(visiblePddCards(Object.values(meproCards), blocked).map(c => [c.key, c])),
      trees: Object.fromEntries(Object.entries(trees).filter(([key]) => !blocked.has(key))
        .map(([key, tree]) => [key, visiblePddCards(tree, blocked)])),
    };
  }, [meproCards, trees, refused, cardsDenied, cardScope.refused]);
  const pddAccess: PddAccess = !meproEnabled ? "off" : !mepro || !refused || cardsDenied || cardError?.denied ||
    (maestro && (deniedTrees.includes(maestro.key) || cardScope.refused.includes(maestro.key))) ? "denied" : cardConnection || (cardError ? "failed" : "waiting");
  const pdd = maestro && pddPage(
    groupByWork(sessions, pddCards, pddTrees, false).pdds.find((g) => g.work.key === maestro.key) ?? null,
    taskItems({ sessions: childrenOf(maestro.session, sessions), projects, cards: pddCards, states: bases.board, decisions, stepsOf, stateOf: (s) => states.get(s.id)! })
      .map(t => t.key && (pddAccess === "denied" || refused?.has(maestro.key) || refused?.has(t.key) || cardScope.refused.includes(t.key)) ? { ...t, title: t.key } : t),
  );
  const pddReading = !maestro || pddTrees[maestro.key] ? null : pddAccess === "off" ? "off" as const : refused?.has(maestro.key) || treeError || typeof pddAccess === "string" && pddAccess !== "waiting" ? "failed" as const : "loading" as const;
  const pddOpen = pdd && taskPage && pddDialog?.maestro === selectedId ? pddDialog : null;
  const showPdd = (next: PddOpen | null) => setPddDialog(next && selectedId ? { ...next, maestro: selectedId } : null);
  useEffect(() => { if (pddDialog && !pddOpen) setPddDialog(null); }, [pddDialog, pddOpen]);
  /** Sai da página do PDD deixando o caminho de volta. */
  const leavePdd = (task: string, to: string, go: () => void) => {
    const from = maestro!.session.id;
    go();
    setFromPdd({ maestro: from, to, task });
  };
  const leftTo = fromPdd && !pageOpen && fromPdd.to === (view === "inbox" ? "inbox" : view === "sessions" ? selectedId : null);
  const leftMaestro = leftTo ? sessions.find(s => s.id === fromPdd.maestro) : undefined;
  useEffect(() => { if (fromPdd && !leftMaestro) setFromPdd(null); }, [fromPdd, leftMaestro]);
  const backToPdd = leftMaestro?.work ? { pdd: leftMaestro.work.key, onBack: () => {
    const { maestro: id, task } = fromPdd!;
    setSelectedId(id);
    setView("sessions");
    // Dois quadros: a página volta à tela, e a lista à rolagem de antes.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (workspace.current?.dataset.sessionId !== id || document.querySelector("dialog[open]")) return;
      const row = [...workspace.current.querySelectorAll<HTMLElement>("[data-pdd-task]")].find(el => el.dataset.pddTask === task && el.getClientRects().length);
      if (row) row.focus({ preventScroll: true });
      else focusCenter(id);
    }));
  } } : undefined;
  // A janela saiu com outra por cima (a confirmação de fechar a tarefa): sem outro destino, o teclado fica na página.
  const hadDialog = useRef(false);
  useEffect(() => {
    const closed = hadDialog.current && !anyDialog;
    hadDialog.current = anyDialog;
    if (!closed || !maestro || !taskPage || overlayOpen) return;
    const frame = requestAnimationFrame(() => { if (canRestoreFocus()) restOnPdd(); });
    return () => cancelAnimationFrame(frame);
  }, [anyDialog]);
  /** Escreve na conversa do Maestro o pedido de abrir ou dividir a história. */
  const currentPdd = useRef(pdd);
  useLayoutEffect(() => { currentPdd.current = pdd; }, [pdd]);
  const askStory = (story: PddStory) => {
    const id = maestro!.session.id;
    const latest = currentPdd.current?.stories.find(h => h.key === story.key);
    if (!story.key || !latest || typeof pddAccess !== "number" || !canPrepareStory(maestro!.key, story.key) ||
        (!latest.split && !latest.todo.length) || storyRequest(latest) !== storyRequest(story)) return;
    changeDraft(id, d => withText(d, storyRequest(latest)));
    openMode(id, "chat");
    focusCenter(id);
  };
  const askMaestro = (request: string) => {
    const id = maestro!.session.id;
    const why = chatBlock(id);
    if (why) void message(why, { title: "Maestro" });
    else bringToChat(id, d => withText(d, request));
  };
  /** Cita no campo do Maestro o que a janela da tarefa mostra, se ainda for o que vale. */
  const citeInMaestro = ({ task: id, text, thread }: Shown): boolean => {
    const to = maestro!.session.id;
    const item = pdd?.stories.flatMap(h => h.items).find(t => t.id === id);
    const session = sessionsRef.current.find(s => s.id === id);
    const now = item && session && { ...item, session };
    const open = openRequests(id);
    const ref = thread && threadRef(thread.cr, thread.thread, observedCr(mrs[id]), gitlabWho);
    const why = !now || taskText(now, open) !== text || (thread && !ref) ? "O conteúdo mudou desde que apareceu na tela. Confira e cite de novo." : chatBlock(to);
    if (why || !now) {
      void message(why!, { title: "Maestro" });
      return false;
    }
    return bringToChat(to, d => ref ? withRef(d, ref) : withText(d, citeTask(now, open)));
  };
  const showProgress = (filter?: PddFilter) => {
    const kept = keptPdd(maestro!.key);
    if (filter) {
      kept.set("filter", filter);
      kept.set("query", "");
      spotOf(kept).top = 0;
    }
    openTab(maestro!.session.id, "score");
    requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>('.pdd-filters [aria-pressed="true"]')?.focus({ preventScroll: true }));
  };
  const inboxPage = view === "inbox" && !pageOpen;
  const mrsAccount = `${settings.gitlabUrl} ${gitlab?.userId ?? ""}`;
  const keptMrs = useMemo(keptStore, [mrsAccount]);
  const mrsPage = view === "mrs" && !pageOpen;
  const cardsPage = view === "cards" && !pageOpen;
  const tasksPage = view === "board" && !pageOpen;
  const automationsPage = view === "automations" && !pageOpen;
  const savingLabel = savingSettings.length ? "Salvando preferências · " + savingSettings.join(" · ") : "";
  const savingStatus = savingLabel && <div className="settings-write" role="status" title={savingLabel}>{savingLabel}</div>;
  const reviewPage = !!incoming.current && !pageOpen;
  const deliverable = sessions.filter((s) => s.kind !== "maestro");
  const loose = useLooseMrs({ visible: mrsPage, gitlabUrl: settings.gitlabUrl, account: gitlab ? String(gitlab.userId ?? gitlab.username) : null, projects, states: mrs });
  const mrRows = changeRows({ sessions: deliverable, states: mrs, builds, projects, loose: loose.list });
  const mrsMark = EDITION.id === "me" || (gitlab && !github) ? "gitlab" as const : "github" as const;
  const automationRequest = mrsMark === "gitlab" ? "MR" : gitlab ? "PR ou MR" : "PR";
  const mrsTitle = mrsMark === "gitlab" ? "MRs no GitLab" : gitlab ? "PRs e MRs" : "PRs no GitHub";
  const cardTracker = EDITION.mepro || mepro ? "ME.PRO" as const : "Jira" as const;
  const cardsTitle = cardTracker === "ME.PRO" ? "Cards no ME.PRO" : "Issues no Jira";
  const cardList = cardRows({ sessions, cards: meproCards, mine: myCards.cards, trees, states: mrs, stateOf: (s) => states.get(s.id)!, unverified: !!cardError, saved: !myCards.at });
  // Com a página fechada também: um status que foi e voltou deixa o histórico lido para trás.
  useEffect(() => noteStatuses(keptCards.page, cardList.map((r) => ({ key: r.key, status: r.card?.status }))));
  const cardsMe = myName(myCards.cards);
  /** O card aberto foi lido, e a leitura começou em `at`: se for a mais nova, o status dele vale em todo lugar. */
  const observeCard = (card: MeproCard, at: number, order: number) => {
    const { key, status, statusCategoria } = card;
    if (!status || !currentCard(key) || writtenSince(key, at) || order < (cardReads.current.order[key] ?? 0) ||
        treeCache.newer(key, order) || !observeStatuses([card], order, cardScope.epoch)) return;
    const seen = (c: MeproCard) => (c.key === key && c.status !== status ? { ...c, status, statusCategoria } : c);
    setMeproCards((prev) => (prev[key] && prev[key].status !== status ? { ...prev, [key]: seen(prev[key]) } : prev));
    treeCache.observe(card, order);
    trackCards({ [key]: card });
  };
  /** Cards que ainda não viraram tarefa aqui: a Nova tarefa e o Ctrl+K oferecem. */
  const startable = cardList.flatMap((r) => (!r.session && r.card && r.group !== "done" ? [{ ...r, card: r.card }] : []));
  const hasCards = cardTracker === "ME.PRO" || !!jira || cardList.length > 0;
  const startCard = (key: string) => {
    if (!projects.length) return void message("Adicione um projeto antes de começar a tarefa.", { title: "Maestro" });
    setDialogSource(cardUrl(key, settings.meproUrl));
    setDialogOpen(true);
  };
  /** Lido só com o card aberto. */
  const readCard = async (key: string, fromJira: boolean, fresh = false): Promise<CardDetails> => {
    if (fromJira) {
      if (!jira) return { error: "Conecte o Jira em Conexões para ler a issue." };
      const issue = await invoke<IssueDetails>("jira_issue", { baseUrl: settings.jiraUrl, key });
      return { description: issue.body, status: issue.status };
    }
    if (!mepro) return { error: "Conecte o ME.PRO em Conexões para ler o card." };
    try {
      const page = await invoke<CardPage>("mepro_card_page", { key, fresh });
      return { description: page.card.descricao ?? null, page, comments: page.comments ?? undefined };
    } catch (error) {
      const { text, denied } = meproReadError(error);
      return { error: text, denied };
    }
  };
  const openCards = () => {
    showPage("cards");
    if (mepro && Date.now() - myCards.at > 60_000) void myCards.read(false);
  };
  const askCard = (key: string, reply = false) => {
    setAskedCard({ key, reply, epoch: cardScope.epoch, origin: document.activeElement });
    openCards();
  };
  const summaryKey = current && meproKey(current);
  const said = summaryKey && !cardsDenied ? lastWord(myCards.news[summaryKey], cardsMe) : null;
  const qaAction = (action: "draft" | "reply") => {
    if (!taskPage || !summaryKey || !current || !meproDraft || !currentCard(summaryKey)) return;
    const now = sessionsRef.current.find(s => s.id === current.id);
    if (!now || now.cwd !== current.cwd || now.branch !== current.branch || now.claudeSession !== current.claudeSession ||
        meproKey(now) !== summaryKey || now.mepro?.back !== "qa" || now.mepro.returns !== current.mepro?.returns ||
        !currentReturn(now, verifiedCards)) return;
    const news = myCards.newsAfter(summaryKey, 0);
    const last = lastWord(news ?? undefined, cardsMe);
    if (last?.at !== said?.at || last?.author !== said?.author || last?.body !== said?.body) return;
    if (action === "reply") return askCard(summaryKey, true);
    const page = cachedCard(keptCards.page, summaryKey);
    const newer = page && myCards.newsAfter(summaryKey, page.order) === undefined ? page.details.page?.comments?.list : undefined;
    const ref = said && summaryReturnRef(summaryKey, said, news, meproDraft, cardsMe, newer);
    if (said && (!ref || page?.reading)) return void message("O comentário mudou ou ainda está sendo lido. Confira o card antes de citar.", { title: "Maestro" });
    const why = chatBlock(now.id);
    if (why) return void message(why, { title: "Maestro" });
    bringToChat(now.id, d => withText(ref ? withRef(d, ref) : d, returnRequest(summaryKey, "qa")));
  };
  // MCPs de serviço dados ao Claude das sessões novas (o backend filtra GitHub/GitLab pelo remoto).
  const externalMcp = [
    settings.mcp.github && github ? { kind: "github", baseUrl: settings.githubUrl } : null,
    settings.mcp.gitlab ? { kind: "gitlab", baseUrl: settings.gitlabUrl } : null,
    settings.mcp.jira && /\.atlassian\.net\/?$/i.test(settings.jiraUrl) ? { kind: "jira", baseUrl: settings.jiraUrl } : null,
  ].filter((x): x is { kind: string; baseUrl: string } => !!x);
  const connected = [github ? "GitHub" : null, gitlab ? "GitLab" : null, teamcity ? "TeamCity" : null, jenkins ? "Jenkins" : null].filter((x): x is string => !!x);

  // Esc sai de Tarefas e das outras páginas, a não ser que esteja num campo, menu ou diálogo (esses usam o Esc antes).
  // A repetição de uma tecla mantida não conta: a primeira pode ter fechado um menu.
  useEffect(() => {
    const opinionDetails = taskPage && panelOpen && (currentTab === "opinion" || covered);
    if ((view !== "board" && view !== "automations" && view !== "inbox" && view !== "mrs" && view !== "cards" && !opinionDetails) || pageOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open]")) return;
      // Esc no pedido ainda pendente ou ao voltar do aviso não deve revelar o terminal anterior.
      if (t === maestroReturn.current || (openingMaestro.current.size && (t === document.body || t?.closest(".tree-more, .task-group")))) {
        e.preventDefault();
        maestroReturn.current = null;
        return;
      }
      if (opinionDetails) {
        if (wide && selectedId) patchCenter(selectedId, c => ({ ...c, wide: false }));
        else toggleDetails();
      } else if (view === "automations") closeAutomations();
      else setView("sessions");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, pageOpen, taskPage, currentTab, panelOpen, covered, wide, selectedId]);

  // Menu da sessão: o "…" do cabeçalho e o clique direito na aba do Claude.
  /** Menu de opções de uma sessão: o mesmo no "…" do cabeçalho, na aba e na barra lateral. */
  const menuFor = (s: Session): MenuItem[] => {
    const project = allProjects.find((x) => x.id === s.projectId);
    const mr = crOf(mrs[s.id]);
    return [
      {
        icon: <FolderIcon />,
        label: `Abrir a pasta da sessão no ${isMac ? "Finder" : "Explorer"}`,
        note: s.worktreePath ? "Pasta da worktree desta tarefa" : "Pasta principal do projeto",
        onClick: () => revealItemInDir(s.cwd),
      },
      ...(s.branch
        ? [{ icon: <CopyIcon />, label: "Copiar o nome da branch", onClick: () => void navigator.clipboard.writeText(s.branch!).catch(() => {}) }]
        : []),
      ...(mr ? [{ icon: <LinkIcon />, label: `Abrir o ${crKind(mr.provider)} ${crRef(mr)} no ${mr.provider === "gitlab" ? "GitLab" : "GitHub"}`, onClick: () => openUrl(mr.webUrl) }] : []),
      ...(mepro && meproKey(s) && project
        ? [{ icon: <CopyIcon />, label: "Pedir ao Claude a evidência para o QA", note: "Ele monta o comentário; você aprova antes de ir ao card", onClick: () => sendChatText(s.id, evidencePrompt(meproKey(s)!, project.name)) }]
        : []),
      ...(s.card ? [{ icon: <LinkIcon />, label: s.card.tracker === "jira" ? `Abrir a issue ${s.card.key} no Jira` : `Abrir o card ${s.card.key} no ME.PRO`, onClick: () => openUrl(s.card!.url) }] : []),
      "separator",
      ...(canArchive(s, mr)
        ? [{ icon: <ArchiveIcon />, label: "Arquivar e limpar", note: `O ${crKind(mr!.provider)} entrou: fecha a sessão, remove a worktree e a branch local`, onClick: async () => { closeSession(s.id, true); } }]
        : []),
      { icon: <CloseIcon />, label: "Fechar a sessão", hint: shortcutLabel("W"), danger: true, onClick: () => closeSession(s.id) },
    ];
  };
  const sessionMenu: MenuItem[] = current ? menuFor(current) : [];
  if (next) sessionMenu.unshift({
    icon: <AttentionIcon />, label: "Próxima que precisa de você", note: nextLabel,
    hint: shortcutLabel("U"), onClick: goToNext,
  }, "separator");

  // A sobreposição e a troca de largura podem desmontar o botão. O diálogo só devolve
  // o foco sozinho quando o botão original continua no documento.
  type SidebarTrigger = "Buscar" | "Nova tarefa";
  const sidebarDialog = useRef<{ dialog: "search" | "new"; trigger: SidebarTrigger } | null>(null);
  useEffect(() => {
    if (!paletteOpen && !dialogOpen) sidebarDialog.current = null;
  }, [paletteOpen, dialogOpen]);
  const restoreDialogFocus = (dialog: "search" | "new", sessionId?: string) => {
    if (sidebarDialog.current?.dialog !== dialog) return;
    const { trigger } = sidebarDialog.current;
    sidebarDialog.current = null;
    requestAnimationFrame(() => {
      if (!canRestoreFocus()) return;
      if (!sessionId) {
        document.querySelector<HTMLButtonElement>(`.sidebar button[aria-label="${trigger}"]`)?.focus();
        return;
      }
      // Escolher a mesma sessão não remonta o Chat nem reativa o xterm.
      const row = document.querySelector<HTMLButtonElement>(".sidebar button[data-session][aria-current]");
      if (row?.dataset.session !== sessionId) return;
      const area = workspace.current;
      if (area?.querySelector('[data-tab="chat"][aria-pressed=true]')) {
        area.querySelector<HTMLTextAreaElement>(".chat-composer:not([data-locked]) textarea")?.focus();
      } else {
        Array.from(area?.querySelectorAll<HTMLElement>(".session-editor:not([hidden]) .cm-content, .terminal-stack:not([inert]) .xterm-helper-textarea") ?? [])
          .find(el => el.getClientRects().length)?.focus();
      }
      if (document.activeElement === document.body) row.focus();
    });
  };
  const newTask = (projectId: string | null, source: string | null = null, trigger?: SidebarTrigger) => leaveSettings(() => {
    sidebarDialog.current = trigger ? { dialog: "new", trigger } : null;
    setDialogProjectId(projectId);
    setDialogSource(source);
    setDialogOpen(true);
    if (mepro && !myCards.at) void myCards.read(false);
  });
  /** Ctrl+K: o que dá para achar e executar agora, com os dados que as páginas já têm. */
  const palette = () => {
    const mark = cardTracker === "ME.PRO" ? <MeMark size={14} /> : <CardNavIcon />;
    const actions: (PaletteAction & { icon: ReactNode; run: (trigger?: SidebarTrigger) => void })[] = [
      ...(projects.length ? [{ id: "new", label: "Nova tarefa", icon: <PlusIcon />, run: (trigger?: SidebarTrigger) => newTask(null, null, trigger) }] : []),
      { id: "inbox", label: "Precisa de você", icon: <InboxNavIcon />, run: () => showInbox() },
      { id: "tasks", label: "Tarefas", icon: <BoardIcon />, run: () => showPage("board") },
      { id: "mrs", label: mrsTitle, icon: <Brand of={mrsMark} />, run: () => showPage("mrs") },
      ...(hasCards ? [{ id: "cards", label: cardsTitle, icon: mark, run: openCards }] : []),
      { id: "automations", label: "Automações", icon: <AutomationIcon />, run: () => showAutomations() },
      { id: "new-automation", label: "Nova automação", icon: <PlusIcon />, quiet: true, run: () => showAutomations("rules", undefined, () => setCreateRule(true)) },
      ...(pause.paused === undefined ? [] : [{ id: "pause", label: pause.paused ? "Retomar automações" : "Pausar automações", icon: pause.paused ? <PlayIcon /> : <PauseIcon />, quiet: !pause.paused, run: () => showAutomations("rules", undefined, () => void pause.set(!pause.paused)) }]),
      ...(EDITION.mepro ? (Object.keys(REPORTS) as FixedReport["kind"][]).map((kind) => ({ id: `report-${kind}`, label: `Relatório: ${REPORTS[kind]}`, icon: <ReportIcon />, quiet: true, run: () => showAutomations("reports", { kind }) })) : []),
      { id: "archived", label: "Tarefas arquivadas", icon: <ArchiveIcon />, run: () => { showPage("board"); setArchivedSignal((n) => n + 1); } },
      { id: "settings", label: "Configurações", icon: <GearIcon />, run: () => openSettings() },
      ...SETTINGS_SECTIONS.map(([id, label, Icon]) => ({ id: `settings-${id}`, label: `Configurações: ${label}`, icon: <Icon />, quiet: true, run: () => openSettings(id) })),
      ...THEMES.map(({ id, label }) => ({ id: `theme-${id}`, label: `Tema ${label}`, icon: <ThemeIcon />, quiet: true, run: () => patchSettings({ theme: id }) })),
    ];
    const tasks = taskItems({ sessions: deliverable, projects, cards: meproCards, states: bases.board, decisions, stepsOf, stateOf: (s) => states.get(s.id)! });
    const urls = new Map<string, string>();
    const links = tasks.flatMap(({ id, session }): PaletteLink[] => {
      const cr = observedCr(mrs[id]);
      if (cr) urls.set(`mr:${id}`, cr.webUrl);
      if (session.card) urls.set(`card:${id}`, session.card.url);
      return [
        ...(cr ? [{ id: `mr:${id}`, kind: "mr" as const, task: id, label: `Abrir ${crKind(cr.provider)} ${crRef(cr)} no ${cr.provider === "gitlab" ? "GitLab" : "GitHub"}`, words: crRef(cr) }] : []),
        ...(session.card ? [{ id: `card:${id}`, kind: "card" as const, task: id, label: `Abrir ${session.card.key} no ${session.card.tracker === "jira" ? "Jira" : "ME.PRO"}`, words: "" }] : []),
      ];
    });
    const stateOfTask = new Map(tasks.map((t) => [t.id, t.state]));
    const icon = ({ kind, id }: PaletteItem): ReactNode => {
      switch (kind) {
        case "task": return <TaskGlyph state={stateOfTask.get(id)!} />;
        case "pdd": return <PddIcon />;
        case "review": return <CommentIcon />;
        case "mr": return <Brand of={observedCr(mrs[id.slice(3)])?.provider ?? mrsMark} />;
        case "card": return mark;
        case "new": return <PlusIcon />;
        case "action": return actions.find((a) => a.id === id)!.icon;
      }
    };
    const pick = ({ kind, id }: PaletteItem) => {
      // Um segundo diálogo herda o botão Buscar até o cancelamento dele.
      const trigger = sidebarDialog.current?.trigger;
      if ((kind === "task" || kind === "pdd") && taskPage && selectedId === id) restoreDialogFocus("search", id);
      else if (kind === "mr" || kind === "card" || (kind === "action" && id.startsWith("theme-"))) restoreDialogFocus("search");
      else sidebarDialog.current = null;
      switch (kind) {
        case "task": case "pdd": return leaveSettings(() => openTask(id));
        case "review": return openReview(id);
        case "mr": case "card": return void openUrl(urls.get(id)!);
        case "new": return newTask(null, id, trigger);
        case "action": return actions.find((a) => a.id === id)!.run(trigger);
      }
    };
    return (
      <CommandPalette
        input={{
          tasks, links, actions, reviews: gitlab ? incoming.items : [],
          pdds: sessions.flatMap((s) => (s.kind === "maestro" && s.work ? [{ id: s.id, key: s.work.key, title: meproCards[s.work.key]?.titulo ?? s.title }] : [])),
          cards: projects.length ? startable.map((r) => ({ key: r.key, title: r.card.titulo ?? r.key, note: r.card.status ?? "" })) : [],
        }}
        sourceOf={(text) => (projects.length ? parseSource(text, [], { meproUrl: settings.meproUrl, jiraUrl: settings.jiraUrl, keys: settings.keySource }) : null)}
        placeholder={`Buscar tarefa, ${requestName} ou ação. Ou cole ${cardTracker === "ME.PRO" ? "um card" : "uma issue"}`}
        icon={icon}
        onPick={pick}
        onClose={() => {
          setPaletteOpen(false);
          restoreDialogFocus("search");
        }}
      />
    );
  };

  const app = (
    <div className="app" data-sidebar-overlay={overlayOpen || undefined}>
      {overlayOpen && <button type="button" className="sidebar-dismiss" aria-label="Fechar barra lateral" tabIndex={-1} onClick={toggleSidebar} />}
      <Sidebar
        readNotice={view === "sessions" || view === "inbox" ? readNotice : null}
        stateOf={(s) => states.get(s.id)!}
        railOnly={sidebarCollapsed}
        reviewLabel={(id) => {
          const cr = observedCr(mrs[id]);
          return cr ? `${crKind(cr.provider)} ${crRef(cr)}` : null;
        }}
        width={sidebarWidth}
        projects={projects}
        sessions={sessions}
        cards={pddCards}
        trees={pddTrees}
        onOpenMaestro={visitMaestro}
        selectedId={view === "sessions" && !pageOpen ? selectedId : null}
        inboxOpen={inboxPage}
        pending={pending}
        onInbox={toggleInbox}
        onSelect={(id) => leaveSettings(() => { openTask(id); focusCenter(id); })}
        menuFor={menuFor}
        onRename={(id, title) => setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)))}
        onNewTask={() => newTask(null, null, "Nova tarefa")}
        onNewTaskIn={(projectId) => newTask(projectId, null, "Nova tarefa")}
        onAddProject={addProject}
        onEditProject={setEditingId}
        onRevealProject={(id) => {
          const project = projects.find((x) => x.id === id);
          if (project) revealItemInDir(project.path);
        }}
        onRemoveProject={removeProject}
        automationsOpen={view === "automations" && !pageOpen}
        automationsPaused={pause.paused}
        onAutomations={() => (view === "automations" && !pageOpen ? closeAutomations() : showAutomations())}
        mrsTitle={mrsTitle}
        mrsMark={mrsMark}
        mrsCount={countOpen(mrRows, gitlab ? incoming.items : [])}
        mrsOpen={mrsPage}
        onMrs={() => (mrsPage ? setView("sessions") : showPage("mrs"))}
        cardsPage={hasCards
          ? { title: cardsTitle, tracker: cardTracker, count: countCards(cardList), open: cardsPage, onToggle: () => (cardsPage ? setView("sessions") : openCards()) }
          : undefined}
        boardOpen={view === "board" && !pageOpen}
        onBoard={toggleTasks}
        onToggle={toggleSidebar}
        onRenameExpand={setRenameExpanded}
        renameExpanded={renameExpanded}
        onSearch={() => {
          sidebarDialog.current = { dialog: "search", trigger: "Buscar" };
          setPaletteOpen(true);
        }}
      />
      <div
        className="splitter splitter-sidebar"
        style={overlayOpen ? { left: sidebarWidth } : undefined}
        role="separator"
        aria-orientation="vertical"
        aria-label="Largura da barra lateral"
        aria-valuemin={SIDEBAR.min}
        aria-valuemax={SIDEBAR.max}
        aria-valuenow={sidebarCollapsed ? 0 : sidebarWidth}
        tabIndex={0}
        title="Arraste para mudar a largura · duplo clique volta ao padrão"
        onMouseDown={startSidebarDrag}
        onDoubleClick={() => {
          setCollapsedSaved(false);
          resizeSidebar(SIDEBAR.initial);
        }}
        onKeyDown={(e) => {
          const step = keyStep(e);
          if (!step) return;
          e.preventDefault();
          if (sidebarCollapsed) setCollapsedSaved(false);
          else resizeSidebar(sidebarWidth + step);
        }}
      />

      <div className="main-column" inert={overlayOpen}>
        {/* Sem moldura do sistema: a faixa de cima arrasta a janela (duplo clique maximiza). Na tarefa e nas páginas novas, quem faz isso é o cabeçalho delas. */}
        {!taskPage && !inboxPage && !mrsPage && !cardsPage && !tasksPage && !automationsPage && !reviewPage && !pageOpen && <div className="topbar" data-tauri-drag-region>
          <span className="spacer" data-tauri-drag-region />
          {tokenWarning && (
            <button type="button" className="token-warning" onClick={() => openSettings("connections")}>
              {tokenWarning}
            </button>
          )}
          {pending > 0 && (
            <button
              type="button"
              className="attention-pill"
              disabled={!next}
              onClick={goToNext}
              data-tip={next ? `Ir para ${nextLabel} (${shortcutLabel("U")})` : "Nenhuma outra sessão precisa de você"}
            >
              <AttentionIcon />
              <b>{pending}</b> {pending === 1 ? "precisa" : "precisam"} de você
            </button>
          )}
          {!isMac && <WindowControls />}
        </div>}

        {request && <RuleRequestDialog session={request.session} name={request.rule.name} instructions={request.rule.instructions}
          project={projects.find(p => p.id === request.session.projectId)?.name ?? "Projeto indisponível"}
          onSubmit={submitRequest} onClose={cancelRequest} />}
        {!automationsPage && savingStatus}
        {!!settingsFailures.length && <div className="settings-write" role="alert">
          <span>Falha ao salvar · {settingsFailures.join(" · ")}. Confira as preferências antes de continuar.</span>
          <button type="button" className="btn btn-quiet btn-small" onClick={() => setSettingsFailures([])}>Dispensar</button>
        </div>}
        <main
          className="center-panel"
          data-framed={settingsOpen || automationsPage || inboxPage || tasksPage || cardsPage || (mrsPage && !reviewPage) || (taskPage && !!currentProject) || undefined}
          data-flush={reviewPage || (onboardingOpen && !settingsOpen) || undefined}
        >
          {settingsOpen && (
            <SettingsDialog
              requestKey={settingsStart.n}
              onMrs={() => showPage("mrs")}
              start={settingsStart.section}
              railOnly={centerRail}
              projects={projects}
              onEditProject={setEditingId}
              onAddProject={addProject}
              onAutomations={() => showAutomations()}
              leaveRef={settingsLeave}
              settings={formSettings}
              gitlab={gitlab ?? null}
              onGitlab={onGitlab}
              jira={jira ?? null}
              onJira={onJira}
              teamcity={teamcity ?? null}
              onTeamcity={(info, url) => {
                patchSettings({ teamcityUrl: url });
                setTeamcity(info);
              }}
              jenkins={jenkins ?? null}
              onJenkins={(info, url) => {
                patchSettings({ jenkinsUrl: url });
                setJenkins(info);
              }}
              github={github ?? null}
              onGithub={onGithub}
              mepro={mepro}
              onMepro={onMepro}
              onSave={saveForm}
              onCancel={closeSettings}
              onOnboarding={() => {
                setSettingsOpen(false);
                setOnboardingOpen(true);
              }}
            />
          )}

          {onboardingOpen && !settingsOpen && (
            <Onboarding
              railOnly={centerRail}
              settings={formSettings}
              onSettings={saveForm}
              projects={projects}
              onAddProjects={(paths) => setProjects((prev) => [...prev, ...projectsFromPaths(prev, paths)])}
              gitlab={gitlab ?? null}
              onGitlab={onGitlab}
              github={github ?? null}
              onGithub={onGithub}
              jira={jira ?? null}
              onJira={onJira}
              mepro={mepro}
              onMepro={onMepro}
              onDone={(newTask) => {
                setOnboardingOpen(false);
                patchSettings({ onboarded: true });
                if (newTask) setDialogOpen(true);
              }}
            />
          )}

          {/* Continua montada por baixo da revisão: ao voltar, a aba, o relatório e a linha estão onde ficaram. */}
          {automationsOpen && !onboardingOpen && <Automations savingStatus={automationsPage && savingStatus} hidden={!automationsPage} railOnly={centerRail} tab={automationsTab} onTab={setAutomationsTab}
            requestedResult={requestedResult} onResultShown={() => setRequestedResult(undefined)}
            pause={pause} agenda={agenda} create={createRule} onCreate={() => setCreateRule(false)}
            custom={{ projects, settings, schedule:incoming.schedule, controller:custom, caps:{me:EDITION.mepro, mepro, gitlab:!!custom.book?.userId, reviewProjects:incoming.selected} }}
            rules={listAutomations(settings, projects, { me: EDITION.mepro, mepro, reviews: !!(gitlab || github), request: automationRequest })}
            activity={automationActivity} request={automationRequest}
            onReport={intent => showAutomations("reports", { intent })}
            reports={mepro ? <MeproReports agenda={agenda} key={`${meproAccount}:${reportStart.n}`}
              startKind={reportStart.kind} startRoutine={reportStart.intent === "write"} startSchedule={reportStart.intent === "schedule"}
              model={settings.model} effort={settings.effort} connected={mepro} meproUrl={settings.meproUrl}
              previous={reports.draft} remember={value => { reports.draft = value; }}
              onResult={(kind, state) => {
                reports.runs.unshift(reportActivity(kind, state));
                reports.runs.length = Math.min(reports.runs.length, 50);
              }} /> : undefined}
            onOpen={target => {
              if ("review" in target) openReview(target);
              else if ("inbox" in target) showInbox(target.inbox);
              else { setSelectedId(target.session); setView("sessions"); showAgent(target.session); }
            }}
            onSave={(rule, mode) => persist(rule.title, writer.write(current => modePatch(current, rule.id, mode)))}
          />}
          {incoming.current && reviewPage && <ReviewSession
            key={JSON.stringify([incoming.current.id,incoming.current.revision,incoming.current.stale,incoming.historyEpoch])}
            destination={typeof reviewRoute === "string" ? null : reviewRoute}
            detailsOpen={detailsOpen} onDetails={showDetails} railOnly={centerRail}
            gitlab={incoming.reviewAccount} onInterrupted={setPublicationReceipt}
            inbox={incoming} mr={incoming.current} from={automationsOpen ? undefined : baseView === "board" ? "Tarefas" : baseView === "inbox" ? "Precisa de você" : baseView === "mrs" ? mrsTitle : baseView === "cards" ? cardsTitle : undefined}
            project={projects.find(p => incoming.current!.localProjectIds.includes(p.id))} />}
          {inboxPage && (
            <Inbox
              fromPdd={backToPdd}
              covered={overlayOpen || anyDialog || !!request}
              opinions={opinions}
              opinionTabs={opinionTabs}
              items={inbox}
              position={inboxPosition}
              verifiedCards={mepro ? verifiedCards : NO_CARDS}
              selected={inboxItem}
              onSelect={setInboxItem}
              projects={projects}
              {...askPage}
              cards={meproCards}
              trees={trees}
              stepsOf={stepsOf}
              working={sessions.filter((s) => s.status === "working").length}
              railOnly={centerRail}
              lastFact={lastHistoryFact}
              notice={(tokenWarning || receipt) && (
                <div className="inbox-notices">
                  {tokenWarning && <button type="button" className="token-warning" onClick={() => openSettings("connections")}>{tokenWarning}</button>}
                  {receipt && (
                    <div className="agenda-receipt" role="status" id={"receipt-" + receipt.id}>
                      <strong>Meus cards · {routineStates[receipt.state]}</strong>
                      {agenda.outputs[receipt.id] && <button className="btn btn-primary btn-small" onClick={() => viewResult(receipt.id)}>Ver resultado</button>}
                      <button className="btn btn-ghost btn-small" onClick={() => { agenda.closeReceipt(); document.querySelector<HTMLButtonElement>(".nav-attention")?.focus(); }}>Fechar aviso</button>
                    </div>
                  )}
                </div>
              )}
              onTask={(id) => openTask(id)}
              githubLogin={github?.username ?? undefined}
              onDelivery={onDelivery}
              onReview={openReview}
              onBoard={() => setView("board")}
            />
          )}
          {/* Continua montada por baixo da revisão: ao voltar, a linha, o filtro e a rolagem estão onde ficaram. */}
          {baseView === "mrs" && (
            <MergeRequests
              key={mrsAccount}
              hidden={!mrsPage}
              kept={keptMrs}
              rows={mrRows}
              incoming={gitlab ? incoming : undefined}
              projects={projects}
              cards={meproCards}
              request={mrsMark === "gitlab" ? "MR" : "PR"}
              title={mrsTitle}
              cardUrl={(key) => cardUrl(key, settings.meproUrl)}
              connected={!!github || !!gitlab}
              loading={deliverable.filter((s) => { const x = mrs[s.id]; return !!x && "loading" in x; }).length}
              failed={deliverable.filter((s) => { const x = mrs[s.id]; return !!x && "error" in x; }).length}
              checkedAt={Math.max(0, ...deliverable.map((s) => checkedAt[s.id] ?? 0)) || null}
              refreshing={refreshing || loose.reading}
              onRefresh={() => { void refreshMrs(); void loose.read(); }}
              onConnect={() => openSettings("connections")}
              railOnly={centerRail}
              readNotice={readNotice}
              onOpen={(id) => openTask(id)}
              onCard={hasCards ? (key) => askCard(key) : undefined}
              ask={askPage}
              looseNote={loose.note}
              canReply={!!gitlab?.scopes.includes("api")}
              asked={askedMr}
              onAsked={() => setAskedMr(null)}
              read={(project, iid) => invoke<MrPage>("my_mr_page", { gitlabUrl: settings.gitlabUrl, project, iid })}
              onReply={async (s, reply) => {
                const cr = crOf(mrs[s.id]);
                if (!cr?.gitlab || cr.gitlab.branch !== s.branch) return "O MR desta tarefa mudou. Atualize a página antes de responder.";
                try {
                  await invoke<string>("gitlab_reply", { gitlabUrl: settings.gitlabUrl, path: s.cwd, branch: s.branch, expected: cr.gitlab, replies: [reply] });
                  void refreshMrs(s.id);
                  return null;
                } catch (e) {
                  void refreshMrs(s.id);
                  return String(e).replace(/^Error: /, "").replace("gitlab_write_uncertain:", "");
                }
              }}
            />
          )}
          {baseView === "cards" && (
            <Cards
              key={`${meproAccount} ${mepro}`}
              hidden={!cardsPage}
              kept={keptCards.page}
              rows={cardList}
              sessions={sessions}
              cards={meproCards}
              trees={trees}
              parents={myCards.parents}
              news={myCards.news}
              projects={projects}
              title={cardsTitle}
              tracker={cardTracker}
              request={requestName}
              cardUrl={(key) => cardUrl(key, settings.meproUrl)}
              connected={mepro}
              loading={myCards.loading}
              error={myCards.error}
              me={cardsMe}
              onSeen={observeCard}
              checkedAt={myCards.at || myCards.savedAt || null}
              saved={!myCards.at && !!myCards.savedAt}
              asked={askedCard}
              onAsked={() => setAskedCard(null)}
              onRefresh={() => {
                keptCards.people.clear();
                keptCards.sprints.clear();
                taskMoves.forgetStatuses();
                void myCards.read(false, true);
                retryMepro();
              }}
              onConnect={() => openSettings("connections")}
              railOnly={centerRail}
              readNotice={readNotice}
              read={readCard}
              publish={(key, body) => writeCard("mepro_comment", { key, body }, sameConnection)}
              canBring={canBring}
              onAnalyze={(id, key, shown, now, back, turn) => {
                const ref = meproDraft && currentCard(key) ? returnRef(key, shown, now, meproDraft, myCards.newsAfter(key, turn), cardsMe) : null;
                const why = ref ? chatBlock(id) : "O comentário mudou ou ainda está sendo lido. Atualize o card, confira e cite de novo.";
                if (why) void message(why, { title: "Maestro" });
                else openTask(id, () => bringToChat(id, (d) => withText(withRef(d, ref!), returnRequest(key, back))));
              }}
              readStatuses={taskMoves.statuses}
              onOpen={(id) => openTask(id)}
              onAgent={(id) => openTask(id, showAgent)}
              onStart={startCard}
              onMove={taskMoves.manualMove}
              onStatus={(key, status) => taskMoves.setStatus(key, status).then((ok) => { retryMepro(); return ok; })}
              onMr={(id) => { setAskedMr(id); showPage("mrs"); }}
              readHistory={(key) => invoke("mepro_card_history", { key })}
              openFile={(key, id) => invoke<string>("mepro_file_url", { key, id }).then(openUrl)}
              linkCard={(key, other) => writeCard("mepro_link", { key, other }, sameConnection)}
              editCard={async (key, version, field, value) => {
                const notice = await writeCard<string | null>("mepro_edit_card", { key, version, field, value }, sameConnection);
                // A descrição não aparece fora do card aberto.
                if (field !== "description" && currentCard(key)) {
                  void myCards.read(false);
                  retryMepro();
                }
                return notice;
              }}
              findPeople={(term) => keptCards.people.get(term.toLowerCase(), () => invoke("mepro_people", { term }))}
              readSprints={(project) => keptCards.sprints.get(project ?? "", () => invoke("mepro_card_sprints", { project }))}
              attachFile={async (key, allowed) => {
                const path = await open({ multiple: false, title: `Escolha o arquivo para anexar ao ${key}` });
                // O acesso pode ter mudado enquanto a pessoa escolhia.
                return typeof path === "string" && allowed() ? writeCard<string | null>("mepro_attach", { key, path }, sameConnection) : undefined;
              }}
              onParent={(parent, child, status) => void taskMoves.moveUp(parent, child, status).then(retryMepro)}
              onEvidence={(id) => {
                const s = sessions.find((x) => x.id === id);
                const project = projects.find((x) => x.id === s?.projectId);
                if (!s || !project || !meproKey(s)) return;
                openTask(id, showAgent);
                sendChatText(id, evidencePrompt(meproKey(s)!, project.name));
              }}
            />
          )}
          {baseView === "board" && (
            <Tasks
              onDelivery={onDelivery}
              githubLogin={github?.username ?? undefined}
              hidden={pageOpen || view !== "board"}
              reviewOpen={!!incoming.current}
              onReports={() => showAutomations("reports")}
              readNotice={readNotice}
              projects={projects}
              sessions={sessions}
              cards={pddCards}
              trees={pddTrees}
              decisions={decisions}
              inbox={inbox}
              onInbox={showInbox}
              reviews={pendingReviews}
              onReview={openReview}
              onMrs={() => showPage("mrs")}
              onMr={(id) => { setAskedMr(id); showPage("mrs"); }}
              titles={{ mrs: mrsTitle, cards: cardsTitle }}
              cardRows={cardList}
              onCards={hasCards ? (key) => key ? askCard(key) : openCards() : undefined}
              onStartCard={startCard}
              stepsOf={stepsOf}
              stateOf={(s) => states.get(s.id)!}
              ask={askPage}
              book={custom.book}
              unconfirmedDeployments={settings.meproFlow === "off" ? undefined : taskMoves.unconfirmed}
              onMoveCard={taskMoves.manualMove}
              connected={!!(github || gitlab)}
              checkedAt={Math.max(0, ...Object.values(checkedAt)) || null}
              refreshing={refreshing}
              onRefresh={() => {
                refreshMrs();
                retryMepro();
              }}
              onConnect={() => openSettings("connections")}
              onOpen={(id) => openTask(id)}
              onMerge={(id) => void openUrl(observedCr(mrs[id])!.webUrl)}
              onArchive={async (id) => {
                const s = sessions.find((x) => x.id === id);
                if (s) closeSession(s.id, true);
              }}
              menuFor={menuFor}
              onOpenMaestro={visitMaestro}
              onNewTask={() => {
                setDialogProjectId(null);
                setDialogOpen(true);
              }}
              archived={archived}
              archivedSignal={archivedSignal}
              onForget={forgetArchived}
              onHistory={(id) => (history.sessions[id] ? () => setHistoryOf({ id }) : undefined)}
              railOnly={centerRail}
            />
          )}

          <div className="session-area" style={view !== "sessions" || pageOpen ? { display: "none" } : undefined}>
          {current && currentProject && (maestro ? (
            <PddHeader pdd={maestro.key} title={pddCards[maestro.key]?.titulo ?? "Maestro do PDD"} status={pddCards[maestro.key]?.status ?? null} railOnly={centerRail} onOpen={meproEnabled ? () => showPdd({ kind: "pdd" }) : undefined} />
          ) : (
            <TaskHeader
              session={current}
              project={currentProject}
              title={taskTitle(current, meproCards, currentProject.name)}
              railOnly={centerRail}
              fromPdd={backToPdd}
            />
          ))}
          {/* Sem chave por sessão: os terminais continuam montados ao trocar de página. */}
          <div ref={workspace} data-session-id={current?.id} className={current && currentProject ? "workspace-frame" : "session-body"}>
          <div className="workspace">
          <div className="session-center" hidden={wide} inert={covered}>
          <span ref={focusRest} className="focus-rest" tabIndex={-1} />
          {current && currentProject ? (
            <TaskTabs
              session={current}
              center={center}
              files={files}
              tabs={tabs}
              opinionPending={!!opinion.decision}
              active={currentTab}
              pdd={pdd ? { tasks: pdd.tasks, asking: current.status === "input" } : undefined}
              onSelect={(tab) => { openTab(current.id, tab, true); focusCenter(current.id); }}
              onMode={(mode) => { openMode(current.id, mode); focusCenter(current.id); }}
              onClose={(tab) => closeTab(current.id, tab)}
              onPin={(path) => requestFile(current.id, path, "pin")}
              onRename={(n) => setRenaming({ id: current.id, n })}
              onNew={() => newTerminal(current.id)}
              action={action}
              onAction={(a) => void onAction(current, a)}
              detailsOpen={panelOpen}
              onDetails={toggleDetails}
              menu={sessionMenu}
            >
              <PrepInfo prep={current.prep} />
              {tokenWarning && (
                <button type="button" className="token-warning" onClick={() => openSettings("connections")}>
                  {tokenWarning}
                </button>
              )}
            </TaskTabs>
          ) : (
            <div className="empty">
              {projects.length === 0 ? (
                <>
                  <h1>Comece adicionando um projeto</h1>
                  <p className="muted">Escolha a pasta de um repositório, ou a pasta onde ficam todos (ex.: www) para adicionar vários de uma vez. Cada projeto ganha uma cor e uma sigla.</p>
                  <button type="button" className="btn btn-accent" onClick={addProject}>
                    <FolderIcon /> Adicionar projeto
                  </button>
                </>
              ) : (
                <>
                  <h1>Nenhuma sessão aberta</h1>
                  <p className="muted">Crie uma tarefa para abrir o Claude Code num dos seus projetos.</p>
                  <button type="button" className="btn btn-accent" onClick={() => setDialogOpen(true)}>
                    Nova tarefa
                  </button>
                </>
              )}
            </div>
          )}
          {current?.deliveryIssue === "uncertain" && (
            <div className="feedback-controls" role="alert" data-alert>
              <span>Envio incerto. Confira se o pedido já foi enviado ou ficou na linha de comando. A automação continuará pausada.</span>
              {onClaude && current.view !== "chat" ? (
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => onFeedbackAction(current.id, "reviewed")}>Conferi o terminal</button>
              ) : (
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => onFeedbackAction(current.id, "open")}>Abrir terminal</button>
              )}
            </div>
          )}
          <div className="terminals" style={{ display: current && (currentTab === "agent" || currentTab.startsWith("sh:")) ? "flex" : "none" }}>
            <div className="terminal-stack" inert={currentTab === "agent" && chatMode}>
            {current && inspecting && (
              <div className="opening">
                <div className="opening-card">
                  <h2 data-inspection tabIndex={-1}>Sessão pausada</h2>
                  <button type="button" className="btn btn-primary" onClick={() => { showAgent(current.id); focusCenter(current.id); }}>
                    Retomar sessão
                  </button>
                </div>
              </div>
            )}
            {current?.opening && centerOf(current.id).active === "agent" && (
              <OpeningView
                session={current}
                projectName={currentProject?.name}
                onRetry={() => retryOpening(current.id)}
                onClose={() => {
                  openingTasks.current.delete(current.id);
                  removeSession(current.id);
                }}
              />
            )}
            {/* Aba ainda abrindo não tem terminal: ele nasce na pasta certa quando ela fica pronta. */}
            {sessions.filter((s) => !s.opening).map((s) => (
              <TerminalView
                key={`${s.id}:${s.restarts ?? 0}`}
                sessionId={s.id}
                cwd={s.cwd}
                claudeArgs={isCodex(s) ? settings.codexArgs : launchArgs(settings.claudeArgs, settings, claudeLaunch(s))}
                codex={isCodex(s) ? codexLaunch(settings, s.launch) : null}
                prompt={s.prompt}
                context={s.context}
                externalMcp={externalMcp}
                env={s.env}
                hold={!!s.waitForSetup && !!s.prep && !s.prep.done}
                resume={s.status === "paused" ? resumeRequest(s) : null}
                deferred={s.status === "paused" && settings.resumeMode !== "all" && !s.restarts}
                grant={grantFor(s, sessions)}
                generation={s.restarts ?? 0}
                onStarting={onStarting}
                visible={s.id === visibleClaude}
                focus={isCodex(s) || s.view !== "chat"}
                foot={{
                  label: s.kind === "maestro" ? "Maestro" : agentName(s),
                  status: { text: statusLabel(s), asking: s.status === "input" },
                  ...serverFoot(s, s.id),
                  ...quoteFoot(s, s.kind === "maestro" ? "Maestro" : agentName(s)),
                  findSignal: terminalFind.id === s.id ? terminalFind.n : 0,
                  onChat: s.status === "input" && !isCodex(s) ? () => { openMode(s.id, "chat"); focusCenter(s.id); } : undefined,
                }}
                onStarted={onStarted}
                onSpawnError={onSpawnError}
              />
            ))}
            {sessions.flatMap((s) =>
              centerOf(s.id).shells.map((n) => (
                <TerminalView
                  key={shellId(s.id, n)}
                  sessionId={shellId(s.id, n)}
                  cwd={s.cwd}
                  claudeArgs=""
                  env={s.env}
                  shell
                  visible={s.id === selectedId && taskPage && !covered && currentTab === `sh:${n}`}
                  foot={{
                    label: SHELL_NAME,
                    rename: { name: shellName(centerOf(s.id), n), open: () => setRenaming({ id: s.id, n }) },
                    ...serverFoot(s, shellId(s.id, n)),
                    ...quoteFoot(s, shellName(centerOf(s.id), n)),
                    findSignal: terminalFind.id === shellId(s.id, n) ? terminalFind.n : 0,
                  }}
                  onStarted={() => {}}
                  onSpawnError={() => {}}
                />
              )),
            )}
            </div>
            {current && chatMode && currentTab === "agent" && (
              <ChatView
                key={current.id}
                session={current}
                active={taskPage && !covered}
                onSend={(text) => sendFromChat(current.id, text)}
                onKeys={(data) => {
                  noteUserInput(current.id);
                  invoke("pty_write", { id: current.id, launch: terminalLaunch(current.id), data }).catch(() => {});
                }}
                onShowTerminal={() => setSessionView(current.id, "terminal")}
                onChanges={() => openChanges(current.id)}
                onOpenFile={(path, diff) => openFromChat(current.id, path, diff)}
                onCommand={pdd || !panelOpen || center.tool !== "summary" ? (command) => sendLine(current.id, command) : undefined}
                onMode={(mode) => setSessions((prev) => prev.map((s) => (s.id === current.id ? { ...s, permissionMode: mode } : s)))}
                maestro={pdd ? {
                  tools: <>
                    <AsksMenu disabled={!canBring(current)} onPick={askMaestro} />
                    <GrantMenu maestro={current} sessions={sessions} titleOf={(s) => s.kind === "maestro" ? "Maestro" : [taskKey(s), splitTags(tabTitle(s)).name].filter(Boolean).join(" · ")} onApply={(g) => applyGrant(current.id, g)} onRetry={(id) => retryGrant(current, id)} />
                  </>,
                  find: (ref) => {
                    const s = findSession(ref, sessions);
                    return s && { id: s.id, title: taskTitle(s, meproCards, projects.find((x) => x.id === s.projectId)?.name), key: taskKey(s) };
                  },
                  onOpen: (id) => leavePdd(id, id, () => openTask(id)),
                } : undefined}
              />
            )}
          </div>
          {taskPage && current && currentTab === "opinion" && currentOpinion && (
            <OpinionPanel key={current.id} tab={current.id} entry={currentOpinion} book={opinions.book} tabs={opinionTabs} covered={covered || overlayOpen}
              reveal={revealOpinion} onReveal={() => setRevealOpinion(undefined)}
              paused={pause.held} broad={current.permissionMode === "bypassPermissions" || current.permissionMode === "auto"}
              onTerminal={() => newTerminal(current.id)} />
          )}
          {maestro && pdd && taskPage && currentTab === "score" && (
            <PddProgress key={maestro.key} page={pdd} reading={pddReading} kept={keptPdd(maestro.key)} qa={mepro} request={requestName} onTask={(id) => showPdd({ kind: "task", id })} onStory={askStory} />
          )}
          <div ref={setEditorHost} className="session-editor" hidden={!currentTab.startsWith("file:") && !currentTab.startsWith("diff:")} />
          </div>
          {current && currentProject && !current.opening && (
            <aside className="details session-side" aria-label={pdd ? "Ferramentas do PDD" : "Ferramentas da tarefa"}
              hidden={!hasTools || (!!pdd && !panelOpen)}
              data-shut={!panelOpen || undefined} data-wide={wide || undefined} data-overlay={covered && !wide || undefined}
              style={{ width: wide ? "100%" : panelOpen ? layout.width : 43 }}>
              {panelOpen && !wide && (
                <div className="splitter details-splitter" role="separator" aria-orientation="vertical" aria-label="Largura dos detalhes"
                  aria-valuemin={DETAILS.min} aria-valuemax={DETAILS.max} aria-valuenow={Math.round(layout.width)} tabIndex={0}
                  onMouseDown={startDetailsDrag} onKeyDown={e => {
                    const step = keyStep(e);
                    if (!step) return;
                    e.preventDefault();
                    const size = clamp(layout.width - step, DETAILS.min, DETAILS.max);
                    setDetailsWidth(size);
                    localStorage.setItem("detailsWidth", String(size));
                  }} />
              )}
              <ToolTabs pdd={!!pdd} tool={center.tool} open={panelOpen} wide={wide}
                changes={pdd ? 0 : changeCounts[current.id] ?? 0} unsaved={files.filter(f => f.dirty).length}
                onTool={tool => openTool(current.id, tool)}
                onCollapse={layout.overlay && panelOpen && !wide ? toggleDetails : undefined}
                onExpand={() => patchCenter(current.id, c => ({ ...c, wide: !wide }))} />
              <div className="workspace-code" hidden={!panelOpen || center.tool !== "changes"}>
              {editorHost && (
              <Suspense fallback={null}>
                <CodePanel
                  key={current.id}
                  sessionId={current.id}
                  root={current.cwd}
                  editorHost={editorHost}
                  center={currentTab}
                  wide={wide && center.tool === "changes"}
                  base={currentCr?.targetBranch ?? explicitBase(current) ?? null}
                  onCenter={reading => {
                    const tab = diffTab(reading);
                    if (toolOverlay.current) setDetailsOpen(false);
                    patchCenter(current.id, c => ({
                      ...selectTab(c, tab), diffs: Array.from(new Set([...(c.diffs ?? []), tab])),
                    }));
                    focusCenter(current.id);
                  }}
                  backLabel={current.status === "paused" ? "Voltar à sessão" : isCodex(current) ? "Voltar ao Terminal" : "Voltar ao Chat"}
                  onBack={() => {
                    if (current.status === "paused" || isCodex(current)) openTab(current.id, "agent");
                    else openMode(current.id, "chat");
                    focusCenter(current.id);
                  }}
                  centerSelection={taskPage && !covered ? `${center.selection}:${current.view ?? "terminal"}` : null}
                  visible={taskPage && panelOpen && center.tool === "changes"}
                  onFind={() => findFile(current.id)}
                  searchSignal={findSignal}
                  openRequest={codeRequest?.sessionId === current.id ? codeRequest : null}
                  changesRequest={changesRequest?.sessionId === current.id ? changesRequest.n : 0}
                  fileRequest={fileRequest?.sessionId === current.id ? fileRequest : null}
                  onFiles={(files, active, reveal) => onFiles(current.id, files, active, reveal)}
                  onChanges={(count) => setChangeCounts((prev) => (prev[current.id] === count ? prev : { ...prev, [current.id]: count }))}
                  ship={
                    current.kind === "maestro"
                      ? undefined
                      : (() => {
                          const key = settings.meproUrl ? meproKey(current) : null;
                          const card = key ? meproCards[key] : undefined;
                          const fromCard = current.card && current.card.tracker !== "jira" ? current.card : null;
                          return {
                            projectId: current.projectId,
                            branch: current.branch,
                            lookup: mrs[current.id] ?? (reviewSource.connected ? { loading: true } : undefined),
                            source: reviewSource,
                            noGithubToken: githubProfile === null,
                            working: current.status === "working",
                            agent: agentName(current),
                            // O Codex não tem Chat: recebe direto, e só parado.
                            sendBlocked: isCodex(current) ? sendBlock(current.status) : shownBlock(current),
                            prepare: isCodex(current) ? undefined : (text: string) => bringToChat(current.id, (d) => withText(d, cleanExternal(text))),
                            sendToClaude: (text: string) => sendTerminalLine(current.id, agentPaste(text)),
                            commitMessage: () =>
                              fromCard ? commitPrefix(settings.teamTag, fromCard.key, roundedMinutes(workedMs(current, Date.now()))) + (card?.titulo ?? "") : current.title,
                            title: prTitle({ key, cardTitle: card?.titulo, sessionTitle: current.title }),
                            body: current.card?.url ? `Card: ${current.card.url}` : "",
                            me: EDITION.id === "me" || !!settings.meproUrl,
                            githubUrl: settings.githubUrl,
                            gitlabUrl: settings.gitlabUrl,
                            onCommitted: () => setSessions((prev) => prev.map((s) => (s.id === current.id ? markCommitted(s, Date.now()) : s))),
                            onOpened: () => void refreshMrs(),
                          };
                        })()
                  }
                />
              </Suspense>
              )}
              </div>
              {current.kind !== "maestro" && (browserFor === current.id || center.tool === "browser") && (
                <div className="workspace-code" hidden={!panelOpen || center.tool !== "browser"}>
                  <BrowserPane key={current.id} sessionId={current.id} found={localUrls[current.id] ?? []}
                    wide={wide} onWide={wide => patchCenter(current.id, c => ({ ...c, wide }))}
                    onBring={isCodex(current) ? undefined : text => bringToChat(current.id, d => withText(d, text))} />
                </div>
              )}
              {panelOpen && center.tool === "summary" && (
              <PddSide page={pdd} context={current.usage?.contextPercent} reading={pddReading}
                onTask={(id) => showPdd({ kind: "task", id })} onStory={(key) => showPdd({ kind: "story", key })} onFilter={showProgress}>
              <SessionSummary
                key={current.id}
                projectName={currentProject?.name}
                verifiedCard={mepro ? verifiedCards[meproKey(current) ?? ""] : undefined}
                onChanges={() => openChanges(current.id)}
                onShowTerminal={current.status !== "paused" && !current.opening ? () => openMode(current.id, "terminal") : undefined}
                onCode={(path, line) => openFromChat(current.id, path, true, line)}
                onCite={canBring(current) ? {
                  thread: (cr, thread) => cite(current.id, threadRef(cr, thread, observedCr(mrs[current.id]), gitlabWho)),
                  card: (card) => cite(current.id, meproDraft && currentCard(card.key) ? cardRef(card, verifiedCards[meproKey(current) ?? ""], meproDraft) : null),
                } : undefined}
                said={said} qaScope={meproDraft}
                onCard={hasCards && mepro && summaryKey ? () => askCard(summaryKey) : undefined}
                onAnalyze={summaryKey && currentCard(summaryKey) && canBring(current) ? () => qaAction("draft") : undefined}
                onReply={summaryKey && currentCard(summaryKey) ? () => qaAction("reply") : undefined}
                baseDetails={bases.details.get(current.id)}
                showSummary={bases.showSummary}
                retryBase={localChange => {
                  const state = mrs[current.id];
                  if (!state || !("cr" in state)) void refreshMrs(current.id);
                  else bases.retry(localChange);
                }}
                history={history.sessions[current.id]}
                onHistory={() => setHistoryOf({ id: current.id })}
                onMarkRead={(through) => markHistoryRead(current.id, through)}
                overlap={overlap}
                sessions={sessions}
                onPeer={id => {
                  if (!sessionsRef.current.some(s => s.id === id)) return;
                  setSelectedId(id);
                  revealSummary({ id, section: "overlap" });
                }}
                reveal={summaryRequest?.id === current.id ? summaryRequest : undefined}
                covered={!taskPage || overlayOpen || anyDialog}
                onRevealed={onRevealed}
                session={current}
                state={mrs[current.id]}
                builds={builds[current.id]}
                feedbackModes={settings.feedbackModes}
                held={pause.held}
                feedbackOverrides={overrides.get(current.id)}
                onFeedback={(fb) => sendFeedback(current.id, fb)}
                onFeedbackAction={onFeedbackAction}
                connected={connected.length > 0}
                onConnect={() => openSettings("connections")}
                request={requestName}
                card={current.kind === "maestro" ? pddCards[current.work?.key ?? ""] : meproCards[meproKey(current) ?? ""]}
                where={currentWhere}
                onCommand={(command) => sendLine(current.id, command)}
              />
              </PddSide>
              )}
            </aside>
          )}
          </div>
          </div>
          </div>
        </main>
      </div>

      {maestro && pdd && pddOpen && (
        <PddDialogs open={pddOpen} onShow={showPdd} page={pdd}
          pdd={{ key: maestro.key, title: pddCards[maestro.key]?.titulo ?? "Maestro do PDD", status: pddCards[maestro.key]?.status ?? null }}
          descriptions={descriptions} storyOf={(key) => treeCache.snapshot().trees[maestro.key]?.find(c => c.key === key)}
          retryTree={refused && cardConnection && deniedTrees.includes(maestro.key) ? () => readPddTree(maestro.key, false) : undefined}
          cardUrl={(key) => cardUrl(key, settings.meproUrl)} access={pddAccess} reading={pddReading} onRetry={retryMepro} gitlab={gitlabKey} refusals={gitlabRefusals}
          changeOf={(id) => observedCr(mrs[id])} columns={columnsFor(mepro, requestName)}
          onCite={citeInMaestro} onStory={askStory} onProgress={() => showProgress()}
          onSession={(id) => leavePdd(id, id, () => openTask(id))}
          onInbox={(id) => leavePdd(id, "inbox", () => showInbox("task:" + id))} />
      )}
      {publicationReceipt && <PublicationReceipt rows={publicationReceipt} close={()=>setPublicationReceipt(undefined)} />}
      {importRoot && <ImportReposDialog root={importRoot} projects={projects} onAdd={addProjects} onCancel={() => setImportRoot(null)} />}
      {paletteOpen && palette()}
      {dialogOpen && (
        <NewTaskDialog
          key={meproAccount}
          projects={projects}
          defaultSource={dialogSource ?? undefined}
          defaultProjectId={dialogProjectId ?? (current?.kind === "maestro" ? undefined : currentProject?.id)}
          settings={settings}
          jiraConnected={!!jira}
          meproConnected={mepro}
          cards={startable.map((r) => ({ key: r.key, title: r.card.titulo ?? r.key, type: r.card.tipo, status: r.card.status, ready: r.group === "ready" }))}
          cardsError={myCards.error}
          onRetryCards={() => void myCards.read(false)}
          onCreate={async (projectId, plan, target) => {
            if (openedReview || automationsOpen || view === "cards") setView("sessions");
            // Card que já tem aba, ou Bug que já tem a aba de investigação: foca ela, em vez de abrir um segundo Claude na mesma pasta.
            const open = plan.investigation && plan.work ? findInvestigation(sessions, plan.work.key) : plan.card && findCardTab(sessions, plan.card.key);
            if (open) {
              setSelectedId(open.id);
              setDialogOpen(false);
              return;
            }
            startTask(projectId, plan, target);
          }}
          onOpenMaestro={openMaestro}
          maestroKeys={sessions.flatMap((s) => (s.kind === "maestro" && s.work ? [s.work.key] : []))}
          cardKeys={sessions.flatMap((s) => (s.kind !== "maestro" && s.card ? [s.card.key] : []))}
          investigations={sessions.flatMap((s) => (s.kind === "investigation" && s.work ? [s.work.key] : []))}
          onCancel={() => {
            setDialogOpen(false);
            restoreDialogFocus("new");
          }}
        />
      )}

      {editingProject && (
        <EditProjectDialog
          project={editingProject}
          openSessions={sessions.filter((s) => s.projectId === editingProject.id).length}
          onRemove={() => {
            removeProject(editingProject.id);
            setEditingId(null);
          }}
          onSave={(updated) => {
            setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
            setEditingId(null);
          }}
          onCancel={() => setEditingId(null)}
        />
      )}

      {replying && (() => {
        const s = sessions.find((x) => x.id === replying.sessionId);
        const cr = crOf(mrs[replying.sessionId]);
        const closeReply = () => {
          if (activeReplyId.current !== replying.id) return;
          activeReplyId.current = null;
          setReplying(current => current === replying ? null : current);
        };
        const finish = (text: string) => {
          replying.resolve(text);
          closeReply();
        };
        return (
          <ThreadReplyDialog
            key={replying.id}
            title={`MR ${crRef(replying.cr)}${s ? ` · ${s.title}` : ""}`}
            replies={replying.replies}
            threads={replying.cr.threads ?? []}
            onCancel={() => finish("Respostas não enviadas. Confira o estado dos fios antes de tentar de novo.")}
            onSend={async (replies) => {
              if (activeReplyId.current !== replying.id) return null;
              if (!s?.branch || !cr?.gitlab || replying.source !== reviewSource || !sameReplyTarget(replying.cr, cr) ||
                  cr.gitlab.branch !== s.branch || !gitlab?.scopes.includes("api")) {
                return "A conta, a permissão ou o MR mudou. Cancele e atualize as tarefas.";
              }
              try {
                const approved = replies.map(r => {
                  const thread = replying.cr.threads?.find(t => t.id === r.thread);
                  if (!completeReplyThread(thread)) return null;
                  return { thread: r.thread, body: r.body, resolve: r.resolve, lastNote: thread.lastNote, lastNoteVersion: thread.lastNoteVersion };
                });
                if (approved.some(r => !r)) return "Fio não disponível. Ele pode estar resolvido ou aguardando o revisor. Atualize as tarefas antes de responder.";
                await replying.check();
                const text = await invoke<string>("gitlab_reply", { gitlabUrl: settings.gitlabUrl, path: s.cwd, branch: s.branch, expected: replying.cr.gitlab, replies: approved });
                const edited = replies.some((r, i) => r.body !== replying.replies[i]?.body.trim() || r.resolve !== replying.replies[i]?.resolve);
                finish(edited ? `${text} O usuário ajustou o texto ou o "resolvido" antes de enviar.` : text);
                refreshMrs();
                return null;
              } catch (e) {
                return handleThreadReplyError(e, replying, {
                  close: closeReply,
                  refresh: refreshMrs,
                  warn: (text) => {
                    void message(text, { title: "Envio não confirmado no GitLab", kind: "warning" }).catch(() => {});
                  },
                });
              }
            }}
          />
        );
      })()}
      {renamingShell && (
        <RenameTerminalDialog key={shellId(renamingShell.id, renamingShell.n)} name={shellName(centerOf(renamingShell.id), renamingShell.n)}
          onRename={(name) => patchCenter(renamingShell.id, c => renameShell(c, renamingShell.n, name))}
          onClose={() => setRenaming(null)} />
      )}
      {closing && (
        <CloseSessionDialog
          session={closing}
          mainPath={projects.find((p) => p.id === closing.projectId)?.path ?? closing.cwd}
          onConfirm={confirmClose}
          onCancel={cancelClose}
          from={sessions.find(s => s.id === closeRequestRef.current?.origin?.sessionId)?.title}
        />
      )}

      {archiving && crOf(mrs[archiving.id]) && (
        <ArchiveSessionDialog
          session={archiving}
          cr={crOf(mrs[archiving.id])!}
          mainPath={projects.find((p) => p.id === archiving.projectId)?.path ?? archiving.cwd}
          meproCard={mepro && meproKey(archiving) ? meproKey(archiving) : null}
          onConfirm={confirmArchive}
          onCancel={cancelClose}
        />
      )}
      {historyOf && (
        <HistoryDialog
          history={history}
          sessions={sessions}
          archived={archived}
          projectName={(id) => allProjects.find((p) => p.id === id)?.name}
          selected={historyOf.id}
          onSelect={(id) => setHistoryOf({ id })}
          unsaved={historyUnsaved}
          onClear={confirmClearHistory}
          onClose={() => setHistoryOf(null)}
        />
      )}

    </div>
  );

  return (
    <div className="app-window">
      <StatusBar sessions={sessions} settingsOpen={settingsOpen}
        onSettings={() => settingsOpen ? settingsLeave.current?.(closeSettings) : openSettings()}
        beforeInstall={install => settingsOpen ? settingsLeave.current?.(install) : install()} />
      {app}
    </div>
  );
}
