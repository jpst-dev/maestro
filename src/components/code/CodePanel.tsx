import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { invoke } from "../../lib/diagnostics";
import { listen } from "@tauri-apps/api/event";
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
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChangesIcon, ChevronIcon, CloseIcon, FilesIcon, RefreshIcon, SearchIcon, SummaryIcon, BrowserIcon } from "../Icons";
import { commentExtension, setComments, type CommentHandlers, type LineComment } from "./comments";
import { ShipDialog, type ShipProps } from "./ShipDialog";
import { requestKind, reviewMessage, type ReviewComment, type ShipInfo } from "../../lib/ship";
import { clamp, startDrag } from "../../lib/layout";
import { useFileDrop } from "../../lib/drop";
import { baseExtensions, diffExtension, diffSlot, EditorState, EditorView, languageFor, languageSlot } from "./editor";
import { canReplace, fileWriter } from "../../lib/editorSync";

type OpenFile = {
  path: string;
  kind: "text" | "binary" | "large" | "deleted" | "error";
  state: EditorState | null;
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
  mode: "files" | "changes";
  /** Aba do painel da direita: o resumo da sessão ou os arquivos. */
  inspector: "summary" | "browser" | "files";
  showIgnored: boolean;
  changes: Change[];
  changesUnavailable?: boolean;
  /** A área do editor está aberta (só depois de abrir um arquivo). */
  editor: boolean;
  /** Conta as aberturas de arquivo: o app mostra a aba do arquivo a cada uma. */
  opened: number;
  /** Comentários de revisão (guardados e rascunhos), de todos os arquivos. */
  comments: (ReviewComment & { draft?: boolean })[];
  /** Chamados pelo editor; trocados a cada montagem do painel. */
  handlers: { save: () => void; change: (doc: Text) => void; comments: CommentHandlers };
  /** Estado atual do editor de um arquivo (o mostrado vive na view, não na aba). */
  live: (tab: OpenFile) => EditorState | null;
};

const panels = new Map<string, PanelState>();

function panelOf(id: string): PanelState {
  let p = panels.get(id);
  if (!p) {
    p = {
      children: new Map(),
      expanded: new Set(),
      tabs: [],
      active: null,
      mode: "files",
      inspector: "summary",
      showIgnored: false,
      changes: [],
      editor: false,
      opened: 0,
      comments: [],
      handlers: {
        save: () => {},
        change: () => {},
        comments: { add: () => {}, keep: () => {}, send: () => {}, cancel: () => {}, remove: () => {}, edit: () => {}, type: () => {}, blocked: () => null },
      },
      live: (tab) => tab.state,
    };
    panels.set(id, p);
  }
  return p;
}

/** Arquivo aberto, como aparece na barra de abas do app. */
export type FileTab = { path: string; preview: boolean; dirty: boolean };

/** Pedido do app para um arquivo aberto (a barra de abas fica no app). */
export type FileRequest = { action: "activate" | "close" | "pin"; path: string; n: number };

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

/** Largura da coluna de arquivos: mínima, e máxima pela janela (igual ao max-width do CSS),
 *  para nunca espremer o terminal nem sobrar espaço vazio ao lado da coluna. */
const SIDE_MIN = 264;
/** Abaixo desta largura de janela, a coluna começa recolhida. */
const NARROW = 1200;
const sideMax = () => Math.max(SIDE_MIN, Math.min(480, window.innerWidth * 0.4));

/** Largura e estado da coluna de arquivos, iguais em todas as sessões. */
const layout = {
  width: Math.max(SIDE_MIN, Number(localStorage.getItem("codeSideWidth")) || 360),
  // Sem escolha salva, começa recolhida (só o trilho de ícones) em janela
  // estreita, para o terminal não ficar espremido; depois vale a escolha.
  collapsed: (localStorage.getItem("codeSideCollapsed") ?? (window.innerWidth < NARROW ? "1" : "0")) === "1",
};
let lastSearchSignal = 0;

