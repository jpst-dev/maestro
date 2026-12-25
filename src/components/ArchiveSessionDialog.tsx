import { useEffect, useRef, useState } from "react";
import { invoke } from "../lib/diagnostics";
import type { Session } from "../types";
import { crKind, crRef, type ChangeRequest } from "../lib/board";
import { ArchiveScriptError, type ArchiveDecision, archivePlan, type ArchivePlan, type BranchCheck } from "../lib/archive";
import type { Safety } from "../lib/safety";

type Props = {
  session: Session;
  cr: ChangeRequest;
  /** Checkout principal do projeto (onde a branch local mora). */
  mainPath: string;
  /** O card é do ME.PRO: avisa que o status dele não muda. */
  meproCard: string | null;
  onConfirm: (plan: ArchivePlan, decision?: ArchiveDecision) => Promise<void>;
  onCancel: () => void;
};

/**
 * Confirmação do "Arquivar e limpar" depois do merge. Mostra o que sai e o
 * que fica, conferindo antes a worktree (como ao fechar) e a branch local
 * contra o último commit do PR. Nunca força: o que se perderia fica de pé.
 */
export function ArchiveSessionDialog({ session, cr, mainPath, meproCard, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [safety, setSafety] = useState<Safety | null | undefined>(session.worktreePath ? undefined : null);
  const [branch, setBranch] = useState<BranchCheck | null | undefined>(session.worktreePath && session.branch ? undefined : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scriptIssue, setScriptIssue] = useState<ArchiveScriptError["outcome"]>();

  useEffect(() => {
    ref.current?.showModal();
    if (session.worktreePath)
      invoke<Safety>("worktree_safety", { main: mainPath, path: session.worktreePath })
        .then(setSafety)
        .catch((e) => setSafety({ changeCount: 0, changes: [], unpushed: null, orphanCommits: 0, localFiles: [], localFilesComplete: false, errors: [String(e)] }));
    if (session.worktreePath && session.branch)
      invoke<BranchCheck>("branch_check", { repo: mainPath, branch: session.branch, head: cr.headSha })
        .then(setBranch)
        // Sem conferir, a branch fica (o plano só apaga com extra = 0).
        .catch(() => setBranch({ exists: true, extra: 1, commits: [] }));
  }, [session.worktreePath, session.branch, mainPath, cr.headSha]);

  const loading = safety === undefined || branch === undefined;
  const plan = loading ? null : archivePlan(session, safety, branch);

  const run = async (keep = false, decision?: ArchiveDecision) => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(keep ? archivePlan(session, safety ?? null, branch ?? null, "A pessoa escolheu manter a pasta e a branch.") : plan, decision);
    } catch (e) {
      setScriptIssue(e instanceof ArchiveScriptError ? e.outcome : undefined);
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog dialog-scroll archive-dialog" onCancel={e => { if (busy) e.preventDefault(); }}
      onKeyDown={e => { if (busy && e.key === "Escape") e.preventDefault(); }}
      onClose={e => {
        const dialog = e.currentTarget;
        if (ref.current !== dialog || !dialog.isConnected || dialog.open) return;
        if (busy) dialog.showModal();
        else onCancel();
      }}>
      <h2>Arquivar “{session.title}”</h2>
      <p className="muted">
        O {crKind(cr.provider)} <span className="mono">{crRef(cr)}</span> já entrou. Arquivar tira a sessão da lista e guarda um registro em
        Arquivadas, na página Tarefas.
      </p>
      {!plan && (
        <p className="muted" role="status">
          Conferindo a worktree e a branch…
        </p>
      )}
      {plan && (
        <ul className="archive-steps">
          {plan.steps.map((s) => (
            <li key={s.text} data-done={s.done || undefined}>
              <span className="archive-mark" aria-hidden="true">
                {s.done ? "✓" : "–"}
              </span>
              <div>
                {s.text}
                {s.detail && s.detail.length > 0 && (
                  <ul className="archive-detail small">
                    {s.detail.map((d) => (typeof d === "string" ? <li key={d} className="mono">{d}</li> : <li key={d.text}>{d.text}</li>))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {meproCard && <p className="muted small">O card {meproCard} no ME.PRO não muda: depois do merge ele segue com o QA.</p>}
      {scriptIssue === "timeout" && <p className="muted">A limpeza aguarda a saída dos processos. Confira o resultado antes de remover a pasta.</p>}
      {scriptIssue === "failed" && <p className="muted">O script falhou. Se remover sem ele, você pode perder arquivos que seriam copiados.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        {plan?.removeWorktree && (
          <button type="button" className="btn btn-ghost" onClick={() => run(true)} disabled={busy}>
            Arquivar e manter a worktree
          </button>
        )}
        {scriptIssue && plan?.removeWorktree ? <>
          {scriptIssue === "failed" && <button type="button" className="btn btn-accent" onClick={() => run(false, "retry")} disabled={busy}>
            Rodar de novo
          </button>}
          <button type="button" className="btn btn-danger" onClick={() => run(false, "skip")} disabled={busy}>
            Remover sem o script
          </button>
        </> : <button type="button" className="btn btn-accent" onClick={() => run()} disabled={busy || !plan} autoFocus>
          {busy ? "Arquivando…" : plan && session.worktreePath && !plan.removeWorktree ? "Arquivar e manter a worktree" : "Arquivar e limpar"}
        </button>}
      </div>
    </dialog>
  );
}
