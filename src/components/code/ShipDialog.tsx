import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "../../lib/diagnostics";
import type { Change } from "../../lib/code";
import type { ChangeRequest } from "../../lib/board";
import { defaultTarget, requestKind, targetKey, type Opened, type ShipInfo } from "../../lib/ship";
import { useCommitCheck } from "./useCommitCheck";

/** O que o app passa ao painel para revisar e entregar a sessão. */
export type ShipProps = {
  projectId: string;
  /** Branch da sessão (null = HEAD solto). */
  branch: string | null;
  /** PR/MR aberto da branch, se já existe. */
  cr: ChangeRequest | null;
  ownsReview: boolean;
  /** O agente está mexendo nos arquivos: a entrega espera ele parar. */
  working: boolean;
  /** Claude ou Codex. */
  agent: string;
  /** null = dá para mandar ao Claude agora; senão, o motivo. */
  sendBlocked: string | null;
  sendToClaude: (text: string) => Promise<void>;
  /** Mensagem de commit sugerida (no ME com card: "[APIA] ME.PRO PI-1 - Tempo 01h00 - "). */
  commitMessage: () => string;
  /** Título e descrição sugeridos do PR/MR. */
  title: string;
  body: string;
  /** Edição ME: destino por repo (master no meweb, develop nos outros). */
  me: boolean;
  githubUrl: string;
  gitlabUrl: string;
  /** Depois do commit (zera o tempo do card). */
  onCommitted: () => void;
  /** Depois de abrir o PR/MR (relê o estado do quadro). */
  onOpened: () => void;
};

type Props = {
  root: string;
  ship: ShipProps;
  info: ShipInfo | null;
  changes: Change[];
  /** Só estes arquivos entram no commit (null = todos). */
  picked: string[] | null;
  /** Mensagem já escrita no rodapé. */
  message: string;
  unavailable?: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
  /** Os arquivos mudaram desde a conferência: relê a lista. */
  onStale: () => Promise<void>;
};

const STATUS: Record<Change["status"], string> = { M: "alterado", A: "novo", "?": "novo", D: "apagado", R: "renomeado", U: "em conflito" };
const isNew = (c: Change) => c.status === "?" || c.status === "A";