type Props = {
  sessionId: string;
  root: string;
  /** Muda quando o atalho de busca é usado, para focar o campo. */
  searchSignal: number;
  /** Arquivo pedido de fora (ex.: "ver diferença" no chat); `n` muda a cada pedido. */
  openRequest?: { path: string; diff: boolean; n: number } | null;
  /** Muda a cada pedido de abrir/recolher o painel da sessão (botão da faixa e atalho). */
  sideSignal?: number;
  /** Pedido para abrir a aba Alterações (o "Revisar alterações" do Quadro); muda a cada pedido. */
  changesRequest?: number;
  showSummary?: boolean;
  /** Avisa o app se o editor está aberto e se a coluna está aberta, para ajustar a largura. */
  onLayout?: (layout: { editor: boolean; expanded: boolean }) => void;
  /** O editor aparece só quando a aba de um arquivo está escolhida no app. */
  showEditor: boolean;
  /** Ativar, fechar ou fixar um arquivo pela barra de abas do app; `n` muda a cada pedido. */
  fileRequest?: FileRequest | null;
  /** Arquivos abertos, o escolhido e o contador de aberturas, a cada mudança. */
  onFiles?: (tabs: FileTab[], active: string | null, opened: number) => void;
  /** Conteúdo da aba "Resumo" (montado pelo app, que tem o PR e o CI). */
  summary?: React.ReactNode;
  /** Conteúdo da aba "Navegador" (fica montado para a página não recarregar). */
  browser?: React.ReactNode;
  /** Revisão e entrega: mandar comentários ao Claude, commit e PR/MR. */
  ship?: ShipProps;
};

