import { useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crRef, type ChangeState } from "../../lib/board";
import { totals, type FileStat } from "../../lib/changes";
import { defaultTarget, targetKey, type shipOptions, type ShipInfo } from "../../lib/ship";
import type { retryDestination } from "../../lib/commitCheck";
import type { ShipPlan, ShipResult } from "../../lib/shipRun";
import { BranchIcon, CloseIcon, CloudOffIcon, CommitIcon, ForwardIcon, OkIcon, PullRequestIcon, SourceFileIcon, WarnIcon } from "../Icons";
import { Delta } from "./ChangesList";
import type { useCommitCheck } from "./useCommitCheck";

export type ShipProps = {
  projectId: string;
  branch: string | null;
  lookup: ChangeState | undefined;
  source: object;
  noGithubToken: boolean;
  working: boolean;
  agent: string;
  sendBlocked: string | null;
  sendToClaude: (text: string) => Promise<void>;
  /** Deixa os comentários no rascunho do Chat, sem enviar. O Codex não tem Chat e recebe direto. */
  prepare?: (text: string) => boolean;
  commitMessage: () => string;
  title: string;
  body: string;
  me: boolean;
  githubUrl: string;
  gitlabUrl: string;
  onCommitted: () => void;
  onOpened: () => void;
};

export type Mode = "commit" | "push" | "request";
export type RequestFields = { title: string; body: string; target: string; draft: boolean };
export type Receipt = {
  root: string;
  branch: string | null;
  destination: string;
  /** Provedor e repositório lidos no commit (null = não identificados). */
  remote: string | null;
  /** Primeira leitura válida depois do commit, quando ele saiu sem identificação. */
  observed?: string;
  kind: string;
  target?: string;
  reference?: string;
  result: Exclude<ShipResult, {kind:"refused" | "changed"}>;
};

type Props = {
  ship: ShipProps;
  info?: ShipInfo | null;
  options: ReturnType<typeof shipOptions>;
  kind: string;
  clean: boolean;
  included: FileStat[];
  excluded: FileStat[];
  message: string;
  unsaved: number;
  busy: boolean;
  changed: boolean;
  receipt?: Receipt;
  mode: Mode;
  onMode: (mode: Mode) => void;
  retry: ReturnType<typeof retryDestination>;
  canRetry: boolean;
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
  check: ReturnType<typeof useCommitCheck>;
  onMessage: (message: string) => void;
  onRun: (plan: ShipPlan, fields: RequestFields) => void;
  readHead: () => Promise<string | null>;
  onClose: () => void;
  onDismiss: () => void;
  onReturn: () => void;
  onRefresh: () => Promise<void>;
  onRead: (path: string) => void;
};

type File = Pick<FileStat, "path" | "status"> & Partial<FileStat>;
const status = { M:"alterado", A:"novo", "?":"novo", D:"apagado", R:"renomeado", U:"em conflito", T:"tipo alterado" };
const isNew = (file: File) => file.status === "A" || file.status === "?";
const counts = (file: File) => ({added:file.added ?? null, removed:file.removed ?? null});

export function ShipFiles({ changes, excluded = [], expanded, onRead }: {
  changes: File[]; excluded?: File[]; expanded?: boolean; onRead?: (path: string) => void;
}) {
  const fresh = changes.filter(isNew);
  const files = [...fresh, ...changes.filter(c => !isNew(c))];
  return <>
    <details className="ship-files" open={expanded || changes.length <= 12}>
      <summary>
        {changes.length} {changes.length === 1 ? "arquivo entra" : "arquivos entram"} no commit
        {!!fresh.length && <strong className="ship-new-count"> · {fresh.length} {fresh.length === 1 ? "novo" : "novos"}</strong>}
        <Delta value={totals(files.map(counts))} />
      </summary>
      <ul>{files.map(c => <li key={c.path} data-new={isNew(c) || undefined}>
        <SourceFileIcon />
        {c.status !== "M" && <span>{status[c.status]}</span>}
        {onRead ? <button type="button" className="mono" onClick={() => onRead(c.path)}>Ver diff de {c.path}</button>
          : <span className="mono" title={status[c.status]}>{c.path}</span>}
        <Delta value={counts(c)} />
      </li>)}</ul>
    </details>
    {!!excluded.length && <p className="ship-excluded">Fora do commit · {excluded.map(c => c.path).join(", ")}</p>}
    {files.some(f => f.status === "R") && <p>Uma renomeação também remove o caminho anterior.</p>}
  </>;
}

