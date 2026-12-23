import { useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/diagnostics";
import { CHANGE_LABEL, minimalChange, type Change, type FileContent } from "../../lib/code";
import { EditIcon } from "../Icons";
import { cardDiff, cardExtensions, diffSlot, diffStats, EditorState, EditorView, languageFor, languageSlot } from "./editor";
import { commentExtension, setComments, type CommentHandlers, type LineComment } from "./comments";

type Props = {
  root: string;
  change: Change;
  /** Muda quando o disco pode ter mudado: relê sem recriar o cartão. */
  rev: number;
  comments: LineComment[];
  handlers: () => CommentHandlers;
  /** O cartão entrou ou saiu da tela com este editor (para ler a linha comentada e ir até ela). */
  register: (path: string, view: EditorView | null) => void;
  /** Sem ação = arquivo apagado. */
  onEdit?: () => void;
};

type Loaded = { head: string | null; text: string; note?: undefined } | { note: string };

async function read(root: string, { path, status }: Change): Promise<Loaded> {
  const fresh = status === "?" || status === "A";
  const head = fresh ? null : await invoke<string | null>("git_head_file", { root, path }).catch(() => null);
  if (status === "D") return head === null ? { note: "Arquivo apagado." } : { head, text: "" };
  const file = await invoke<FileContent>("fs_read_file", { root, path });
  if (file.text === null) return { note: file.binary ? "Arquivo binário, não dá para mostrar aqui." : "Arquivo grande demais para mostrar aqui." };
  // Texto que não veio do último commit (renomeado, por exemplo): mostra sem pintar tudo de novo.
  return { head: head ?? (fresh ? "" : null), text: file.text.replace(/\r\n?/g, "\n") };
}

/** Diferença de um arquivo, montada só quando chega perto da tela. */
export function DiffCard({ root, change, rev, comments, handlers, register, onEdit }: Props) {
  const { path, status } = change;
  const box = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const shownHead = useRef<string | null>(null);
  const [near, setNear] = useState(false);
  const [note, setNote] = useState<string | null>("Carregando…");
  const [stats, setStats] = useState<{ added: number; removed: number } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && (setNear(true), seen.disconnect()), { rootMargin: "800px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  useEffect(
    () => () => {
      register(path, null);
      view.current?.destroy();
      view.current = null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path],
  );

  useEffect(() => {
    if (!near) return;
    let live = true;
    void (async () => {
      let loaded: Loaded;
      try {
        loaded = await read(root, change);
      } catch (e) {
        loaded = { note: String(e) };
      }
      if (!live || !host.current) return;
      if (loaded.note !== undefined) {
        view.current?.destroy();
        view.current = null;
        register(path, null);
        setStats(null);
        return setNote(loaded.note);
      }
      const { head, text } = loaded;
      setNote(head === null ? "Sem versão anterior para comparar." : null);
      if (!view.current) {
        shownHead.current = head;
        view.current = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc: text,
            extensions: [cardExtensions(), diffSlot.of(head === null ? [] : cardDiff(head)), status === "D" ? [] : commentExtension(handlers)],
          }),
        });
        register(path, view.current);
        const lang = await languageFor(path);
        if (live && view.current) view.current.dispatch({ effects: languageSlot.reconfigure(lang) });
      } else {
        const changes = minimalChange(view.current.state.doc.toString(), text);
        if (changes) view.current.dispatch({ changes });
        if (head !== shownHead.current) view.current.dispatch({ effects: diffSlot.reconfigure(head === null ? [] : cardDiff(head)) });
        shownHead.current = head;
      }
      if (view.current) setStats(head === null ? null : diffStats(view.current.state, head));
      view.current?.dispatch({ effects: setComments.of(comments) });
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, root, path, status, rev]);

  const key = JSON.stringify(comments.map((c) => [c.id, c.line, c.draft, c.draft ? "" : c.text]));
  useEffect(() => {
    view.current?.dispatch({ effects: setComments.of(comments) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <article className="diff-card" ref={box} data-path={path} aria-label={`${path}, ${CHANGE_LABEL[status]}`}>
      <header>
        <span className="mono diff-card-path" title={path}>{path}</span>
        {(status === "D" || status === "R" || status === "U") && <span className="muted small">{CHANGE_LABEL[status]}</span>}
        <span className="spacer" />
        {stats && (
          <span className="mono small">
            <span className="ship-added">+{stats.added}</span> <span className="ship-removed">−{stats.removed}</span>
          </span>
        )}
        {onEdit && (
          <button type="button" className="icon-btn" aria-label={`Editar ${path}`} data-tip="Editar o arquivo" data-tip-side="left" onClick={onEdit}>
            <EditIcon />
          </button>
        )}
      </header>
      {note && <p className="code-note">{note}</p>}
      <div className="diff-card-code" ref={host} />
    </article>
  );
}
