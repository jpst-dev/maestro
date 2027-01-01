import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { buildsOf, crOf, currentBuilds, observedCr, type BuildState, type ChangeState } from "../lib/board";
import type { DecisionRow } from "../lib/decisionQueue";
import type { Step } from "../lib/deliverySteps";
import type { Feedback, FeedbackModes } from "../lib/feedback";
import { ago } from "../lib/glance";
import { currentReturn, taskKey, type MeproCard } from "../lib/mepro";
import { taskTitle } from "../lib/projects";
import { isArmed, openRequests } from "../lib/permissions";
import { greeting, INBOX_FILTERS, inboxGroup, inboxKey, inboxLook, inboxSummary, successor, type InboxGroup, type InboxItem } from "../lib/reviewInbox";
import { InboxFooter } from "./InboxActions";
import { requestSummary } from "../lib/summaryStage";
import { agentName } from "../lib/codex";
import type { FeedbackOverride } from "../lib/useFeedback";
import { useNow } from "../lib/useNow";
import type { Project, Session } from "../types";
import type { FeedbackHandler } from "./FeedbackControls";
import { BackIcon, CommentIcon, DropdownIcon, InboxIcon, TaskActivityIcon } from "./Icons";
import { InboxReview, InboxRoutine, InboxTask } from "./InboxFocus";
import { PageHeader } from "./PageHeader";
import { PddBack } from "./PddBack";
import { Ponto } from "./Ponto";
import { DecisionLabel } from "./DecisionLabel";

/** Only navigation survives unmounting. Never retain a request or an answer. */
export type InboxPosition = {
  target?: string;
  filter?: InboxGroup | "all";
  focused?: boolean;
  keys?: string[];
  anchor?: { key: string; offset: number };
  detail?: { cause: string; top: number };
};