function suggestedTarget(info: ShipInfo | undefined | null, ship: ShipProps) {
  if (!info) return "";
  let saved: string | null = null;
  try { saved = localStorage.getItem(targetKey(ship.projectId)); } catch { /* Preferência opcional. */ }
  const target = defaultTarget({ ...info, me: ship.me, current: ship.branch, saved });
  return target !== ship.branch ? target : info.branches.find(b => b !== ship.branch) ?? "";
}

export function ShipDialog({ ship, info, options, kind, clean, included, excluded, message, unsaved, busy,
  changed, receipt, mode, onMode, retry, canRetry, confirmed, onConfirm, check, onMessage, onRun, readHead, onClose, onDismiss, onReturn, onRefresh, onRead }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(ship.title);
  const [body, setBody] = useState(ship.body);
  const [draft, setDraft] = useState(false);
  const [target, setTarget] = useState(() => suggestedTarget(info, ship));
  const [head, setHead] = useState<string | null>();
  const [verified, setVerified] = useState(false);
  const { open, own, request, page, checked } = options;
  const { branch, working } = ship;
  const { block, review } = check;
  const result = receipt?.result;
  const stale = !clean && (!!review || block?.kind === "stale");
  const creating = mode === "request";
  const branches = (info?.branches ?? []).filter(b => b !== branch);
  const step = result?.kind ?? (changed ? "changed" : stale ? "stale" : "form");
  const heading = useRef<HTMLHeadingElement>(null);
  const blocked = busy || working;
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      // Em body, o foco era do diálogo: um controle desabilitado ou removido o perdeu.
      const active = document.activeElement;
      const owned = !active || active === document.body || modal.contains(active);
      modal.close();
      if (owned) onReturn();
    };
  }, []);
  useLayoutEffect(() => {
    setVerified(false);
    const selected = dialog.current?.querySelector<HTMLButtonElement>(".ship-choices [aria-pressed=true]");
    (selected ?? heading.current)?.focus({preventScroll:true});
  }, [step, receipt]);
  // O controle usado pode ficar desabilitado ou sumir. O foco espera no título.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || (active.matches(":disabled") && dialog.current?.contains(active)))
      heading.current?.focus({preventScroll:true});
  });
  useLayoutEffect(() => {
    if (!clean || receipt) return;
    let live = true;
    void readHead().catch(() => null).then(value => { if (live) setHead(value); });
    return () => { live = false; };
  }, [clean, receipt]);

  const button = (label: string, action: () => void, disabled = false) =>
    <button key={label} type="button" className="btn btn-accent btn-small" disabled={disabled} onClick={action}>{label}</button>;
  const fields = {title, body, draft, target};
  const route = (name: string | null, to?: string) => <div className="ship-route">
    <span className="mono"><BranchIcon />{name ?? "HEAD destacado"}</span>
    {to && <><ForwardIcon /><b>{to}</b></>}
  </div>;
  let name = "Preparar commit", icon = <CommitIcon />, hint = "", cancel = "Cancelar";
  let content, action;
  if (receipt && result) {
    const { branch: from, target: to } = receipt;
    if (result.kind === "pending" || result.kind === "uncertain") {
      const pending = result.kind === "pending";
      name = pending ? "Falta enviar a branch" : "Resultado incerto";
      icon = pending ? <CloudOffIcon /> : <WarnIcon />;
      hint = pending ? "Sem novo commit" : "Confira antes de continuar";
      content = <>
        <p>{result.sha && <>Revisão local <code>{result.sha}</code>. </>}
          {pending ? "O envio não foi concluído ou confirmado." : result.stage === "commit"
            ? "Não foi possível confirmar o commit. Confira o histórico local."
            : result.stage === "push" ? "O envio não foi confirmado. Confira a branch no servidor antes de tentar de novo."
            : `Não foi possível confirmar a abertura do ${receipt.kind}. A branch pode ter sido enviada. Confira o pedido e a branch no servidor.`}</p>
        {route(from, result.sha ? receipt.reference ? `origin · ${receipt.reference}` : "origin" : undefined)}
        {to && <p>Destino do {receipt.kind} · <code>{to}</code></p>}
        <p role="alert">{result.error}</p>
        {pending && <p>{retry === "changed" ? "Volte à pasta, à branch e ao destino originais para repetir o envio."
          : "Confira o destino. Uma nova tentativa envia apenas esta revisão, sem abrir outro pedido."}</p>}
        {result.sha && retry === "unread" && <p>Não foi possível conferir o destino agora. <button type="button" className="link-btn"
          disabled={busy} onClick={() => void onRefresh()}>Atualizar destino</button></p>}
        {result.sha && retry === "confirm" && <>
          <p>O repositório não estava identificado no commit. {info ? <>Agora, origin aponta para <code>{info.repo ?? "um repositório sem nome"}</code>
            {info.provider ? ` no ${info.provider === "gitlab" ? "GitLab" : "GitHub"}` : ", fora de Conexões"}.</>
            : "Ainda sem resposta. O envio usa o origin desta pasta."}</p>
          <label className="ship-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => onConfirm(e.target.checked)} />
            Confirmo o envio desta revisão para este destino</label>
        </>}
        <label className="ship-check"><input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />
          Já conferi o resultado</label>
        {verified && <button type="button" className="link-btn" disabled={busy} onClick={onDismiss}>Encerrar aviso sem enviar</button>}
      </>;
      if (pending || (result.stage === "push" && verified && result.sha)) {
        action = button("Tentar enviar de novo", () => onRun({mode:"retry", sha:result.sha!}, fields), blocked || !canRetry);
      }
    } else {
      icon = <OkIcon />;
      const opened = result.kind === "opened" ? result.result : null;
      name = result.kind === "committed" ? "Commit feito" : opened?.created ? `${receipt.kind} aberto` : "Branch enviada";
      content = <><p>Revisão <code>{result.sha}</code> {result.kind === "committed" ? "salva neste computador." : "enviada."}</p>
        {route(from, to ?? (result.kind === "sent" ? "origin" : undefined))}
        {opened?.note && <p>{opened.note}</p>}
        {opened?.url && <button type="button" className="link-btn" onClick={() => void openUrl(opened.url!).catch(() => {})}>Abrir no navegador</button>}
      </>;
      cancel = "";
      action = button("Voltar às alterações", onClose);
    }
  } else if (changed || (clean && head === null)) {
    name = "Confira o destino de novo";
    icon = <WarnIcon />;
    content = <p role="alert">A lista, a revisão ou o destino mudou ou não pôde ser confirmado. Atualize as alterações e abra a preparação novamente.</p>;
    action = button("Atualizar", () => { onClose(); void onRefresh(); }, busy);
  } else if (stale) {
    name = "O conteúdo mudou";
    icon = <WarnIcon />;
    hint = "Entrega pausada";
    content = <>
      {review === "failed" ? <p role="alert">Não foi possível reler a nova versão. Os totais abaixo podem ser os anteriores.</p>
        : review === "ready" ? <p>Confira a seleção atual e abra a diferença que quiser revisar antes de continuar.</p>
        : review === "empty" ? <p>Nenhum arquivo marcado. Feche e marque pelo menos um para conferir.</p>
        : <p>Relendo a lista. Os totais abaixo ainda podem ser os da versão anterior.</p>}
      <ShipFiles changes={included} excluded={excluded} expanded onRead={onRead} />
    </>;
    if (review === "loading") hint = "Conferindo…";
    action = review === "failed" ? button("Tentar novamente", onRefresh, busy)
      : button("Conferi a nova versão", check.accept, blocked || review !== "ready");
  } else {
    const requestLabel = page ? "Continuar no GitHub" : `Abrir ${kind}`;
    if (creating) { name = requestLabel; icon = <PullRequestIcon />; }
    const invalidTarget = !target || target === branch || (branches.length > 0 && !branches.includes(target));
    const incomplete = creating && (!(request || page) || !title.trim() || invalidTarget);
    const choice = (id: typeof mode, label: string) => <button type="button" aria-pressed={mode === id}
      disabled={busy} onClick={() => {
        // O destino pode ter chegado depois da abertura do diálogo.
        if (id === "request" && !branches.includes(target)) setTarget(suggestedTarget(info, ship));
        onMode(id);
      }}>{label}</button>;
    const problem = block?.kind === "unavailable" || (!clean && block?.kind === "failed");
    const waiting = clean ? head === undefined : block?.kind === "loading";
    const link = own && open ? `${kind} ${crRef(open)}` : "origin";
    content = <>
      {!clean && <div className="ship-choices" role="group" aria-label="Destino">
        {choice("commit","Só commit")}
        {branch && choice("push","Commit e push")}
        {(request || page) && choice("request",requestLabel)}
      </div>}
      <div className="ship-grid"><div>
        {clean ? <p>Revisão local <code>{head}</code></p> : <>
          <ShipFiles changes={included} excluded={excluded} />
          <label>Mensagem do commit<textarea className="mono" value={message} disabled={busy}
            onChange={e => onMessage(e.target.value)} rows={2} spellCheck={false} /></label>
        </>}
        {route(branch, mode === "commit" ? undefined : link)}
        <p>{mode === "commit" ? "O commit fica apenas nesta máquina."
          : creating ? info?.provider === "gitlab" ? "O push abre o MR com seu login do Git. O token do app continua só de leitura."
            : page ? "Sem token, o push envia a branch. Confira se já há um PR e termine na página do GitHub."
            : "O push envia a branch. O app usa o token do GitHub para criar o PR ou oferece a página para concluir."
          : own ? `O push atualiza o ${link} da sua branch no ${open?.provider === "gitlab" ? "GitLab" : "GitHub"}.`
            : `O push envia a branch para origin sem abrir outro pedido.${open ? " Isso pode atualizar o pedido existente." : ""}`}</p>
        {!checked && branch && !page && <p role="status">{info === null ? "Destino indisponível. Atualize as alterações."
          : info && !info.provider ? "Remoto sem integração em Conexões."
          : "Vínculo com o pedido não confirmado. A criação está indisponível."}</p>}
      </div>
      {creating && <div>
        <label>Título do {kind}<input value={title} disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
        <label>Branch de destino<select className="mono" value={target} disabled={busy} onChange={e => setTarget(e.target.value)}>
          {!branches.includes(target) && <option value={target}>{target || "Selecione"}</option>}
          {branches.map(b => <option key={b}>{b}</option>)}
        </select></label>
        {invalidTarget && <p role="alert">Confira a branch de destino.</p>}
        <label>Descrição (opcional)<textarea value={body} disabled={busy} onChange={e => setBody(e.target.value)} rows={3} /></label>
        <label className="ship-check"><input type="checkbox" checked={draft} disabled={busy} onChange={e => setDraft(e.target.checked)} />Abrir como rascunho</label>
      </div>}
      </div>
      {!!unsaved && <p role="note">Edição não salva em {unsaved} {unsaved === 1 ? "arquivo" : "arquivos"}. Só a versão salva pode entrar no commit. O texto em edição fica de fora.</p>}
      {(problem || (!clean && block?.kind === "empty")) && <p role="alert">{block?.text}</p>}
    </>;
    if (waiting) hint = "Conferindo…";
    const submit = clean ? requestLabel : creating ? page ? "Commitar e continuar" : `Commitar e abrir ${kind}` :
      mode === "push" ? "Commitar e enviar" : "Commitar";
    action = problem ? button("Tentar novamente", block?.kind === "unavailable" ? onRefresh : check.retry, busy)
      : button(submit, () => onRun(clean ? {mode:"clean", sha:head!} : {mode}, fields),
        blocked || incomplete || (clean ? !head : !!block || !message.trim()));
  }

  return <dialog ref={dialog} className="changes-modal ship-dialog" aria-labelledby="ship-title"
    data-large={step === "form" && creating || undefined} onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      e.stopPropagation();
      if ((e.key === "Enter" || e.key === " ") && (e.repeat || e.ctrlKey || e.metaKey) && !(e.target instanceof HTMLTextAreaElement)) e.preventDefault();
    }}>
    <header>{icon}<h2 ref={heading} tabIndex={-1} id="ship-title">{name}</h2>
      <button type="button" className="icon-btn" aria-label="Fechar" onClick={onClose}><CloseIcon /></button>
    </header>
    <div className="ship-body">{content}</div>
    <footer>
      <small role="status">{busy ? "Entrega em andamento…" : working ? `${ship.agent} trabalhando` : hint}</small>
      {cancel && <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>{busy ? "Fechar janela" : cancel}</button>}
      {action}
    </footer>
  </dialog>;
}
