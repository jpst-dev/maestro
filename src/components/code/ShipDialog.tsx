import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "../../lib/diagnostics";
import type { Change } from "../../lib/code";
import type { ChangeRequest } from "../../lib/board";
import { defaultTarget, requestKind, sameChanges, targetKey, type Opened, type ShipInfo } from "../../lib/ship";

/** O que o app passa ao painel para revisar e entregar a sessão. */
export type ShipProps = {
  projectId: string;
  /** Branch da sessão (null = HEAD solto). */
  branch: string | null;
  /** PR/MR aberto da branch, se já existe. */
  cr: ChangeRequest | null;
  ownsReview: boolean;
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
  mode: "commit" | "pr";
  root: string;
  ship: ShipProps;
  info: ShipInfo | null;
  changes: Change[];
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
 * Commit e PR/MR sem sair do app. No modo "pr", commita o que estiver
 * pendente, envia a branch e abre o PR/MR para o destino escolhido.
 */
export function ShipDialog({ mode, root, ship, info, changes, unavailable, onClose, onDone, onStale }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState(() => ship.commitMessage());
  const [push, setPush] = useState(ship.ownsReview && ship.cr?.state === "open");
  const [title, setTitle] = useState(ship.title);
  const [body, setBody] = useState(ship.body);
  const [draft, setDraft] = useState(false);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  // O painel relê o Git enquanto o diálogo está aberto. Só a pessoa confirma a nova lista.
  const [reviewed, setReviewed] = useState<Change[] | null>(changes);
  // Conteúdo exato que entraria no commit no momento da conferência (árvore do Git).
  const [tree, setTree] = useState<string | null>(null);
  // Commit já feito nesta janela cujo envio falhou: a próxima tentativa só envia.
  const [committed, setCommitted] = useState<string | null>(null);
  const stale = !committed && (!reviewed || !sameChanges(reviewed, changes));

  const kind = requestKind(info?.provider ?? null);
  const pending = changes.length > 0;
  const branches = (info?.branches ?? []).filter((b) => b !== ship.branch);

  useEffect(() => {
    ref.current?.showModal();
  }, []);
  // A cada conferência (ao abrir e em "Conferi a nova lista"), guarda o conteúdo visto.
  useEffect(() => {
    if (!reviewed?.length) return setTree(null);
    let live = true;
    setTree(null);
    invoke<string>("ship_snapshot", { root })
      .then((t) => live && setTree(t))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [reviewed, root]);
  useEffect(() => {
    if (!info || target) return;
    setTarget(defaultTarget({ ...info, me: ship.me, saved: localStorage.getItem(targetKey(ship.projectId)), current: ship.branch }));
  }, [info, target, ship.me, ship.projectId, ship.branch]);

  const commit = async () => {
    setBusy("Commitando…");
    // Só commita o conjunto que a pessoa viu na lista.
    if (!reviewed || stale || unavailable) throw new Error("Confira a lista de arquivos.");
    const sha = await invoke<string>("git_commit_all", { root, message, expected: reviewed.map((c) => c.path), tree });
    ship.onCommitted();
    return sha;
  };

  const refresh = async () => {
    setReviewed(null);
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

  const runCommit = async () => {
    setError(null);
    let sha = committed;
    try {
      sha ??= await commit();
      if (push && ship.branch) {
        setBusy("Enviando…");
        // O backend confere a branch real e envia exatamente este commit.
        await invoke("git_push", { root, branch: ship.branch, commit: sha });
      }
      onDone(push ? "Commit feito e enviado." : "Commit feito.");
    } catch (e) {
      if (sha) partial(sha, "o envio", e);
      else failed(e);
    }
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

  const canCommit = committed ? push && !!ship.branch : pending && !!message.trim();
  const canPr = !!title.trim() && !!target && (!!committed || !pending || canCommit) && !!ship.branch;

  return (
    <dialog ref={ref} className="dialog dialog-scroll ship-dialog" onClose={onClose}>
      <h2>{mode === "commit" ? "Commit" : `Abrir ${kind}`}</h2>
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
            if (busy || unavailable || stale) return;
            if (mode === "commit" ? canCommit : canPr && info?.provider) void (mode === "commit" ? runCommit() : runPr());
          }}
        >
          {committed && (
            <p className="muted small ship-hint" role="note">
              Commit <span className="mono">{committed}</span> feito. Falta {mode === "commit" ? `enviar para origin/${ship.branch ?? "?"}` : `enviar a branch e abrir o ${kind}`}.
            </p>
          )}
          {!committed && (mode === "commit" || pending) && (
            <>
              {pending && <ShipFiles key={stale ? "changed" : "reviewed"} changes={changes} expanded={stale} />}
              <label htmlFor="ship-message">Mensagem do commit</label>
              <textarea id="ship-message" className="mono" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} autoFocus={mode === "commit"} spellCheck={false} />
            </>
          )}
          {mode === "commit" ? (
            <>
              <label className="check">
                <input type="checkbox" checked={push} disabled={!ship.branch} onChange={(e) => setPush(e.target.checked)} />
                Enviar (push) depois do commit{ship.cr?.state === "open" ? `, para atualizar o ${kind}` : ""}
              </label>
              <p className="muted small ship-hint" role="note">
                {[info?.repo, ship.branch ?? "HEAD solto"].filter(Boolean).join(" · ")} ·{" "}
                {push && ship.branch ? `commit e push para origin/${ship.branch}` : "commit só no seu computador"}
              </p>
            </>
          ) : (
            <>
              <label htmlFor="ship-title">Título</label>
              <input id="ship-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus={!pending} />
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
            </>
          )}
          {!busy && unavailable ? (
            <p className="error" role="alert">Não foi possível conferir os arquivos no Git.</p>
          ) : !busy && stale ? (
            <p className="error" role="alert">{pending ? "Os arquivos ou o conteúdo deles mudaram. Confira antes de continuar." : "Não há mais alterações para commitar."}</p>
          ) : error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            {busy && (
              <span className="muted small" role="status">
                {busy}
              </span>
            )}
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={!!busy}>
              Cancelar
            </button>
            {unavailable ? (
              <button type="button" className="btn btn-accent" disabled={!!busy} onClick={refresh}>Tentar novamente</button>
            ) : stale && (pending || mode === "pr") ? (
              <button key="review" type="button" className="btn btn-accent" disabled={!!busy} onClick={() => setReviewed(changes)}>
                {pending ? "Conferi a nova lista" : "Continuar sem commit"}
              </button>
            ) : (
              <button key="submit" type="submit" className="btn btn-accent" disabled={!!busy || (mode === "commit" ? !canCommit : !canPr || !info?.provider)}>
                {committed
                  ? mode === "commit"
                    ? "Tentar enviar de novo"
                    : `Tentar abrir o ${kind} de novo`
                  : mode === "commit"
                    ? push
                      ? "Commitar e enviar"
                      : "Commitar"
                    : pending
                      ? `Commitar e abrir ${kind}`
                      : `Abrir ${kind}`}
              </button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}
