import { useEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { observedCr, type BuildState, type ChangeState } from "../lib/board";
import type { Step } from "../lib/deliverySteps";
import type { Feedback, FeedbackModes } from "../lib/feedback";
import { ago } from "../lib/glance";
import { taskKey, type MeproCard } from "../lib/mepro";
import { taskTitle } from "../lib/projects";
import { isArmed, openRequests } from "../lib/permissions";
import { greeting, INBOX_FILTERS, inboxGroup, inboxKey, inboxLook, inboxSummary, successor, type InboxGroup, type InboxItem } from "../lib/reviewInbox";
import { isMac } from "../lib/shortcuts";
import type { FeedbackOverride } from "../lib/useFeedback";
import { useNow } from "../lib/useNow";
import type { Project, Session } from "../types";
import type { FeedbackHandler } from "./FeedbackControls";
import { BackIcon, InboxIcon } from "./Icons";
import { InboxReview, InboxRoutine, InboxTask } from "./InboxFocus";
import { Monogram } from "./Monogram";
import { Ponto } from "./Ponto";
import { WindowControls } from "./WindowControls";
import { DecisionLabel } from "./DecisionLabel";

export type InboxProps = {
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
  onStep: (session: Session, step: Step) => void;
  /** Tenta de novo uma tarefa que não abriu. */
  onRetry: (sessionId: string) => void;
  onSeen: (sessionId: string) => void;
  onReview: (reviewId: string) => void;
  onFeedback: (sessionId: string, fb: Feedback) => void;
  onFeedbackAction: FeedbackHandler;
  onBoard: () => void;
};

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
  const [filter, setFilter] = useState<InboxGroup | "all">("all");
  /** Janela estreita: a pendência cobre a fila. */
  const [focused, setFocused] = useState(false);
  const list = filter === "all" ? items : items.filter((i) => inboxGroup(i) === filter);
  const keys = list.map(inboxKey);
  const last = useRef<{ keys: string[]; selected: string | null }>({ keys, selected });
  const currentKey = successor(last.current.keys, keys, selected);
  const current = list.find((i) => inboxKey(i) === currentKey) ?? null;
  const root = useRef<HTMLDivElement>(null);
  const item = () => root.current?.querySelector<HTMLElement>('.inbox-item[aria-current="true"]');
  const focusSelection = () => {
    const row = item();
    const target = row?.getClientRects().length ? row : root.current?.querySelector<HTMLElement>(".inbox-focus");
    target?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const asked = last.current.selected !== selected;
    last.current = { keys, selected };
    // Outra tela pediu uma pendência que o filtro esconde: ela vale mais que o filtro.
    if (asked && selected && !keys.includes(selected) && items.some((i) => inboxKey(i) === selected)) setFilter("all");
    else if (currentKey !== selected) onSelect(currentKey);
  });
  // A resposta tira a linha (e o botão que tinha o foco): o foco vai para a próxima, nunca para uma decisão.
  // O que está na tela para responder: muda com a pendência, com o motivo e com o pedido.
  const asking = current?.kind === "task" ? [currentKey, current.row.reasons[0]?.key, openRequests(current.row.sessionId)[0]?.id, current.row.session.status].join() : currentKey;
  const shownAt = useRef(0);
  useEffect(() => { shownAt.current = Date.now(); }, [asking, focused]);
  const shown = useRef(current);
  useEffect(() => {
    // Lembrete respondido: a agenda leva o foco ao resultado dele, no aviso da página.
    const routine = shown.current?.kind === "routine";
    shown.current = current;
    if (!routine && (!document.activeElement || document.activeElement === document.body)) focusSelection();
    root.current?.querySelector(".inbox-focus")?.scrollTo(0, 0);
    item()?.scrollIntoView({ block: "nearest" });
  }, [currentKey, current?.kind === "task" ? current.row.reasons[0].key : null]);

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
  const cardUrl = session?.card?.url;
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
    if (root.current?.closest("[inert]")) return;
    const t = e.target as HTMLElement | null;
    if (e.defaultPrevented || e.repeat && !/^(j|k|Arrow)/i.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    // Com o foco na lateral, o número não responde uma pendência que a pessoa pode não estar olhando.
    if (t?.closest(".sidebar") && /^[1-9e]$/.test(e.key)) return;
    if (t?.closest("input, textarea, select, [contenteditable]") || document.querySelector(".popover, dialog[open]")) return;
    const pane = root.current?.querySelector(".inbox-focus");
    const click = (el: Element | null | undefined) => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return;
      e.preventDefault();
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

  const n = items.length;
  const label = currentKey ? inboxTitle(current!, p) : "";
  const decision = items.find((i) => inboxGroup(i) === "now");
  const nextDecision = decision && (() => {
    setFilter("all");
    onSelect(inboxKey(decision));
    requestAnimationFrame(focusSelection);
  });
  const focus = !current ? null
    : current.kind === "task" ? <InboxTask key={currentKey} row={current.row} title={label} look={inboxLook(current, openRequests(current.row.sessionId)[0])} page={p} onNextDecision={nextDecision} />
    : current.kind === "review" ? <InboxReview key={currentKey} mr={current.mr} look={inboxLook(current)} project={p.projects.find((x) => current.mr.localProjectIds.includes(x.id))} onOpen={open} />
    : <InboxRoutine key={currentKey} proposal={current.proposal} />;

  return (
    <div className="inbox" ref={root} data-focused={(focused && !!current) || undefined}>
      <header className="inbox-header" data-tauri-drag-region data-mac={(isMac && p.railOnly) || undefined}>
        <Ponto calm={!n} size={32} />
        <div className="inbox-hello" data-tauri-drag-region>
          <h1 data-tauri-drag-region>{n ? "Precisa de você" : `${greeting(p.hour ?? new Date(now).getHours())}! Tudo em dia`}</h1>
        </div>
        {n > 0 && (
          <div className="inbox-filters" title={inboxSummary(items)}>
            <button type="button" className="btn btn-quiet btn-small inbox-back" onClick={() => setFocused(false)}><BackIcon />Fila</button>
            <div role="group" aria-label="Filtrar as pendências">
              {INBOX_FILTERS.map(([id, name]) => (
                <button key={id} type="button" className="btn btn-quiet btn-small" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                  {name} <span>{id === "all" ? n : items.filter((i) => inboxGroup(i) === id).length}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {!isMac && <WindowControls />}
      </header>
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
              <ul className="inbox-list" aria-label="Pendências">
                {list.map((i, index) => {
                  const key = inboxKey(i);
                  const row = i.kind === "task" ? i.row : null;
                  const look = inboxLook(i, row ? openRequests(row.sessionId)[0] : undefined);
                  const project = p.projects.find((x) => (i.kind === "review" ? i.mr.localProjectIds.includes(x.id) : x.id === row?.session.projectId));
                  const title = inboxTitle(i, p);
                  const fact = row && p.lastFact?.(row.sessionId);
                  const group = inboxGroup(i);
                  const heading = filter === "all" && (!index || inboxGroup(list[index - 1]) !== group);
                  // O card (o PDD, no maestro, e o MR, no pedido de um colega) e o projeto por extenso.
                  const cardKey = row && taskKey(row.session);
                  const ref = i.kind === "review" ? `!${i.mr.iid}` : cardKey && (row.session.card || p.cards[cardKey]) ? cardKey : row?.session.kind === "maestro" && row.session.work?.key;
                  const where = [ref, i.kind === "review" ? i.mr.projectName : project?.name].filter(Boolean).join(" · ");
                  return (
                    <li key={key}>
                      {heading && <h3>{INBOX_FILTERS.find(([id]) => id === group)?.[1]}</h3>}
                      <button type="button" className="inbox-item" data-tone={look.tone} aria-current={key === currentKey} onClick={() => { onSelect(key); setFocused(true); }} onDoubleClick={open}
                        title={[project?.name, title, row?.session.branch, i.kind === "review" && `!${i.mr.iid}`, look.label, fact && `Último fato: ${fact.text}, ${ago(fact.at, now)}`].filter(Boolean).join(" · ")}>
                        <span className="inbox-tile"><InboxIcon kind={look.icon} /></span>
                        <span className="inbox-item-title">{title}</span>
                        {row?.since != null && <time dateTime={new Date(row.since).toISOString()}>{ago(row.since, now)}</time>}
                        <span className="inbox-item-why"><DecisionLabel label={look.label} row={row} /></span>
                        {where && <span className="inbox-origin">{project && <Monogram project={project} size={16} />}<span>{where}</span></span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <section className="inbox-focus" aria-label={label} tabIndex={-1}
                // A pendência que acabou de aparecer ainda não foi lida: nem o segundo toque nem o clique duplo respondem.
                onClickCapture={(e) => {
                  if (isArmed(shownAt.current, Date.now()) || !(e.target as Element).closest("[data-act], [data-act-done], [data-enter], .feedback-controls")) return;
                  e.preventDefault();
                  e.stopPropagation();
                }}>
                <div className="inbox-focus-in">
                  {focus}
                  <p className="inbox-keys">
                    <span><kbd>J</kbd> <kbd>K</kbd> próxima e anterior</span>
                    <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> responder</span>
                    {mrUrl && <span><kbd>M</kbd> abrir o {p.request}</span>}
                    {cardUrl && <span><kbd>T</kbd> abrir o card</span>}
                  </p>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