export type InboxProps = {
  /** Aberta pela página do PDD: o caminho de volta. */
  fromPdd?: import("./PddBack").FromPdd;
  position?: InboxPosition;
  verifiedCards?: Record<string, MeproCard>;
  opinions?: ReturnType<typeof import("../lib/useConsultations").useConsultations>;
  /** As abas abertas, para escolher quem responde uma consulta. */
  opinionTabs?: import("./OpinionCard").OpinionTabs;
  covered?: boolean;
  /** A fila única (`decisionQueue` + revisões + lembretes), já em ordem. */
  items: InboxItem[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  projects: Project[];
  states: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  cards: Record<string, MeproCard>;
  trees: Record<string, MeproCard[]>;
  feedbackModes: FeedbackModes;
  /** Automações pausadas. */
  held?: boolean;
  overrides: ReadonlyMap<string, FeedbackOverride[]>;
  stepsOf: (s: Session) => Step[];
  /** Quantas tarefas trabalham agora, para a fila vazia. */
  working: number;
  request: "MR" | "PR";
  /** Avisos que valem para a página toda (resultado da agenda, token vencendo). */
  notice?: ReactNode;
  /** Barra lateral recolhida: no macOS, os botões da janela ficam por cima deste canto. */
  railOnly: boolean;
  /** Hora do dia, para a saudação. */
  hour?: number;
  lastFact?: (sessionId: string) => { text: string; at: number } | undefined;
  /** Abre a tarefa no ponto do motivo. */
  onOpen: (sessionId: string, reasonKey: string) => void;
  /** Abre o terminal do agente nesta tarefa. */
  onTerminal: (sessionId: string) => void;
  onTask: (sessionId: string) => void;
  onChanges: (sessionId: string) => void;
  githubLogin?: string;
  onDelivery: (intent: import("./taskDelivery").DeliveryIntent) => void;
  /** Tenta de novo uma tarefa que não abriu. */
  onRetry: (sessionId: string) => void;
  onSeen: (sessionId: string) => void;
  onReview: (reviewId: string) => void;
  onFeedback: (sessionId: string, fb: Feedback) => void;
  onFeedbackAction: FeedbackHandler;
  onBoard: () => void;
};

// Keep the queue keys and priority. A cached transition alone cannot attest to a return.
function visibleRow(row: DecisionRow, cards: InboxProps["verifiedCards"]): DecisionRow {
  if (!row.reasons.some(r => r.kind === "qa") || currentReturn(row.session, cards ?? {})) return row;
  const reasons = row.reasons.map(r => r.kind !== "qa" ? r : { ...r, label: "Retorno não confirmado", action: "Ver tarefa" });
  return { ...row, reasons };
}

export const inboxTitle = (item: InboxItem, p: Pick<InboxProps, "projects" | "cards">): string => {
  if (item.kind === "review") return item.mr.title;
  if (item.kind === "routine") return item.proposal.title;
  const s = item.row.session;
  return taskTitle(s, p.cards, p.projects.find((x) => x.id === s.projectId)?.name);
};

/**
 * Precisa de você: a fila à esquerda e, à direita, a pendência escolhida com a
 * resposta ali mesmo. Só mostra a fila que o app já calcula e usa as mesmas
 * ações das outras telas; quem responder primeiro vale.
 */
export function Inbox(p: InboxProps) {
  const { items, selected, onSelect } = p;
  const now = useNow();
  const position = p.position;
  // Resolver consumes the target on mount. Keep its intent through the portal layout.
  const [directed] = useState(() => !!position?.target && items.some(i => inboxKey(i) === position.target));
  const [filter, setFilter] = useState<InboxGroup | "all">(() => {
    const saved = position?.filter ?? "all";
    return directed && !items.some(i => inboxKey(i) === selected && inboxGroup(i) === saved) ? "all" : saved;
  });
  /** Janela estreita: a pendência cobre a fila. */
  const [focused, setFocused] = useState(directed || !!position?.focused);
  const list = filter === "all" ? items : items.filter((i) => inboxGroup(i) === filter);
  const keys = list.map(inboxKey);
  const last = useRef<{ keys: string[]; selected: string | null }>({ keys: position?.keys ?? keys, selected });
  const currentKey = successor(last.current.keys, keys, selected);
  const current = list.find((i) => inboxKey(i) === currentKey) ?? null;
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const reading = useRef<{ cause: string | null; filter: typeof filter } | null>(null);
  const rememberList = () => {
    const pane = rows.current;
    if (!pane?.clientHeight || !position) return;
    const top = pane.getBoundingClientRect().top;
    const anchor = Array.from(pane.querySelectorAll<HTMLElement>("[data-row]")).find(el => el.getBoundingClientRect().bottom > top);
    if (anchor) position.anchor = { key: anchor.dataset.row!, offset: anchor.getBoundingClientRect().top - top };
  };
  const item = () => root.current?.querySelector<HTMLElement>('.inbox-item[aria-current="true"]');
  const focusSelection = () => {
    const row = item();
    const target = row?.getClientRects().length ? row : root.current?.querySelector<HTMLElement>(".inbox-focus");
    target?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (position) {
      position.target = undefined;
      position.keys = keys;
      position.filter = filter;
      position.focused = focused;
    }
    const asked = last.current.selected !== selected;
    last.current = { keys, selected };
    // Outra tela pediu uma pendência que o filtro esconde: ela vale mais que o filtro.
    if (asked && selected && !keys.includes(selected) && items.some((i) => inboxKey(i) === selected)) setFilter("all");
    else if (currentKey !== selected) onSelect(currentKey);
  });
  // A resposta tira a linha (e o botão que tinha o foco): o foco vai para a próxima, nunca para uma decisão.
  // O que está na tela para responder: muda com a pendência, com o motivo e com o pedido.
  // A change of activity invalidates a held gesture, but not the place in the same request.
  const cause = current?.kind === "task" ? [currentKey, current.row.reasons[0]?.key, openRequests(current.row.sessionId)[0]?.id].join() : currentKey;
  const asking = current?.kind === "task" ? [cause, current.row.session.status].join() : cause;
  const shownAt = useRef(0);

  const shown = useRef(current);
  useLayoutEffect(() => {
    // Lembrete respondido: a agenda leva o foco ao resultado dele, no aviso da página.
    const routine = shown.current?.kind === "routine";
    shown.current = current;
    if (!routine && (!document.activeElement || document.activeElement === document.body)) focusSelection();
    // The portal changes the scroll limit. Restore once, with the footer in place.
    if (current && !footer) return;
    // A second layout pass for the same selection must not undo restoration.
    if (reading.current?.cause === cause && reading.current.filter === filter) return;
    const restore = !reading.current && !directed;
    reading.current = { cause, filter };
    const saved = position?.detail;
    if (body.current) body.current.scrollTop = restore && saved?.cause === cause ? saved.top : 0;
    const pane = rows.current;
    const anchor = restore && position?.anchor;
    const first = anchor && pane && Array.from(pane.querySelectorAll<HTMLElement>("[data-row]")).find(el => el.dataset.row === anchor.key);
    if (first && pane && anchor) pane.scrollTop += first.getBoundingClientRect().top - pane.getBoundingClientRect().top - anchor.offset;
    else item()?.scrollIntoView({ block: "nearest" });
  }, [cause, filter, footer]);

  // Vinda da lateral, a tecla vale para a página. Na janela estreita, o foco segue o que ficou à vista.
  useEffect(() => { if (document.activeElement?.closest(".sidebar")) item()?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    // O botão "Fila" some junto com a pendência e ainda conta como foco por um instante.
    const active = document.activeElement;
    if (active && active !== document.body && active.getClientRects().length) return;
    focusSelection();
  }, [focused]);

  const session = current?.kind === "task" ? current.row.session : null;
  const mrUrl = current?.kind === "review" ? current.mr.url : session && observedCr(p.states[session.id])?.webUrl;
  const cardUrl = session && (session.card?.tracker === "jira" || p.verifiedCards?.[session.card?.key ?? ""]) ? session.card?.url : undefined;
  const state = session && p.states[session.id];
  const cr = observedCr(state ?? undefined);
  // A row can keep its identity while the action changes under a held pointer or Space.
  const intent = JSON.stringify([asking, focused, p.covered, cardUrl, p.githubLogin,
    session && [session.restarts, session.claudeSession, session.statusAt, requestSummary(session, cr), !!crOf(state ?? undefined),
      session.pendingFeedback, session.feedback?.key, session.deliveryIssue, !!session.followup,
      currentBuilds(cr, buildsOf(p.builds[session.id])).map(b => [b.provider, b.id, b.revision, b.webUrl]),
      p.overrides.get(session.id), currentReturn(session, p.verifiedCards ?? {})],
    current?.kind === "review" && [current.mr.revision, current.mr.url, current.mr.stale],
    current?.kind === "routine" && [current.proposal.at, current.proposal.busy, !!current.proposal.failure],
    p.held, p.feedbackModes]);
  const gesture = useRef<{ button: HTMLButtonElement; label: string | null } | null>(null);
  const start = (target: EventTarget) => {
    const button = (target as Element).closest("button");
    gesture.current = button ? { button, label: button.textContent } : null;
  };
  useLayoutEffect(() => {
    shownAt.current = Date.now();
    gesture.current = null;
  }, [intent, position]);
  useEffect(() => {
    const cancel = () => { gesture.current = null; };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  const matches = (button: HTMLButtonElement) => gesture.current?.button === button && gesture.current.label === button.textContent;
  const open = () => {
    if (current?.kind === "task") {
      const [reason] = current.row.reasons;
      if (reason.target === "opinion") p.onOpen(current.row.sessionId, reason.key);
      else p.onTask(current.row.sessionId);
    }
    if (current?.kind === "review") p.onReview(current.mr.id);
  };
  const move = (step: 1 | -1) => {
    const to = keys[Math.min(keys.length - 1, Math.max(0, keys.indexOf(currentKey ?? "") + step))];
    if (!to) return;
    onSelect(to);
    requestAnimationFrame(focusSelection);
  };
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    // O listener da janela ainda recebe as teclas quando a lateral cobre a fila.
    if (p.covered || root.current?.closest("[inert]") || e.isComposing || (e.target instanceof Element && e.target.closest(".sidebar"))) return;
    const t = e.target as HTMLElement | null;
    if (e.defaultPrevented || e.repeat && !/^(j|k|Arrow)/i.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (t?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open]")) return;
    const pane = root.current?.querySelector(".inbox-focus");
    const click = (el: Element | null | undefined) => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return;
      e.preventDefault();
      if (el.getAttribute("role") === "radio") el.focus();
      el.click();
    };
    // Janela estreita: com a pendência escondida, a tecla mostra ela; nunca responde o que não se vê.
    const hidden = !!pane && !pane.getClientRects().length;
    if (hidden && (/^[1-9e]$/.test(e.key) || e.key === "Enter" && (t === document.body || t?.getAttribute("aria-current") === "true"))) {
      e.preventDefault();
      setFocused(true);
      return;
    }
    const inList = !!t?.closest(".inbox-list");
    const link = e.key === "m" ? mrUrl : e.key === "t" ? cardUrl : null;
    if (e.key === "j" || (inList && e.key === "ArrowDown")) { e.preventDefault(); move(1); }
    else if (e.key === "k" || (inList && e.key === "ArrowUp")) { e.preventDefault(); move(-1); }
    // Toque repetido: a pendência que acabou de subir ainda não foi lida.
    else if (/^[1-9e]$/.test(e.key) && !isArmed(shownAt.current, Date.now())) e.preventDefault();
    else if (/^[1-9]$/.test(e.key)) click(pane?.querySelectorAll("[data-act]")[Number(e.key) - 1]);
    else if (e.key === "e") click(pane?.querySelector("[data-act-done]"));
    else if (link && e.key === "m" && session) click(pane?.querySelector("[data-request-link]"));
    else if (link) void openUrl(link);
    else if (e.key === "Enter" && (!t?.closest("button, a, summary") || t.getAttribute("aria-current") === "true")) {
      e.preventDefault();
      const send = pane?.querySelector<HTMLButtonElement>("[data-enter]:not(:disabled)");
      if (send) send.click();
      else open();
    }
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  const index = keys.indexOf(currentKey ?? "");
  const n = items.length;
  const label = currentKey ? inboxTitle(current!, p) : "";
  const decision = items.find((i) => inboxGroup(i) === "now");
  const nextDecision = decision && (() => {
    setFilter("all");
    onSelect(inboxKey(decision));
    requestAnimationFrame(focusSelection);
  });
  const focus = !current ? null
    : current.kind === "task" ? <InboxTask key={currentKey} row={visibleRow(current.row, p.verifiedCards)} title={label} look={inboxLook(current, openRequests(current.row.sessionId)[0])} page={p} onNextDecision={nextDecision} />
    : current.kind === "review" ? <InboxReview key={currentKey} mr={current.mr} look={inboxLook(current)} project={p.projects.find((x) => current.mr.localProjectIds.includes(x.id))} onOpen={open} />
    : <InboxRoutine key={currentKey} proposal={current.proposal} />;

  return (
    <div className="inbox" ref={root} data-focused={(focused && !!current) || undefined}>
      <PageHeader railOnly={p.railOnly} title={n ? "Precisa de você" : `${greeting(p.hour ?? new Date(now).getHours())}! Tudo em dia`}>{p.fromPdd && <PddBack {...p.fromPdd} />}</PageHeader>
      <div className="workspace-frame">
        {n > 0 && (
          <div className="inbox-filters" title={inboxSummary(items)}>
            <button type="button" className="btn btn-quiet btn-small inbox-back" onClick={() => setFocused(false)}><BackIcon />Fila</button>
            <div role="group" aria-label="Filtrar as pendências">
              {INBOX_FILTERS.map(([id, name]) => (
                <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                  {name} <span>{id === "all" ? n : items.filter((i) => inboxGroup(i) === id).length}</span>
                </button>
              ))}
            </div>
            {current && <>
              <span className="inbox-position" aria-live="polite">{`${index + 1} de ${list.length}`}</span>
              <button type="button" className="icon-btn" aria-label="Pendência anterior" data-tip="Anterior (K)" disabled={index === 0} onClick={() => move(-1)}><DropdownIcon /></button>
              <button type="button" className="icon-btn" aria-label="Próxima pendência" data-tip="Próxima (J)" disabled={index === list.length - 1} onClick={() => move(1)}><DropdownIcon /></button>
            </>}
          </div>
        )}
      {p.notice}
      {n === 0 ? (
        <div className="empty inbox-empty">
          <Ponto calm size={72} />
          <h1>Nada esperando por você</h1>
          <p className="muted">{p.working ? `${p.working} ${p.working === 1 ? "tarefa trabalhando" : "tarefas trabalhando"}. ` : ""}Quando alguma tarefa precisar de uma decisão, ela aparece aqui.</p>
          <button type="button" className="btn btn-primary" onClick={p.onBoard}>Ver as tarefas</button>
        </div>
      ) : (
        <>
          {!current ? (
            <div className="empty">
              <h1>Nada neste filtro</h1>
              <p className="muted">Há pendências nos outros filtros.</p>
              <button type="button" className="btn btn-primary" onClick={() => setFilter("all")}>Ver tudo</button>
            </div>
          ) : (
            <div className="inbox-split">
              <ul ref={rows} onScroll={rememberList} className="inbox-list" aria-label="Pendências">
                {list.map((i, index) => {
                  const key = inboxKey(i);
                  const row = i.kind === "task" ? visibleRow(i.row, p.verifiedCards) : null;
                  const request = row ? openRequests(row.sessionId)[0] : undefined;
                  const look = inboxLook(i, request);
                  const reason = row?.reasons[0].kind;
                  const summary = reason === "input" && request?.toolName === "Bash" ? "Autorizar comando"
                    : reason === "input" && request?.toolName === "AskUserQuestion" ? "Responder ao Claude"
                    : row?.reasons[0].kind === "qa" ? row.reasons[0].label : look.label;
                  const project = p.projects.find((x) => (i.kind === "review" ? i.mr.localProjectIds.includes(x.id) : x.id === row?.session.projectId));
                  const title = inboxTitle(i, p);
                  const fact = i.kind === "task" && row === i.row && p.lastFact?.(i.row.sessionId);
                  const group = inboxGroup(i);
                  const heading = filter === "all" && (!index || inboxGroup(list[index - 1]) !== group);
                  // O card (o PDD, no maestro, e o MR, no pedido de um colega) e o projeto por extenso.
                  const cardKey = row && taskKey(row.session);
                  const ref = i.kind === "review" ? `!${i.mr.iid}` : cardKey && (row.session.card || p.cards[cardKey]) ? cardKey : row?.session.kind === "maestro" && row.session.work?.key;
                  const since = row?.since ?? (i.kind === "routine" ? i.proposal.at : undefined);
                  const active = row?.group === 1 && row.session.status === "working";
                  const linked = row && observedCr(p.states[row.sessionId]);
                  const second = row?.reasons[1];
                  const compact = second?.kind === "review" && request?.toolName === "Bash" && linked?.threads?.length
                    ? <><CommentIcon /> {linked.threads.length}</>
                    : second?.kind === "ci" && second.label === "Build falhou" ? "CI falhou" : null;
                  const where = [ref, i.kind === "review" ? i.mr.projectName : project?.name].filter(Boolean).join(" · ");
                  return (
                    <li key={key}>
                      {heading && <h3>{INBOX_FILTERS.find(([id]) => id === group)?.[1]}</h3>}
                      <button type="button" className="inbox-item" data-row={key} data-tone={look.tone} aria-current={key === currentKey} onClick={() => { onSelect(key); setFocused(true); }} onDoubleClick={open}
                        title={[project?.name, title, row?.session.branch, i.kind === "review" && `!${i.mr.iid}`, summary, second?.label, fact && `Último fato: ${fact.text}, ${ago(fact.at, now)}`].filter(Boolean).join(" · ")}>
                        <span className="inbox-tile"><InboxIcon kind={look.icon} /></span>
                        <span className="inbox-item-why"><DecisionLabel label={summary} row={row} compact={compact} />{active && <span className="inbox-running" role="img" aria-label={agentName(row.session) + " trabalhando"}><TaskActivityIcon /></span>}</span>
                        {since != null && <time dateTime={new Date(since).toISOString()}>{ago(since, now)}</time>}
                        <span className="inbox-origin">
                          {ref ? <code>{ref}</code> : linked && <code>{linked.provider === "github" ? "#" : "!"}{linked.number}</code>}
                          <span className="inbox-item-title">{title}</span>
                          {where && <span className="sr-only">{where}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <section className={current.kind === "routine" ? "inbox-focus agenda-proposal" : "inbox-focus"} aria-label={label} tabIndex={-1}
                id={current.kind === "routine" ? "proposal-" + current.proposal.id : undefined}
                aria-busy={current.kind === "routine" ? !!current.proposal.busy : undefined}
                onPointerDownCapture={e => start(e.target)}
                onPointerCancelCapture={() => { gesture.current = null; }}
                onKeyDownCapture={e => {
                  const typing = (e.target as Element).matches("input, textarea");
                  const early = e.key === "Enter" && (e.target as Element).closest(".chat-perm") && !isArmed(shownAt.current, Date.now());
                  if (early || (e.repeat && ["Enter", " ", "Escape"].includes(e.key) && !(e.key === " " && typing))) {
                    e.preventDefault();
                    e.stopPropagation();
                  } else if (e.key === " " && !e.repeat) start(e.target);
                }}
                onKeyUpCapture={e => {
                  const button = (e.target as Element).closest("button");
                  if (e.key === " " && button && !matches(button)) e.preventDefault();
                }}
                onClickCapture={e => {
                  const button = (e.target as Element).closest("button");
                  if (!button) return;
                  const decision = button.matches("[data-act], [data-enter], [data-act-done]") ||
                    button.closest(".feedback-controls, .chat-card-actions") && !button.matches(".chat-link");
                  if (!p.covered && !button.closest("[inert]") && e.detail <= 1 && (e.detail === 0 || matches(button)) &&
                      (!decision || isArmed(shownAt.current, Date.now()))) return;
                  e.preventDefault();
                  e.stopPropagation();
                }}>
                <InboxFooter.Provider value={footer}>
                <div className="inbox-focus-in" ref={body} onScroll={e => {
                  if (position && cause) position.detail = { cause, top: e.currentTarget.scrollTop };
                }}>
                  {focus}
                  <p className="sr-only">
                    <span><kbd>J</kbd> <kbd>K</kbd> próxima e anterior</span>
                    <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> responder</span>
                    {mrUrl && <span><kbd>M</kbd> abrir o {p.request}</span>}
                    {cardUrl && <span><kbd>T</kbd> abrir o card</span>}
                  </p>
                </div>
                </InboxFooter.Provider>
                <footer className="inbox-footer" ref={setFooter} />
              </section>
            </div>
          )}
        </>
      )}
      </div>
    </div>
  );
}
