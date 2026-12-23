import { mergedSuggestion, taskPolicy } from "../lib/ruleRuntime";
import type { RuleBook } from "../lib/automationApi";
import type { FeedbackOverride } from "../lib/useFeedback";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { isCodex } from "../lib/codex";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Project, Session } from "../types";
import { pendingBase, BUILD_NAME, buildHint, buildsOf, reviewCardStatus, crFooter, crOf, crRef, observedCr, LANES, threadsLabel, laneSessions, type Build, type BuildState, type ChangeState, type Lane } from "../lib/board";
import { EDITION } from "../lib/edition";
import { LocalInvestigations } from "./ReviewInvestigationDialog";
import { IncomingReviews } from "./IncomingReviews";
import type { BoardReviews } from "../lib/useIncomingReviews";
import { filterReviews } from "../lib/reviewInbox";
import { Monogram } from "./Monogram";
import { ThreadList } from "./ThreadList";
import { FeedbackControls, type FeedbackHandler } from "./FeedbackControls";
import { feedbackFor, type Feedback, type FeedbackMode } from "../lib/feedback";
import { ReportIcon, SearchIcon, AlertIcon, ArchiveIcon, GroupLanesIcon, GroupRowsIcon, BackIcon, ChangesIcon, ChevronIcon, FailIcon, FlagIcon, ForwardIcon, CommentIcon, ThreadIcon, PlusIcon, RefreshIcon, SignalApprovedIcon, SignalFailIcon, SignalPassIcon, SignalPrIcon, SignalRunIcon } from "./Icons";
import { saveFlag, storedFlag } from "../lib/layout";
import { matchesSearch } from "../lib/search";
import { ago } from "../lib/glance";
import { meproKey, mrEvent, nextStatus, WAITING_BUILD, type MeproCard, type MeproEvent } from "../lib/mepro";
import { groupByWork, storyState, workChips, type StoryGroup, type WorkChip } from "../lib/work";
import { displayTitle } from "../lib/projects";
import { canArchive } from "../lib/archive";
import { describeTool, toolDetail } from "../lib/chat";
import { questionsOf, allowDecision, allowSessionDecision, approvalTitle, denyDecision, isArmed, respond, ruleText, useRequests, type OpenRequest } from "../lib/permissions";
import { NoteField } from "./PermissionCard";


type Props = {
  incoming?: BoardReviews;
  reviewOpen?: boolean;
  hidden?: boolean;
  reportsOpen?: boolean;
  onReports?: () => void;
  readNotice?: React.ReactNode;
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
  checkedAt: Record<string, number>;
  refreshing: boolean;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  onBase?: (id:string, key:string) => void;
  /** Abre a sessão já na aba Alterações (cartão "Terminou"). */
  onReview?: (id: string) => void;
  onConnect: () => void;
  book?: RuleBook;
  feedbackOverrides?: Map<string, FeedbackOverride>;
  feedbackMode: FeedbackMode;
  onFeedbackAction: FeedbackHandler;
  /** Manda ao Claude o que o PR pede (CI, review, conflito). */
  onFeedback: (id: string, fb: Feedback) => void;
  unconfirmedDeployments?: Record<string, string>;
  /** Move o card no ME.PRO para o status que o MR pede (revisão ou merge). */
  onMoveCard: (sessionId: string, event: MeproEvent) => void;
  /** Abre o maestro do PDD, já focado na história (para abrir as abas dela). */
  onOpenMaestro?: (pdd: string, story: string | null) => void;
  /** Volta para a sessão aberta antes do Quadro. */
  onBack: () => void;
  /** Título da sessão para onde o "Voltar" leva (sem sessão: "às sessões"). */
  backTo?: string;
  /** Arquivar e limpar uma sessão cujo PR já entrou (abre a confirmação). */
  onArchive: (id: string) => void;
  /** Quantas sessões já foram arquivadas e o botão que abre a lista. */
  archivedCount: number;
  onShowArchived: () => void;
};

const CI_LABEL = { running: "CI rodando", passed: "CI passou", failed: "CI falhou" } as const;
const BUILD_STATE = { none: "sem resultado", running: "rodando", passed: "passou", failed: "falhou" } as const;

/**
 * Setas entre os cartões: vai para o cartão mais próximo na direção, pela posição
 * na tela, então vale igual para raias, linhas por projeto, PDD e grade de paradas.
 */
function moveFocus(e: ReactKeyboardEvent<HTMLElement>) {
  const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  const from = e.target as HTMLElement;
  if (!dir || !from.classList.contains("board-card-main") || e.altKey || e.ctrlKey || e.metaKey) return;
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of e.currentTarget.querySelectorAll<HTMLElement>(".board-card-main")) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    const dx = b.left + b.width / 2 - ax;
    const dy = b.top + b.height / 2 - ay;
    // Só o que está à frente na direção; o desvio lateral pesa mais que a distância.
    const along = dx * dir[0] + dy * dir[1];
    if (along <= 1) continue;
    const across = Math.abs(dir[0] ? dy : dx);
    const score = along + across * 3;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (!best) return;
  e.preventDefault();
  best.focus();
  best.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** "GitHub, TeamCity e Jenkins" */
