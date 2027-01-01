import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MergeView, uncollapseUnchanged } from "@codemirror/merge";
import { invoke } from "../../lib/diagnostics";
import { baseName, CHANGE_LABEL, type FileContent } from "../../lib/code";
import { revisionKey, type CommittedFile, type FileStat, type Revision } from "../../lib/changes";
import { AddCommentIcon, BranchIcon, CompareIcon, EditIcon, OpenCenterIcon, SourceFileIcon, WrapIcon } from "../Icons";
import { beforeNumbers, firstHunk, cardDiff, cardExtensions, diffStats, EditorState, EditorView, languageFor, languageSlot } from "./editor";
import { commentExtension, setComments, type CommentHandlers, type LineComment } from "./comments";
import { gaps, pairedComments } from "./pairedComments";
import { Delta } from "./ChangesList";

type Props = {
  root: string;
  change: FileStat;
  revision?: Revision;
  checking: boolean;
  base: string | null;
  place: "mini" | "center" | "wide";
  rev: number;
  comments: LineComment[];
  handlers: () => CommentHandlers;
  register: (path: string, view: EditorView | null, blob?: string | null) => void;
  onEdit?: () => void;
  onCenter: () => void;
  dirty: boolean;
  wrap: boolean;
  split: boolean;
  onWrap: () => void;
  onSplit: () => void;
  position: { top?: number };
  reveal?: { line: number };
  onReveal: () => void;
  onReaderLost: () => void;
};

type Loaded = { blob?: string | null; head: string | null; text: string; note?: undefined } | { note: string; blob?: undefined; text?: undefined; head?: undefined };

async function read({root, change: {path, status}, revision, base}: Props): Promise<Loaded> {
  if (revision) {
    const result = await invoke<CommittedFile>("git_committed_file", {root, base, revision, path});
    if (result.kind !== "text") return {note: {
      binary: "Arquivo binário.", tooLarge: "Arquivo grande demais para mostrar aqui.", unsupported: "Tipo de arquivo não suportado."
    }[result.kind]};
    return {head: result.before.replace(/\r\n?/g,"\n"), text: result.after.replace(/\r\n?/g,"\n")};
  }
  const fresh = status === "?" || status === "A";
  const head = fresh ? null : await invoke<string | null>("git_head_file", { root, path }).catch(() => null);
  if (status === "D") return head === null ? { note: "Arquivo apagado." } : { head, text: "", blob: "deleted" };
  const file = await invoke<FileContent>("fs_read_file", { root, path, forDiff: true });
  if (file.text === null) return { note: file.binary ? "Arquivo binário, não dá para mostrar aqui." : "Arquivo grande demais para mostrar aqui." };
  // Texto que não veio do último commit (renomeado, por exemplo): mostra sem pintar tudo de novo.
  return { blob: file.blob, head: head ?? (fresh ? "" : null), text: file.text.replace(/\r\n?/g, "\n") };
}


// Um mini pode nascer oculto ou ainda sem altura. Só a primeira leitura sem
// posição precisa revelar uma mudança. Zero também é uma posição escolhida.
function revealFirstChange(area: HTMLElement) {
  const bounds = area.getBoundingClientRect();
  const rows = area.querySelectorAll<HTMLElement>(".cm-changedLine, .cm-deletedChunk > div");
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (!row.textContent?.trim() || !rect.height || rect.height > bounds.height) continue;
    if (rect.bottom > bounds.bottom) {
      area.scrollTop += Math.ceil(rect.bottom - bounds.bottom + Math.min(12, (bounds.height - rect.height) / 2));
    }
    return;
  }
}

