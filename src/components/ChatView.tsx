import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "../lib/diagnostics";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open } from "@tauri-apps/plugin-dialog";
import type { ReactNode } from "react";
import type { Session } from "../types";
import { changeDraft, draftMessage, giveBack, PARTIAL, readDraft, watchDraft, type Attachment } from "../lib/chatDraft";
import {
  describeChatTool,
  describeTool,
  groupTools,
  completedTools,
  filterSlash,
  historyMarks,
  latestTodos,
  attachmentRef,
  cycleTo,
  isFindKey,
  pasteImages,
  screenMode,
  withAttachments,
  parseTerminalPrompt,
  hasTrustCue,
  isModelSwitch,
  promptReply,
  pendingTool,
  sentMessage,
  speechStarts,
  slashItems,
  toolActivity,
  toolDetail,
  type ChatItem,
  type HistoryMark,
  type SlashItem,
  type TerminalPrompt,
  type ToolCall,
  type ToolGroup,
} from "../lib/chat";
import { useChatItems, useQueued } from "../lib/chatStore";
import { newsLines } from "../lib/maestroNews";
import { splitTags } from "../lib/projects";
import { approvalToolId, closeRequest, mayTakeFocus, receiptMap, respond, trackTerminalPrompt, useReceipts, useRequests, useHookPrompt, type Decision, type PromptWatch } from "../lib/permissions";
import { PermissionCard } from "./PermissionCard";
import { ModeMenu } from "./ModeMenu";
import { activeCommand, toolRows, localTests, localFailure, commandError, isTestCommand } from "../lib/chatPresentation";
import { ChatFind } from "./ChatFind";
import { ModelMenu } from "./ModelMenu";
import { MaestroFace } from "./PddPage";
import { Brand, MeMark } from "./Brand";
import { Markdown } from "./Markdown";
import { terminalScreen, terminalSuggestion } from "../lib/terminals";
import { useFileDrop } from "../lib/drop";
import { NestIcon, FailIcon, DiffIcon, HistoryIcon, SearchIcon, AttentionIcon, BellIcon, PassIcon, ForwardIcon, ChevronIcon, OutboxIcon, CloseIcon, FileIcon, PlusIcon, SendIcon, StopIcon, TerminalIcon, TodoIcon, ToolIcon } from "./Icons";

type Props = {
  session: Session;
  /** A aba está na tela, no modo chat. */
  active: boolean;
  /** Manda uma mensagem ou comando ao Claude (o app digita no terminal). */
  /** `false`: nada chegou ao terminal; o campo recebe o texto de volta. */
  onSend: (text: string) => Promise<boolean | "uncertain">;
  /** Teclas cruas para o terminal (ex.: "1" no menu de aprovação, Esc para parar). */
  onKeys: (data: string) => void;
  onShowTerminal: () => void;
  /** Abre um arquivo (relativo à pasta da sessão) no editor do app. */
  onOpenFile: (path: string, diff: boolean) => void;
  onChanges: () => void;
  /** Comando de uma linha ao Claude (ex.: "/model opus"), como o menu do topo da aba manda. */
  onCommand?: (command: string) => void;
  /** Modo lido no rodapé do terminal, diferente do guardado na sessão. */
  onMode: (mode: string) => void;
  /** Conversa do maestro, no centro da página do PDD. */
  maestro?: MaestroChat;
};

export type MaestroChat = {
  /** Controles ao lado do modo de permissão. */
  tools: ReactNode;
  /** A tarefa que uma mensagem do maestro cita. */
  find: (ref: string) => { id: string; title: string; key: string | null } | null;
  onOpen: (id: string) => void;
};
const Maestro = createContext<MaestroChat | undefined>(undefined);

