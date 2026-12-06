import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../types";

type Props = {
  session: Session;
  onConfirm: (removeWorktree: boolean, force: boolean) => Promise<void>;
  onCancel: () => void;
};

/** Ao fechar uma sessão que roda numa worktree, pergunta se ela deve ser removida. */
export function CloseSessionDialog({ session, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [dirty, setDirty] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
    invoke<boolean>("worktree_is_dirty", { path: session.worktreePath })
      .then(setDirty)
      .catch(() => setDirty(false));
  }, [session.worktreePath]);

  const run = async (remove: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(remove, remove && dirty === true);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <h2>Fechar “{session.title}”</h2>
      <p className="muted">
        Esta sessão roda na worktree <span className="mono">{session.branch}</span>. Quer remover a pasta da worktree? A
        branch e os commits continuam no repositório.
      </p>
      {dirty && (
        <p className="warning" role="alert">
          Há alterações não commitadas nesta worktree. Se você remover, elas serão perdidas.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => run(false)} disabled={busy}>
          Fechar e manter worktree
        </button>
        <button
          type="button"
          className={dirty ? "btn btn-danger" : "btn btn-accent"}
          onClick={() => run(true)}
          disabled={busy || dirty === null}
        >
          {dirty ? "Remover mesmo assim" : "Fechar e remover"}
        </button>
      </div>
    </dialog>
  );
}