export function DiffCard(props: Props) {
  const { change, root, place, rev, revision, dirty, comments, handlers, register, onEdit, onCenter, position, reveal } = props;
  const { path, status } = change;
  const mini = place === "mini";
  const host = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const pairNotes = useRef<ReturnType<typeof pairedComments> | null>(null);
  const wasPaired = useRef(false);
  const restoring = useRef(false);
  const selection = useRef<{id:string; start:number; end:number; direction:HTMLTextAreaElement["selectionDirection"]} | null>(null);
  // O leitor permanece montado, mas nenhum conteúdo atravessa uma troca de SHA.
  const version = revision && revisionKey(revision);
  const [result, setResult] = useState<{version?:string; file:Loaded}>();
  const loaded = result?.version === version ? result?.file : undefined;
  const [message, setMessage] = useState("");
  const latest = useRef(props);
  latest.current = props;
  const readable = loaded && loaded.note === undefined;
  const editable = !revision && status !== "D" && readable;
  const allow = editable && !!loaded.text;
  const wrap = mini || props.wrap;
  const paired = !mini && readable && !!loaded.head && (change.removed ?? 1) > 0;
  const split = paired && props.split;

  useEffect(() => {
    // A lista confirma as referências antes da releitura do arquivo.
    if (props.checking) return;
    let live = true;
    setResult(prev => prev?.version === version ? prev : undefined);
    read(props).then(file => {
      if (live) setResult(prev => prev && prev.version === version && prev.file.note === file.note &&
        prev.file.blob === file.blob && prev.file.text === file.text && prev.file.head === file.head ? prev : {version, file});
    }, error => { if (live) setResult({version, file:{note:String(error)}}); });
    return () => { live = false; };
  }, [root, path, status, rev, revision, props.checking]);

  // Sem o arquivo na lista, até a área de rolagem desaparece.
  useLayoutEffect(() => {
    const area = scroll.current;
    return () => {
      if (area?.contains(document.activeElement)) latest.current.onReaderLost();
    };
  }, []);

  useLayoutEffect(() => {
    const parent = host.current;
    const area = scroll.current;
    const saved = selection.current;
    selection.current = null;
    if (!parent || !area || !readable) return;
    const top = position.top;
    const continuingPair = wasPaired.current && split;
    wasPaired.current = !!split;
    const { head, text } = loaded;
    const extensions = [cardExtensions(), wrap ? EditorView.lineWrapping : []];
    const right = [...extensions, allow ? commentExtension(handlers) : []];
    const merge = split ? new MergeView({
      parent, a: {doc: head!, extensions:[...extensions, gaps.of([])]}, b: {doc: text, extensions:right},
      collapseUnchanged: {margin:3, minSize:5},
    }) : null;
    const current = merge?.b ?? new EditorView({parent, state:EditorState.create({
      doc:text, extensions:[!mini && head ? beforeNumbers : [], ...right, head === null ? [] : cardDiff(head)],
    })});
    view.current = current;
    if (!split && head) {
      const hunk = firstHunk(current.state);
      if (hunk) {
        current.dom.style.setProperty("--first-region", JSON.stringify(hunk.label));
        current.dom.dataset.region = "true";
      }
    }
    if (!revision) register(path, current, loaded.blob);
    if (allow && merge) {
      pairNotes.current = pairedComments(merge);
      pairNotes.current.sync(latest.current.comments, !continuingPair);
    } else if (allow) current.dispatch({effects:setComments.of(latest.current.comments)});
    // O campo pode só entrar no DOM depois que o CodeMirror medir a linha.
    const draft = saved && comments.find(c => c.id === saved.id && c.draft);
    const doc = current.state.doc;
    const line = draft && draft.line <= doc.lines && doc.line(draft.line);
    const resume = saved && line && line.text === draft.snippet && document.activeElement === area;
    if (resume) current.dispatch({effects:uncollapseUnchanged.of(line.from)});
    const focusDraft = () => {
      if (!resume || document.activeElement !== area) return true;
      const field = current.contentDOM.querySelector<HTMLTextAreaElement>(`[data-comment-id="${saved.id}"] textarea`);
      if (!field) return false;
      field.focus({preventScroll:true});
      field.setSelectionRange(saved.start, saved.end, saved.direction);
      return true;
    };
    focusDraft();
    let live = true;
    void languageFor(path).then(lang => {
      if (!live) return;
      for (const v of [current, merge?.a]) v?.dispatch({effects:languageSlot.reconfigure(lang)});
    });
    // A troca do MergeView emite scroll para zero antes da primeira medição.
    // O destino é imutável até restaurar ou a pessoa iniciar outro gesto.
    let frame = 0, retries = 4;
    const gestures = ["wheel","touchstart","pointerdown","keydown"];
    const stop = () => {
      restoring.current = false;
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const event of gestures) area.removeEventListener(event, stop, true);
    };
    const restore = () => {
      if (!area.clientHeight) return;
      if (latest.current.reveal) return stop();
      const drafting = latest.current.comments.some(c => c.draft);
      const restoreTop = top !== undefined && (continuingPair || !merge || !drafting);
      if (restoreTop) area.scrollTop = top;
      else if (mini && !drafting) {
        revealFirstChange(area);
        position.top = area.scrollTop;
      }
      if ((!focusDraft() || (restoreTop && area.scrollTop < top)) && retries-- > 0) {
        // A rolagem é externa ao CodeMirror. Atualize também a janela virtual.
        current.requestMeasure();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(restore);
      } else stop();
    };
    const observer = new ResizeObserver(restore);
    restoring.current = true;
    for (const event of gestures) area.addEventListener(event, stop, true);
    observer.observe(area);
    frame = requestAnimationFrame(restore);
    return () => {
      stop();
      const active = document.activeElement;
      if (parent.contains(active) && area.getClientRects().length && !area.closest("[inert]")) {
        const id = active?.closest<HTMLElement>("[data-comment-id]")?.dataset.commentId;
        if (id && active instanceof HTMLTextAreaElement) {
          selection.current = {id, start:active.selectionStart, end:active.selectionEnd, direction:active.selectionDirection};
        }
        area.focus({preventScroll:true});
      }
      live = false;
      if (!revision) register(path, null);
      view.current = null;
      pairNotes.current?.destroy();
      pairNotes.current = null;
      if (merge) merge.destroy();
      else current.destroy();
    };
    // Novos objetos com a mesma revisão e texto mantêm a instância do CodeMirror.
  }, [loaded, split, wrap, path, place]);

  const key = JSON.stringify(comments.map(c => [c.id,c.line,c.draft,c.draft ? "" : c.text,c.snippet]));
  useEffect(() => {
    if (pairNotes.current) pairNotes.current.sync(comments);
    else if (allow) view.current?.dispatch({ effects:setComments.of(comments) });
  }, [key, allow]);

  useEffect(() => {
    const current = view.current;
    if (!current || !reveal) return;
    const { line } = reveal;
    if (line < 1 || line > current.state.doc.lines) {
      setMessage("A linha não existe mais nesta versão.");
      props.onReveal();
      return;
    }
    const at = current.state.doc.line(line).from;
    current.dispatch({ selection:{anchor:at}, effects:uncollapseUnchanged.of(at) });
    const frame = requestAnimationFrame(() => {
      const area = scroll.current;
      if (!area || !area.clientHeight || latest.current.reveal !== reveal) return;
      const {node} = current.domAtPos(at);
      const row = node instanceof HTMLElement ? node : node.parentElement;
      if (row) area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - area.clientHeight / 3;
      position.top = area.scrollTop;
      latest.current.onReveal();
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded, reveal, split, wrap, place]);

  const kind = status === "T" ? "tipo alterado" : CHANGE_LABEL[status];
  const note = !loaded ? "Carregando…" : loaded.note ?? (loaded.head === null ? "Sem versão anterior para comparar." : message);
  const stats = readable && loaded.head !== null && change.added === null && view.current
    ? diffStats(view.current.state, loaded.head) : change;
  return <article className="diff-card" data-path={path} data-place={place} aria-label={`${path}, ${kind}`}>
    <header>
      {mini ? <b>Diff</b> : <SourceFileIcon />}
      <span className="diff-card-path" title={path}>{baseName(path)}</span>
      {!mini && <Delta value={stats} />}
      <span className="spacer" />
      {!mini && readable && <button type="button" className="icon-btn" aria-label="Quebrar linhas"
        aria-pressed={wrap} onClick={props.onWrap}><WrapIcon /></button>}
      {paired && <button type="button" className="icon-btn" aria-label="Lado a lado"
        aria-pressed={split} onClick={props.onSplit}><CompareIcon /></button>}
      {onEdit && editable && <button type="button" className="icon-btn" aria-label={`Editar ${path}`} title="Editar arquivo" onClick={onEdit}><EditIcon /></button>}
    </header>
    {revision && <div className="comparison-band"><BranchIcon /> Já commitado · comparação com {revision.base}</div>}
    {dirty && <div className="comparison-band">Há uma edição não salva. O diff mostra o disco.</div>}
    {note && <p className="code-note" role="status">{note}</p>}
    <div className="diff-scroll" tabIndex={0} ref={scroll} aria-label="Diferenças"
      onKeyDown={event => {
        if (!allow || event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const current = view.current;
        if (!current) return;
        event.preventDefault();
        const {doc, selection} = current.state;
        const step = event.key === "ArrowDown" ? 1 : -1;
        const n = selection.main.head ? doc.lineAt(selection.main.head).number + step
          : (!split && loaded.head && firstHunk(current.state)?.line) || doc.lineAt(current.visibleRanges[0]?.from ?? 0).number;
        const line = doc.line(Math.max(1,Math.min(doc.lines,n)));
        current.dispatch({selection:{anchor:line.to}, effects:uncollapseUnchanged.of(line.from)});
        const node = current.domAtPos(line.from).node;
        (node instanceof HTMLElement ? node : node.parentElement)?.scrollIntoView({block:"nearest"});
      }}
      onScroll={e => { if (view.current && !restoring.current) position.top = e.currentTarget.scrollTop; }}>
      {split && <div className="diff-pair"><span>Antes</span><span>Depois</span></div>}
      <div className="diff-card-code" ref={host} />
    </div>
    {(mini || allow) && !comments.some(c => c.draft) && <div className="diff-tools">
      {allow && <button type="button" onClick={() => {
        const state = view.current?.state;
        if (!state) return;
        const line = state.selection.main.head ? state.doc.lineAt(state.selection.main.head).number
          : (!split && loaded.head && firstHunk(state)?.line) || state.doc.lineAt(view.current!.visibleRanges[0]?.from ?? 0).number;
        view.current?.dispatch({effects: uncollapseUnchanged.of(state.doc.line(line).from)});
        handlers().add(line);
      }}><AddCommentIcon /> Comentar linha</button>}
      {mini ? <button type="button" onClick={onCenter}>Abrir no centro <OpenCenterIcon /></button>
        : <small>{split ? "Lado a lado" : "Unificado"}</small>}
    </div>}
  </article>;
}