/** Comandos e skills do projeto, lidos uma vez por pasta. */
const commandsCache = new Map<string, Promise<SlashItem[]>>();
function loadSlash(cwd: string): Promise<SlashItem[]> {
  let p = commandsCache.get(cwd);
  if (!p) {
    p = invoke<{ name: string; description: string; scope: string }[]>("chat_commands", { cwd })
      .catch(() => [])
      .then(slashItems);
    commandsCache.set(cwd, p);
  }
  return p;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function ChatView({ session, active, onSend, onKeys, onShowTerminal, onOpenFile, onChanges, onCommand, onMode, maestro }: Props) {
  const items = useChatItems(session.id);
  const queued = useQueued(session.id);
  const [slash, setSlash] = useState<SlashItem[]>([]);
  useEffect(() => {
    let live = true;
    loadSlash(session.cwd).then((s) => live && setSlash(s));
    return () => {
      live = false;
    };
  }, [session.cwd]);

  // Pedidos segurados pelo app (hook): um cartão por vez, no lugar do campo de mensagem.
  const requests = useRequests(session.id);
  const req = requests[0] ?? null;

  // Menu de aprovação/pergunta lido da tela do terminal enquanto o Claude espera.
  // Com um cartão aberto, a leitura também vê quando a pessoa respondeu no
  // terminal (a caixa sumiu) antes do resultado chegar: o cartão fecha.
  const [prompt, setPrompt] = useState<TerminalPrompt | null>(null);
  const [trustHint, setTrustHint] = useState(false);
  // Sugestão de resposta do Claude Code (texto em cinza na caixa do terminal).
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const hookPrompt = useHookPrompt(session.id);
  const waiting = session.status === "input";
  // Pasta nova: o Claude Code pergunta se confia nela antes de qualquer hook,
  // com a aba ainda parada. A tela também é lida nesse estado.
  const idle = session.status === "idle";
  // A troca de modelo pergunta com a rodada já encerrada, também sem hook.
  const resting = idle || session.status === "finished" || session.status === "error";
  const reqId = req?.id ?? null;
  useEffect(() => {
    if ((!waiting && !resting && reqId == null) || !active) {
      setPrompt(null);
      setTrustHint(false);
      setSuggestion(null);
      return;
    }
    let watch: PromptWatch | null = null;
    const read = () => {
      const screen = terminalScreen(session.id);
      setTrustHint(hasTrustCue(screen));
      setSuggestion(idle ? terminalSuggestion(session.id) : null);
      const next = parseTerminalPrompt(screen);
      setPrompt((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      if (reqId == null) return;
      watch = trackTerminalPrompt(watch, reqId, next != null);
      if (watch.answered) {
        closeRequest(reqId);
        invoke("permission_release", { id: reqId }).catch(() => {});
      }
    };
    read();
    const t = window.setInterval(read, 400);
    return () => window.clearInterval(t);
  }, [waiting, idle, resting, active, session.id, reqId]);

  // Modo de permissão lido no rodapé do terminal: o chip mostra o que o
  // terminal confirma (inclusive um Shift+Tab dado na visão terminal).
  const modeRef = useRef(session.permissionMode);
  modeRef.current = session.permissionMode;
  useEffect(() => {
    if (!active) return;
    const read = () => {
      const m = screenMode(terminalScreen(session.id));
      if (m && m !== modeRef.current) onMode(m);
    };
    read();
    const t = window.setInterval(read, 400);
    return () => window.clearInterval(t);
  }, [active, session.id]);

  const trust = idle && trustHint;
  const switching = resting && isModelSwitch(prompt);
  const asking = waiting || trust || switching;
  const pending = useMemo(() => pendingTool(items), [items]);
  const approvalId = useMemo(() => approvalToolId(items, requests), [items, requests]);
  const runningId = session.status === "working" && !requests.length && !hookPrompt &&
    (pending?.name !== "Bash" || activeCommand(pending, session)) ? pending?.id : undefined;
  const todos = useMemo(() => maestro ? latestTodos(items) : null, [items, !!maestro]);
  const starts = useMemo(() => speechStarts(items), [items]);

  const receipts = useReceipts(session.id);
  const receiptsById = useMemo(() => receiptMap(receipts, items), [receipts, items]);
  const live = !maestro && !!onChanges && !!runningId && pending?.name === "Bash" && !receiptsById.has(runningId);
  const stop = useCallback(() => onKeys("\x1b"), [onKeys]);
  const activity = useMemo(() => ({
    approvalId, runningId, stop: live ? stop : undefined, subagents: session.subagents,
  }), [approvalId, runningId, live, stop, session.subagents]);
  // Última tecla no campo de mensagem: quem está digitando não perde o foco para um cartão.
  const lastKeyAt = useRef(0);
  const dock = useRef<HTMLDivElement>(null);
  const previous = useRef({ active, req });
  useEffect(() => {
    // Só a chegada de um pedido com o Chat já à vista pode transferir o foco.
    // Voltar do editor recria o cartão, mas o pedido já existia.
    const arrived = previous.current.active && active && req && previous.current.req !== req;
    previous.current = { active, req };
    if (!arrived || dock.current?.closest("[inert]") || document.querySelector("dialog[open], [role=dialog], [role=alertdialog], .popover")) return;
    const el = document.activeElement as HTMLElement | null;
    if (el?.closest(".session-side, .task-details-btn, .focus-rest")) return;
    const editableElsewhere = !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (mayTakeFocus({ active, lastKeyAt: lastKeyAt.current, now: Date.now(), editableElsewhere }))
      dock.current?.querySelector<HTMLElement>(".chat-perm")?.focus();
  }, [active, req]);
  const answer = (d: Decision) => {
    if (req) respond(req, d);
  };

  // Rola até o fim quando chega coisa nova, a não ser que a pessoa tenha subido.
  const scrollRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  const [finding, setFinding] = useState(false);
  const marks = useMemo(() => historyMarks(items), [items]);
  const [currentQ, setCurrentQ] = useState<string | null>(null);
  const jumped = useRef(false);
  // Pergunta "na tela": a última cujo topo já passou de um terço da altura visível
  // (no fim da conversa, a última visível, que nunca chegaria a esse terço).
  const findCurrent = () => {
    const el = scrollRef.current;
    if (!el || marks.length < 2) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
    const line = el.getBoundingClientRect().top + (atBottom ? el.clientHeight : el.clientHeight / 3);
    let cur = marks[0].key;
    for (const q of el.querySelectorAll<HTMLElement>("[data-q]")) {
      if (q.getBoundingClientRect().top <= line) cur = q.dataset.q!;
      else break;
    }
    setCurrentQ(cur);
  };
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const end = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stick.current = end;
    setAtEnd(end);
    // A rolagem que o clique num tracinho causou mantém a pergunta clicada.
    if (jumped.current) jumped.current = false;
    else findCurrent();
  };
  const goTo = (key: string) => {
    const el = scrollRef.current;
    const q = el?.querySelector<HTMLElement>(`[data-q="${CSS.escape(key)}"]`);
    if (!el || !q) return;
    const before = el.scrollTop;
    el.scrollTop += q.getBoundingClientRect().top - el.getBoundingClientRect().top - 16;
    jumped.current = el.scrollTop !== before;
    setCurrentQ(key);
  };
  const toEnd = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    // A search hit can be inside the 48 px follow threshold.
    if (!finding && stick.current) toEnd();
    findCurrent();
  }, [items, queued, prompt, session.status, active, req?.id]);

  // Links das mensagens abrem no navegador.
  const onClick = useCallback((e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a[data-external]");
    if (a) {
      e.preventDefault();
      openUrl(a.getAttribute("href")!).catch(() => {});
    }
  }, []);

  const working = session.status === "working";

  // Ctrl+F na visão chat: a busca da conversa, no lugar da busca do WebView.
  const returnTo = useRef<HTMLElement | null>(null);
  const openFind = () => {
    if (finding) {
      scrollRef.current?.parentElement?.querySelector<HTMLInputElement>(".chat-find input")?.focus();
      return;
    }
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFinding(true);
  };
  const closeFind = () => {
    setFinding(false);
    const el = returnTo.current;
    if (active && el?.isConnected && !el.closest("[inert], .chat-perm")) el.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!active) {
      setFinding(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (isFindKey(e) && !scrollRef.current?.closest("[inert]") && !document.querySelector("dialog[open], [role=dialog], [role=alertdialog], .popover") &&
          !(e.target as Element | null)?.closest?.(".session-side, .session-editor, .xterm")) {
        e.preventDefault();
        openFind();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, finding]);

  return (
    <Maestro.Provider value={maestro}>
    <div className="chat" data-maestro={!!maestro || undefined} onClick={onClick}>
      <div className="chat-main">
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat-col">
          {items.length === 0 && !working && !req && (
            <div className="chat-empty">
              <p>A conversa aparece aqui assim que o Claude começar.</p>
              <p className="muted small">É o mesmo Claude do terminal: dá para trocar entre as duas visões a qualquer momento.</p>
            </div>
          )}
          {items.map((it, i) => (
            <Item key={it.key} item={it} face={starts.has(it.key)} onChanges={maestro ? undefined : onChanges} finding={finding} opening={!!maestro && i === 0} root={session.cwd} activity={activity} receipts={receiptsById} onOpenFile={onOpenFile} />
          ))}
          {asking && !req && <PromptCard sessionId={session.id} prompt={hookPrompt && !switching ? null : prompt} tool={trust || switching ? null : pending} trust={trust} root={session.cwd} onKeys={onKeys} onShowTerminal={onShowTerminal} />}
          {!live && <StatusRow session={session} onStop={stop} onShowTerminal={onShowTerminal} />}
        </div>
      </div>
      {marks.length >= 2 && <ChatHistory marks={marks} current={currentQ} onGo={goTo} />}
      {finding && <ChatFind root={scrollRef.current?.querySelector<HTMLElement>(".chat-col") ?? null} version={items} queue={queueRef} queued={queued} onClose={closeFind} />}
      {!atEnd && (
        <button type="button" className="chat-to-end btn btn-primary btn-small" onClick={toEnd}>
          Ir para o fim
        </button>
      )}
      </div>
      <div ref={dock} className="chat-dock" onKeyDownCapture={() => (lastKeyAt.current = Date.now())}>
        {todos && todos.length > 0 && <TodoDock todos={todos} />}
        {session.status !== "exited" && queued.length > 0 && (
          <div ref={queueRef} className="chat-queue" role="region" aria-label="Mensagens na fila">
            <strong><OutboxIcon /> Na fila <span>{queued.length}</span></strong>
            {queued.map((q, i) => <div data-queued key={i}>{q.text}</div>)}
          </div>
        )}
        {req ? (
          <PermissionCard task={maestro ? undefined : { branch: session.branch, onChanges }} req={req} more={requests.length - 1} root={session.cwd} active={active} onAnswer={answer} onShowTerminal={onShowTerminal} />
        ) : (
          <Composer
            session={session}
            active={active}
            slash={slash}
            asking={asking}
            working={working}
            navigation={!maestro && <>
              {marks.length >= 2 && <button type="button" className="chat-icon-btn" aria-label="Ir para um pedido" data-tip="Ir para um pedido"
                onClick={() => {
                  const nav = scrollRef.current?.parentElement?.querySelector("nav.chat-history");
                  (nav?.querySelector<HTMLElement>("[aria-current]") ?? nav?.querySelector("button"))?.focus();
                }}><HistoryIcon /></button>}
              <button type="button" className="chat-icon-btn" aria-label="Buscar nesta conversa" data-tip="Buscar nesta conversa (Ctrl+F)" onClick={openFind}><SearchIcon /></button>
            </>}
            suggestion={suggestion}
            onSend={onSend}
            onKeys={onKeys}
            onCommand={onCommand}
            maestro={maestro}
          />
        )}
      </div>
    </div>
    </Maestro.Provider>
  );
}

/** Tracinhos à direita, um por pergunta: prévia ao passar o mouse, clique rola até ela. */
function ChatHistory({ marks, current, onGo }: { marks: HistoryMark[]; current: string | null; onGo: (key: string) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const active = el?.querySelector<HTMLElement>("[aria-current]");
    if (el && active && !el.contains(document.activeElement) && el.scrollHeight > el.clientHeight)
      el.scrollTop = active.offsetTop - el.clientHeight / 2;
  }, [current, marks.length]);
  return (
    <nav className="chat-history" aria-label="Histórico da conversa" onKeyDown={e => {
      const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
      const i = buttons.indexOf(e.target as HTMLButtonElement);
      if (i < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
      const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
        : e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : null;
      if (next === null) return;
      e.preventDefault();
      buttons[next]?.focus();
    }}>
      <div ref={list} className="chat-history-list">
        {marks.map((m, index) => (
          <button key={m.key} type="button" className="chat-history-mark" aria-label={`Ir ao pedido ${index + 1} — ${m.question}`} tabIndex={m.key === (current ?? marks[0].key) ? 0 : -1} aria-current={m.key === current || undefined} onClick={() => onGo(m.key)}>
            <span className="chat-history-line" aria-hidden="true" />
            <span className="chat-history-card" aria-hidden="true">
              <span className="chat-history-q">{m.question}</span>
              {m.answer && <span className="chat-history-a">{m.answer}</span>}
            </span>
          </button>
        ))}
      </div>
    </nav>
  );
}

// ---------- Itens da conversa ----------

type Receipts = Map<string, string>;
type ToolActivity = {
  approvalId: string | null;
  runningId: string | undefined;
  stop?: () => void;
  subagents?: number;
};

/** Linhas a partir das quais o primeiro pedido do maestro (o texto do modelo) entra recolhido. */
const LONG_OPENING = 8;

const chatTime = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

function Byline({ timestamp, user }: { timestamp?: string; user?: boolean }) {
  const time = timestamp ? Date.parse(timestamp) : NaN;
  return <div className="chat-byline">
    {user ? "Você" : <><span className="session-star" aria-hidden="true">✳</span> Claude</>}
    {Number.isFinite(time) && <time dateTime={timestamp}>{chatTime.format(time)}</time>}
  </div>;
}

type ItemProps = {
  item: ChatItem;
  face?: boolean;
  opening?: boolean;
  root: string;
  activity: ToolActivity;
  receipts: Receipts;
  onOpenFile: Props["onOpenFile"];
  onChanges?: Props["onChanges"];
  finding: boolean;
};

const Item = memo(function Item({ item, face, opening, root, activity, receipts, onOpenFile, onChanges, finding }: ItemProps) {
  switch (item.kind) {
    case "user": {
      const news = newsLines(item.text);
      if (news) return <ul className="chat-news" data-q={item.key}>{news.map((text, i) => <li key={i}><BellIcon /><span>{text}</span></li>)}</ul>;
      if (opening && item.text.split("\n").length > LONG_OPENING)
        return <details className="chat-opening" data-q={item.key}><summary>Primeiro pedido ao maestro</summary><div className="chat-user-text">{item.text}</div></details>;
      return (
        <div className="chat-user" data-q={item.key}>
          {onChanges && <Byline user timestamp={item.timestamp} />}
          {item.text && <div className="chat-user-text">{item.text}</div>}
          {item.images > 0 && <div className="muted small">{item.images === 1 ? "1 imagem" : `${item.images} imagens`}</div>}
        </div>
      );
    }
    case "assistant":
      if (onChanges && face) return <div className="chat-speech"><Byline timestamp={item.timestamp} /><Markdown text={item.text} /></div>;
      return face ? <MaestroFace><Markdown text={item.text} /></MaestroFace> : <Markdown text={item.text} />;
    case "thinking":
      return (
        <details className="chat-thinking">
          <summary>Pensou</summary>
          <div className="chat-thinking-text">{item.text}</div>
        </details>
      );
    case "tools":
      return <ToolBatch item={item} root={root} activity={activity} receipts={receipts} onOpenFile={onOpenFile} onChanges={onChanges} finding={finding} />;
    case "command":
      return (
        <div className="chat-command mono">
          {item.name === "!" ? `! ${item.args}` : `${item.name}${item.args ? " " + item.args : ""}`}
        </div>
      );
    case "output":
      return <pre className={`chat-output${item.error ? " chat-output-error" : ""}`}>{item.text}</pre>;
    case "notice":
      return (
        <div className="chat-notice" role="separator">
          <span>{item.text}</span>
        </div>
      );
  }
});

function ToolBatch({ item, root, activity, receipts, onOpenFile, onChanges, finding }: Omit<ItemProps, "item"> & { item: Extract<ChatItem, { kind: "tools" }> }) {
  // Se o hook reconheceu este pedido, o cartão já mostra seu conteúdo.
  const tools = onChanges && activity.approvalId
    ? item.tools.filter(t => t.id !== activity.approvalId || receipts.has(t.id))
    : item.tools;
  const whole = onChanges && !tools.some(t => receipts.has(t.id)) && completedTools(tools);
  const rows = !onChanges || whole ? [tools] : toolRows(tools, receipts);
  return rows.map(row => <ToolBlock key={row[0]?.id} tools={row} root={root} activity={activity}
    receipts={receipts} onOpenFile={onOpenFile} onChanges={onChanges} finding={finding} />);
}

function ToolBlock({ tools, root, activity, receipts, onOpenFile, onChanges, finding }: Omit<ItemProps, "item"> & { tools: ToolCall[] }) {
  const [expanded, setExpanded] = useState(false);
  const summary = onChanges && !tools.some(t => receipts.has(t.id)) ? completedTools(tools) : null;
  const open = expanded || finding;
  return <>
    {summary?.label && <div className="chat-batch">
      <button type="button" className={summary.tests ? "chat-files-toggle" : "chat-batch-toggle"} aria-expanded={open} onClick={() => setExpanded(!expanded)} disabled={finding}>
        {summary.edited && <DiffIcon />}{summary.label}<ChevronIcon open={open} />
      </button>
      {summary.edited && <button type="button" className="chat-link" onClick={onChanges}>Ver alterações <ForwardIcon /></button>}
    </div>}
    {summary?.tests && <button type="button" className="chat-batch-toggle chat-local-result" aria-expanded={open}
      onClick={() => setExpanded(!expanded)} disabled={finding}>
      <PassIcon />{summary.tests} localmente<ChevronIcon open={open} />
    </button>}
    {(!summary || open) && <div className="chat-tools">
      {groupTools(tools).map((g) =>
        g.kind === "explore" ? (
          <ExploreRow finding={finding} key={g.key} group={g} root={root} activity={activity} receipts={receipts} onOpenFile={onOpenFile} />
        ) : sentMessage(g.tool) ? (
          <SentRow key={g.key} tool={g.tool} finding={finding} awaiting={g.tool.id === activity.approvalId && !receipts.get(g.tool.id)} receipt={receipts.get(g.tool.id)} />
        ) : (
          <ToolRow key={g.key} tool={g.tool} root={root} activity={activity} finding={finding} compact={!!onChanges && !summary} receipt={receipts.get(g.tool.id)} onOpenFile={onOpenFile} />
        ),
      )}
    </div>}
  </>;
}

/** Recado que o agente mandou a outra tarefa: para quem, o texto e se chegou. */
function SentRow({ tool, finding, awaiting, receipt }: { tool: ToolCall; finding: boolean; awaiting: boolean; receipt?: string }) {
  const maestro = useContext(Maestro);
  const { to, text } = sentMessage(tool)!;
  const target = maestro?.find(to);
  const [expanded, setExpanded] = useState(false);
  const failed = tool.result?.error || receipt?.startsWith("recusado");
  const state = failed ? `Não foi enviada${tool.result?.text ? `: ${tool.result.text}` : receipt ? `: ${receipt}` : ""}` : awaiting ? "Espera a sua autorização" : !tool.result ? "Enviando…" : null;
  // No Maestro do PDD o recado entregue vira uma linha. O que espera ou falhou fica aberto, com o motivo.
  const name = target ? splitTags(target.title).name : to;
  const folds = !!maestro && !!tool.result && !failed && !awaiting;
  const open = !folds || expanded || finding;
  const head = folds && (
    <button type="button" className="chat-sent-head" aria-expanded={open} disabled={finding} title={target?.title ?? to} onClick={() => setExpanded(!expanded)}>
      <NestIcon /><span>Contexto enviado a {name}{target?.key && ` · ${target.key}`}</span><ChevronIcon open={open} />
    </button>
  );
  if (!open) return <div className="chat-sent" data-folded>{head}</div>;
  return (
    <div className="chat-sent" data-failed={failed || undefined}>
      {head}
      <p className="chat-sent-to">
        <OutboxIcon /> <span>{maestro ? "Maestro para" : "Mensagem para"}</span>
        {target ? <button type="button" className="link-btn" title={target.title} onClick={() => maestro!.onOpen(target.id)}>{target.title}</button> : <b>{to}</b>}
        {target?.key && <span className="mono">{target.key}</span>}
      </p>
      <p className="chat-sent-text">{text}</p>
      {state && <p className="chat-sent-state">{state}</p>}
    </div>
  );
}

/** Leituras e buscas seguidas numa linha recolhida ("Explorou 3 arquivos, 1 busca"). */
function ExploreRow({ group, root, activity, receipts, onOpenFile, finding }: { finding: boolean; group: Extract<ToolGroup, { kind: "explore" }>; root: string; activity: ToolActivity; receipts: Receipts; onOpenFile: Props["onOpenFile"] }) {
  const [expanded, setOpen] = useState(false);
  const open = expanded || finding;
  const running = group.tools.some((t) => t.id === activity.runningId && !t.result);
  return (
    <div className="chat-explore">
      <button type="button" className="chat-explore-head" disabled={finding} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <SearchIcon />{group.label}
        {running && <span className="prep-spinner" aria-label="Rodando" />}
        <ChevronIcon open={open} />
      </button>
      {open && (
        <div className="chat-explore-list">
          {group.tools.map((t) => (
            <ToolRow key={t.id} tool={t} root={root} activity={activity} receipt={receipts.get(t.id)} onOpenFile={onOpenFile} />
          ))}
        </div>
      )}
    </div>
  );
}

function ToolRow({ tool, root, activity, receipt, onOpenFile, compact, finding }: { compact?: boolean; finding?: boolean; tool: ToolCall; root: string; activity: ToolActivity; receipt?: string; onOpenFile: Props["onOpenFile"] }) {
  const [open, setOpen] = useState(false);
  const awaiting = tool.id === activity.approvalId && !receipt;
  const running = tool.id === activity.runningId && !receipt?.startsWith("recusado");
  const v = describeChatTool(tool, root, awaiting, receipt);
  const detail = open ? toolDetail(tool) : "";
  const result = tool.result;
  const isEdit = v.icon === "edit";
  const local = !receipt && localTests(tool);
  const live = running && activity.stop;
  if (compact && tool.name === "Bash" && !receipt && !awaiting && (live || result?.error || local)) {
    const summary = live ? (isTestCommand(String(tool.input.command)) ? "Executando os testes" : "Executando comando")
      : local || localFailure(tool);
    const expanded = open || !!finding;
    return <div className={live ? "chat-run" : local ? "chat-success" : "chat-failure"}>
      <div className="chat-outcome">
        <button type="button" aria-expanded={expanded} disabled={finding} onClick={() => setOpen(!open)}>
          {live ? <span className="chat-running-bars" aria-hidden="true" /> : local ? <PassIcon /> : <FailIcon />}
          {summary || commandError(tool)}
          {!summary && v.target && !finding && <span className="chat-tool-target mono" title={v.target}>{v.target}</span>}
          <ChevronIcon open={expanded} />
        </button>
        {live && <>
          {!!activity.subagents && <span>{activity.subagents} subagente{activity.subagents > 1 ? "s" : ""}</span>}
          <button type="button" className="chat-link" onClick={live}>Parar</button>
        </>}
      </div>
      {expanded && <div className="chat-tool-body">
        <pre className="chat-pre">{toolDetail(tool)}</pre>
        {result?.text && <pre className={result.error ? "chat-pre chat-output-error" : "chat-pre"}>{result.text}</pre>}
      </div>}
    </div>;
  }
  const label = v.verb;
  return (
    <div className={`chat-tool${open ? " open" : ""}`}>
      <div className="chat-tool-row">
        <button type="button" className="chat-tool-main" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="chat-tool-icon">
            <ToolIcon kind={v.icon} />
          </span>
          <span className="chat-tool-verb" data-awaiting={awaiting || undefined} data-local={local ? "passed" : undefined}>{label}</span>
          {v.target && <span className={`chat-tool-target${v.mono ? " mono" : ""}`}>{v.target}</span>}
          {v.added !== undefined && <span className="chat-add">+{v.added}</span>}
          {v.removed !== undefined && <span className="chat-del">−{v.removed}</span>}
        </button>
        <span className="chat-tool-end">
          {running && !result && <span className="prep-spinner" aria-label="Rodando" />}
          {receipt && (
            <span className="chat-receipt" data-denied={receipt.startsWith("recusado") || undefined} title={receipt}>
              {receipt}
            </span>
          )}
          {result?.error && !receipt?.startsWith("recusado") && <span className="chat-tool-error">erro</span>}
          {v.file !== undefined && (
            <button type="button" className="chat-link" onClick={() => onOpenFile(v.file!, isEdit)}>
              {isEdit ? "ver diferença" : "abrir"}
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className="chat-tool-body">
          {detail && <pre className="chat-pre">{detail}</pre>}
          {result?.text && <pre className={`chat-pre chat-pre-result${result.error ? " chat-output-error" : ""}`}>{result.text}</pre>}
          {!detail && !result?.text && <div className="muted small">Sem detalhes.</div>}
        </div>
      )}
    </div>
  );
}

// ---------- Aprovação e estado ----------

function PromptCard({ sessionId, prompt, tool, trust, root, onKeys, onShowTerminal }: { sessionId: string; prompt: TerminalPrompt | null; tool: ToolCall | null; trust?: boolean; root: string; onKeys: Props["onKeys"]; onShowTerminal: () => void }) {
  const v = tool ? describeTool(tool, root) : null;
  const detail = tool ? toolDetail(tool) : "";
  const question = tool?.name === "AskUserQuestion" || tool?.name === "ExitPlanMode";
  const sent = useRef<TerminalPrompt | null>(null);
  const switching = isModelSwitch(prompt);
  const title = trust ? "Confiar nesta pasta?" : switching ? "Trocar de modelo?" : promptTitle(tool, v);
  const [full, setFull] = useState(false);
  const lines = detail.split("\n");
  const long = lines.length > 14;
  return (
    <div className="chat-card" role="group" aria-label={title}>
      <div className="chat-card-title">
        <AttentionIcon /> {title}
      </div>
      {v && v.target && !question && v.icon !== "run" && <div className={`chat-card-target${v.mono ? " mono" : ""}`}>{v.target}</div>}
      {detail && tool?.name !== "AskUserQuestion" && (
        <>
          {tool?.name === "ExitPlanMode" ? (
            <div className="chat-card-plan">
              <Markdown text={full || !long ? detail : lines.slice(0, 14).join("\n")} />
            </div>
          ) : (
            <pre className="chat-pre">{full || !long ? detail : lines.slice(0, 14).join("\n")}</pre>
          )}
          {long && (
            <button type="button" className="chat-link" onClick={() => setFull((f) => !f)}>
              {full ? "Mostrar menos" : `Mostrar tudo (${lines.length} linhas)`}
            </button>
          )}
        </>
      )}
      {trust ? (
        <div className="chat-card-question">
          É a primeira vez que o Claude Code abre nesta pasta. Ele só começa, e só lê o seu primeiro pedido, depois que você confirmar que confia nos arquivos dela.
          <div className="chat-card-target mono">{root}</div>
        </div>
      ) : switching ? (
        <div className="chat-card-question">O novo modelo precisa reler a conversa inteira. A próxima resposta vai demorar mais e gastar mais tokens.</div>
      ) : (
        prompt?.question && (tool?.name === "AskUserQuestion" || !tool) && <div className="chat-card-question">{prompt.question}</div>
      )}
      {prompt ? (
        <div className="chat-card-actions">
          {prompt.options.map((o, i) => (
            <button
              key={o.key}
              type="button"
              className={`btn btn-small ${i === 0 ? "btn-accent" : "btn-primary"}`}
              onClick={() => {
                if (sent.current === prompt) return;
                const data = promptReply(prompt, o.key, terminalScreen(sessionId));
                if (data === null) return onShowTerminal();
                sent.current = prompt;
                onKeys(data);
              }}
              data-tip={o.label !== o.original ? o.original : undefined}
            >
              {o.label}
              {!o.send && <kbd>{o.key}</kbd>}
            </button>
          ))}
          <span className="spacer" />
          <button type="button" className="chat-link" onClick={onShowTerminal}>
            Ver no terminal
          </button>
        </div>
      ) : (
        <div className="chat-card-actions">
          <span className="muted small">Confira o pedido e responda no terminal.</span>
          <span className="spacer" />
          <button type="button" className="btn btn-small btn-primary" onClick={onShowTerminal}>
            <TerminalIcon /> Abrir o terminal
          </button>
        </div>
      )}
    </div>
  );
}

function promptTitle(tool: ToolCall | null, v: ReturnType<typeof describeTool> | null): string {
  if (!tool || !v) return "O Claude está esperando você";
  switch (tool.name) {
    case "AskUserQuestion":
      return "O Claude tem uma pergunta";
    case "ExitPlanMode":
      return "O Claude terminou o plano";
    case "Bash":
      return "O Claude quer rodar um comando";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "O Claude quer editar um arquivo";
    case "Write":
      return "O Claude quer escrever um arquivo";
    case "WebFetch":
      return "O Claude quer abrir um site";
    case "WebSearch":
      return "O Claude quer pesquisar na web";
  }
  if (v.icon === "mcp") return `O Claude quer usar ${v.verb}: ${v.target}`;
  return `O Claude quer usar ${tool.name}`;
}

function StatusRow({ session, onStop, onShowTerminal }: { session: Session; onStop: () => void; onShowTerminal: () => void }) {
  if (session.status === "working") {
    const tool = toolActivity(session.tool);
    return (
      <div className="chat-status">
        <span className="prep-spinner" aria-hidden="true" />
        <span>
          Trabalhando{tool ? ` · ${tool}` : ""}
          {session.subagents ? ` · ${session.subagents} subagente${session.subagents > 1 ? "s" : ""}` : ""}
        </span>
        <button type="button" className="chat-link" onClick={onStop}>
          Parar
        </button>
      </div>
    );
  }
  if (session.status === "error")
    return (
      <div className="chat-status chat-status-error" role="alert">
        {session.error ?? "A rodada parou com erro."}
      </div>
    );
  if (session.status === "exited")
    return (
      <div className="chat-status">
        O Claude saiu desta sessão.
        <button type="button" className="chat-link" onClick={onShowTerminal}>
          Ver o terminal
        </button>
      </div>
    );
  return null;
}

function TodoDock({ todos }: { todos: { content: string; status: string; activeForm?: string }[] }) {
  const [open, setOpen] = useState(false);
  const done = todos.filter((t) => t.status === "completed").length;
  const current = todos.find((t) => t.status === "in_progress");
  if (done === todos.length && !open) return null;
  return (
    <div className="chat-todos">
      <button type="button" className="chat-todos-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <TodoIcon />
        <span>
          Plano {done}/{todos.length}
        </span>
        {current && !open && <span className="muted chat-todos-current">{current.activeForm ?? current.content}</span>}
        <span className="spacer" />
        <ChevronIcon open={open} />
      </button>
      {open && (
        <ul className="chat-todos-list">
          {todos.map((t, i) => (
            <li key={i} data-status={t.status}>
              {t.content}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- Caixa de mensagem ----------

type Menu = { kind: "slash"; items: SlashItem[]; index: number } | { kind: "file"; items: string[]; index: number; start: number } | null;

function Composer({
  session,
  active,
  slash,
  asking,
  working,
  navigation,
  suggestion,
  onSend,
  onKeys,
  onCommand,
  maestro,
}: {
  session: Session;
  active: boolean;
  slash: SlashItem[];
  asking: boolean;
  working: boolean;
  navigation: ReactNode;
  suggestion: string | null;
  onSend: Props["onSend"];
  onKeys: Props["onKeys"];
  onCommand: Props["onCommand"];
  maestro?: MaestroChat;
}) {
  // Sem o Claude, o terminal é um shell e o texto rodaria como comando. O rascunho fica no campo.
  const exited = session.status === "exited";
  const locked = asking || exited;
  const draft = useSyncExternalStore(useCallback((tell) => watchDraft(session.id, tell), [session.id]), () => readDraft(session.id));
  const { text, refs, files } = draft;
  const setText = (t: string) => changeDraft(session.id, (d) => ({ ...d, text: t, notice: undefined }));
  const updateFiles = (f: (prev: Attachment[]) => Attachment[]) => changeDraft(session.id, (d) => ({ ...d, files: f(d.files) }));
  const addFile = (a: Attachment) => updateFiles((prev) => (prev.some((x) => x.path === a.path) ? prev : [...prev, a]));
  // Arquivo solto no campo vira anexo, como os do "+".
  const composerRef = useRef<HTMLDivElement>(null);
  useFileDrop(composerRef, (paths) => {
    paths.forEach((path) => addFile({ path, image: IMAGE_EXT.test(path) }));
    ref.current?.focus();
  });
  const removeFile = (a: Attachment) => {
    if (a.preview) URL.revokeObjectURL(a.preview);
    updateFiles((prev) => prev.filter((x) => x.path !== a.path));
  };
  const ref = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<Menu>(null);
  // Troca de modo em andamento e aviso de quando não deu.
  const [switching, setSwitching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (active && !locked && document.activeElement === document.body) ref.current?.focus();
  }, [active, locked]);

  // O campo volta com o cursor no fim, onde entra o que outra tela trouxe.
  useLayoutEffect(() => ref.current?.setSelectionRange(text.length, text.length), []);

  // Altura acompanha o texto, até um limite.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  // Menus: "/" no começo e "@" para arquivos.
  const fileQuery = useRef(0);
  const updateMenu = (value: string, caret: number) => {
    // Com referência, a mensagem não começa pelo que está no campo: "/" é só texto.
    const slashMatch = !refs.length && /^\/([\w:-]*)$/.exec(value.slice(0, caret));
    if (slashMatch && !value.slice(0, caret).includes(" ")) {
      const list = filterSlash(slash, slashMatch[1]).slice(0, 50);
      setMenu(list.length ? { kind: "slash", items: list, index: 0 } : null);
      return;
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
    if (at) {
      const start = caret - at[2].length - 1;
      const q = ++fileQuery.current;
      invoke<string[]>("fs_find", { root: session.cwd, query: at[2] })
        .then((list) => {
          if (q !== fileQuery.current) return;
          setMenu(list.length ? { kind: "file", items: list.slice(0, 12), index: 0, start } : null);
        })
        .catch(() => setMenu(null));
      return;
    }
    fileQuery.current++;
    setMenu(null);
  };

  const pick = (m: NonNullable<Menu>, index: number) => {
    const el = ref.current;
    if (m.kind === "slash") {
      const next = `/${m.items[index].name} `;
      setText(next);
      setMenu(null);
      requestAnimationFrame(() => el?.setSelectionRange(next.length, next.length));
    } else {
      const caret = el?.selectionStart ?? text.length;
      const next = `${text.slice(0, m.start)}@${m.items[index]} ${text.slice(caret)}`;
      const pos = m.start + m.items[index].length + 2;
      setText(next);
      setMenu(null);
      requestAnimationFrame(() => el?.setSelectionRange(pos, pos));
    }
  };

  const [sending, setSending] = useState(false);
  const send = () => {
    if (sending) return;
    const t = withAttachments(draftMessage(draft), files.map((f) => attachmentRef(f.path, session.cwd)));
    if (!t || locked) return;
    const { recovery, ...sent } = draft;
    setSending(true);
    // O botão pode virar Parar após o envio. O foco continua no campo de escrita.
    if (document.activeElement?.matches(".chat-send")) ref.current?.focus({ preventScroll: true });
    changeDraft(session.id, () => ({ text: "", refs: [], files: [], recovery }));
    void onSend(t).then((delivered) => {
      setSending(false);
      if (delivered === "uncertain") {
        changeDraft(session.id, d => ({ ...d, recovery: d.recovery ? giveBack(sent, d.recovery) : sent }));
        return;
      }
      if (delivered) return sent.files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
      changeDraft(session.id, (d) => giveBack(d, sent));
    });
    setMenu(null);
  };

  // "+": arquivos do sistema, começando na pasta da sessão.
  const pickFiles = async () => {
    const picked = await open({ multiple: true, defaultPath: session.cwd }).catch(() => null);
    for (const path of picked ? (Array.isArray(picked) ? picked : [picked]) : []) addFile({ path, image: IMAGE_EXT.test(path) });
    ref.current?.focus();
  };

  // Imagem colada vira arquivo (o Claude Code lê pelo @caminho); texto cola normal.
  const onPaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const images = pasteImages([...e.clipboardData.files], e.clipboardData.getData("text/plain"));
    if (!images.length) return;
    e.preventDefault();
    for (const f of images) {
      const ext = f.type.slice(6) === "jpeg" ? "jpg" : f.type.slice(6);
      try {
        // ponytail: bytes vão como lista JSON; serve para prints, imagens grandes ficam lentas.
        const path = await invoke<string>("chat_save_image", { session: session.id, ext, data: Array.from(new Uint8Array(await f.arrayBuffer())) });
        addFile({ path, image: true, preview: URL.createObjectURL(f) });
      } catch (err) {
        setNotice(`Não deu para colar a imagem: ${String(err)}`);
      }
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Closing search can return focus here while the key is still down.
    if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      return;
    }
    if (menu) {
      const n = menu.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setMenu({ ...menu, index: (menu.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n } as Menu);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && menu.kind === "file")) {
        e.preventDefault();
        pick(menu, menu.index);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && menu.kind === "slash") {
        // Enter num comando sem argumento já manda; com o nome incompleto, completa.
        const item = menu.items[menu.index];
        if (text.trim() !== `/${item.name}`) {
          e.preventDefault();
          pick(menu, menu.index);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(null);
        return;
      }
    }
    // → ou Tab com o campo vazio: usa a sugestão do Claude (dá para editar antes de mandar).
    if (offer && (e.key === "ArrowRight" || (e.key === "Tab" && !e.shiftKey))) {
      e.preventDefault();
      setText(offer);
      requestAnimationFrame(() => ref.current?.setSelectionRange(offer.length, offer.length));
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
      return;
    }
    if (e.key === "Escape" && working) {
      e.preventDefault();
      onKeys("\x1b");
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      cycleMode();
    }
  };

  // O chip só muda quando o rodapé do terminal confirma (laço do ChatView).
  const cycleMode = () => {
    // Com uma caixa de permissão na tela, o Shift+Tab aprovaria algo: só com o rodapé visível.
    if (!modeBlocked && screenMode(terminalScreen(session.id))) onKeys("\x1b[Z");
  };
  const pickMode = async (target: string) => {
    setSwitching(true);
    setNotice(null);
    const r = await cycleTo(target, {
      press: () => onKeys("\x1b[Z"),
      read: () => screenMode(terminalScreen(session.id)),
      wait: (ms) => new Promise((ok) => window.setTimeout(ok, ms)),
    });
    setSwitching(false);
    // Alguns modos (ex.: Acesso total) abrem uma confirmação no terminal, que o chat não mostra com a aba parada.
    const confirm = !r.reached && parseTerminalPrompt(terminalScreen(session.id));
    if (!r.reached)
      setNotice(confirm ? "O Claude pediu uma confirmação no terminal: abra a visão terminal para responder" : r.mode ? "Este modo não está liberado nesta sessão" : "Não consegui ler o modo no terminal");
    ref.current?.focus();
  };
  const modeBlocked =
    exited ? "O Claude não está rodando nesta sessão" : asking ? "Responda ao pedido do Claude primeiro" : switching ? "Trocando o modo…" : null;

  const offer = !locked && !working && !text && !files.length && !refs.length ? suggestion : null;
  const placeholder = exited
    ? "O Claude não está rodando nesta sessão"
    : asking
    ? "Responda ao pedido acima ou abra o terminal"
    : offer
      ? `${offer}   (→ para usar)`
      : refs.length
      ? `O que o Claude deve fazer com ${refs.length === 1 ? "essa referência" : "essas referências"}?`
      : working
      ? maestro ? "Mande outra mensagem (entra na fila) · Esc para parar" : "Escreva para o Claude… · Esc para parar"
      : maestro
      ? "Peça um plano, um resumo ou uma mudança para todas as tarefas"
      : "Responda ao Claude…  ( / comandos · @ arquivos )";

  return (
    <div className="chat-composer-wrap">
      {menu && (
        <div className="chat-menu" role="listbox" aria-label={menu.kind === "slash" ? "Comandos" : "Arquivos"}>
          {menu.kind === "slash"
            ? menu.items.map((it, i) => (
                <div key={it.name}>
                  {(i === 0 || menu.items[i - 1].group !== it.group) && <div className="menu-heading">{it.group}</div>}
                  <button type="button" role="option" aria-selected={i === menu.index} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(menu, i)}>
                    <span className="mono chat-menu-name">/{it.name}</span>
                    <span className="muted chat-menu-desc">{it.description}</span>
                    {it.mode === "terminal" && <span className="tag">abre no terminal</span>}
                  </button>
                </div>
              ))
            : menu.items.map((p, i) => (
                <button key={p} type="button" role="option" aria-selected={i === menu.index} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(menu, i)}>
                  <span className="mono chat-menu-name">{p}</span>
                </button>
              ))}
        </div>
      )}
      {notice && (
        <div className="chat-composer-notice" role="status">
          {notice}
        </div>
      )}
      {draft.recovery && <div className="chat-composer-notice" role="status">
        Envio incerto. Confira o terminal antes de recuperar o texto.{" "}
        <button type="button" className="link-btn" onClick={() => {
          changeDraft(session.id, d => d.recovery ? giveBack({ ...d, recovery: undefined }, d.recovery) : d);
          ref.current?.focus();
        }}>Recuperar texto</button>{" "}
        <button type="button" className="link-btn" onClick={() => {
          draft.recovery?.files.forEach(f => f.preview && URL.revokeObjectURL(f.preview));
          changeDraft(session.id, d => ({ ...d, recovery: undefined }));
        }}>Descartar cópia</button>
      </div>}
      {draft.notice && <div className="chat-composer-notice" role="status">{draft.notice}</div>}
      <div className="chat-composer" ref={composerRef} data-drop data-locked={locked || undefined}>
        {refs.length > 0 && (
          <div className="chat-refs" role="group" aria-label="Referências" tabIndex={-1}>
            {refs.map((r) => (
              <div key={r.service + r.id} className="chat-ref">
                <div>
                  {r.service === "mepro" ? <MeMark size={13} /> : <Brand of="gitlab" size={14} />}
                  <b title={r.title}>{r.title}</b>
                  <button type="button" aria-label={`Remover referência ${r.title}`} data-tip="Remover referência" onClick={() => {
                    changeDraft(session.id, (d) => ({ ...d, refs: d.refs.filter((x) => x !== r) }));
                    ref.current?.focus();
                  }}>
                    <CloseIcon />
                  </button>
                </div>
                {r.partial && <small>{PARTIAL}</small>}
                <p title={r.place}>{r.place && `${fileName(r.place)} — `}{r.text}</p>
              </div>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="chat-attachments" aria-label="Anexos">
            {files.map((f) => (
              <span key={f.path} className="chat-attachment" title={f.path}>
                {f.preview ? <img src={f.preview} alt="" /> : <FileIcon />}
                <span className="chat-attachment-name">{f.preview ? "Imagem colada" : fileName(f.path)}</span>
                <button type="button" aria-label={`Tirar ${fileName(f.path)}`} onClick={() => removeFile(f)}>
                  <CloseIcon />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={ref}
          rows={1}
          value={text}
          disabled={locked}
          placeholder={placeholder}
          aria-label={maestro ? "Mensagem para o maestro" : "Mensagem para o Claude"}
          onChange={(e) => {
            setText(e.target.value);
            updateMenu(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => setMenu(null)}
        />
        <div className="chat-composer-row">
          <button type="button" className="chat-icon-btn" disabled={locked} onClick={pickFiles} aria-label="Anexar arquivos" data-tip="Anexar arquivos (ou cole uma imagem)">
            <PlusIcon />
          </button>
          <ModeMenu mode={session.permissionMode ?? null} disabled={modeBlocked} onPick={pickMode} />
          {maestro?.tools}
          {navigation && <span className="chat-action-separator" aria-hidden="true" />}
          {navigation}
          <span className="spacer" />
          {!exited && onCommand && <ModelMenu up session={session} onCommand={onCommand} />}
          {!maestro && working && !locked && <span className="chat-queue-hint">Entra na fila</span>}
          {working && !text.trim() && !files.length && !refs.length ? (
            <button key="stop" type="button" className="chat-send chat-stop" onKeyDown={e => { if (e.repeat) e.preventDefault(); }} onClick={() => onKeys("\x1b")} aria-label="Parar o Claude" data-tip="Parar (Esc)">
              <StopIcon />
            </button>
          ) : (
            <button key="send" type="button" className="chat-send" onKeyDown={e => { if (e.repeat) e.preventDefault(); }} onClick={send} disabled={sending || (!text.trim() && !files.length && !refs.length) || locked} aria-label={working && !maestro ? "Adicionar à fila" : "Enviar"} data-tip={working && !maestro ? "Adicionar à fila (Enter)" : "Enviar (Enter)"}>
              <SendIcon />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