export default function CodePanel({ sessionId, root, searchSignal, openRequest, sideSignal = 0, changesRequest = 0, showSummary, onLayout, showEditor, fileRequest, onFiles, summary, browser, ship }: Props) {
  const panel = panelOf(sessionId);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [problem, setProblem] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);

  const viewRef = useRef<EditorView | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  /** Arquivo mostrado no editor agora (o estado dele vive na view). */
  const shownRef = useRef<OpenFile | null>(null);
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
  const shipOn = !!ship;
  const githubUrl = ship?.githubUrl ?? "";
  const gitlabUrl = ship?.gitlabUrl ?? "";
  const refreshChanges = useCallback(async () => {
    const changes = await invoke<Change[]>("git_changes", { root }).catch(() => null);
    panel.changesUnavailable = changes === null;
    if (changes) panel.changes = changes;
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
      const list: LineComment[] = panel.comments.filter((c) => c.path === tab.path).map((c) => ({ id: c.id, line: c.line, text: c.text, draft: !!c.draft }));
      updateTab(tab, { effects: setComments.of(list) });
    }
  };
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
      setNotice(`${list.length === 1 ? "Comentário mandado" : `${list.length} comentários mandados`} ao Claude da sessão.`);
      syncComments();
    } catch (e) {
      setProblem(`Não foi possível mandar ao Claude: ${String(e)}`);
    }
    setSending(false);
    bump();
  };

  const lineText = (path: string, line: number) => {
    const tab = panel.tabs.find((t) => t.path === path);
    const doc = tab && stateOf(tab)?.doc;
    return doc && line <= doc.lines ? doc.line(line).text : "";
  };

  panel.handlers.comments = {
    add: (line) => {
      const path = shownRef.current?.path;
      if (!path) return;
      // Um rascunho por vez: o anterior vazio some.
      panel.comments = panel.comments.filter((c) => !(c.draft && !c.text.trim()));
      const open = panel.comments.find((c) => c.draft && c.path === path && c.line === line);
      if (!open) panel.comments.push({ id: `c${Date.now()}`, path, line, text: "", snippet: lineText(path, line), draft: true });
      syncComments();
      bump();
    },
    type: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (c) c.text = text;
    },
    keep: (id, text) => {
      const c = panel.comments.find((x) => x.id === id);
      if (!c) return;
      Object.assign(c, { text: text.trim(), draft: false, snippet: lineText(c.path, c.line) || c.snippet });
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
      syncComments();
      bump();
    },
    blocked: () => (ship ? ship.sendBlocked : "Indisponível."),
  };

  /** Abre o arquivo do comentário com as diferenças e leva até a linha. */
  const goToComment = async (c: ReviewComment) => {
    const status = changeOf.get(c.path);
    await openFile(c.path, { diff: !!status && status !== "?" && status !== "A" });
    requestAnimationFrame(() => {
      const view = viewRef.current;
      if (!view || shownRef.current?.path !== c.path) return;
      const line = view.state.doc.line(Math.min(c.line, view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    });
  };

  const [shipping, setShipping] = useState<"commit" | "pr" | null>(null);

  const newState = (text: string, readOnly = false) =>
    EditorState.create({
      doc: text,
      extensions: [
        baseExtensions(
          () => panel.handlers.save(),
          (doc) => panel.handlers.change(doc),
        ),
        readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : commentExtension(() => panel.handlers.comments),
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
    panel.editor = true;
    panel.opened += 1;
    const existing = panel.tabs.find((t) => t.path === path);
    if (existing) {
      if (!opts.preview) existing.preview = false;
      if (opts.diff && !existing.diff) {
        existing.diff = true;
        await applyDiff(existing);
      }
      panel.active = path;
      bump();
      return;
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
    // Um clique substitui a prévia anterior (se não foi editada).
    const previewIndex = opts.preview ? panel.tabs.findIndex((t) => t.preview && !t.dirty) : -1;
    if (previewIndex >= 0) panel.tabs.splice(previewIndex, 1, tab);
    else {
      const at = panel.tabs.findIndex((t) => t.path === panel.active);
      panel.tabs.splice(at < 0 ? panel.tabs.length : at + 1, 0, tab);
    }
    panel.active = path;
    bump();
    if (tab.state && tab.kind === "text") {
      const lang = await languageFor(path);
      updateTab(tab, { effects: languageSlot.reconfigure(lang) });
      if (tab.diff) await applyDiff(tab);
      syncComments(tab);
    }
  };

  const closeTab = (path: string, discard = false) => {
    const index = panel.tabs.findIndex((t) => t.path === path);
    const tab = panel.tabs[index];
    if (!tab) return;
    if (tab.dirty && !discard) {
      panel.active = path;
      setClosing(path);
      bump();
      return;
    }
    setClosing(null);
    panel.tabs.splice(index, 1);
    if (panel.active === path) panel.active = (panel.tabs[index] ?? panel.tabs[index - 1])?.path ?? null;
    // Sem arquivo aberto, a área do editor some e fica só a coluna.
    if (!panel.tabs.length) panel.editor = false;
    bump();
  };

  // Cria o editor uma vez e troca o arquivo mostrado com setState.
  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({ parent: hostRef.current });
    viewRef.current = view;
    return () => {
      if (shownRef.current) shownRef.current.state = view.state;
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
    if (shownRef.current) shownRef.current.state = view.state;
    shownRef.current = target;
    if (target?.state) view.setState(target.state);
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
    const off = listen<{ id: string }>("pty://activity", ({ payload }) => {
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

  const setCollapsed = (collapsed: boolean) => {
    layout.collapsed = collapsed;
    localStorage.setItem("codeSideCollapsed", collapsed ? "1" : "0");
    bump();
  };

  /** Abre a coluna (se recolhida) e foca a busca. */
  const wantSearch = useRef(false);
  const focusSearch = () => {
    wantSearch.current = true;
    panel.inspector = "files";
    if (layout.collapsed) setCollapsed(false);
    else bump();
  };
  useEffect(() => {
    if (wantSearch.current && searchRef.current) {
      wantSearch.current = false;
      searchRef.current.focus();
      searchRef.current.select();
    }
  });

  // Largura no app: editor aberto ou só a coluna/trilho.
  const lastLayout = useRef("");
  useEffect(() => {
    const key = `${panel.editor}:${layout.collapsed}`;
    if (key === lastLayout.current) return;
    lastLayout.current = key;
    onLayout?.({ editor: panel.editor, expanded: !layout.collapsed });
  });
  useEffect(() => {
    if (!showSummary) return;
    panel.inspector = "summary";
    setCollapsed(false);
  }, [showSummary]);

  const lastSideSignal = useRef(sideSignal);
  useEffect(() => {
    if (sideSignal === lastSideSignal.current) return;
    lastSideSignal.current = sideSignal;
    setCollapsed(!layout.collapsed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sideSignal]);

  const lastChangesRequest = useRef(0);
  useEffect(() => {
    if (!changesRequest || changesRequest === lastChangesRequest.current) return;
    lastChangesRequest.current = changesRequest;
    panel.inspector = "files";
    panel.mode = "changes";
    setCollapsed(false);
    refreshChanges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesRequest]);

  const lastOpenRequest = useRef(0);
  useEffect(() => {
    if (!openRequest || openRequest.n === lastOpenRequest.current) return;
    lastOpenRequest.current = openRequest.n;
    void openFile(openRequest.path, { diff: openRequest.diff });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const lastFileRequest = useRef(fileRequest?.n ?? 0);
  useEffect(() => {
    if (!fileRequest || fileRequest.n === lastFileRequest.current) return;
    lastFileRequest.current = fileRequest.n;
    const tab = panel.tabs.find((t) => t.path === fileRequest.path);
    if (!tab) return;
    if (fileRequest.action === "close") closeTab(tab.path);
    else {
      if (fileRequest.action === "pin") tab.preview = false;
      panel.active = tab.path;
      bump();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileRequest]);

  // A barra de abas do app mostra os arquivos abertos.
  const lastFiles = useRef("");
  useEffect(() => {
    const tabs = panel.tabs.map((t) => ({ path: t.path, preview: t.preview, dirty: t.dirty }));
    const key = JSON.stringify([tabs, panel.active, panel.opened]);
    if (key === lastFiles.current) return;
    lastFiles.current = key;
    onFiles?.(tabs, panel.active, panel.opened);
  });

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
    await openFile(path);
    reveal(path);
    viewRef.current?.focus();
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
      focusSearch();
    }
  };

  // ---------- Divisória entre árvore e editor ----------

  const startResize = (e: React.MouseEvent) => {
    const start = layout.width;
    startDrag(
      e,
      (dx) => {
        // A coluna fica à direita: arrastar para a esquerda alarga.
        // No Navegador dá para alargar bem mais (a página precisa de espaço).
        layout.width = clamp(start - dx, SIDE_MIN, panel.inspector === "browser" ? Math.max(sideMax(), window.innerWidth * 0.7) : sideMax());
        bump();
      },
      () => localStorage.setItem("codeSideWidth", String(layout.width)),
    );
  };

  const changeCount = panel.changes.length;
  const changeNotice = changesNotice(changeCount, panel.changesUnavailable);
  const inChanges = activeTab ? changeOf.get(activeTab.path) : undefined;

  return (
    <div className="code-panel" onKeyDown={onPanelKey}>

      <div className="code-main" style={panel.editor && showEditor ? undefined : { display: "none" }}>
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
                <p>Escolha um arquivo na árvore ou busque pelo nome.</p>
                <p className="small">Um clique abre uma prévia; dois cliques ou editar fixa a aba. Ctrl+S salva.</p>
              </>
            )}
            {activeTab?.kind === "binary" && <p>Arquivo binário ({formatSize(activeTab.size)}), não dá para mostrar aqui.</p>}
            {activeTab?.kind === "large" && <p>Arquivo grande demais para o editor ({formatSize(activeTab.size)}).</p>}
            {activeTab?.kind === "error" && <p>{activeTab.error}</p>}
          </div>
        )}
      </div>
      {layout.collapsed ? (
        <div className="code-rail">
          <button type="button" className="icon-btn" data-tip="Resumo" data-tip-side="left" aria-label="Resumo" onClick={() => ((panel.inspector = "summary"), setCollapsed(false))}>
            <SummaryIcon />
          </button>
          <button type="button" className="icon-btn" data-tip="Navegador" data-tip-side="left" aria-label="Navegador" onClick={() => ((panel.inspector = "browser"), setCollapsed(false))}>
            <BrowserIcon />
          </button>
          <button type="button" className="icon-btn" data-tip="Arquivos" data-tip-side="left" aria-label="Arquivos" onClick={() => ((panel.inspector = "files"), (panel.mode = "files"), setCollapsed(false))}>
            <FilesIcon />
          </button>
          <button type="button" className="icon-btn code-rail-changes" data-tip="Alterações" data-tip-side="left" aria-label={`Alterações (${changeCount})`} onClick={() => ((panel.inspector = "files"), (panel.mode = "changes"), setCollapsed(false), refreshChanges())}>
            <ChangesIcon />
            {changeCount > 0 && <span className="code-count">{changeCount}</span>}
          </button>
          <button type="button" className="icon-btn" data-tip="Buscar arquivo pelo nome (Ctrl+P)" data-tip-side="left" aria-label="Buscar arquivo pelo nome" onClick={focusSearch}>
            <SearchIcon />
          </button>
        </div>
      ) : (
        <>
          <div className="splitter" onMouseDown={startResize} role="separator" aria-orientation="vertical" aria-label="Largura do painel da sessão" />
      <div className="code-side" style={{ width: panel.inspector === "browser" ? layout.width : Math.min(layout.width, sideMax()), maxWidth: panel.inspector === "browser" ? "70vw" : undefined }}>
        <div className="insp-tabs" role="tablist" aria-label="Painel da sessão">
          <button type="button" role="tab" className="insp-tab" aria-label="Resumo" data-tip="Resumo" aria-selected={panel.inspector === "summary"} onClick={() => ((panel.inspector = "summary"), bump())}>
            <SummaryIcon /> <span className="insp-tab-label">Resumo</span>
          </button>
          <button type="button" role="tab" className="insp-tab" aria-label="Navegador" data-tip="Navegador" aria-selected={panel.inspector === "browser"} onClick={() => ((panel.inspector = "browser"), bump())}>
            <BrowserIcon /> <span className="insp-tab-label">Navegador</span>
          </button>
          <button type="button" role="tab" className="insp-tab" aria-label="Arquivos" data-tip="Arquivos" aria-selected={panel.inspector === "files"} onClick={() => ((panel.inspector = "files"), bump())}>
            <FilesIcon /> <span className="insp-tab-label">Arquivos</span>{changeCount > 0 && <span className="code-count">{changeCount}</span>}
          </button>
        </div>
        <div className="insp-body insp-browser" style={panel.inspector === "browser" ? undefined : { display: "none" }}>
          {browser}
        </div>
        {panel.inspector === "browser" ? null : panel.inspector === "summary" ? (
          <div className="insp-body">{summary}</div>
        ) : (
        <>
        <div className="code-side-head">
          <div className="segmented segmented-sm code-modes" role="group" aria-label="Mostrar">
            <button type="button" aria-pressed={panel.mode === "files"} onClick={() => ((panel.mode = "files"), bump())}>
              Todos
            </button>
            <button type="button" aria-pressed={panel.mode === "changes"} onClick={() => ((panel.mode = "changes"), refreshChanges())}>
              Alterações{changeCount > 0 && <span className="code-count">{changeCount}</span>}
            </button>
          </div>
          <span className="spacer" />
          <button
            type="button"
            className="icon-btn"
            data-tip="Atualizar árvore e alterações"
            data-tip-side="left"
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
        ) : panel.mode === "changes" ? (
          <div className="code-list">
            {ship && (
              <div className="ship-bar">
                {changeCount > 0 && (
                  <div className="ship-stat small">
                    {changeCount} {changeCount === 1 ? "arquivo" : "arquivos"}
                    {info && (info.added > 0 || info.removed > 0) && (
                      <>
                        {" "}
                        <span className="ship-added">+{info.added}</span> <span className="ship-removed">−{info.removed}</span>
                      </>
                    )}
                    {ship.branch && <span className="mono muted ship-branch" title={ship.branch}>{ship.branch}</span>}
                  </div>
                )}
                <div className="ship-actions">
                  {kept.length === 0 && changeCount > 0 && <span className="muted small ship-tip">Comente pelo + da linha</span>}
                  <span className="spacer" />
                  <button type="button" className="btn btn-ghost btn-small" disabled={!changeCount} data-tip="Commitar as alterações" onClick={() => setShipping("commit")}>
                    Commit…
                  </button>
                  {ship.cr?.state === "open" ? (
                    <button type="button" className="btn btn-ghost btn-small" data-tip={ship.cr.title} onClick={() => openUrl(ship.cr!.webUrl)}>
                      Ver {ship.cr.provider === "gitlab" ? "MR !" : "PR #"}
                      {ship.cr.number}
                    </button>
                  ) : (
                    <button type="button" className="btn btn-accent btn-small" disabled={!ship.branch} data-tip={ship.branch ? undefined : "A sessão não está numa branch"} onClick={() => setShipping("pr")}>
                      Abrir {requestKind(info?.provider ?? null)}
                    </button>
                  )}
                </div>
                {notice && (
                  <div className="ship-notice small" role="status">
                    <span>{notice}</span>
                    <button type="button" className="cm-review-link" onClick={() => setNotice(null)}>
                      Ok
                    </button>
                  </div>
                )}
                {kept.length > 0 && (
                  <ul className="ship-comments" aria-label="Comentários guardados">
                    {kept.map((c) => (
                      <li key={c.id}>
                        <button type="button" className="ship-comment" onClick={() => goToComment(c)} title={c.text}>
                          <span className="mono small">
                            {baseName(c.path)}:{c.line}
                          </span>
                          <span className="ship-comment-text">{c.text}</span>
                        </button>
                        <button type="button" className="icon-btn" aria-label="Remover comentário" data-tip="Remover" data-tip-side="left" onClick={() => panel.handlers.comments.remove(c.id)}>
                          <CloseIcon />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {kept.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-small ship-send"
                    disabled={sending || !!ship.sendBlocked}
                    data-tip={ship.sendBlocked ?? "Manda os comentários ao Claude da sessão para ele ajustar"}
                    onClick={() => sendComments(kept)}
                  >
                    {sending ? "Mandando…" : `Mandar ${kept.length === 1 ? "o comentário" : `${kept.length} comentários`} ao Claude`}
                  </button>
                )}
              </div>
            )}
            {changeNotice && (
              <div className={panel.changesUnavailable ? "error" : "code-note"} role="status">
                {changeNotice}
              </div>
            )}
            {panel.changes.map((c) => (
              <button
                type="button"
                key={c.path}
                className="code-result"
                aria-current={c.path === panel.active || undefined}
                onClick={() => openFile(c.path, { diff: c.status !== "?" && c.status !== "A" })}
                title={`${c.path} · ${CHANGE_LABEL[c.status]}`}
              >
                <span className="code-result-name" data-change={c.status}>
                  {baseName(c.path)}
                  <span className="code-badge">{c.status === "?" ? "N" : c.status}</span>
                </span>
                <span className="code-result-dir">{dirName(c.path)}</span>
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
        </>
      )}
      {ship && shipping && (
        <ShipDialog
          key={root}
          mode={shipping}
          root={root}
          ship={ship}
          info={info}
          changes={panel.changes}
          unavailable={panel.changesUnavailable}
          onClose={() => setShipping(null)}
          onDone={(msg) => {
            setShipping(null);
            setNotice(msg);
            refreshChanges();
          }}
          onStale={refreshChanges}
        />
      )}
    </div>
  );
}
