import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "../../lib/diagnostics";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { terminalLaunch } from "../../lib/terminals";
import { Transaction, type Text, type TransactionSpec } from "@codemirror/state";
import {
  baseName,
  CHANGE_LABEL,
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
import { ChevronIcon, CloseIcon, RefreshIcon } from "../Icons";
import { commentExtension, setComments, type CommentHandlers, type LineComment } from "./comments";
import { DiffCard } from "./DiffCard";
import { ShipDialog, type ShipProps } from "./ShipDialog";
import type { PendingPush } from "../../lib/commitCheck";
import { ShipFooter } from "./ShipFooter";
import { reviewMessage, sameChanges, type ReviewComment, type ShipInfo } from "../../lib/ship";
import { clamp, loadNumber, startDrag } from "../../lib/layout";
import { useFileDrop } from "../../lib/drop";
import { baseExtensions, diffExtension, diffSlot, EditorState, EditorView, languageFor, languageSlot } from "./editor";
import { canReplace, fileWriter } from "../../lib/editorSync";
import { uncollapseUnchanged } from "@codemirror/merge";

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
type PanelState = {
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
  /** Mensagem de commit em edição (null = a sugerida). */
  message: string | null;
  /** A pessoa já mexeu na entrega desta lista de arquivos. */
  touched: boolean;
  /** O commit recusou a lista e ela ainda não foi conferida de novo. */
  refused: boolean;
  /** Commit feito cujo envio falhou. */
  pending: PendingPush | null;
  /** Comentários de revisão (guardados e rascunhos), de todos os arquivos. */
  comments: (ReviewComment & { draft?: boolean; fromDiff: boolean })[];
  /** Chamados pelo editor; trocados a cada montagem do painel. */
  handlers: { save: () => void; change: (doc: Text) => void; comments: (diffPath?: string) => CommentHandlers };
  /** Diferenças na tela, por arquivo. */
  cards: Map<string, EditorView>;
  /** Estado atual do editor de um arquivo (o mostrado vive na view, não na aba). */
  live: (tab: OpenFile) => EditorState | null;
};

const panels = new Map<string, PanelState>();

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
      changes: [],
      off: new Set(),
      message: null,
      touched: false,
      refused: false,
      pending: null,
      cards: new Map(),
      comments: [],
      handlers: {
        save: () => {},
        change: () => {},
        comments: () => ({ read: () => "", add: () => {}, keep: () => {}, send: () => {}, cancel: () => {}, remove: () => {}, edit: () => {}, type: () => {}, blocked: () => null }),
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

const ROW = 24;

/** Largura da coluna de arquivos, igual em todas as tarefas. */
const SIDE = { min: 200, max: 480, initial: 256 };
const layout = { width: clamp(loadNumber("changesSideWidth", SIDE.initial), SIDE.min, SIDE.max) };
let lastSearchSignal = 0;

export type FileRequest = { path: string; action: "select" | "pin" | "close"; n: number };

type Props = {
  editorHost: HTMLElement;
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
export default function CodePanel({ sessionId, root, searchSignal, openRequest, changesRequest = 0, visible, editorHost, centerSelection, fileRequest, onFind, onFiles, onChanges, ship }: Props) {
  const panel = panelOf(sessionId, ship ? "changes" : "files");
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [problem, setProblem] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);

  const viewRef = useRef<EditorView | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  /** Arquivo mostrado no editor agora (o estado dele vive na view). */
  const shownRef = useRef<OpenFile | null>(null);
  const revealFile = useRef(false);
  const opening = useRef<{ path: string } | null>(null);
  // Uma leitura antiga não deve selecionar o arquivo depois de outra escolha.
  useLayoutEffect(() => () => { opening.current = null; }, [visible, centerSelection, panel]);
  const stateOf = (tab: OpenFile) => (shownRef.current === tab && viewRef.current ? viewRef.current.state : tab.state);
  panel.live = stateOf;

  const activeTab = panel.tabs.find((t) => t.path === panel.active) ?? null;

  // ---------- Árvore ----------

  const loadDir = useCallback(
    async (dir: string) => {
      try {
        const list = await invoke<DirEntry[]>("fs_list_dir", { root, dir, showIgnored: panel.showIgnored });
        panel.children.set(dir, list);
      } catch (e) {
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

  const [info, setInfo] = useState<ShipInfo | null>(null);
  /** Sobe quando o disco pode ter mudado: as diferenças na tela são relidas. */
  const [rev, setRev] = useState(0);
  const shipOn = !!ship;
  const githubUrl = ship?.githubUrl ?? "";
  const gitlabUrl = ship?.gitlabUrl ?? "";
  const refreshChanges = useCallback(async () => {
    const changes = await invoke<Change[]>("git_changes", { root }).catch(() => null);
    panel.changesUnavailable = changes === null;
    if (changes) {
      if (!sameChanges(panel.changes, changes)) panel.changes = changes;
      // O arquivo que saiu da lista (commitado ou desfeito) volta marcado se mudar de novo.
      for (const path of panel.off) if (!changes.some((c) => c.path === path)) panel.off.delete(path);
      if (!changes.length) panel.touched = false;
    }
    setRev((n) => n + 1);
    bump();
    if (shipOn) invoke<ShipInfo>("ship_info", { root, githubUrl, gitlabUrl }).then(setInfo, () => {});
  }, [root, panel, shipOn, githubUrl, gitlabUrl]);

  useEffect(() => {
    if (!panel.children.has("")) loadDir("");
    refreshChanges();
  }, [panel, loadDir, refreshChanges]);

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
      if (!tab || !stateOf(tab) || tab.kind !== "text") return;
      try {
        await writeTab(root, tab, panel.live, force);
        refreshChanges();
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
    }
  };

  // ---------- Comentários de revisão ----------

  const [sending, setSending] = useState(false);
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
    .map(c => ({ id: c.id, line: c.line, text: c.text, draft: !!c.draft }));
  const kept = panel.comments.filter((c) => !c.draft);

  const sendComments = async (list: ReviewComment[]) => {
    if (!ship || !list.length) return;
    const why = ship.sendBlocked;
    if (why) {
      setNotice(why);
      return;
    }
    setSending(true);
    try {
      await ship.sendToClaude(reviewMessage(list));
      const sent = new Set(list.map((c) => c.id));
      panel.comments = panel.comments.filter((c) => !sent.has(c.id));
      setNotice(`${list.length === 1 ? "Comentário mandado" : `${list.length} comentários mandados`} ao ${ship.agent}.`);
      syncComments();
    } catch (e) {
      setProblem(`Não foi possível mandar ao ${ship.agent}: ${String(e)}`);
    }
    setSending(false);
    bump();
  };

  const lineText = (path: string, line: number, fromDiff: boolean) => {
    const tab = panel.tabs.find((t) => t.path === path);
    const doc = (fromDiff && panel.cards.get(path)?.state.doc) || (tab && stateOf(tab)?.doc);
    return doc && line <= doc.lines ? doc.line(line).text : "";
  };

  panel.handlers.comments = (diffPath) => ({
    add: (line) => {
      const path = diffPath ?? shownRef.current?.path;
      if (!path) return;
      const fromDiff = diffPath !== undefined;
      panel.comments = panel.comments.filter(c => !(c.draft && !c.text.trim()));
      const open = panel.comments.find(c => c.draft && c.path === path && c.line === line);
      if (open) open.fromDiff = fromDiff;
      else panel.comments.push({ id: `c${Date.now()}`, path, line, text: "", snippet: lineText(path, line, fromDiff), draft: true, fromDiff });
      syncComments();
      bump();
    },
    read: id => panel.comments.find(c => c.id === id)?.text ?? "",
    type: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (c) c.text = text;
    },
    keep: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c) return;
      Object.assign(c, { text: text.trim(), draft: false, snippet: lineText(c.path, c.line, c.fromDiff) || c.snippet });
      syncComments();
      bump();
    },
    send: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c) return;
      Object.assign(c, { text: text.trim(), draft: false });
      void sendComments(panel.comments.filter((x) => !x.draft));
    },
    cancel: (id) => {
      panel.comments = panel.comments.filter((c) => c.id !== id);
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
      c.draft = true;
      c.fromDiff = diffPath !== undefined;
      syncComments();
      bump();
    },
    blocked: () => (ship ? ship.sendBlocked : "Indisponível."),
  });

  /** Mostra a diferença do arquivo; com a linha, rola até ela. */
  const goToDiff = (path: string, line?: number) => {
    opening.current = null;
    panel.mode = "changes";
    setQuery("");
    bump();
    requestAnimationFrame(() => {
      const card = diffsRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
      card?.scrollIntoView({ block: "start" });
      const view = panel.cards.get(path);
      if (!line || !view) return;
      const at = view.state.doc.line(Math.min(line, view.state.doc.lines)).from;
      view.dispatch({ effects: uncollapseUnchanged.of(at) });
      requestAnimationFrame(() => {
        const { node } = view.domAtPos(at);
        (node instanceof HTMLElement ? node : node.parentElement)?.scrollIntoView({ block: "center" });
      });
    });
  };

  /** Leva até a linha comentada, na diferença ou no editor. */
  const goToComment = async (c: Pick<ReviewComment, "path" | "line">) => {
    if (panel.changes.some(file => file.path === c.path)) return goToDiff(c.path, c.line);
    if (!await openFile(c.path)) return;
    requestAnimationFrame(() => {
      const view = viewRef.current;
      if (!view || shownRef.current?.path !== c.path) return;
      const line = view.state.doc.line(Math.min(c.line, view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    });
  };

  /** Mensagem levada do rodapé para o diálogo do PR/MR. */
  const [shipping, setShipping] = useState<string | null>(null);
  const diffsRef = useRef<HTMLDivElement>(null);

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
      revealFile.current = true;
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
    revealFile.current = true;
    bump();
    if (tab.state && tab.kind === "text") {
      const lang = await languageFor(path);
      updateTab(tab, { effects: languageSlot.reconfigure(lang) });
      if (tab.diff) await applyDiff(tab);
      syncComments(tab);
    }
    return panel.active === path;
  };

  const closeTab = (path: string, discard = false) => {
    const index = panel.tabs.findIndex((t) => t.path === path);
    const tab = panel.tabs[index];
    if (!tab) return;
    // Uma aba limpa de outro caminho não interfere na leitura pendente.
    if (tab.dirty || opening.current?.path === path) opening.current = null;
    if (tab.dirty && !discard) {
      revealFile.current = true;
      panel.active = path;
      setClosing(path);
      bump();
      return;
    }
    setClosing(null);
    panel.tabs.splice(index, 1);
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
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let stale = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const found = await invoke<string[]>("fs_find", { root, query }).catch(() => []);
      if (stale) return;
      setResults(found);
      setPick(0);
      setSearching(false);
    }, 120);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, root]);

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
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyP") {
      e.preventDefault();
      onFind();
    }
  };

  // ---------- Divisória entre árvore e editor ----------

  const startResize = (e: React.MouseEvent) => {
    const start = layout.width;
    startDrag(
      e,
      (dx) => {
        layout.width = clamp(start + dx, SIDE.min, SIDE.max);
        bump();
      },
      () => localStorage.setItem("changesSideWidth", String(layout.width)),
    );
  };

  const changeCount = panel.changes.length;
  const changeNotice = changesNotice(changeCount, panel.changesUnavailable);
  const inChanges = activeTab ? changeOf.get(activeTab.path) : undefined;
  const dirtyTabs = panel.tabs.filter((t) => t.dirty).length;
  const picked = panel.off.size ? panel.changes.filter((c) => !panel.off.has(c.path)).map((c) => c.path) : null;
  const toDiffs = !!ship && panel.mode === "changes";

  return (
    <div className="code-panel" data-diffs={toDiffs || undefined} onKeyDown={onPanelKey}>
      <div className="code-side" style={{ width: layout.width }}>
        <div className="code-side-head">
          {ship && (
            <div className="segmented segmented-sm code-modes" role="group" aria-label="Mostrar">
              <button type="button" aria-pressed={toDiffs} onClick={() => ((panel.mode = "changes"), refreshChanges())}>
                Alterados {changeCount > 0 && changeCount}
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
          <div className="code-list">
            {changeNotice && changeCount === 0 && (
              <div className={panel.changesUnavailable ? "error" : "code-note"} role="status">
                {changeNotice}
              </div>
            )}
            {panel.changes.map((c) => {
              const notes = kept.filter((k) => k.path === c.path).length;
              return (
                <div key={c.path} className="change-row">
                  <input
                    type="checkbox"
                    checked={!panel.off.has(c.path)}
                    aria-label={`Incluir ${c.path} no commit`}
                    onChange={(e) => {
                      if (e.target.checked) panel.off.delete(c.path);
                      else panel.off.add(c.path);
                      panel.touched = true;
                      bump();
                    }}
                  />
                  <button type="button" onClick={() => goToDiff(c.path)} title={`${c.path} · ${CHANGE_LABEL[c.status]}`}>
                    <span className="change-name">{baseName(c.path)}</span>
                    {notes > 0 && <span className="change-notes" aria-label={`${notes} ${notes === 1 ? "comentário" : "comentários"}`}>{notes}</span>}
                    <span className="change-status mono" data-change={c.status}>{c.status === "?" ? "A" : c.status}</span>
                  </button>
                </div>
              );
            })}
            {ship && kept.length > 0 && (
              <section className="change-comments">
                <h3>{kept.length === 1 ? "1 comentário seu" : `${kept.length} comentários seus`}</h3>
                  <ul className="ship-comments" aria-label="Comentários guardados">
                    {kept.map((c) => (
                      <li key={c.id}>
                        <button type="button" className="ship-comment" onClick={() => goToComment(c)} title={c.text}>
                          <span className="mono small">
                            {baseName(c.path)}:{c.line}
                          </span>
                          <span className="ship-comment-text">{c.text}</span>
                        </button>
                        <button type="button" className="icon-btn" aria-label="Remover comentário" data-tip="Remover" data-tip-side="left" onClick={() => panel.handlers.comments().remove(c.id)}>
                          <CloseIcon />
                        </button>
                      </li>
                    ))}
                  </ul>
                <button
                  type="button"
                  className="btn btn-accent btn-small"
                  disabled={sending || !!ship.sendBlocked}
                  data-tip={ship.sendBlocked ?? `Manda os comentários ao ${ship.agent} da tarefa para ele ajustar`}
                  onClick={() => sendComments(kept)}
                >
                  {sending ? "Mandando…" : `Pedir os ajustes ao ${ship.agent}`}
                </button>
              </section>
            )}
          </div>
        ) : (
          <>
        <div className="code-search">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            placeholder="Buscar arquivo pelo nome (Ctrl+P)"
            spellCheck={false}
            aria-label="Buscar arquivo pelo nome"
          />
        </div>
        {query.trim() ? (
          <div className="code-list" role="listbox" aria-label="Arquivos encontrados">
            {searching && results.length === 0 && <div className="code-note">Procurando… (na primeira vez o repositório é indexado)</div>}
            {!searching && results.length === 0 && <div className="code-note">Nenhum arquivo com esse nome.</div>}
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
                    style={{ top: (first + i) * ROW, paddingLeft: 8 + row.depth * 14 }}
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
                    <span className="code-caret">{entry.dir ? <ChevronIcon open={row.open} /> : null}</span>
                    <span className="code-row-name">{entry.name}</span>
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
              refreshTree();
            }}
          />
          Mostrar arquivos ignorados pelo git
        </label>
          </>
        )}
      </div>
      <div className="splitter" onMouseDown={startResize} role="separator" aria-orientation="vertical" aria-label="Largura da lista de arquivos" />

      {/* As diferenças ficam montadas ao ir para o editor: a rolagem e os rascunhos continuam lá. */}
      {ship && (
        <div className="code-diffs" ref={diffsRef} style={toDiffs ? undefined : { display: "none" }}>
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

          {notice && (
            <div className="ship-notice small" role="status">
              <span>{notice}</span>
              <button type="button" className="cm-review-link" onClick={() => setNotice(null)}>
                Ok
              </button>
            </div>
          )}
          {changeCount === 0 && !panel.changesUnavailable && (
            <div className="code-empty muted">
              <h2>Nenhuma alteração ainda</h2>
              <p>Os arquivos aparecem aqui assim que o {ship.agent} editar algo.</p>
            </div>
          )}
          {panel.changes.map((c) => (
            <DiffCard
              key={`${c.path}:${c.status}`}
              root={root}
              change={c}
              rev={rev}
              comments={commentsOf(c.path, true)}
              handlers={() => panel.handlers.comments(c.path)}
              register={(path, view) => (view ? panel.cards.set(path, view) : panel.cards.delete(path))}
              onEdit={c.status === "D" ? undefined : () => void openFile(c.path, { diff: true })}
            />
          ))}
        </div>
      )}

      {createPortal(<div className="code-main">
        {activeTab && (
          <div className="code-toolbar">
            <span className="mono small code-path" title={`${root}/${activeTab.path}`}>
              {activeTab.path}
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
                <button type="button" className="btn btn-ghost btn-small" disabled={!activeTab.dirty} onClick={() => save(activeTab)}>
                  Salvar
                </button>
              </>
            )}
          </div>
        )}

        {closing && activeTab?.path === closing && (
          <div className="code-banner warning">
            <span className="code-banner-text">{baseName(closing)} tem alterações não salvas.</span>
            <span className="code-banner-actions">
              <button type="button" className="banner-btn banner-btn-main" onClick={async () => (await save(activeTab), closeTab(closing))}>
                Salvar e fechar
              </button>
              <button type="button" className="banner-btn" onClick={() => closeTab(closing, true)}>
                Descartar
              </button>
              <button type="button" className="banner-btn" onClick={() => setClosing(null)}>
                Cancelar
              </button>
            </span>
          </div>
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

        <div className="code-editor" ref={hostRef} style={{ display: activeTab?.state ? "block" : "none" }} />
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
      </div>, editorHost)}
      {ship && (
        <ShipFooter
          root={root}
          ship={ship}
          info={info}
          changes={panel.changes}
          picked={picked}
          unavailable={panel.changesUnavailable}
          visible={visible}
          unsaved={dirtyTabs}
          message={panel.message}
          onMessage={(m) => {
            panel.message = m;
            panel.touched = m !== null;
            bump();
          }}
          touched={panel.touched}
          refused={panel.refused}
          onRefused={(refused) => {
            panel.refused = refused;
            bump();
          }}
          pending={panel.pending}
          onPending={(pending) => {
            panel.pending = pending;
            bump();
          }}
          onOpenRequest={setShipping}
          onNotice={setNotice}
          onRefresh={refreshChanges}
        />
      )}
      {ship && shipping !== null && (
        <ShipDialog
          key={root}
          root={root}
          ship={ship}
          info={info}
          changes={panel.changes}
          picked={picked}
          message={shipping}
          unavailable={panel.changesUnavailable}
          onClose={() => setShipping(null)}
          onDone={(msg) => {
            setShipping(null);
            panel.message = null;
            panel.touched = false;
            setNotice(msg);
            refreshChanges();
          }}
          onStale={refreshChanges}
        />
      )}
    </div>
  );
}
