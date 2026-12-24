import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Change } from "../../lib/code";
import { invoke } from "../../lib/diagnostics";
import { requestKind, type ShipInfo } from "../../lib/ship";
import { ActionMenu } from "../ActionMenu";
import { SendIcon } from "../Icons";
import type { ShipProps } from "./ShipDialog";
import { retryPush, type PendingPush } from "../../lib/commitCheck";
import { useCommitCheck } from "./useCommitCheck";

type Props = {
  root: string;
  ship: ShipProps;
  info: ShipInfo | null;
  changes: Change[];
  picked: string[] | null;
  unavailable?: boolean;
  /** A aba está na tela: só então lê o conteúdo dos arquivos. */
  visible: boolean;
  /** Arquivos abertos no editor com texto ainda não salvo. */
  unsaved: number;
  /** Mensagem em edição (null = a sugerida). */
  message: string | null;
  onMessage: (message: string | null) => void;
  /** A pessoa já mexeu na entrega: a partir daí só ela confirma uma lista nova. */
  touched: boolean;
  /** O commit recusou esta lista. Fica guardado ao trocar de aba ou de tarefa. */
  refused: boolean;
  onRefused: (refused: boolean) => void;
  /** Commit feito cujo envio falhou: a próxima tentativa só envia. */
  pending: PendingPush | null;
  onPending: (pending: PendingPush | null) => void;
  onOpenRequest: (message: string) => void;
  onNotice: (text: string) => void;
  /** Relê a lista de arquivos no Git. */
  onRefresh: () => Promise<void>;
};

/** Rodapé das Alterações: mensagem, commit e MR/PR, sempre do que foi conferido. */
export function ShipFooter({ root, ship, info, changes, picked, unavailable, visible, unsaved, message: written, onMessage, touched, refused, onRefused, pending, onPending, onOpenRequest, onNotice, onRefresh }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const committed = retryPush(pending, root, ship.branch);
  const check = useCommitCheck({ root, changes, picked, unavailable, paused: ship.working || !visible, follow: !touched && !busy, refused, onRefused });
  const kind = requestKind(info?.provider ?? ship.cr?.provider ?? null);
  const message = written ?? ship.commitMessage();
  const open = ship.cr?.state === "open" ? ship.cr : null;
  const count = picked ? picked.length : changes.length;
  const files = `${count} ${count === 1 ? "arquivo" : "arquivos"}`;

  const refresh = async () => {
    setBusy("Conferindo arquivos…");
    await onRefresh();
    setBusy(null);
  };

  const push = async (sha: string) => {
    setBusy("Enviando…");
    try {
      // O backend confere a branch real e envia exatamente este commit.
      await invoke("git_push", { root, branch: ship.branch, commit: sha });
      onPending(null);
      onNotice("Commit feito e enviado.");
      ship.onOpened();
    } catch (e) {
      onPending({ sha, root, branch: ship.branch, error: `O commit ${sha} já está no seu computador, mas o envio falhou: ${String(e).replace(/^Error: /, "")}` });
    }
  };

  const commit = async (send: boolean) => {
    setError(null);
    setBusy("Commitando…");
    try {
      const sha = await invoke<string>("git_commit_all", { root, message, ...check.args() });
      ship.onCommitted();
      onMessage(null);
      if (send) await push(sha);
      else onNotice("Commit feito.");
      await onRefresh();
    } catch (e) {
      const text = String(e).replace(/^Error: /, "");
      setError(text);
      // Mudou depois da conferência: relê a lista e espera a pessoa conferir.
      if (text.startsWith("Os arquivos mudaram")) {
        check.reject();
        return void refresh();
      }
    }
    setBusy(null);
  };

  const viewRequest = open && (
    <button type="button" className="btn btn-ghost btn-small" data-tip={open.title} onClick={() => openUrl(open.webUrl)}>
      Ver {open.provider === "gitlab" ? "MR !" : "PR #"}{open.number}
    </button>
  );

  if (committed) {
    return (
      <div className="ship-footer">
        <span className="ship-footer-text" role="alert">{committed.error}</span>
        <button type="button" className="btn btn-accent btn-small" disabled={!!busy} onClick={async () => (await push(committed.sha), setBusy(null))}>
          {busy ?? "Tentar enviar de novo"}
        </button>
      </div>
    );
  }
  if (!changes.length && !unavailable) {
    return (
      <div className="ship-footer">
        <span className="ship-footer-text muted" role="status">Nada para commitar{ship.branch ? "" : ". A sessão não está numa branch"}</span>
        {viewRequest || (
          <button type="button" className="btn btn-ghost btn-small" disabled={!ship.branch || !info?.provider || ship.working} onClick={() => onOpenRequest(message)}>
            Abrir {kind} com o que já foi commitado
          </button>
        )}
      </div>
    );
  }
  if (ship.working) {
    return (
      <div className="ship-footer">
        <span className="ship-footer-text muted" role="status">Espere o {ship.agent} parar para entregar {files}</span>
        {viewRequest}
      </div>
    );
  }

  const block = busy ? null : check.block;
  const ready = !busy && !block && !!message.trim();
  const problem = block?.kind === "stale" || block?.kind === "failed" || block?.kind === "unavailable";
  const own = !!open && ship.ownsReview;
  return (
    <div className="ship-footer">
      {(problem || error || unsaved > 0) && (
        <p className="ship-footer-note" role={problem || error ? "alert" : "note"} data-problem={problem || !!error || undefined}>
          {problem ? block!.text : error ?? `${unsaved === 1 ? "1 arquivo aberto no editor não foi salvo" : `${unsaved} arquivos abertos no editor não foram salvos`} e fica fora do commit.`}
        </p>
      )}
      <textarea
        className="ship-footer-message mono"
        rows={1}
        value={message}
        aria-label="Mensagem do commit"
        placeholder="Mensagem do commit"
        spellCheck={false}
        disabled={!!busy}
        onChange={(e) => onMessage(e.target.value)}
      />
      {busy || block?.kind === "loading" ? <span className="ship-footer-text muted small" role="status">{busy ?? block!.text}</span> : null}
      {problem ? (
        <button type="button" className="btn btn-accent btn-small" onClick={() => (block!.kind === "stale" ? check.accept() : unavailable ? void refresh() : check.retry())}>
          {block!.kind === "stale" ? "Conferi a nova lista" : "Tentar novamente"}
        </button>
      ) : (
        <>
          <button type="button" className="btn btn-ghost btn-small" disabled={!ready} data-tip="Commit só no seu computador" onClick={() => commit(false)}>
            Só commit
          </button>
          {own ? (
            <button type="button" className="btn btn-accent btn-small" disabled={!ready} data-tip={`Commita ${files} e atualiza o ${kind}`} onClick={() => commit(true)}>
              Commit e push
            </button>
          ) : (
            <>
              {viewRequest || (
                <button
                  type="button"
                  className="btn btn-accent btn-small"
                  disabled={!ready || !ship.branch || !info?.provider}
                  data-tip={!ship.branch ? "A sessão não está numa branch" : info && !info.provider ? "O remoto não é do GitHub nem do GitLab de Conexões" : undefined}
                  onClick={() => onOpenRequest(message)}
                >
                  Abrir {kind} com {files}
                </button>
              )}
              <ActionMenu
                label="Mais opções de entrega"
                tip="Mais opções"
                items={[{ icon: <SendIcon />, label: "Commit e push", note: ship.branch ? `Envia para origin/${ship.branch}, sem abrir ${kind}` : "A sessão não está numa branch", disabled: !ready || !ship.branch, onClick: () => void commit(true) }]}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
