import { useEffect, useRef, useState } from "react";
import { invoke } from "../lib/diagnostics";
import type { Session } from "../types";
import { EMPTY_ORCA, type OrcaConfig } from "../lib/orca";
import { isLossy, RISK_CHANGED, safetyLines, type Safety } from "../lib/safety";

/** `confirmed`: a conferência que a pessoa viu; antes de remover, o app confere de novo. */
export type CloseOptions = { force: boolean; skipArchive: boolean; archive: string | null; confirmed: Safety | null };

type Props = {
  session: Session;
  /** Checkout principal do projeto, para comparar os arquivos locais e ler o orca.yaml. */
  mainPath: string;
  onConfirm: (removeWorktree: boolean, opts: CloseOptions) => Promise<void>;
  onCancel: () => void;
};

/**
 * Ao fechar uma sessão que roda numa worktree, pergunta se ela deve ser
 * removida e mostra antes o que se perderia: alterações sem commit, commits
 * sem push ou soltos e arquivos locais (ex.: `.env`) que só existem nela.
 */
export function CloseSessionDialog({ session, mainPath, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [safety, setSafety] = useState<Safety | null>(null);
  const [orca, setOrca] = useState<OrcaConfig>(EMPTY_ORCA);
  const [error, setError] = useState<string | null>(null);
  const [archiveFailed, setArchiveFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const [check, setCheck] = useState(0);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    setSafety(null);
    invoke<Safety>("worktree_safety", { main: mainPath, path: session.worktreePath })
      .then(setSafety)
      .catch((e) =>
        setSafety({
          changeCount: 0,
          changes: [],
          unpushed: null,
          orphanCommits: 0,
          localFiles: [],
          localFilesComplete: false,
          errors: [String(e)],
        }),
      );
    invoke<OrcaConfig>("orca_config_read", { repo: mainPath })
      .then(setOrca)
      .catch(() => {});
  }, [session.worktreePath, mainPath, check]);

  const run = async (remove: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(remove, {
        force: remove && (safety?.changeCount ?? 0) > 0,
        skipArchive: archiveFailed,
        archive: orca.archive,
        confirmed: safety,
      });
    } catch (e) {
      const msg = String(e).replace(/^Error: /, "");
      if (msg.includes("scripts.archive")) setArchiveFailed(true);
      // Algo novo apareceu: mostra a conferência de agora antes de outra tentativa.
      if (msg.startsWith(RISK_CHANGED)) setCheck((n) => n + 1);
      setError(msg);
      setBusy(false);
    }
  };

  const lines = safety ? safetyLines(safety) : [];
  const lossy = safety ? isLossy(safety) : false;
  const removeLabel = archiveFailed ? "Remover sem o archive" : lossy ? "Remover mesmo assim" : "Fechar e remover";

  return (
    <dialog ref={ref} className="dialog dialog-scroll" onClose={onCancel}>
      <h2>Fechar “{session.title}”</h2>
      <p className="muted">
        Remover também a pasta da worktree <span className="mono">{session.branch ?? session.worktreePath}</span>? A branch e os
        commits continuam no repositório.
      </p>
      {!safety && (
        <p className="muted" role="status">
          Conferindo o que se perderia…
        </p>
      )}
      {safety && (
        <ul className="removal-risks">
          {lines.map((l) => (
            <li key={l.text} className={`risk risk-${l.level}`}>
              {l.items?.length ? (
                <details>
                  <summary>{l.text}</summary>
                  <ul className="mono">
                    {l.items.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                l.text
              )}
            </li>
          ))}
        </ul>
      )}
      {orca.archive && !archiveFailed && (
        <p className="muted">
          Antes de remover, roda o <span className="mono">scripts.archive</span> do orca.yaml na worktree.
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
          className={lossy || archiveFailed ? "btn btn-danger" : "btn btn-accent"}
          onClick={() => run(true)}
          disabled={busy || safety === null}
        >
          {busy ? "Removendo…" : removeLabel}
        </button>
      </div>
    </dialog>
  );
}
