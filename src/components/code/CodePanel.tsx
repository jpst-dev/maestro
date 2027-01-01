import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "../../lib/diagnostics";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { terminalLaunch } from "../../lib/terminals";
import { Transaction, type Text, type TransactionSpec } from "@codemirror/state";
import {
  baseName,
  changedDirs,
  changesNotice,
  detectEol,
  dirName,
  flattenTree,
  formatSize,
  minimalChange,
  parentDirs,
  type Change,
  type DirEntry,
  type Encoding,
  type FileContent,
} from "../../lib/code";
import { ChevronIcon, CloseIcon, FolderIcon, NoteIcon, RefreshIcon, SearchIcon, SourceFileIcon, WarnIcon } from "../Icons";
import { commentExtension, setComments, type CommentHandlers, type LineComment } from "./comments";
import { DiffCard } from "./DiffCard";
import type { ShipProps } from "./ShipDialog";
import { ShipFooter, type Delivery } from "./ShipFooter";
import { reviewMessage, sameChanges, type ReviewComment, type ShipInfo } from "../../lib/ship";
import { clamp, loadNumber, startDrag } from "../../lib/layout";
import { useFileDrop } from "../../lib/drop";
import { baseExtensions, diffExtension, diffSlot, EditorState, EditorView, languageFor, languageSlot } from "./editor";
import { canReplace, fileWriter } from "../../lib/editorSync";
import { ChangesList } from "./ChangesList";
import { ChangesReview, DraftRecovery } from "./ChangesReview";
import { cancelDraft, keepDraft, leaveBlankDrafts, beginReview, finishReview, diffTab, pickedPaths, sessionChanges, type Reading, type ReviewState,
  type FileStat, type LocalNote, type CommittedList, type LocalStats } from "../../lib/changes";
import type { Place } from "../../lib/centerTabs";

type OpenFile = {
  path: string;
  kind: "text" | "binary" | "large" | "deleted" | "error";
  state: EditorState | null;
  scroll?: ReturnType<EditorView["scrollSnapshot"]>;
  /** Conteúdo gravado no disco, para saber se há alteração não salva. */
  saved: Text | null;
  dirty: boolean;
  /** Aberto com um clique: o próximo arquivo aberto assim toma o lugar. */
  preview: boolean;
  mtime: number;
  size: number;
  encoding: Encoding;
  eol: "\r\n" | "\n";
  /** Mostrando as diferenças em relação ao último commit. */
  diff: boolean;
  /** Conteúdo no último commit (null = arquivo novo; undefined = não buscado). */
  head?: string | null;
  /** Mudou no disco enquanto havia alteração não salva aqui. */
  external?: boolean;
  error?: string;
};

/** Estado do painel de cada sessão, mantido ao trocar de aba. */
type PanelState = ReviewState & {
  reading: Reading | null;
  expandedBranch?: boolean;
  repository: Change[];
  prefix: string;
  stats: FileStat[];
  positions: Map<string, {top?:number}>;
  wrap: boolean;
  split?: boolean;
  nextNote: number;
  children: Map<string, DirEntry[]>;
  expanded: Set<string>;
  tabs: OpenFile[];
  active: string | null;
  /** Alterados (as diferenças) ou Todos (a árvore e o editor). */
  mode: "files" | "changes";
  showIgnored: boolean;
  changes: Change[];
  changesUnavailable?: boolean;
  /** Arquivos desmarcados: ficam fora do próximo commit. */
  off: Set<string>;
  delivery: Delivery;
  /** Chamados pelo editor; trocados a cada montagem do painel. */
  handlers: { sync?: () => void; save: () => void; change: (doc: Text) => void; comments: (diffPath?: string) => CommentHandlers };
  /** Diferenças na tela, por arquivo. */
  cards: Map<string, EditorView>;
  /** Estado atual do editor de um arquivo (o mostrado vive na view, não na aba). */
  live: (tab: OpenFile) => EditorState | null;
};

const panels = new Map<string, PanelState>();
const unreadBlobs = new WeakMap<EditorView, string | null>();

// O mini pode ser carregado atrás de outra aba. Só o diff local que chegou à tela conta.
function rememberVisibleDiff(panel: PanelState) {
  if (document.hidden) return;
  for (const [path, view] of panel.cards) {
    if (!view.dom.getClientRects().length || !unreadBlobs.has(view)) continue;
    const blob = unreadBlobs.get(view) ?? null;
    unreadBlobs.delete(view);
    const seen = panel.delivery.presented ??= new Map();
    const key = panel.prefix + path;
    // Uma releitura passiva não autoriza substituir a primeira versão.
    seen.set(key, seen.has(key) && seen.get(key) !== blob ? null : blob);
  }
}

function panelOf(id: string, mode: PanelState["mode"] = "changes"): PanelState {
  let p = panels.get(id);
  if (!p) {
    p = {
      children: new Map(),
      expanded: new Set(),
      tabs: [],
      active: null,
      mode,
      showIgnored: false,
      changes: [], repository: [], prefix: "", stats: [], reading: null,
      positions: new Map(), wrap: true, nextNote: 1,
      off: new Set(),
      delivery: {},
      cards: new Map(),
      comments: [],
      handlers: {
        save: () => {},
        change: () => {},
        comments: () => ({ sending: false, read: () => "", add: () => {}, keep: () => {}, send: () => {}, cancel: () => {}, remove: () => {}, edit: () => {}, type: () => {}, blocked: () => null }),
      },
      live: (tab) => tab.state,
    };
    panels.set(id, p);
  }
  return p;
}

/** Arquivo aberto no editor: o app avisa na aba e antes de fechar quando há texto não salvo. */
export type FileTab = { path: string; preview: boolean; dirty: boolean };

/** Esquece o painel de uma sessão fechada. */
export function disposeCodePanel(id: string) {
  panels.delete(id);
}

/** Grava em fila por arquivo, sem perder o que foi digitado durante a gravação. */
const writeTab = fileWriter(invoke);

/** Arquivos com alteração não salva no painel da sessão. */
export function unsavedFiles(id: string): string[] {
  return (panels.get(id)?.tabs ?? []).filter((t) => t.dirty && t.kind === "text").map((t) => t.path);
}

/**
 * Grava tudo o que está pendente no painel da sessão (antes de fechá-la).
 * Rejeita na primeira falha, com o nome do arquivo: a sessão deve continuar aberta.
 */
export async function saveUnsaved(id: string, root: string) {
  const panel = panels.get(id);
  if (!panel) return;
  for (const tab of panel.tabs.filter((t) => t.dirty && t.kind === "text")) {
    try {
      await writeTab(root, tab, panel.live, false);
    } catch (e) {
      const why = String(e) === "conflito" ? "o arquivo mudou no disco desde que foi aberto" : String(e);
      throw new Error(`Não deu para salvar ${baseName(tab.path)}: ${why}.`);
    }
    if (tab.dirty) throw new Error(`${baseName(tab.path)} mudou enquanto era salvo. Confira e tente de novo.`);
  }
}