const joinNames = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`);

/**
 * Sessões em raias, do trabalho ao merge, juntando o estado do Claude com o
 * do PR/MR (CI, reviews, conflito). O que precisa de você fica numa raia só.
 */
export function Board(p: Props) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [folds, setFolds] = useState(() => ({
    idle: storedFlag("boardIdleFolded"),
    merged: storedFlag("boardMergedFolded"),
  }));
  // "Agrupar: Raias | Por projeto", lembrado entre aberturas.
  const [byProject, setByProject] = useState(() => storedFlag("boardByProject") ?? false);
  const chooseGrouping = (value: boolean) => {
    setByProject(value);
    saveFlag("boardByProject", value);
  };
  const setFold = (id: keyof typeof folds, folded: boolean) => {
    setFolds((current) => ({ ...current, [id]: folded }));
    saveFlag(id === "idle" ? "boardIdleFolded" : "boardMergedFolded", folded);
  };
  const requests = p.incoming?.items ?? [];
  const withSessions = p.projects.filter(x => p.sessions.some(s => s.projectId === x.id) || requests.some(m => m.localProjectIds.includes(x.id)));
  // PDDs e Bugs com abas abertas: o filtro mostra as abas do trabalho, de qualquer projeto.
  const chips = workChips(p.sessions, p.trees, p.cards);
  const filter =
    projectId && (withSessions.some((x) => x.id === projectId) || chips.some((c) => `w:${c.key}` === projectId)) ? projectId : null;
  // "Filtrar" (atalho /): mesmas regras da busca da barra lateral (título, chave, branch, projeto…), sem acento.
  const [query, setQuery] = useState("");
  const backRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p.hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open], .report-page, .review-session, .automations")) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p.hidden]);
  // O título do card (ME.PRO/Jira) também conta: no Quadro é ele que aparece quando a aba tem só a branch.
  const found = (s: Session) => {
    const key = meproKey(s) ?? s.card?.key;
    const cardTitle = key ? p.cards[key]?.titulo : undefined;
    return matchesSearch(cardTitle ? { ...s, title: `${s.title} ${cardTitle}` } : s, p.projects.find((x) => x.id === s.projectId), query);
  };
  const matchingReviews = filterReviews(requests, query, filter);
  const sessions = (!filter
    ? p.sessions
    : filter.startsWith("w:")
      ? p.sessions.filter((s) => s.work?.key === filter.slice(2))
      : p.sessions.filter((s) => s.projectId === filter)
  ).filter(found);
  // Filtro num PDD: as histórias viram raias que atravessam as colunas.
  const pdd = filter?.startsWith("w:") ? groupByWork(p.sessions, p.cards, p.trees, false).pdds.find((g) => g.work.key === filter.slice(2)) : undefined;
  const storyMode = !!pdd && pdd.stories.length > 0;
  const columns = storyMode ? [] : LANES.map((lane) => ({ lane, items: laneSessions(sessions, lane.id, p.states, p.builds) }));
  const hasActiveLanes = columns.some(({ lane, items }) => lane.id !== "idle" && lane.id !== "merged" && items.length > 0);
  const card = (s: Session, opts?: { hideProject?: boolean }) => {
    const project = p.projects.find((x) => x.id === s.projectId);
    return project ? (
      <BoardCard
        key={s.id}
        session={s}
        project={project}
        state={p.states[s.id]}
        checkedAt={p.checkedAt[s.id]}
        builds={p.builds[s.id]}
        card={meproKey(s) ? p.cards[meproKey(s)!] : undefined}
        book={p.book}
        feedbackOverride={p.feedbackOverrides?.get(s.id)}
        feedbackMode={p.feedbackMode}
        onFeedbackAction={p.onFeedbackAction}
        onOpen={() => p.onOpen(s.id)}
        onBase={p.onBase}
        onReview={p.onReview ? () => p.onReview!(s.id) : undefined}
        onFeedback={(fb) => p.onFeedback(s.id, fb)}
        unconfirmedDeployments={p.unconfirmedDeployments}
        onMoveCard={p.onMoveCard}
        onArchive={() => p.onArchive(s.id)}
        hideProject={opts?.hideProject}
      />
    ) : null;
  };
  const latest = Math.max(0, ...Object.values(p.checkedAt));
  const time = latest ? new Date(latest).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : null;
  const providers = joinNames(p.connected);
  const backLabel = p.backTo ? `Voltar para ${p.backTo}` : "Voltar às sessões";
  // Contagem das raias do meio, de todas as sessões filtradas (também no modo PDD).
  const SUMMARY: { lane: Lane; one: string; many: string }[] = [
    { lane: "action", one: "precisa de você", many: "precisam de você" },
    { lane: "working", one: "trabalhando", many: "trabalhando" },
    { lane: "review", one: "em revisão", many: "em revisão" },
    { lane: "ready", one: "pronta", many: "prontas" },
  ];
  const summary = SUMMARY.map((x) => {
    const count = laneSessions(sessions, x.lane, p.states, p.builds).length;
    const label = count === 1 ? x.one : x.many;
    return { lane: x.lane, count, label: requests.length && x.lane === "action" ? (count === 1 ? "tarefa pede ação" : "tarefas pedem ação") : label };
  }).filter((x) => x.count > 0);
  // Nada andando: o resumo diz quantas estão paradas, em vez de ficar vazio.
  const idleCount = summary.length ? 0 : laneSessions(sessions, "idle", p.states, p.builds).length;
  if (idleCount) summary.push({ lane: "idle", count: idleCount, label: `${idleCount === 1 ? "parada" : "paradas"} · nada rodando` });

  return (
    <div className="board" style={p.hidden ? { display: "none" } : undefined} onKeyDown={moveFocus}>
      <div className="board-content" inert={p.reportsOpen}>
      <div className="board-bar">
        {/* Volta para a sessão aberta antes do Quadro (Esc); o destino fica na dica. */}
        <button ref={backRef} type="button" className="icon-btn board-back" aria-label={backLabel} data-tip={`${backLabel} (Esc)`} data-tip-side="below-start" onClick={p.onBack}>
          <BackIcon />
        </button>
        <h1>Quadro</h1>
        {/* Resumo das raias do meio: o que pede você primeiro. */}
        {summary.length > 0 && (
          <div className="board-summary" aria-label="Resumo do quadro">
            {summary.map((x) => (
              <span key={x.lane} data-lane={x.lane} data-tip={`${x.count} ${x.label}`} data-tip-side="below">
                <span className="board-dot" aria-hidden="true" />
                <b>{x.count}</b>
                <span className="board-summary-label">{x.label}</span>
              </span>
            ))}
          </div>
        )}
        <span className="spacer" />
        {EDITION.mepro && <button type="button" className="btn btn-ghost btn-small board-reports"
          aria-label="Relatórios do ME.PRO" data-tip="Relatórios do ME.PRO" data-tip-side="below-end" onClick={p.onReports}>
          <ReportIcon /><span>Relatórios</span>
        </button>}
        {p.archivedCount > 0 && (
          <button type="button" className="btn btn-ghost btn-small" onClick={p.onShowArchived} data-tip="Sessões arquivadas depois do merge">
            <ArchiveIcon />
            Arquivadas <span className="board-count">{p.archivedCount}</span>
          </button>
        )}
        {/* Só a hora fica à vista; de onde veio está na dica. Sem conexão, o botão ao lado já diz o que falta. */}
        {p.connected.length > 0 && p.sessions.length > 0 && (
          <span className="board-live" data-tip={time ? `${providers} · última consulta às ${time}` : undefined} data-tip-side="below-end">
            {time ? (
              <>
                <span className="board-live-label">Atualizado às </span>
                {time}
              </>
            ) : (
              `Buscando no ${providers}…`
            )}
          </span>
        )}
        {p.connected.length > 0 ? (
          <button
            type="button"
            className="icon-btn board-refresh"
            aria-label={p.refreshing ? "Atualizando" : "Atualizar"}
            data-tip={p.refreshing ? "Atualizando…" : "Atualizar agora"}
            data-tip-side="below-end"
            onClick={p.onRefresh}
            disabled={p.refreshing}
            data-spin={p.refreshing || undefined}
          >
            <RefreshIcon />
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-small" onClick={p.onConnect} data-tip="Sem GitHub, GitLab ou servidor de build, o Quadro mostra só o estado do Claude" data-tip-side="below-end">
            Conectar GitHub ou GitLab
          </button>
        )}
      </div>
      {(p.sessions.length > 0 || requests.length > 0) && (
        <div className="board-tools">
        {(withSessions.length > 1 || chips.length > 0) ? (
        <div className="board-filter" role="group" aria-label="Projeto">
          <button type="button" aria-pressed={!filter} onClick={() => setProjectId(null)}>
            Todos {p.sessions.length > 0 && <span className="board-count">{p.sessions.length}{requests.length ? (p.sessions.length === 1 ? " tarefa" : " tarefas") : ""}</span>}
          </button>
          {withSessions.map((x) => (
            <button key={x.id} type="button" aria-pressed={filter === x.id} onClick={() => setProjectId(filter === x.id ? null : x.id)}>
              <Monogram project={x} size={16} />
              {x.name}
              {!requests.length && <span className="board-count">{p.sessions.filter((s) => s.projectId === x.id).length}</span>}
            </button>
          ))}
          {chips.length > 0 && withSessions.length > 0 && <span className="board-filter-sep" aria-hidden="true" />}
          {chips.map((c) => (
            <button key={c.key} type="button" className="board-chip-work" data-kind={c.kind} aria-pressed={filter === `w:${c.key}`} onClick={() => setProjectId(filter === `w:${c.key}` ? null : `w:${c.key}`)} data-tip={c.tip}>
              {c.segs.length > 0 && (
                <span className="board-chip-segs" aria-hidden="true">
                  {c.segs.map((st, i) => (
                    <i key={i} data-state={st} />
                  ))}
                </span>
              )}
              <span className="board-chip-key mono">{c.key}</span>
              <span className="board-chip-title">{c.title ?? (c.kind === "bug" ? "Bug" : "PDD")}</span>
              <span className="board-count">{c.count}{requests.length ? (c.count === 1 ? " aba" : " abas") : ""}</span>
            </button>
          ))}
        </div>
        ) : (
          <span className="spacer" />
        )}
          {/* Agrupar só faz sentido sem filtro e com algo andando (parado já vira grade agrupada). */}
          {!filter && hasActiveLanes && (
            <div className="segmented segmented-sm board-group" role="group" aria-label="Agrupar">
              <button type="button" aria-pressed={!byProject} onClick={() => chooseGrouping(false)} data-tip="Uma coluna por estágio" data-tip-side="below-end">
                <GroupLanesIcon />
                Raias
              </button>
              <button type="button" aria-pressed={byProject} onClick={() => chooseGrouping(true)} data-tip={chips.length ? "Uma linha por PDD, Bug e projeto" : "Uma linha por projeto"} data-tip-side="below-end">
                <GroupRowsIcon />
                Por projeto
              </button>
            </div>
          )}
          <label className="board-search" data-filled={query ? true : undefined}>
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder="Filtrar"
              aria-label={requests.length ? "Filtrar sessões e revisões por título, chave, branch, projeto, autor ou MR" : "Filtrar sessões por título, chave, branch ou projeto"}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Esc limpa; com o campo vazio, só sai dele. Seta para baixo vai para o primeiro cartão.
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (query) setQuery("");
                  else e.currentTarget.blur();
                }
                if (e.key === "ArrowDown" || e.key === "Enter") {
                  const first = e.currentTarget.closest(".board")?.querySelector<HTMLElement>(".incoming-row, .board-card-main");
                  if (first) {
                    e.preventDefault();
                    first.focus();
                  }
                }
              }}
            />
            {!query && <kbd aria-hidden="true">/</kbd>}
          </label>
        </div>
      )}
      {p.readNotice}
      {!p.hidden && !p.reviewOpen && <LocalInvestigations backRef={backRef}/>}
      {p.incoming && <IncomingReviews inbox={p.incoming} projects={p.projects} query={query} filter={filter} />}
      {sessions.length === 0 && matchingReviews.length ? null : sessions.length === 0 && query ? (
        <div className="empty">
          <h1>Nenhuma sessão com “{query}”</h1>
          <p className="muted">A busca olha o título, a chave e o título do card, a branch e o projeto.</p>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setQuery("")}>
            Limpar a busca
          </button>
        </div>
      ) : sessions.length === 0 ? (
        <div className="empty">
          <h1>Nenhuma sessão aberta</h1>
          <p className="muted">Abra uma tarefa e ela aparece aqui, andando de Trabalhando até Pronto para merge.</p>
        </div>
      ) : storyMode ? (
        <StoryBoard
          pddKey={pdd!.work.key}
          stories={(pdd!.direct.length > 0 ? [...pdd!.stories, { key: "", title: "Fora das histórias", sessions: pdd!.direct, done: 0, total: 0 }] : pdd!.stories)
            .map((h) => (query ? { ...h, sessions: h.sessions.filter(found) } : h))
            .filter((h) => !query || h.sessions.length > 0)}
          states={p.states}
          builds={p.builds}
          card={card}
          onOpenMaestro={p.onOpenMaestro}
        />
      ) : !hasActiveLanes ? (
        <ParkedBoard
          idle={columns.find((c) => c.lane.id === "idle")!.items}
          merged={columns.find((c) => c.lane.id === "merged")!.items}
          projects={p.projects}
          works={chips}
          grouped={!filter}
          card={card}
        />
      ) : byProject && !filter ? (
        <GroupBoard sessions={sessions} projects={p.projects} works={chips} states={p.states} builds={p.builds} card={card} />
      ) : (
        <div className="board-columns">
          {columns.map(({ lane, items }) => {
            const edge = lane.id === "idle" || lane.id === "merged" ? lane.id : null;
            if (!items.length && (edge || !hasActiveLanes)) return null;
            // Raia do meio vazia vira trilho fino: o nome continua à vista e o espaço vai para quem tem cartão.
            if (!items.length)
              return (
                <section key={lane.id} className="board-column" aria-label={`${lane.label}, nenhuma sessão`} data-lane={lane.id} data-folded data-empty>
                  <header data-tip={lane.hint} data-tip-side="below-start">
                    <span className="board-fold">
                      <span className="board-lane-name">{lane.label}</span>
                      <span className="board-count">0</span>
                    </span>
                  </header>
                </section>
              );
            // Um PR já mergeado ainda pode ter uma sessão pedindo autorização.
            const foldable = edge !== null && !items.some((s) => s.status === "input");
            const folded = foldable && (folds[edge] ?? hasActiveLanes);
            const count = `${items.length} ${items.length === 1 ? "sessão" : "sessões"}`;
            const label = (
              <>
                <span className="board-lane-name">{lane.label}</span>
                <span className="board-count">{items.length}</span>
              </>
            );
            return (
              <section key={lane.id} className="board-column" aria-label={lane.label} data-lane={lane.id} data-folded={folded || undefined}>
                <header data-tip={lane.hint} data-tip-side="below-start">
                  {!folded && <><span className="board-dot" />{label}</>}
                  {foldable && (
                    <button
                      type="button"
                      className={folded ? "board-fold" : "icon-btn board-fold-btn"}
                      aria-label={folded ? `Mostrar a raia ${lane.label}, ${count}` : `Recolher a raia ${lane.label}`}
                      data-tip={folded ? "Mostrar sessões" : "Recolher"}
                      aria-expanded={!folded}
                      onClick={() => setFold(edge, !folded)}
                    >
                      <ChevronIcon open={!folded} />
                      {folded && label}
                    </button>
                  )}
                </header>
                {!folded && items.map((s) => card(s))}
              </section>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * Colunas das visões em linhas (histórias do PDD, Por projeto): Parada e Mergeado
 * só com sessões; raia do meio vazia vira trilho de 36 px (ponto + 0, nome na dica)
 * e "Precisa de você" ganha mais largura para o motivo e os botões caberem.
 */
function rowLanes(all: Session[], states: Record<string, ChangeState>, builds: Record<string, BuildState>, { info: infoWidth = 140, lane = 160, action = 240, edges = true } = {}) {
  const lanes = LANES.map((l) => ({ ...l, items: laneSessions(all, l.id, states, builds) })).filter((l) => (l.id !== "idle" && l.id !== "merged") || (edges && l.items.length > 0));
  const track = (l: (typeof lanes)[number]) => (!l.items.length ? 36 : l.id === "action" ? action : lane);
  const style = {
    "--lanes": lanes.length,
    "--story-cols": `minmax(${infoWidth}px, var(--story-w)) ${lanes.map((l) => (l.items.length ? `minmax(${track(l)}px, ${l.id === "action" ? 440 : 400}px)` : "36px")).join(" ")}`,
    "--story-min": `${infoWidth + lanes.reduce((n, l) => n + track(l) + 8, 0)}px`,
  } as CSSProperties;
  return { lanes, style };
}

/** Cabeçalho das visões em linhas: rótulo da 1ª coluna e uma etiqueta por raia. */
function RowHead({ label, lanes, noun = "sessão" }: { label: string; lanes: ReturnType<typeof rowLanes>["lanes"]; noun?: string }) {
  return (
    <div className="board-story-head">
      <span className="board-story-label">{label}</span>
      {lanes.map((l) => (
        <span
          key={l.id}
          className="board-lane-h"
          data-lane={l.id}
          data-empty={l.items.length === 0 || undefined}
          aria-label={l.items.length ? undefined : `${l.label}, nenhuma ${noun}`}
          data-tip={l.items.length ? l.hint : `${l.label}: nenhuma ${noun}`}
          data-tip-side="below-start"
        >
          <span className="board-dot" />
          {l.items.length > 0 && <span className="board-lane-name">{l.label}</span>}
          <span className="board-count">{l.items.length}</span>
        </span>
      ))}
    </div>
  );
}

type GroupBoardProps = {
  sessions: Session[];
  projects: Project[];
  works: WorkChip[];
  states: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  card: (s: Session, opts?: { hideProject?: boolean }) => ReactNode;
};

/**
 * "Agrupar: Por projeto": uma linha por projeto atravessando as raias. Com PDDs e
 * Bugs abertos (ME.Maestro), eles vêm antes, como na barra lateral. Linha com
 * pedido sobe para o topo do seu bloco, para o que precisa de você ficar à vista.
 * Paradas e mergeadas aparecem só na contagem da linha; para vê-las, Raias.
 */
function GroupBoard({ sessions, projects, works, states, builds, card }: GroupBoardProps) {
  // Parada e Mergeado ficam só na contagem da linha (como no mockup aprovado): as raias do meio cabem em 1180 px.
  const { lanes, style } = rowLanes(sessions, states, builds, { info: 140, lane: 148, action: 228, edges: false });
  const orderedWorks = [...works].sort((a, b) => Number(a.kind !== "pdd") - Number(b.kind !== "pdd"));
  const loose = sessions.filter((s) => !works.some((w) => w.key === s.work?.key));
  const asks = (items: Session[]) => laneSessions(items, "action", states, builds).length;
  const byAsks = <T extends { items: Session[] }>(rows: T[]) => rows.map((r, i) => ({ r, i, n: asks(r.items) })).sort((a, b) => Number(b.n > 0) - Number(a.n > 0) || a.i - b.i).map((x) => x.r);
  const rows = [
    ...byAsks(orderedWorks.map((work) => ({ id: `w:${work.key}`, work, project: undefined as Project | undefined, items: sessions.filter((s) => s.work?.key === work.key) }))),
    ...byAsks(projects.map((project) => ({ id: project.id, work: undefined as WorkChip | undefined, project, items: loose.filter((s) => s.projectId === project.id) }))),
  ].filter((r) => r.items.length > 0);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return (
    <div className="board-stories board-groups" style={style}>
      <RowHead label={works.length ? "PDD, Bug ou projeto" : "Projeto"} lanes={lanes} />
      {rows.map((row) => {
        const n = asks(row.items);
        const idle = laneSessions(row.items, "idle", states, builds).length;
        const merged = laneSessions(row.items, "merged", states, builds).length;
        const meta = [plural(row.items.length, "sessão", "sessões"), idle > 0 && plural(idle, "parada", "paradas"), merged > 0 && plural(merged, "mergeada", "mergeadas")].filter(Boolean).join(" · ");
        const label = row.project ? row.project.name : [row.work!.key, row.work!.title].filter(Boolean).join(" · ");
        return (
          <section key={row.id} className="board-story board-group-row" aria-label={label} data-kind={row.work?.kind}>
            <div className="board-story-info">
              {row.project ? <Monogram project={row.project} size={18} /> : <span className="board-story-dot" aria-hidden="true" />}
              {row.work && <span className="board-story-key mono">{row.work.key}</span>}
              <span className="board-story-title">{row.project ? row.project.name : row.work!.title ?? (row.work!.kind === "bug" ? "Bug" : "PDD")}</span>
              <span className="board-story-meta">{meta}</span>
              {n > 0 && <span className="board-group-ask">{n === 1 ? "1 precisa de você" : `${n} precisam de você`}</span>}
            </div>
            {lanes.map((l) => {
              const items = laneSessions(row.items, l.id, states, builds);
              return (
                <div key={l.id} className="board-story-cell" data-lane={l.id} data-empty={l.items.length === 0 || undefined}>
                  {/* Na linha do projeto o cartão não repete o projeto; num PDD/Bug as abas são de repositórios diferentes. */}
                  {items.map((s) => card(s, { hideProject: !!row.project }))}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

type ParkedBoardProps = {
  idle: Session[];
  merged: Session[];
  projects: Project[];
  /** PDDs e Bugs com abas: no ME são o jeito de pensar o trabalho, então vêm antes dos projetos. */
  works: WorkChip[];
  /** Sem filtro: um grupo por PDD/Bug e um por projeto para as abas soltas. */
  grouped: boolean;
  card: (s: Session, opts?: { hideProject?: boolean }) => ReactNode;
};

/**
 * Nada andando: raias vazias não dizem nada, então as paradas ocupam a largura
 * toda numa grade, agrupadas por projeto, e o que já entrou vem embaixo.
 */
function ParkedBoard({ idle, merged, projects, works, grouped, card }: ParkedBoardProps) {
  type Group = { id: string; project?: Project; work?: WorkChip; items: Session[] };
  const groups = (items: Session[]): Group[] => {
    if (!grouped) return [{ id: "todas", items }];
    // Mesma ordem da barra lateral: PDDs, depois Bugs, depois os projetos.
    const byWork = [...works].sort((a, b) => Number(a.kind !== "pdd") - Number(b.kind !== "pdd")).map((work) => ({ id: `w:${work.key}`, work, items: items.filter((s) => s.work?.key === work.key) }));
    const loose = items.filter((s) => !works.some((w) => w.key === s.work?.key));
    const byProject = projects.map((project) => ({ id: project.id, project, items: loose.filter((s) => s.projectId === project.id) }));
    return [...byWork, ...byProject].filter((g) => g.items.length > 0);
  };
  const section = (id: string, title: string, hint: string, items: Session[]) =>
    items.length > 0 && (
      <section className="board-parked-section" aria-label={title} data-lane={id}>
        <header className="board-parked-head">
          <span className="board-dot" aria-hidden="true" />
          <h2>{title}</h2>
          <span className="board-count">{items.length}</span>
          <p>{hint}</p>
        </header>
        {groups(items).map((g) => (
          <div key={g.id} className="board-parked-group">
            {g.project && (
              <div className="board-parked-project">
                <Monogram project={g.project} size={18} />
                <span>{g.project.name}</span>
                <span className="board-count">{g.items.length}</span>
              </div>
            )}
            {g.work && (
              <div className="board-parked-project" data-kind={g.work.kind} data-tip={g.work.tip} data-tip-side="below-start">
                <span className="board-chip-key mono">{g.work.key}</span>
                <span className="board-parked-work-title">{g.work.title ?? (g.work.kind === "bug" ? "Bug" : "PDD")}</span>
                <span className="board-count">{g.items.length}</span>
              </div>
            )}
            {/* Num PDD/Bug as abas são de repositórios diferentes: aí o cartão mantém o projeto. */}
            <div className="board-parked-grid">{g.items.map((s) => card(s, { hideProject: !!g.project }))}</div>
          </div>
        ))}
      </section>
    );
  return (
    <div className="board-parked">
      {section("idle", "Paradas", "Nada rodando agora. Escolha uma sessão para continuar de onde parou.", idle)}
      {section("merged", "Mergeado", "O PR já entrou. Arquive pelo menu do cartão quando não precisar mais.", merged)}
    </div>
  );
}

type StoryBoardProps = {
  pddKey: string;
  stories: StoryGroup[];
  states: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  card: (s: Session) => ReactNode;
  onOpenMaestro?: (pdd: string, story: string | null) => void;
};

/**
 * PDD no quadro: cada história é uma raia que atravessa as colunas, com as
 * abas dela no estágio em que estão. História sem aba pede ao maestro para abrir.
 */
function StoryBoard({ pddKey, stories, states, builds, card, onOpenMaestro }: StoryBoardProps) {
  const all = stories.flatMap((h) => h.sessions);
  const { lanes, style: cols } = rowLanes(all, states, builds);
  return (
    <div className="board-stories" style={cols}>
      <RowHead label={`Histórias de ${pddKey}`} lanes={lanes} noun="aba" />
      {stories.map((h) => {
        const empty = h.sessions.length === 0;
        const state = h.key ? storyState(h) : "active";
        const devDone = h.total > 0 && h.done === h.total;
        const meta = empty ? "a abrir" : [`${h.sessions.length} aba${h.sessions.length === 1 ? "" : "s"}`, h.total > 0 && !devDone ? `dev ${h.done}/${h.total}` : null].filter(Boolean).join(" · ");
        const working = h.sessions.some((s) => s.status === "working");
        return (
          <section key={h.key || "fora"} className="board-story" data-state={state} data-empty={empty || undefined} data-loose={!h.key || undefined} aria-label={[h.key, h.title].filter(Boolean).join(" · ")}>
            <div className="board-story-info">
              <span className="board-story-dot" aria-hidden="true" />
              {h.key && <span className="board-story-key mono">{h.key}</span>}
              <span className="board-story-title">{h.title ?? h.key}</span>
              <span className="board-story-meta">
                {devDone ? <span className="board-story-done">✓ dev concluído</span> : meta}
                {working && (
                  <span className="meter" aria-label="trabalhando">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </span>
            </div>
            {empty ? (
              <div className="board-story-open">
                {onOpenMaestro && (
                  <button type="button" className="btn btn-ghost btn-small" onClick={() => onOpenMaestro(pddKey, h.key)} data-tip={`Abre o maestro de ${pddKey} para ele abrir as abas de ${h.key}`} data-tip-side="below-start">
                    <PlusIcon />
                    Abrir abas
                  </button>
                )}
              </div>
            ) : (
              lanes.map((l) => (
                <div key={l.id} className="board-story-cell" data-lane={l.id} data-empty={l.items.length === 0 || undefined}>
                  {laneSessions(h.sessions, l.id, states, builds).map((s) => card(s))}
                </div>
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}

type CardProps = {
  book?: RuleBook;
  feedbackOverride?: FeedbackOverride;
  session: Session;
  project: Project;
  state?: ChangeState;
  checkedAt?: number;
  builds?: BuildState;
  card?: MeproCard;
  feedbackMode: FeedbackMode;
  onFeedbackAction: FeedbackHandler;
  onOpen: () => void;
  onBase?: (id:string, key:string) => void;
  onReview?: () => void;
  onFeedback: (fb: Feedback) => void;
  unconfirmedDeployments?: Record<string, string>;
  onMoveCard: (sessionId: string, event: MeproEvent) => void;
  onArchive: () => void;
  /** O projeto já está no título do grupo (grade de paradas): o cartão não o repete. */
  hideProject?: boolean;
};

const DAY = 24 * 60 * 60 * 1000;

/** O que a faixa do topo diz quando o Claude espera você: o tipo do pedido, não o nome da raia. */
function waitingReason(requests: OpenRequest[]): string {
  const req = requests[0];
  if (!req) return "Esperando você";
  return questionsOf(req) ? "Fez uma pergunta" : "Pediu permissão";
}

/**
 * Um card responde, de cima para baixo: de quem é (sigla e nome do projeto) e há
 * quanto tempo, o que é (título), o que está acontecendo (chave do card e
 * último passo), como está o PR (pílulas com ícone) e, só quando há, a ação.
 * Em "Precisa de você" uma faixa no topo diz o motivo. Cada informação
 * aparece uma vez; branch, responsável e aprovadores ficam na dica.
 */
function BoardCard({ book, onBase, session, unconfirmedDeployments, project, state, checkedAt, builds: buildState, card, feedbackMode, feedbackOverride, onOpen, onReview, onFeedbackAction, onFeedback, onMoveCard, onArchive, hideProject }: CardProps) {
  const requests = useRequests(session.id);
  const cr = crOf(state);
  const observed = observedCr(state);
  const builds = buildsOf(buildState);
  const buildError = buildState && "error" in buildState ? buildState.error : null;
  const suggestion = mergedSuggestion(book, session, cr?.gitlab, cr?.state);
  const checkMove = book && card && taskPolicy(book, session, cr?.gitlab, card.status ?? undefined).kind === "check";
  const fb = feedbackMode === "off" && !feedbackOverride ? null : feedbackFor(cr, builds, session.mepro);
  const status = reviewCardStatus(session, state, buildState);
  const base = pendingBase(session, state);
  const openBase = base && onBase ? () => onBase(session.id,base.key) : undefined;
  const doing = session.status === "working" && session.tool ? `${session.tool}${session.summary ? ` · ${session.summary}` : ""}` : session.summary;
  const todos = session.todos && session.todos.total > 0 ? `${session.todos.done}/${session.todos.total}` : null;
  const activity = [todos, doing].filter(Boolean).join(" · ");
  const since = status.lane === "action" ? (session.attentionAt ?? session.statusAt) : session.status === "working" ? (session.workingSince ?? session.statusAt) : session.statusAt;
  const error = (state && "error" in state ? state.error : null) ?? (builds.length === 0 ? buildError : null);
  // O MR andou (revisão ou merge) e o card no ME.PRO ainda não acompanhou.
  const event = mrEvent(cr);
  const stale = event ? nextStatus(card, event) : null;
  // Aberta pela branch, a sessão se chama como ela: o título do card diz mais.
  // A chave desce para a linha da atividade; o título não a repete.
  const key = card?.key ?? session.card?.key ?? meproKey(session);
  const title = displayTitle(card?.titulo && session.title === session.branch ? card.titulo : session.title, key, project.name);
  const awaitingInput = session.status === "input";
  const working = session.status === "working";
  const sameAsLane = LANES.some((l) => l.id === status.lane && l.label.startsWith(status.label));
  // Em "Precisa de você" o motivo vai numa faixa no topo, com o tempo.
  const reason = status.lane === "action" ? (awaitingInput && sameAsLane ? waitingReason(requests) : status.label) : null;
  // Fios abertos esperando quem abriu o MR: aparecem no cartão, o primeiro ou dois.
  const threads = status.lane === "action" && cr?.state === "open" && cr.threads?.length && status.label === threadsLabel(cr.threads.length) ? cr.threads : null;
  const ReasonIcon = status.tone === "danger" ? FailIcon : status.label === "Terminou" ? FlagIcon : threads ? ThreadIcon : AlertIcon;
  // PR esperando review há mais de um dia: o tempo fica âmbar e o rodapé diz "Sem review".
  const stuck = status.lane === "review" && status.label === "Esperando review" && since != null && Date.now() - since > DAY;
  const footLabel = reason || sameAsLane ? null : stuck ? "Sem review" : status.label;
  const age = since != null ? ago(since) : null;
  const context = [
    project.name,
    checkedAt ? "Consulta de revisão e CI às " + new Date(checkedAt).toLocaleTimeString("pt-BR") : null,
    session.branch ? `branch ${session.branch}` : "sem git",
    session.parent ? `tarefa de ${session.parent}` : null,
    card?.responsavelNome ? `responsável: ${card.responsavelNome}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const ciPill = (ci: Build["ci"]) => (ci === "passed" ? <SignalPassIcon /> : ci === "failed" ? <SignalFailIcon /> : <SignalRunIcon />);
  return (
    <article
      className="board-card"
      data-attention={awaitingInput || undefined}
      data-working={working || undefined}
      data-reason={reason ? status.tone : undefined}
      style={{ "--pc": project.color } as CSSProperties}
    >
      {reason && (
        <div className="board-reason" data-tone={status.tone}>
          <ReasonIcon />
          {openBase && reason === base?.label
            ? <button className="board-reason-text summary-link" title={reason} onClick={openBase} aria-label={"Abrir Detalhes · " + reason}>{reason}</button>
            : <span className="board-reason-text">{reason}</span>}
          {age && <span className="board-age">{age}</span>}
        </div>
      )}
      <button type="button" className="board-card-main" onClick={openBase && reason === base?.label ? openBase : onOpen} title={context}>
        <span className="board-card-ctx" data-bare={hideProject || undefined}>
          {!hideProject && (
            <span className="board-proj">
              <Monogram project={project} size={16} />
              <span className="board-proj-name">{project.name}</span>
            </span>
          )}
          {isCodex(session) && <span className="board-agent">{hideProject ? "Codex" : "· Codex"}</span>}
          {working && (
            <span className="meter board-card-meter" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
          {!reason && age && (
            <span className="board-age" data-old={stuck || undefined}>
              {age}
            </span>
          )}
        </span>
        <span className="board-card-title">{title}</span>
        {(key || activity) && (
          <span className="board-card-activity">
            {key && <span className="board-card-key mono">{key}</span>}
            {key && activity && " · "}
            {activity}
          </span>
        )}
        {unconfirmedDeployments && !session.kind && card?.status === WAITING_BUILD && cr?.provider === "gitlab" && cr.state === "merged" &&
          unconfirmedDeployments[session.id] === JSON.stringify([card.key, cr.gitlab]) && (
            <span className="muted small" title="O ME.PRO ainda não confirmou a versão integrada deste MR no trunk.">Deploy não confirmado</span>
          )}
        {sameAsLane && <span className="sr-only">{status.label}</span>}
      </button>
      {awaitingInput && <BoardAsk session={session} onOpen={onOpen} />}
      {openBase && base && reason !== base.label && (
        <button className="btn btn-ghost btn-xs" onClick={openBase} aria-label={"Abrir Detalhes · " + base.label}>
          <span className="board-reason-text" title={base.label}>{base.label}</span>
        </button>
      )}
      {threads && <ThreadList threads={threads} max={2} />}
      <footer className="board-card-foot small">
        {footLabel && (
          <span className="board-status" data-tone={stuck ? "attention" : status.tone}>
            {status.tone === "working" ? <span className="prep-spinner" aria-hidden="true" /> : <span className="board-status-dot" aria-hidden="true" />}
            <span className="board-status-text">{footLabel}</span>
          </span>
        )}
        {card?.status && (
          <span className="board-pill" data-cat={stale ? "stale" : (card.statusCategoria ?? "")} title={`${card.key} no ME.PRO`}>
            {card.status}
          </span>
        )}
        <span className="board-signals">
          {cr ? (
            <button type="button" className="board-sig board-pr" data-state={cr.state} onClick={() => openUrl(cr.webUrl)} data-tip={`${crFooter(cr)}: ${cr.title}`} data-tip-side="left">
              <SignalPrIcon />
              <span className="mono">{crRef(cr)}</span>
            </button>
          ) : observed ? (
            <button type="button" className="board-sig board-pr" onClick={() => openUrl(observed.webUrl)}
              data-tip={observed.gitlab?.role === "other" ? "MR de outra pessoa · só leitura" : "Autoria não confirmada · só leitura"}>
              <SignalPrIcon />
              <span className="mono">{crRef(observed)}</span>
            </button>
          ) : error ? (
            <span className="board-sig board-card-error" data-ci="failed" title={error}>
              erro
            </span>
          ) : (
            // Sem MR não se escreve nada: a falta do número já diz ("sem git" está na dica do cartão).
            state && "loading" in state && <span className="muted">…</span>
          )}
          {cr?.state === "open" && cr.ci !== "none" && (
            <span className="board-sig" data-ci={cr.ci} title={CI_LABEL[cr.ci]}>
              {ciPill(cr.ci)}
              CI
            </span>
          )}
          {builds.map((b) => {
            const hint = buildHint(b, cr);
            return (
              <button
                key={`${b.provider}:${b.config}`}
                type="button"
                className="board-sig board-build"
                data-ci={hint ? "none" : b.ci}
                onClick={() => b.webUrl && openUrl(b.webUrl)}
                data-tip={`${b.name} #${b.number} no ${BUILD_NAME[b.provider]}: ${hint ?? BUILD_STATE[b.ci]}${b.statusText ? ` · ${b.statusText}` : ""}`}
                data-tip-side="left"
              >
                {hint || b.ci === "none" ? null : ciPill(b.ci)}
                {BUILD_NAME[b.provider]}
                {hint ? " ?" : null}
              </button>
            );
          })}
          {cr && cr.approvedBy.length > 0 && (
            <span className="board-sig" data-ci="passed" title={`Aprovado por ${cr.approvedBy.join(", ")}`}>
              <SignalApprovedIcon />
              {cr.approvedBy.length}
            </span>
          )}
          {cr && cr.comments > 0 && (
            <span className="board-sig" title={`${cr.comments} ${cr.comments === 1 ? "comentário" : "comentários"}${cr.threads?.length ? ` · ${cr.threads.length} ${cr.threads.length === 1 ? "fio esperando" : "fios esperando"} você` : ""}`}>
              <CommentIcon />
              {cr.comments}
            </span>
          )}
        </span>
      </footer>
      <FeedbackControls override={feedbackOverride} compact session={session} feedback={fb} mode={feedbackMode} onSend={onFeedback} onAction={onFeedbackAction} />
      {status.label === "Terminou" && onReview && session.branch && (
        <div className="board-cta">
          <button type="button" className="btn btn-ghost btn-small" onClick={onReview} data-tip="Abre a sessão na aba Alterações" data-tip-side="below-start">
            <ChangesIcon />
            Revisar alterações
          </button>
        </div>
      )}
      {checkMove && stale && <div className="feedback-controls"><span>Confira o projeto e o status do card em Automações.</span></div>}
      {!fb && stale &&
        card && (
          <button type="button" className="board-action" onClick={() => onMoveCard(session.id, event!)} title={`Move ${card.key} de "${card.status}" para "${stale}" no ME.PRO`}>
            <span className="board-action-text">Mover no ME.PRO para {stale}</span>
            <ForwardIcon />
          </button>
        )}
      {suggestion && <div className="feedback-controls"><span>{suggestion.name} · {suggestion.action === "notify" ? "MR mergeado" : "Confira se já pode arquivar"}</span></div>}
      {canArchive(session, cr) && (
        <button type="button" className="board-action" data-tone="archive" onClick={onArchive} data-tip="Fecha a sessão, remove a worktree e apaga a branch local. Confere antes o que se perderia." data-tip-side="below-start">
          <ArchiveIcon />
          <span className="board-action-text">Arquivar e limpar</span>
        </button>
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
      <NoteField value={note} onChange={setNote} onSubmit={deny} placeholder="Ao recusar, diga o que fazer (opcional)" />
      <div className="board-ask-actions">
        {note.trim() ? (
          <button type="button" className="btn btn-small btn-accent board-ask-wide" onClick={deny}>
            Recusar e enviar
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-small btn-accent" onClick={allow}>
              Permitir uma vez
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
