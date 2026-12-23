import { useEffect, useRef, useState } from "react";
import type { ReviewThread } from "../lib/board";
import type { ThreadReplyInput } from "../lib/mcpTools";

type Props = {
  /** "MR !418 · [Backend] FRS por nível" */
  title: string;
  replies: ThreadReplyInput[];
  /** Fios abertos lidos do GitLab, para mostrar o comentário original ao lado da resposta. */
  threads: ReviewThread[];
  /** Envia as respostas (já editadas); devolve o erro, se houver, para mostrar na janela. */
  onSend: (replies: ThreadReplyInput[]) => Promise<string | null>;
  onCancel: () => void;
};

/**
 * O Claude pediu para responder fios do MR no GitLab: cada resposta aparece
 * ao lado do comentário original, dá para editar o texto e escolher se o fio
 * fica resolvido. Nada sai sem o clique em Enviar.
 */
export function ThreadReplyDialog({ title, replies, threads, onSend, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const sending = useRef<ThreadReplyInput[] | "finished" | null>(null);
  const [draft, setDraft] = useState(replies);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const update = (i: number, change: Partial<ThreadReplyInput>) => setDraft((list) => list.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const empty = draft.some((r) => !r.body.trim());
  const resolving = draft.filter((r) => r.resolve).length;

  const send = async () => {
    if (sending.current || empty) return;
    sending.current = replies;
    ref.current?.focus();
    setBusy(true);
    setError(null);
    const failed = await onSend(draft.map((r) => ({ ...r, body: r.body.trim() })));
    if (failed) {
      // A recusa pode chegar entre o fechamento nativo e o evento close.
      const dialog = ref.current;
      if (dialog?.isConnected && !dialog.open) dialog.showModal();
      sending.current = null;
      setError(failed);
      setBusy(false);
    } else {
      sending.current = "finished";
    }
  };

  return (
    <dialog ref={ref} className="dialog dialog-scroll reply-dialog" aria-labelledby="reply-title"
      onKeyDown={(event) => { if (sending.current && event.key === "Escape") event.preventDefault(); }}
      onCancel={(event) => { if (sending.current) event.preventDefault(); }}
      onClose={(event) => {
        // Esc repetido pode fechar o diálogo mesmo após preventDefault.
        // O close é assíncrono e não significa que o usuário cancelou a escrita.
        const dialog = event.currentTarget;
        if (ref.current !== dialog || !dialog.isConnected || dialog.open) return;
        if (sending.current === replies) dialog.showModal();
        else if (!sending.current) onCancel();
      }}>
      <h2 id="reply-title">Responder no GitLab</h2>
      <p className="muted">
        O Claude quer responder {draft.length === 1 ? "este fio" : `estes ${draft.length} fios`} no {title}. Confira e ajuste antes de enviar: o
        GitLab avisa quem comentou.
      </p>
      <ol className="reply-list">
        {draft.map((r, i) => {
          const t = threads.find((x) => x.id === r.thread);
          return (
            <li key={r.thread} className="reply-item">
              <div className="reply-original">
                {t ? (
                  <>
                    <span className="board-thread-who">
                      <b>{t.author}</b>
                      {t.path && <span className="mono">{t.path.split("/").pop()}{t.line ? `:${t.line}` : ""}</span>}
                    </span>
                    <span className="reply-original-body">{t.body}</span>
                  </>
                ) : (
                  <span className="muted small">
                    Fio <span className="mono">{r.thread.slice(0, 8)}</span> (já não está entre os abertos)
                  </span>
                )}
              </div>
              <textarea aria-label={`Resposta ${i + 1}`} value={r.body} onChange={(e) => update(i, { body: e.target.value })} disabled={busy} />
              <label className="check">
                <input type="checkbox" checked={r.resolve} onChange={(e) => update(i, { resolve: e.target.checked })} disabled={busy} />
                Marcar como resolvido
              </label>
            </li>
          );
        })}
      </ol>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={() => { if (!sending.current) onCancel(); }} disabled={busy}>
          Não enviar
        </button>
        <button type="button" className="btn btn-accent" onClick={send} disabled={busy || empty}>
          {busy ? "Enviando…" : resolving ? `Enviar e resolver ${resolving}` : "Enviar respostas"}
        </button>
      </div>
    </dialog>
  );
}