const ROW = 29;

/** Largura da coluna de arquivos, igual em todas as tarefas. */
const SIDE = { min: 200, max: 480, initial: 256 };
const layout = { width: clamp(loadNumber("changesSideWidth", SIDE.initial), SIDE.min, SIDE.max) };
let lastSearchSignal = 0;

export type FileRequest = { path: string; action: "select" | "pin" | "close"; n: number };

type Props = {
  editorHost: HTMLElement;
  center: Place;
  wide: boolean;
  base: string | null;
  onCenter: (reading: Reading) => void;
  onBack: () => void;
  backLabel: string;
  centerSelection: string | null;
  fileRequest: FileRequest | null;
  onFind: () => void;
  sessionId: string;
  root: string;
  /** Muda quando o atalho de busca é usado, para focar o campo. */
  searchSignal: number;
  /** Arquivo pedido de fora (ex.: "ver diferença" no chat); `n` muda a cada pedido. */
  openRequest?: { path: string; diff: boolean; line?: number; n: number } | null;
  /** Pedido para abrir as diferenças (o "Ver alterações" de uma pendência); muda a cada pedido. */
  changesRequest?: number;
  /** A aba está na tela. */
  visible: boolean;
  /** A lista de arquivos pertence ao editor, mesmo com outra ferramenta aberta. */
  onFiles: (tabs: FileTab[], active: string | null, reveal: boolean) => void;
  /** Quantos arquivos mudaram desde o último commit. */
  onChanges?: (count: number) => void;
  /** Revisão e entrega: mandar comentários ao agente, commit e PR/MR. Sem isto, só os arquivos. */
  ship?: ShipProps;
};

/**
 * Aba Alterações da tarefa. "Alterados" mostra a diferença de cada arquivo, com
 * comentário na linha e a entrega no rodapé; "Todos", a árvore e o editor.
 */