/** Os arquivos que entram no commit, com os novos primeiro e em destaque. */
export function ShipFiles({ changes, expanded }: { changes: Change[]; expanded?: boolean }) {
  const novos = changes.filter(isNew).length;
  const sorted = [...changes.filter(isNew), ...changes.filter((c) => !isNew(c))];
  return (
    <details className="ship-files" open={expanded || changes.length <= 12}>
      <summary>
        {changes.length} {changes.length === 1 ? "arquivo entra" : "arquivos entram"} no commit
        {novos > 0 && <strong className="ship-new-count"> · {novos} {novos === 1 ? "novo" : "novos"}</strong>}
      </summary>
      <ul>
        {sorted.map((c) => (
          <li key={c.path} data-new={isNew(c) || undefined}>
            <span className="ship-file-status">{STATUS[c.status]}</span>
            <span className="mono">{c.path}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Abre o PR/MR sem sair do app: commita o que estiver pendente, envia a branch
 * e abre o pedido para o destino escolhido. O commit sozinho fica no rodapé
 * (`ShipFooter`).
 */
export function ShipDialog({ root, ship, info, changes, picked, message: written, unavailable, onClose, onDone, onStale }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState(written);
  const [title, setTitle] = useState(ship.title);
  const [body, setBody] = useState(ship.body);
  const [draft, setDraft] = useState(false);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  // Commit já feito nesta janela cujo envio falhou: a próxima tentativa só envia.
  const [committed, setCommitted] = useState<string | null>(null);
  // O painel relê o Git enquanto o diálogo está aberto. Só a pessoa confirma a nova lista.
  const check = useCommitCheck({ root, changes, picked, unavailable });
  const block = committed ? null : check.block;
  const stale = block?.kind === "stale";

  const kind = requestKind(info?.provider ?? null);
  const pending = changes.length > 0;
  const shown = picked ? changes.filter((c) => picked.includes(c.path)) : changes;
  const branches = (info?.branches ?? []).filter((b) => b !== ship.branch);

  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    if (!info || target) return;
    setTarget(defaultTarget({ ...info, me: ship.me, saved: localStorage.getItem(targetKey(ship.projectId)), current: ship.branch }));
  }, [info, target, ship.me, ship.projectId, ship.branch]);

  const commit = async () => {
    setBusy("Commitando…");
    // Só commita o conjunto e o conteúdo que a pessoa conferiu.
    const sha = await invoke<string>("git_commit_all", { root, message, ...check.args() });
    ship.onCommitted();
    return sha;
  };

  const refresh = async () => {
    check.reject();
    setError(null);
    setBusy("Conferindo arquivos…");
    await onStale();
    setBusy(null);
  };

  const failed = (e: unknown) => {
    const text = String(e);
    if (text.startsWith("Os arquivos mudaram")) return void refresh();
    setError(text);
    setBusy(null);
  };

  /** O commit entrou mas a etapa seguinte falhou: diz o que já foi feito e o que falta. */
  const partial = (sha: string, what: string, e: unknown) => {
    setCommitted(sha);
    setError(`O commit ${sha} já está no seu computador, mas ${what} falhou: ${String(e).replace(/^Error: /, "")}`);
    setBusy(null);
  };

  const runPr = async () => {
    setError(null);
    let sha = committed;
    try {
      sha ??= pending ? await commit() : null;
      setBusy(`Enviando a branch e abrindo o ${kind}…`);
      const result = await invoke<Opened>("change_request_open", {
        root,
        githubUrl: ship.githubUrl,
        gitlabUrl: ship.gitlabUrl,
        branch: ship.branch,
        target,
        title,
        body,
        draft,
        commit: sha,
      });
      localStorage.setItem(targetKey(ship.projectId), target);
      ship.onOpened();
      if (result.created && !result.note) {
        if (result.url) openUrl(result.url).catch(() => {});
        onDone(`${kind} aberto para ${target}.`);
        return;
      }
      setOpened(result);
      setBusy(null);
    } catch (e) {
      if (sha) partial(sha, `abrir o ${kind}`, e);
      else failed(e);
    }
  };

  // Sem nada pendente, abre o pedido com o que já foi commitado.
  const ready = !block || (!pending && block.kind === "empty");
  const canPr = !!title.trim() && !!target && !!ship.branch && !!info?.provider && (!!committed || !pending || (ready && !!message.trim()));

  return (
    <dialog ref={ref} className="dialog dialog-scroll ship-dialog" onClose={onClose}>
      <h2>Abrir {kind}</h2>
      {opened ? (
        <>
          <p>{opened.note}</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={() => onDone(opened.created ? `${kind} aberto.` : "Branch enviada.")}>
              Fechar
            </button>
            {opened.url && (
              <button type="button" className="btn btn-accent" onClick={() => (openUrl(opened.url!).catch(() => {}), onDone(opened.created ? `${kind} aberto.` : "Branch enviada."))}>
                Abrir no navegador
              </button>
            )}
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && ready && canPr) void runPr();
          }}
        >
          {committed && (
            <p className="muted small ship-hint" role="note">
              Commit <span className="mono">{committed}</span> feito. Falta enviar a branch e abrir o {kind}.
            </p>
          )}
          {!committed && pending && (
            <>
              <ShipFiles key={stale ? "changed" : "reviewed"} changes={shown} expanded={stale} />
              <label htmlFor="ship-message">Mensagem do commit</label>
              <textarea id="ship-message" className="mono" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} spellCheck={false} />
            </>
          )}
          <label htmlFor="ship-title">Título</label>
          <input id="ship-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          <div className="field-row">
            <div className="field">
              <label htmlFor="ship-from">De</label>
              <input id="ship-from" className="mono" value={ship.branch ?? ""} readOnly tabIndex={-1} />
            </div>
            <div className="field">
              <label htmlFor="ship-target">Para</label>
              <select id="ship-target" className="mono" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!info}>
                {!info && <option value="">Carregando…</option>}
                {target && !branches.includes(target) && <option value={target}>{target}</option>}
                {branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label htmlFor="ship-body">
            Descrição <span className="muted small">· opcional</span>
          </label>
          <textarea id="ship-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          <label className="check">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
            Abrir como rascunho
          </label>
          <p className="muted small ship-hint">
            {info?.provider === "gitlab"
              ? "O MR nasce do próprio push, com o seu login do git; o token do app continua só de leitura."
              : info?.provider === "github"
                ? "O PR é criado com o token do GitHub das Integrações. Sem token, o app abre a página do PR já preenchida."
                : "O remoto não é do GitHub nem do GitLab das Integrações; dá para commitar, mas não abrir o PR daqui."}
          </p>
          {!busy && block && !ready && block.kind !== "loading" ? (
            <p className="error" role="alert">{block.text}</p>
          ) : error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            {(busy || block?.kind === "loading") && (
              <span className="muted small" role="status">
                {busy ?? block!.text}
              </span>
            )}
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={!!busy}>
              Cancelar
            </button>
            {block?.kind === "unavailable" || block?.kind === "failed" ? (
              <button type="button" className="btn btn-accent" disabled={!!busy} onClick={() => (unavailable ? void refresh() : check.retry())}>Tentar novamente</button>
            ) : stale ? (
              <button key="review" type="button" className="btn btn-accent" disabled={!!busy} onClick={check.accept}>
                {pending ? "Conferi a nova lista" : "Continuar sem commit"}
              </button>
            ) : (
              <button key="submit" type="submit" className="btn btn-accent" disabled={!!busy || !canPr}>
                {committed ? `Tentar abrir o ${kind} de novo` : pending ? `Commitar e abrir ${kind}` : `Abrir ${kind}`}
              </button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}
