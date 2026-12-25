import { useEffect, useRef, useState } from "react";
import { invoke } from "../lib/diagnostics";
import type { Session } from "../types";
import { ArchiveScriptError, type ArchiveDecision } from "../lib/archive";
import { EMPTY_ORCA, type OrcaConfig } from "../lib/orca";
import { isLossy, RISK_CHANGED, safetyLines, type Safety } from "../lib/safety";

/** `confirmed`: a conferência que a pessoa viu; antes de remover, o app confere de novo. */
export type CloseOptions = { force: boolean; decision?: ArchiveDecision; archive: string | null; confirmed: Safety | null };

type Props = {
  session: Session;
  from?: string;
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
export function CloseSessionDialog({ session, mainPath, onConfirm, onCancel, from }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [safety, setSafety] = useState<Safety | null>(null);
  const [orca, setOrca] = useState<OrcaConfig>(EMPTY_ORCA);
  const [error, setError] = useState<string | null>(null);
  const [scriptIssue, setScriptIssue] = useState<ArchiveScriptError["outcome"]>();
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

  const run = async (remove: boolean, decision?: ArchiveDecision) => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(remove, {
        force: remove && (safety?.changeCount ?? 0) > 0,
        decision,
        archive: orca.archive,
        confirmed: safety,
      });
    } catch (e) {
      const msg = String(e).replace(/^Error: /, "");
      setScriptIssue(e instanceof ArchiveScriptError ? e.outcome : undefined);
      // Algo novo apareceu: mostra a conferência de agora antes de outra tentativa.
      if (msg.startsWith(RISK_CHANGED)) setCheck((n) => n + 1);
      setError(msg);
      setBusy(false);
    }
  };

  const lines = safety ? safetyLines(safety) : [];
  const lossy = safety ? isLossy(safety) : false;
  const removeLabel = scriptIssue ? "Remover sem o script" : lossy ? "Remover mesmo assim" : "Fechar e remover";

  return (
    <dialog ref={ref} className="dialog dialog-scroll" onCancel={e => { if (busy) e.preventDefault(); }}
      onKeyDown={e => { if (busy && e.key === "Escape") e.preventDefault(); }}
      onClose={e => {
        const dialog = e.currentTarget;
        if (ref.current !== dialog || !dialog.isConnected || dialog.open) return;
        if (busy) dialog.showModal();
        else onCancel();
      }}>
      <h2>Fechar “{session.title}”</h2>
      {from && <p>Pedido da aba “{from}” para fechar a tarefa em <span className="mono">{session.cwd}</span>.</p>}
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
      {orca.archive && !scriptIssue && (
        <p className="muted">
          Antes de remover, roda o <span className="mono">scripts.archive</span> do orca.yaml na worktree.
        </p>
      )}
      {scriptIssue === "failed" && <p className="muted">O script falhou. Se remover sem ele, você pode perder arquivos que seriam copiados.</p>}
      {scriptIssue === "timeout" && <p className="muted">A pasta só pode ser removida depois que o script e todos os seus processos terminarem.</p>}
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
        {scriptIssue === "failed" && <button type="button" className="btn btn-accent" onClick={() => run(true, "retry")} disabled={busy || !safety}>
          Rodar de novo
        </button>}
        <button
          key={scriptIssue ?? "normal"}
          type="button"
          className={lossy || scriptIssue ? "btn btn-danger" : "btn btn-accent"}
          onClick={() => run(true, scriptIssue ? "skip" : undefined)}
          disabled={busy || safety === null}
        >
          {busy ? "Removendo…" : removeLabel}
        </button>
      </div>
    </dialog>
  );
}