export default function CodePanel({ sessionId, root, center, wide, base, onCenter, onBack, backLabel, searchSignal, openRequest, changesRequest = 0, visible, editorHost, centerSelection, fileRequest, onFind, onFiles, onChanges, ship }: Props) {
  const panel = panelOf(sessionId, ship ? "changes" : "files");
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [problem, setProblem] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);

  const [mount] = useState(() => document.createElement("div"));
  const wideHost = useRef<HTMLDivElement>(null);
  const [editingWide, setEditingWide] = useState(false);
  const [lineTarget, setLineTarget] = useState<{path:string; line:number}>();
  const centerReading: Reading | null = center.startsWith("diff:") ? {
    source: center.startsWith("diff:local:") ? "local" : "committed",
    path: center.slice(center.indexOf(":",5)+1),
  } : null;
  const centerFile = center.startsWith("file:") ? center.slice(5) : null;
  const centered = !wide && !!(centerReading || centerFile);
  const editing = wide && editingWide;
  const currentContext = useRef(0);
  const dirReads = useRef(new Map<string, object>());
  const viewRef = useRef<EditorView | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  /** Arquivo mostrado no editor agora (o estado dele vive na view). */
  const shownRef = useRef<OpenFile | null>(null);
  const revealFile = useRef(false);
  const opening = useRef<{ path: string } | null>(null);
  // Uma leitura antiga não deve selecionar o arquivo depois de outra escolha.
  useLayoutEffect(() => () => { opening.current = null; }, [visible, centerSelection, panel, wide, root]);
  useLayoutEffect(() => () => {
    currentContext.current++;
    dirReads.current.clear();
  }, [root, panel]);
  useLayoutEffect(() => {
    if (!wide) {
      setEditingWide(false);
      if (centerFile && panel.tabs.some(t => t.path === centerFile) && panel.active !== centerFile) {
        panel.active = centerFile;
        bump();
      }
    }
  }, [wide, centerFile, panel]);
  useLayoutEffect(() => {
    const target = editing ? wideHost.current : editorHost;
    if (!target) return;
    mount.className = "code-mount";
    target.appendChild(mount);
    viewRef.current?.requestMeasure();
    return () => mount.remove();
  }, [editing, editorHost, mount]);
  useLayoutEffect(() => {
    if (centerReading && !wide) panel.reading = centerReading;
  }, [center, wide]);
  useLayoutEffect(() => {
    const shown = () => rememberVisibleDiff(panel);
    shown();
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [panel, visible, centerSelection, wide]);
  useLayoutEffect(() => {
    mount.hidden = !editing && !centerFile;
  }, [mount, editing, centerFile]);
  const stateOf = (tab: OpenFile) => (shownRef.current === tab && viewRef.current ? viewRef.current.state : tab.state);
  panel.live = stateOf;

  const activeTab = panel.tabs.find((t) => t.path === panel.active) ?? null;
  const closeDialog = useRef<HTMLDialogElement>(null);
  const [savingClose, setSavingClose] = useState(false);
  useLayoutEffect(() => {
    const dialog = closeDialog.current;
    if (!dialog || (!centerFile && !editing)) return;
    dialog.showModal();
    return () => dialog.close();
  }, [closing, activeTab, editing, centerFile]);

  // ---------- Árvore ----------

  const loadDir = useCallback(
    async (dir: string) => {
      const ticket = {};
      dirReads.current.set(dir, ticket);
      try {
        const list = await invoke<DirEntry[]>("fs_list_dir", { root, dir, showIgnored: panel.showIgnored });
        if (dirReads.current.get(dir) !== ticket) return;
        panel.children.set(dir, list);
      } catch (e) {
        if (dirReads.current.get(dir) !== ticket) return;
        panel.children.set(dir, []);
        panel.expanded.delete(dir);
        setProblem(String(e));
      }
      bump();
    },
    [root, panel],
  );

  /** Relê as pastas já carregadas (depois que o Claude mexe nos arquivos). */
  const refreshTree = useCallback(async () => {
    const dirs = [...panel.children.keys()].filter((d) => d === "" || panel.expanded.has(d));
    for (const d of [...panel.children.keys()]) if (!dirs.includes(d)) panel.children.delete(d);
    await Promise.all(dirs.map(loadDir));
  }, [panel, loadDir]);

  const [info, setInfo] = useState<{ scope: string; ticket?: number; value: ShipInfo | null }>();
  /** Sobe quando o disco pode ter mudado: as diferenças na tela são relidas. */
  const [rev, setRev] = useState(0);
  const shipOn = !!ship;
  const githubUrl = ship?.githubUrl ?? "";
  const gitlabUrl = ship?.gitlabUrl ?? "";
  const infoScope = JSON.stringify([root, ship?.projectId, ship?.branch, githubUrl, gitlabUrl]);
  const refreshChanges = useCallback(async () => {
    const ticket = ++currentContext.current;
    // A resposta anterior só preserva o formulário. Não autoriza um envio enquanto o Git relê a pasta.
    if (shipOn) setInfo(previous => previous?.scope === infoScope ? {...previous, ticket:undefined} : undefined);
    const { awaiting } = panel.delivery;
    const [changes, stats] = await Promise.all([
      invoke<Change[]>("git_changes", { root }).catch(() => null),
      invoke<LocalStats>("git_local_stats", { root }).catch(() => null),
    ]);
    if (ticket !== currentContext.current) return;
    panel.changesUnavailable = !changes || (!!changes.length && !stats);
    if (changes && !panel.changesUnavailable) {
      if (panel.delivery.awaiting === awaiting) panel.delivery.awaiting = undefined;
      const prefix = stats?.prefix ?? "";
      const local = sessionChanges(changes, prefix);
      if (!sameChanges(panel.repository, changes)) panel.repository = changes;
      if (!sameChanges(panel.changes, local)) panel.changes = local;
      panel.prefix = prefix;
      panel.stats = stats?.files ?? [];
      for (const path of panel.off) if (!local.some(c => c.path === path)) panel.off.delete(path);
      if (!local.length) {
        panel.delivery.touched = false;
        panel.delivery.refused = false;
        panel.delivery.baseline = undefined;
        // Uma lista vazia não comprova commit. Preserve as versões já exibidas.
        panel.delivery.reviewed = undefined;
      }
      if (panel.reading?.source === "local" && !local.some(c => c.path === panel.reading?.path)) panel.reading = null;
      if (!panel.reading && local.length) panel.reading = {source:"local",path:local[0].path};
      if (panel.expandedBranch === undefined) panel.expandedBranch = !local.length;
    }
    setRev(n => n + 1);
    bump();
    if (shipOn) invoke<ShipInfo>("ship_info", { root, githubUrl, gitlabUrl }).then(value => {
      if (ticket === currentContext.current) setInfo({ scope: infoScope, ticket, value });
    }, () => {
      if (ticket === currentContext.current) setInfo({ scope: infoScope, ticket, value: null });
    });
  }, [root, panel, shipOn, githubUrl, gitlabUrl, infoScope]);

  useEffect(() => {
    if (!panel.children.has("")) loadDir("");
    refreshChanges();
  }, [panel, loadDir, refreshChanges]);

  const branch = ship?.branch;
  // Uma atualização de fundo não muda a identidade da comparação.
  const scope = JSON.stringify([sessionId, root, base, branch]);
  const [comparison, setComparison] = useState<{scope:string; rev:number; list?:CommittedList; error?:string}>();
  const showBranch = !!branch && ((visible && panel.mode === "changes") || centerReading?.source === "committed");
  useEffect(() => {
    if (!showBranch || !branch || rev === 0) {
      setComparison(undefined);
      return;
    }
    setComparison(previous => previous?.scope === scope ? previous : undefined);
    let live = true;
    void invoke<CommittedList>("git_committed_changes", {root, base, branch}).then(list => {
      if (!live) return;
      if (list.revision.branch !== branch || (base && list.revision.base !== base)) throw new Error("A branch mudou.");
      setComparison({scope, rev, list});
      if (panel.changesUnavailable === false && !panel.changes.length && list.files.length && !panel.reading) {
        panel.expandedBranch = true;
        panel.reading = {source:"committed",path:list.files[0].path};
      }
    }).catch(() => { if (live) setComparison({scope, rev, error:"Comparação indisponível. Confira a base e atualize."}); });
    return () => { live = false; };
  }, [scope, showBranch, rev]);
  const comparisonHere = showBranch && comparison?.scope === scope ? comparison : undefined;
  const committed = comparisonHere?.list;
  const branchNotice = !branch ? "Sessão sem branch." : !comparisonHere ? "Conferindo a base…" : comparisonHere.error;
  const local = useMemo(() => {
    const stats = new Map(panel.stats.map(f => [f.path, f]));
    return panel.changes.map(c => {
      const f = stats.get(c.path);
      return f?.status === c.status ? f : {...c,added:null,removed:null};
    });
  }, [panel.changes, panel.stats]);

  const toggleDir = (path: string) => {
    if (panel.expanded.has(path)) panel.expanded.delete(path);
    else {
      panel.expanded.add(path);
      if (!panel.children.has(path)) loadDir(path);
    }
    bump();
  };

  const rows = flattenTree(panel.children, panel.expanded);
  const changeOf = useMemo(() => new Map(panel.changes.map((c) => [c.path, c.status])), [panel.changes]);
  const dirtyDirs = useMemo(() => changedDirs(panel.changes), [panel.changes]);

  // Lista virtual: só as linhas visíveis vão para a tela.
  const treeRef = useRef<HTMLDivElement>(null);
  // Arquivos soltos de fora: copiados para a pasta embaixo do cursor (fora de uma pasta, a raiz).
  useFileDrop(treeRef, async (paths, target) => {
    const dir = target.dataset.dir ?? "";
    try {
      await invoke("fs_copy_into", { root, dir, paths });
      if (dir) panel.expanded.add(dir);
      await refreshTree();
      refreshChanges();
    } catch (e) {
      setProblem(String(e));
    }
  });

  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = treeRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, height: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, [panel.mode]);
  const first = Math.max(0, Math.floor(scroll.top / ROW) - 10);
  const last = Math.min(rows.length, Math.ceil((scroll.top + scroll.height) / ROW) + 10);

  /** Abre as pastas até o arquivo e rola a árvore até ele. */
  const reveal = async (path: string) => {
    panel.mode = "files";
    for (const dir of parentDirs(path)) {
      panel.expanded.add(dir);
      if (!panel.children.has(dir)) await loadDir(dir);
    }
    bump();
    requestAnimationFrame(() => {
      const index = flattenTree(panel.children, panel.expanded).findIndex((r) => r.entry.path === path);
      const el = treeRef.current;
      if (el && index >= 0) el.scrollTop = Math.max(0, index * ROW - el.clientHeight / 2);
    });
  };

  // ---------- Editor ----------

  /** Aplica uma transação no arquivo, esteja ele na tela ou não. */
  const updateTab = (tab: OpenFile, spec: TransactionSpec) => {
    if (!tab.state) return;
    if (shownRef.current === tab && viewRef.current) {
      viewRef.current.dispatch(spec);
      tab.state = viewRef.current.state;
    } else {
      tab.state = tab.state.update(spec).state;
    }
  };

  const save = useCallback(
    async (tab: OpenFile | null, force = false) => {
      if (!tab || !stateOf(tab) || tab.kind !== "text" || !tab.dirty) return;
      try {
        await writeTab(root, tab, panel.live, force);
        refreshChanges();
        bump();
        return !tab.dirty;
      } catch (e) {
        if (String(e) !== "conflito") setProblem(String(e));
      }
      bump();
    },
    [root, refreshChanges],
  );

  panel.handlers.save = () => save(shownRef.current);
  panel.handlers.change = (doc) => {
    const tab = shownRef.current;
    if (!tab?.saved) return;
    const dirty = !doc.eq(tab.saved);
    if (dirty !== tab.dirty || (dirty && tab.preview)) {
      tab.dirty = dirty;
      tab.preview = false;
      bump();
    } else if (panel.comments.some(c => !c.fromDiff && c.path === tab.path)) bump();
  };

  // ---------- Comentários de revisão ----------

  const modes = useRef<HTMLDivElement>(null);
  const focusModes = useCallback(() => {
    const target = modes.current;
    if (target?.getClientRects().length && !target.closest("[inert]")) target.focus({preventScroll:true});
  }, []);
  const focusNote = useRef<string | undefined>(undefined);
  const noteIcon = useRef<HTMLSpanElement>(null);
  const sending = !!panel.sending;
  const [notice, setNotice] = useState<string | null>(null);

  /** Mostra os comentários de cada arquivo aberto no editor dele. */
  const syncComments = (only?: OpenFile) => {
    for (const tab of only ? [only] : panel.tabs) {
      if (tab.kind !== "text" || !tab.state) continue;
      const list = commentsOf(tab.path, false);
      updateTab(tab, { effects: setComments.of(list) });
    }
    // As diferenças na tela recebem a lista pelas props do cartão.
  };
  // Diferença e editor podem mostrar o mesmo arquivo. O rascunho só tem um campo.
  const commentsOf = (path: string, fromDiff: boolean): LineComment[] => panel.comments
    .filter(c => c.path === path && (!c.draft || c.fromDiff === fromDiff))
    .map(c => ({ id: c.id, line: c.line, text: c.text, draft: !!c.draft, snippet:c.snippet }));
  const kept = panel.comments.filter((c) => !c.draft);

  const sendComments = async (list: LocalNote[]) => {
    if (!ship || !list.length) return;
    const why = ship.sendBlocked;
    if (why) {
      setNotice(why);
      return;
    }
    const batch = beginReview(panel, sessionId, list);
    if (!batch) return;
    bump();
    try {
      await ship.sendToClaude(reviewMessage(batch.notes));
      finishReview(panel, batch, true);
      setNotice(`${list.length === 1 ? "Comentário mandado" : `${list.length} comentários mandados`} ao ${ship.agent}.`);
      panel.handlers.sync?.();
    } catch (e) {
      finishReview(panel, batch, false);
      setProblem(`Não foi possível mandar ao ${ship.agent}: ${String(e)}`);
    }
    bump();
  };

  /** Leva todos os guardados ao rascunho do Chat. Se ele não puder receber, continuam na lista. */
  const prepareComments = () => {
    const batch = ship?.prepare && beginReview(panel, sessionId, kept);
    if (!batch) return;
    const done = ship!.prepare!(reviewMessage(batch.notes));
    finishReview(panel, batch, done);
    setNotice(!done ? "O Chat não está disponível. Seus comentários continuam aqui."
      : `${batch.notes.length === 1 ? "Comentário levado" : `${batch.notes.length} comentários levados`} ao rascunho do Chat.`);
    if (done) panel.handlers.sync?.();
    else focusModes();
    bump();
  };

  const checkSnippet = (note: LocalNote) => {
    const tab = panel.tabs.find(t => t.path === note.path);
    const doc = note.fromDiff ? panel.cards.get(note.path)?.state.doc : tab && stateOf(tab)?.doc;
    if (!doc) return undefined;
    return note.line > doc.lines || doc.line(note.line).text !== note.snippet;
  };
  // Ao sair do arquivo, preserve o último aviso até poder conferir a linha de novo.
  useLayoutEffect(() => {
    for (const note of panel.comments) {
      const stale = checkSnippet(note);
      if (stale !== undefined) note.stale = stale;
    }
  });
  const noteChanged = (note: LocalNote) => checkSnippet(note) ?? note.stale;
  const detached = panel.comments.filter(note => note.draft && checkSnippet(note) !== false);
  const lineText = (path: string, line: number, fromDiff: boolean) => {
    const tab = panel.tabs.find((t) => t.path === path);
    const doc = (fromDiff && panel.cards.get(path)?.state.doc) || (tab && stateOf(tab)?.doc);
    return doc && line <= doc.lines ? doc.line(line).text : "";
  };

  panel.handlers.sync = () => { syncComments(); bump(); };
  panel.handlers.comments = (diffPath) => ({
    sending: !!panel.sending,
    icon: () => noteIcon.current?.firstElementChild?.cloneNode(true),
    add: (line) => {
      const path = diffPath ?? shownRef.current?.path;
      if (!path) return;
      const fromDiff = diffPath !== undefined;
      panel.comments = leaveBlankDrafts(panel.comments);
      const snippet = lineText(path, line, fromDiff);
      const open = panel.comments.find(c => c.draft && c.path === path && c.line === line && c.snippet === snippet);
      if (open) open.fromDiff = fromDiff;
      else {
        const id = `c${panel.nextNote++}`;
        focusNote.current = id;
        panel.comments.push({ id, version: 0, path, line, text: "", snippet, draft: true, fromDiff });
      }
      syncComments();
      bump();
    },
    takeFocus: id => {
      if (focusNote.current !== id) return false;
      focusNote.current = undefined;
      return true;
    },
    read: id => panel.comments.find(c => c.id === id)?.text ?? "",
    type: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (c) { c.text = text; c.version++; }
    },
    keep: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c?.draft || !text.trim()) return;
      const kept = keepDraft(c, text);
      panel.comments = panel.comments.flatMap(note => note === c ? kept ?? [] : note);
      syncComments();
      bump();
    },
    send: ship?.prepare ? undefined : (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c?.draft || panel.sending || !text.trim() || ship?.sendBlocked) return;
      Object.assign(c, { text: text.trim(), draft: false, version:c.version + 1, previous:undefined });
      syncComments();
      void sendComments(panel.comments.filter((x) => !x.draft));
    },
    cancel: (id) => {
      panel.comments = panel.comments.flatMap(note => note.id === id && note.draft ? cancelDraft(note) ?? [] : note);
      syncComments();
      bump();
    },
    remove: (id) => {
      panel.comments = panel.comments.filter((c) => c.id !== id);
      syncComments();
      bump();
    },
    edit: (id) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c) return;
      focusNote.current = id;
      c.previous = {text:c.text, version:c.version};
      c.version++;
      c.draft = true;
      c.fromDiff = diffPath !== undefined;
      syncComments();
      bump();
    },
    blocked: () => (ship ? ship.sendBlocked : "Indisponível."),
  });

  const selectReading = (reading: Reading, line?: number) => {
    opening.current = null;
    panel.reading = reading;
    panel.mode = "changes";
    setEditingWide(false);
    setQuery("");
    setLineTarget(line ? {path:reading.path,line} : undefined);
    if (centered) onCenter(reading);
    bump();
  };
  const goToDiff = (path: string, line?: number) => selectReading({ source:"local", path }, line);

  /** Leva até a linha comentada, na diferença ou no editor. */
  const goToComment = async (c: Pick<ReviewComment, "path" | "line">) => {
    const inEditor = "fromDiff" in c && !c.fromDiff && panel.tabs.some(t => t.path === c.path);
    if (!inEditor && panel.changes.some(file => file.path === c.path)) return goToDiff(c.path, c.line);
    if (!await openFile(c.path)) return;
    requestAnimationFrame(() => {
      const view = viewRef.current;
      if (!view || shownRef.current?.path !== c.path) return;
      if (c.line < 1 || c.line > view.state.doc.lines) return setNotice("A linha não existe mais nesta versão.");
      const line = view.state.doc.line(c.line);
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    });
  };

  const newState = (text: string, readOnly = false) =>
    EditorState.create({
      doc: text,
      extensions: [
        baseExtensions(
          () => panel.handlers.save(),
          (doc) => panel.handlers.change(doc),
        ),
        readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : commentExtension(() => panel.handlers.comments()),
      ],
    });

  const applyDiff = async (tab: OpenFile) => {
    if (tab.kind !== "text") return;
    if (tab.diff && tab.head === undefined) {
      tab.head = await invoke<string | null>("git_head_file", { root, path: tab.path }).catch(() => null);
    }
    const on = tab.diff && typeof tab.head === "string";
    updateTab(tab, { effects: diffSlot.reconfigure(on ? diffExtension(tab.head!) : []) });
    bump();
  };

  const openFile = async (path: string, opts: { preview?: boolean; diff?: boolean } = {}) => {
    const request = { path };
    opening.current = request;
    const existing = panel.tabs.find((t) => t.path === path);
    if (existing) {
      if (!opts.preview) existing.preview = false;
      if (opts.diff && !existing.diff) {
        existing.diff = true;
        await applyDiff(existing);
      }
      if (request !== opening.current) return false;
      panel.active = path;
      revealFile.current = !wide;
      if (wide) setEditingWide(true);
      bump();
      return true;
    }
    const tab: OpenFile = {
      path,
      kind: "text",
      state: null,
      saved: null,
      dirty: false,
      preview: !!opts.preview,
      mtime: 0,
      size: 0,
      encoding: "utf-8",
      eol: "\n",
      diff: !!opts.diff,
    };
    if (changeOf.get(path) === "D") {
      const head = await invoke<string | null>("git_head_file", { root, path }).catch(() => null);
      tab.kind = head === null ? "error" : "deleted";
      tab.error = "Arquivo apagado.";
      tab.state = head === null ? null : newState(head, true);
    } else {
      try {
        const file = await invoke<FileContent>("fs_read_file", { root, path });
        Object.assign(tab, { mtime: file.mtime, size: file.size, encoding: file.encoding });
        if (file.text === null) tab.kind = file.binary ? "binary" : "large";
        else {
          tab.eol = detectEol(file.text);
          tab.state = newState(file.text);
          tab.saved = tab.state.doc;
        }
      } catch (e) {
        tab.kind = "error";
        tab.error = String(e);
      }
    }
    if (request !== opening.current) return false;
    // Um clique substitui a prévia anterior (se não foi editada).
    const previewIndex = opts.preview ? panel.tabs.findIndex((t) => t.preview && !t.dirty) : -1;
    if (previewIndex >= 0) panel.tabs.splice(previewIndex, 1, tab);
    else {
      const at = panel.tabs.findIndex((t) => t.path === panel.active);
      panel.tabs.splice(at < 0 ? panel.tabs.length : at + 1, 0, tab);
    }
    panel.active = path;
    revealFile.current = !wide;
    if (wide) setEditingWide(true);
    bump();
    if (tab.state && tab.kind === "text") {
      const lang = await languageFor(path);
      updateTab(tab, { effects: languageSlot.reconfigure(lang) });
      if (tab.diff) await applyDiff(tab);
      syncComments(tab);
    }
    return opening.current === request && panel.active === path;
  };

  const closeTab = (path: string, discard = false) => {
    const index = panel.tabs.findIndex((t) => t.path === path);
    const tab = panel.tabs[index];
    if (!tab) return;
    // Uma aba limpa de outro caminho não interfere na leitura pendente.
    if (tab.dirty || opening.current?.path === path) opening.current = null;
    if (tab.dirty && !discard) {
      revealFile.current = !wide;
      if (wide) setEditingWide(true);
      panel.active = path;
      setClosing(path);
      bump();
      return;
    }
    setClosing(null);
    panel.tabs.splice(index, 1);
    if (editing && activeTab === tab) setEditingWide(false);
    if (panel.active === path) panel.active = (panel.tabs[index] ?? panel.tabs[index - 1])?.path ?? null;
    bump();
  };

  // Uma única view. O estado do CodeMirror contém o cursor, mas a rolagem é da view.
  const rememberEditor = (view: EditorView) => {
    const tab = shownRef.current;
    if (!tab) return;
    tab.state = view.state;
    if (view.scrollDOM.clientHeight) tab.scroll = view.scrollSnapshot();
  };
  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({ parent: hostRef.current });
    viewRef.current = view;
    const rememberScroll = () => rememberEditor(view);
    view.scrollDOM.addEventListener("scroll", rememberScroll);
    return () => {
      view.scrollDOM.removeEventListener("scroll", rememberScroll);
      rememberEditor(view);
      view.destroy();
      viewRef.current = null;
      shownRef.current = null;
    };
  }, [panel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const target = activeTab?.state ? activeTab : null;
    if (shownRef.current === target) return;
    rememberEditor(view);
    shownRef.current = target;
    if (target?.state) {
      view.setState(target.state);
      syncComments(target);
      view.dispatch({ effects: target.scroll ?? EditorView.scrollIntoView(target.state.selection.main.head) });
    }
  });

  // ---------- Mudanças feitas pelo Claude ----------

  /** Relê o arquivo se mudou no disco; com alteração não salva, só avisa. */
  const checkDisk = useCallback(
    async (tab: OpenFile | null, force = false) => {
      if (!tab || !stateOf(tab) || tab.kind !== "text") return;
      const mtime = await invoke<number>("fs_mtime", { root, path: tab.path }).catch(() => null);
      if (mtime === null || (mtime === tab.mtime && !force)) return;
      if (tab.dirty && !force) {
        if (!tab.external) {
          tab.external = true;
          bump();
        }
        return;
      }
      const before = stateOf(tab)!.doc;
      const file = await invoke<FileContent>("fs_read_file", { root, path: tab.path }).catch(() => null);
      if (!file || file.text === null || !panel.tabs.includes(tab) || !stateOf(tab)) return;
      // Digitou enquanto o disco respondia: não troca o texto, avisa do conflito.
      if (!canReplace(before, stateOf(tab)!.doc, tab.dirty && !force)) {
        if (!tab.external) {
          tab.external = true;
          bump();
        }
        return;
      }
      const change = minimalChange(stateOf(tab)!.doc.toString(), file.text.replace(/\r\n?/g, "\n"));
      if (change) tab.scroll = undefined;
      updateTab(tab, { changes: change ?? [], annotations: Transaction.addToHistory.of(false) });
      Object.assign(tab, { mtime: file.mtime, size: file.size, encoding: file.encoding, saved: stateOf(tab)!.doc, dirty: false, external: false });
      if (tab.diff) {
        tab.head = undefined;
        await applyDiff(tab);
      }
      bump();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [root],
  );

  // Confere o arquivo aberto de tempos em tempos e depois de cada ação do Claude.
  const activeRef = useRef(activeTab);
  activeRef.current = activeTab;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hasFocus()) checkDisk(activeRef.current);
    }, 2500);
    let pending: number | undefined;
    const off = getCurrentWindow().listen<{ id: string; launch: string }>("pty://activity", ({ payload }) => {
      if (terminalLaunch(payload.id) !== payload.launch) return;
      if (payload.id !== sessionId) return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => {
        checkDisk(activeRef.current);
        refreshChanges();
        refreshTree();
      }, 800);
    });
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(pending);
      off.then((f) => f());
    };
  }, [sessionId, checkDisk, refreshChanges, refreshTree]);

  // ---------- Busca por nome ----------

  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [searchError, setSearchError] = useState(false);
  const [searching, setSearching] = useState(false);
  const [pick, setPick] = useState(0);

  /** Mostra a árvore e foca a busca. */
  const wantSearch = useRef(false);
  const focusSearch = () => {
    wantSearch.current = true;
    panel.mode = "files";
    bump();
  };
  useEffect(() => {
    if (wantSearch.current && visible && searchRef.current) {
      wantSearch.current = false;
      searchRef.current.focus();
      searchRef.current.select();
    }
  });

  const lastChangesRequest = useRef(0);
  useEffect(() => {
    if (!changesRequest || changesRequest === lastChangesRequest.current) return;
    lastChangesRequest.current = changesRequest;
    opening.current = null;
    panel.mode = "changes";
    refreshChanges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesRequest]);

  const lastOpenRequest = useRef(0);
  useEffect(() => {
    if (!openRequest || openRequest.n === lastOpenRequest.current) return;
    lastOpenRequest.current = openRequest.n;
    const request = { path: openRequest.path };
    opening.current = request;
    void (async () => {
      // O arquivo pode ter acabado de mudar: a lista é relida antes de escolher onde abrir.
      if (openRequest.diff) await refreshChanges();
      if (request !== opening.current) return;
      if (openRequest.line) return goToComment({ path: openRequest.path, line: openRequest.line });
      if (openRequest.diff && panel.changes.some((c) => c.path === openRequest.path)) goToDiff(openRequest.path);
      else void openFile(openRequest.path, { diff: openRequest.diff });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const handled = useRef(fileRequest?.n);
  useLayoutEffect(() => {
    if (!fileRequest || fileRequest.n === handled.current) return;
    handled.current = fileRequest.n;
    const tab = panel.tabs.find(t => t.path === fileRequest.path);
    if (!tab) return;
    if (fileRequest.action === "close") return closeTab(tab.path);
    opening.current = null;
    if (fileRequest.action === "pin") tab.preview = false;
    panel.active = tab.path;
    bump();
  }, [fileRequest]);

  const lastFiles = useRef("");
  useLayoutEffect(() => {
    const tabs = panel.tabs.map(({ path, preview, dirty }) => ({ path, preview, dirty }));
    const key = JSON.stringify([tabs, panel.active]);
    const show = revealFile.current;
    if (!show && key === lastFiles.current) return;
    lastFiles.current = key;
    revealFile.current = false;
    onFiles(tabs, panel.active, show);
  });

  useEffect(() => onChanges?.(panel.changes.length), [panel.changes.length]);

  useEffect(() => {
    // Só quando o atalho foi usado de novo, não ao trocar de sessão.
    if (searchSignal !== lastSearchSignal) {
      lastSearchSignal = searchSignal;
      focusSearch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchSignal]);

  useEffect(() => {
    setSearchError(false);
    setResults([]);
    if (!query.trim()) {
      return;
    }
    let stale = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const found = await invoke<string[]>("fs_find", { root, query, showIgnored: panel.showIgnored }).catch(() => { if (!stale) setSearchError(true); return []; });
      if (stale) return;
      setResults(found);
      setPick(0);
      setSearching(false);
    }, 120);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, root, panel.showIgnored]);

  const openResult = async (path: string) => {
    setQuery("");
    if (await openFile(path)) reveal(path);
  };

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") setPick((p) => Math.min(p + 1, results.length - 1));
    else if (e.key === "ArrowUp") setPick((p) => Math.max(p - 1, 0));
    else if (e.key === "Enter" && results[pick]) openResult(results[pick]);
    else if (e.key === "Escape") setQuery("");
    else return;
    e.preventDefault();
  };

  // Ctrl+P dentro do painel (fora dele o atalho é do terminal).
  const onPanelKey = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || (e.target as HTMLElement).closest("textarea,dialog,.cm-review,.ship-footer,.popover")) return;
    if (editing && activeTab && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === "KeyW") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) closeTab(activeTab.path);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyP") {
      e.preventDefault();
      onFind();
    }
  };

  // ---------- Divisória entre árvore e editor ----------

  const [sideWidth, setSideWidth] = useState<number | undefined>(() =>
    loadNumber("changesSideWidth", 0) ? layout.width : undefined);
  const resize = (value: number) => {
    layout.width = clamp(value, SIDE.min, SIDE.max);
    setSideWidth(layout.width);
  };
  const persistWidth = () => localStorage.setItem("changesSideWidth", String(layout.width));
  const startResize = (e: React.MouseEvent) => {
    const start = e.currentTarget.previousElementSibling!.getBoundingClientRect().width;
    startDrag(e, dx => resize(start + dx), persistWidth);
  };

  const changeCount = panel.changes.length;
  const changeNotice = changesNotice(changeCount, panel.changesUnavailable);
  const inChanges = activeTab ? changeOf.get(activeTab.path) : undefined;
  const dirtyTabs = panel.tabs.filter((t) => t.dirty).length;
  const picked = pickedPaths(panel.changes, panel.off, panel.prefix);
  const toDiffs = !!ship && panel.mode === "changes";
  const reading = !wide && centerReading ? centerReading : panel.reading;
  const historical = reading?.source === "committed";
  const selected = (historical ? committed?.files : local)?.find(f => f.path === reading?.path);
  const place = wide ? "wide" : centerReading ? "center" : "mini";
  const id = reading && `${place}:${diffTab(reading)}`;
  if (id && !panel.positions.has(id)) panel.positions.set(id, {});
  const revision = historical ? committed?.revision : undefined;
  const content = reading && id && selected && !(!historical && panel.changesUnavailable) ?
    <DiffCard key={revision ? JSON.stringify([scope, id]) : id}
      root={root} rev={rev} change={selected} place={place} base={base}
      revision={revision} checking={historical && comparisonHere?.rev !== rev}
      onReaderLost={focusModes} position={panel.positions.get(id)!}
      dirty={!historical && !!panel.tabs.find(t => t.path === selected.path)?.dirty}
      comments={historical ? [] : commentsOf(selected.path, true).filter(c => !detached.some(d => d.id === c.id))}
      handlers={() => panel.handlers.comments(selected.path)}
      register={(path, view, blob) => {
        if (view) {
          unreadBlobs.set(view, blob ?? null);
          panel.cards.set(path,view);
          rememberVisibleDiff(panel);
        } else panel.cards.delete(path);
        if (panel.comments.some(c => c.fromDiff && c.path === path)) bump();
      }}
      reveal={lineTarget?.path === selected.path ? lineTarget : undefined}
      onReveal={() => setLineTarget(undefined)}
      wrap={panel.wrap} onWrap={() => { panel.wrap = !panel.wrap; bump(); }}
      split={panel.split ?? (wide && window.innerWidth >= 1200)}
      onSplit={() => { panel.split = !(panel.split ?? (wide && window.innerWidth >= 1200)); bump(); }}
      onCenter={() => onCenter(reading)}
      onEdit={historical ? undefined : () => void openFile(selected.path)} />
    : <div className="code-empty muted small">{historical && branchNotice ? branchNotice :
      reading ? "Esta versão não está disponível." : "Selecione um arquivo para conferir a diferença."}</div>;
  const showDiff = !editing && (wide || (!!toDiffs && !centered));

  return (
    <div className="code-panel" data-diffs={toDiffs || undefined} data-wide={wide || undefined} data-centered={centered || undefined}
      data-branch={panel.expandedBranch || undefined} onKeyDown={onPanelKey}>
      <div className="code-browser">
      <div className="code-side" style={{ width: sideWidth }}>
        <div className="code-side-head">
          {ship && (
            <div className="segmented segmented-sm code-modes" ref={modes} tabIndex={-1} role="group" aria-label="Mostrar">
              <button type="button" aria-pressed={toDiffs} onClick={() => ((panel.mode = "changes"), refreshChanges())}>
                Alterados
              </button>
              <button type="button" aria-pressed={!toDiffs} onClick={() => ((panel.mode = "files"), bump())}>
                Todos
                {dirtyTabs > 0 && <span className="tab-dirty" role="img" aria-label={`${dirtyTabs} com alterações não salvas`} />}
              </button>
            </div>
          )}
          <button
            type="button"
            className="icon-btn"
            data-tip="Atualizar árvore e alterações"
            aria-label="Atualizar árvore e alterações"
            onClick={() => {
              refreshTree();
              refreshChanges();
              checkDisk(activeTab);
            }}
          >
            <RefreshIcon />
          </button>
        </div>
        {toDiffs ? (
          <ChangesList local={local} committed={committed?.files ?? []} base={committed?.revision.base ?? base ?? undefined}
            localNotice={panel.changesUnavailable === undefined ? "Carregando…" : panel.changesUnavailable ? changeNotice : null}
            branchNotice={branchNotice} expanded={!!panel.expandedBranch}
            selected={reading} off={panel.off} notes={kept} dirty={panel.tabs.filter(t=>t.dirty).map(t=>t.path)}
            onSelect={selectReading} onExpand={() => { panel.expandedBranch = !panel.expandedBranch; bump(); }}
            onInclude={(checked,path) => {
              for (const c of panel.changes) {
                if (path !== undefined && c.path !== path) continue;
                if (checked) panel.off.delete(c.path);
                else panel.off.add(c.path);
              }
              panel.delivery.touched = true;
              panel.delivery.baseline = undefined;
              bump();
            }} />
        ) : (
          <>
        <div className="code-search">
          <SearchIcon />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            placeholder="Buscar arquivo"
            spellCheck={false}
            aria-label="Buscar arquivo pelo nome"
          /><kbd>Ctrl P</kbd>
        </div>
        {query.trim() ? (
          <div className="code-list" role="listbox" aria-label="Arquivos encontrados">
            {searching && results.length === 0 && <div className="code-note">Procurando… (na primeira vez o repositório é indexado)</div>}
            {!searching && results.length === 0 && <div className="code-note">{searchError ? "Não foi possível buscar arquivos." : "Nenhum arquivo com esse nome."}</div>}
            {results.map((path, i) => (
              <button
                type="button"
                key={path}
                role="option"
                aria-selected={i === pick}
                className="code-result"
                onMouseEnter={() => setPick(i)}
                onClick={() => openResult(path)}
              >
                <span className="code-result-name">{baseName(path)}</span>
                <span className="code-result-dir">{dirName(path)}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="code-tree" ref={treeRef} data-drop data-dir="" onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
            <div style={{ height: rows.length * ROW, position: "relative" }}>
              {rows.slice(first, last).map((row, i) => {
                const { entry } = row;
                const status = entry.dir ? (dirtyDirs.has(entry.path) ? "M" : undefined) : changeOf.get(entry.path);
                return (
                  <button
                    type="button"
                    key={entry.path}
                    className="code-row"
                    style={{ top: (first + i) * ROW, paddingLeft: 7 + row.depth * 17, "--indent": `${row.depth * 17}px` } as React.CSSProperties}
                    data-ignored={entry.ignored || undefined}
                    data-drop={entry.dir || undefined}
                    data-dir={entry.dir ? entry.path : undefined}
                    data-change={status}
                    aria-current={entry.path === panel.active || undefined}
                    aria-expanded={entry.dir ? row.open : undefined}
                    title={entry.path}
                    onClick={() => (entry.dir ? toggleDir(entry.path) : openFile(entry.path, { preview: true }))}
                    onDoubleClick={() => !entry.dir && openFile(entry.path)}
                  >
                    {entry.dir && <span className="code-caret"><ChevronIcon open={row.open} /></span>}
                    {entry.dir ? <FolderIcon /> : <SourceFileIcon />}
                    <span className="code-row-name">{entry.name}</span>
                    {!entry.dir && panel.tabs.some(t => t.path === entry.path && t.dirty) &&
                      <span className="tab-dirty" role="img" aria-label="Alterações não salvas" />}
                    {!entry.dir && status && <small>{status === "?" ? "A" : status}</small>}
                    {row.loading && <span className="muted small">…</span>}
                  </button>
                );
              })}
            </div>
            {!panel.children.has("") && <div className="code-note">Carregando…</div>}
          </div>
        )}
        <label className="code-ignored small muted">
          <input
            type="checkbox"
            checked={panel.showIgnored}
            onChange={(e) => {
              panel.showIgnored = e.target.checked;
              dirReads.current.clear();
              panel.children.clear();
              panel.expanded.clear();
              bump();
              void loadDir("");
            }}
          />
          Mostrar ignorados pelo Git
        </label>
          </>
        )}
      </div>
      <div className="splitter" onMouseDown={startResize} role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label="Largura da lista de arquivos"
        aria-valuemin={SIDE.min} aria-valuemax={SIDE.max} aria-valuenow={sideWidth}
        onKeyDown={e => {
          if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
          e.preventDefault();
          const start = e.currentTarget.previousElementSibling!.getBoundingClientRect().width;
          resize(start + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 64 : 16));
          persistWidth();
        }} />
      <div className="code-wide-host" hidden={!editing} ref={wideHost} />
      {showDiff && content}
      {!wide && centerReading && createPortal(content, editorHost)}
      {centered && toDiffs && <div className="in-center"><SourceFileIcon />
        <span>{baseName(centerReading?.path ?? centerFile ?? "")} no centro</span>
        <button type="button" onClick={onBack}>{backLabel}</button></div>}
      {createPortal(<div className="code-main">
        {activeTab && (
          <div className="code-toolbar">
            <span className="mono small code-path" title={`${root}/${activeTab.path}`}>
              <SourceFileIcon /><span>{baseName(activeTab.path)}</span>
            </span>
            <span className="spacer" />
            {activeTab.kind === "text" && (
              <>
                {inChanges && inChanges !== "?" && inChanges !== "A" && (
                  <label className="code-toggle small" title="Marca o que mudou desde o último commit">
                    <input
                      type="checkbox"
                      checked={activeTab.diff}
                      onChange={(e) => {
                        activeTab.diff = e.target.checked;
                        applyDiff(activeTab);
                      }}
                    />
                    Diferenças
                  </label>
                )}
                <span className="muted small">
                  {activeTab.encoding === "windows-1252" ? "ANSI" : activeTab.encoding === "utf-8-bom" ? "UTF-8 BOM" : "UTF-8"} ·{" "}
                  {activeTab.eol === "\r\n" ? "CRLF" : "LF"}
                </span>
                {editing && <button type="button" className="btn btn-small code-done"
                  onClick={() => {
                    setEditingWide(false);
                    if (changeOf.has(activeTab.path)) goToDiff(activeTab.path);
                  }}>Fechar editor</button>}
                <button type="button" className="btn btn-accent btn-small" disabled={!activeTab.dirty} onClick={() => save(activeTab)}>
                  Salvar
                </button>
              </>
            )}
          </div>
        )}

        {closing && activeTab?.path === closing && (
          <dialog ref={closeDialog} className="changes-modal code-banner" aria-label="Alterações não salvas"
            onCancel={() => setClosing(null)}>
            <header>
              <WarnIcon /><h2>Alterações não salvas</h2>
              <button type="button" className="icon-btn" aria-label="Fechar aviso" onClick={() => setClosing(null)}><CloseIcon /></button>
            </header>
            <p>Há uma edição em <strong>{baseName(closing)}</strong>. O que você quer fazer antes de fechar a aba?</p>
            <footer>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setClosing(null)}>Cancelar</button>
              <button type="button" className="btn btn-ghost btn-small discard-edit" disabled={savingClose} onClick={() => closeTab(closing, true)}>Descartar</button>
              <button type="button" className="btn btn-accent btn-small" disabled={savingClose} onClick={async () => {
                const dialog = closeDialog.current;
                setSavingClose(true);
                const saved = await save(activeTab);
                setSavingClose(false);
                if (dialog && dialog === closeDialog.current && dialog.open) {
                  if (saved && !activeTab.dirty) closeTab(closing);
                  else setClosing(null);
                }
              }}>Salvar e fechar</button>
            </footer>
          </dialog>
        )}
        {activeTab?.external && (
          <div className="code-banner warning">
            <span className="code-banner-text">O arquivo mudou no disco (talvez pelo Claude) e você tem alterações não salvas.</span>
            <span className="code-banner-actions">
              <button type="button" className="banner-btn banner-btn-main" onClick={() => checkDisk(activeTab, true)} title="Descarta o que você mudou e mostra a versão do disco">
                Recarregar
              </button>
              <button type="button" className="banner-btn" onClick={() => save(activeTab, true)} title="Grava a sua versão por cima da do disco">
                Manter a minha
              </button>
            </span>
          </div>
        )}
        {problem && (
          <div className="code-banner error">
            <span className="code-banner-text">{problem}</span>
            <span className="code-banner-actions">
              <button type="button" className="banner-btn" onClick={() => setProblem(null)}>
                Ok
              </button>
            </span>
          </div>
        )}
        {activeTab?.kind === "deleted" && <div className="code-banner muted small">Arquivo apagado. Mostrando a versão do último commit.</div>}

        {activeTab?.kind === "text" && <div className="edit-path"><span>{activeTab.path}</span><kbd>Ctrl S</kbd></div>}
        <div className="code-editor" ref={hostRef} style={{ display: activeTab?.state ? "block" : "none" }} />
        {activeTab?.kind === "text" && <div className="edit-state">{activeTab.dirty ? "Alterações não salvas" : "Edição local"}</div>}
        {!activeTab?.state && (
          <div className="code-empty muted">
            {!activeTab && (
              <>
                <p>Escolha um arquivo ao lado ou busque pelo nome.</p>
                <p className="small">Um clique abre uma prévia; dois cliques ou editar mantém o arquivo aberto. Ctrl+S salva.</p>
              </>
            )}
            {activeTab?.kind === "binary" && <p>Arquivo binário ({formatSize(activeTab.size)}), não dá para mostrar aqui.</p>}
            {activeTab?.kind === "large" && <p>Arquivo grande demais para o editor ({formatSize(activeTab.size)}).</p>}
            {activeTab?.kind === "error" && <p>{activeTab.error}</p>}
          </div>
        )}
      </div>, mount)}
      </div>
      <div className="changes-footer">
        <span hidden ref={noteIcon}><NoteIcon /></span>
        {!!detached.length && <DraftRecovery onEmpty={focusModes} editorHost={editorHost} drafts={detached} changed={noteChanged}
          actions={panel.handlers.comments()} sending={sending} />}
        {problem && !centerFile && !editing && <div className="code-banner error" role="alert">{problem}
          <button type="button" className="banner-btn" onClick={() => setProblem(null)}>Ok</button></div>}
        {notice && <div className="ship-notice small" role="status">{notice}
          <button type="button" className="cm-review-link" onClick={() => setNotice(null)}>Ok</button></div>}
        {ship && <ChangesReview onEmpty={focusModes} changed={noteChanged} notes={kept} agent={ship.agent} sending={sending} blocked={ship.sendBlocked} chat={!!ship.prepare}
          onRead={c => void goToComment(c)} onRemove={id => panel.handlers.comments().remove(id)}
          onSend={() => (ship.prepare ? prepareComments() : void sendComments(kept))} />}
        {ship && <ShipFooter
          root={root} ship={ship} info={info?.scope === infoScope ? info.value : undefined}
          reading={info?.scope !== infoScope || !info.ticket} isCurrent={() => info?.ticket === currentContext.current}
          changes={panel.repository} picked={picked} local={local} off={panel.off}
          unavailable={panel.changesUnavailable !== false || !rev} revision={rev}
          visible={visible} unsaved={dirtyTabs} delivery={panel.delivery} onRefresh={refreshChanges}
          onEdit={() => {
            const tab = panel.tabs.find(t => t.dirty);
            if (tab) void openFile(tab.path);
          }}
          onRead={path => selectReading({ source:"local", path })}
          onBranch={committed?.files.length ? () => {
            panel.expandedBranch = true;
            selectReading({ source:"committed", path:committed.files[0].path });
          } : undefined}
          onReturn={focusModes} />}
      </div>
    </div>
  );
}
