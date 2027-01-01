import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { crRef, fullSha } from "../../lib/board";
import type { FileStat } from "../../lib/changes";
import type { Change } from "../../lib/code";
import { retryDestination, retryPush } from "../../lib/commitCheck";
import { invoke } from "../../lib/diagnostics";
import { requestKind, shipFiles, shipOptions, targetKey, type ShipInfo } from "../../lib/ship";
import { runShip, type ShipPlan, type ShipRun } from "../../lib/shipRun";
import type { BranchSummary } from "../../lib/summary";
import { ActionMenu } from "../ActionMenu";
import { BranchIcon, CloudOffIcon, CommitIcon, DropdownIcon, EditIcon, PullRequestIcon, TaskActivityIcon, WarnIcon } from "../Icons";
import { ShipDialog, type Mode, type RequestFields, type Receipt, type ShipProps } from "./ShipDialog";
import { refuse, reread, useCommitCheck, type CheckMemory } from "./useCommitCheck";

export type Delivery = ShipRun & CheckMemory & {
  message?: string;
  receipt?: Receipt;
  update?: () => void;
};

type Props = {
  root: string;
  ship: ShipProps;
  info: ShipInfo | null | undefined;
  reading: boolean;
  isCurrent: () => boolean;
  changes: Change[];
  picked: string[] | null;
  local: FileStat[];
  off: Set<string>;
  unavailable: boolean;
  revision: number;
  visible: boolean;
  unsaved: number;
  delivery: Delivery;
  onRefresh: () => Promise<void>;
  onEdit: () => void;
  onBranch?: () => void;
  onRead: (path: string) => void;
  onReturn: () => void;
};

export function ShipFooter({ root, ship, info, reading, isCurrent, changes, picked, local, off, unavailable, revision, visible,
  unsaved, delivery, onRefresh, onEdit, onBranch, onRead, onReturn }: Props) {
  const { branch, projectId, githubUrl, gitlabUrl, working, lookup } = ship;
  const [, render] = useReducer(n => n + 1, 0);
  const [view, setView] = useState<"prepare" | "clean" | "receipt" | null>(null);
  const [mode, setMode] = useState<Mode>("commit");
  const [changed, setChanged] = useState(false);
  const { included, excluded } = shipFiles(local, off);
  const count = included.length;
  const targetId = info?.destination?.id;
  const options = shipOptions(branch, targetId ? info?.provider ?? null : null, lookup, ship.noGithubToken, info?.originId);
  const { open, page, request } = options;
  const kind = requestKind(info?.provider ?? open?.provider ?? null);
  const receipt = delivery.receipt;
  const result = receipt?.result;
  const pending = result?.kind === "pending";
  const uncertain = result?.kind === "uncertain";
  const busy = !!delivery.active;
  const check = useCommitCheck({ memory: delivery, root, changes, picked, unavailable,
    paused: working || !visible || busy || !!receipt, revision, shown: view === "prepare" ? included : null, onRefresh });
  const stale = check.block?.kind === "stale";
  const clean = !local.length && !unavailable;
  const origin = JSON.stringify([projectId, root, branch]);
  const destination = JSON.stringify([origin, githubUrl, gitlabUrl]);
  const remote = targetId ? JSON.stringify([info?.provider, targetId]) : null;
  const context = JSON.stringify([destination, remote, info?.originId, options.checked, options.own, page, request, open?.number,
    open?.provider, open?.targetBranch, open?.webUrl, open?.gitlab?.accountId]);
  const retrySha = pending || (result?.kind === "uncertain" && result.stage === "push") ? result.sha : undefined;
  const sameOrigin = !!retrySha && !!receipt && receipt.destination === destination && !!branch &&
    !!retryPush({sha:retrySha, root:receipt.root, branch:receipt.branch}, root, branch);
  const retry = sameOrigin ? retryDestination(receipt.remote, reading ? null : remote) : "changed";
  const confirmedTarget = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lifetime = useRef<object | null>(null);
  const current = useRef({ origin, context, source: ship.source });
  // A lista pode ficar limpa pelo próprio commit. Só a abertura sem commit exige que continue limpa.
  const cleanRequest = view === "clean" && clean;
  const latestRead = useRef(isCurrent);
  useLayoutEffect(() => { latestRead.current = isCurrent; }, [isCurrent]);

  useLayoutEffect(() => {
    delivery.update = () => { render(); void onRefresh(); };
    return () => { delivery.update = undefined; };
  }, [delivery, onRefresh]);

  // A primeira interrupção encerra a autorização, mesmo se o contexto voltar.
  useLayoutEffect(() => {
    const token = {};
    lifetime.current = token;
    // Só commit não depende do servidor: a consulta do destino não interrompe o preparo.
    const moved = current.current.origin !== origin ||
      (mode !== "commit" && (current.current.context !== context || current.current.source !== ship.source));
    if (view && view !== "receipt" && moved) setChanged(true);
    current.current = { origin, context, source: ship.source };
    if (!visible) setView(null);
    const interrupt = () => {
      if (document.hidden) {
        lifetime.current = null;
        if (delivery.active) delivery.active.interrupted = true;
        setView(null);
      }
    };
    document.addEventListener("visibilitychange", interrupt);
    return () => {
      document.removeEventListener("visibilitychange", interrupt);
      lifetime.current = null;
      if (delivery.active) delivery.active.interrupted = true;
    };
  }, [delivery, context, ship.source, visible, view, working, cleanRequest, unavailable]);

  useLayoutEffect(() => {
    const target = confirmedTarget.current;
    if (delivery.active && target && !info?.branches.includes(target)) delivery.active.interrupted = true;
  }, [info, delivery]);

  // O botão pode ficar desabilitado com o foco nele. Em body, o próximo pedido do Chat o receberia.
  useLayoutEffect(() => {
    if (trigger.current?.disabled && trigger.current === document.activeElement) onReturn();
  });

  const restoreFocus = () => {
    const button = trigger.current;
    if (button?.getClientRects().length && !button.disabled && !button.closest("[inert]")) button.focus({preventScroll:true});
    else onReturn();
  };
  const readHead = async () => {
    const summary = await invoke<BranchSummary>("git_summary", { root, base: null });
    return branch && summary.branch === branch ? fullSha(summary.headSha) : null;
  };
  const show = () => {
    if (delivery.active || !visible || (working && !receipt)) return;
    if (!receipt && !clean) {
      delivery.touched = true;
      delivery.message ??= ship.commitMessage();
      // O arquivo pode ter mudado fora do Maestro desde a última leitura.
      reread(delivery);
      void onRefresh();
    }
    setChanged(false);
    setMode(clean ? "request" : "commit");
    setView(receipt ? "receipt" : clean ? "clean" : "prepare");
  };
  const close = () => {
    if (delivery.active) delivery.active.interrupted = true;
    if (result && !pending && !uncertain) delivery.receipt = undefined;
    setView(null);
  };
  const run = async (plan: ShipPlan, fields: RequestFields) => {
    if (!visible || document.hidden || working || delivery.active || !view) return;
    const retrying = plan.mode === "retry";
    const create = plan.mode === "request" || plan.mode === "clean";
    const { title, body, draft, target } = fields;
    const message = delivery.message ?? "";
    if (plan.mode !== "commit" && (reading || !targetId || !isCurrent())) return;
    if (retrying) {
      // A nova decisão autoriza apenas o push da revisão que ficou pendente.
      if (retry !== "ready" || plan.sha !== retrySha || receipt !== delivery.receipt) return;
    } else {
      if (changed || delivery.receipt || unavailable || clean !== (plan.mode === "clean")) return;
      if (!clean && (check.block || !message.trim())) return;
      if (plan.mode !== "commit" && !branch) return;
      if (create && (!(request || page) || !title.trim() || !target || target === branch)) return;
    }
    const token = lifetime.current;
    confirmedTarget.current = create && info?.branches.includes(target) ? target : null;
    const promise = runShip(delivery, plan, {
      // Uma releitura equivalente substitui o ticket. Mudanças de contexto invalidam o token
      // e o Rust ainda confere a branch, o commit e o destino originais antes do push.
      current: () => token === lifetime.current && latestRead.current(),
      head: readHead,
      commit: () => invoke<string>("git_commit_all", { root, message, ...check.args() }),
      committed: () => {
        delivery.message = undefined;
        delivery.baseline = undefined;
        delivery.reviewed = undefined;
        delivery.touched = false;
        check.committed();
        ship.onCommitted();
      },
      push: commit => invoke("git_push", { root, branch, commit, destination:targetId }),
      open: commit => invoke("change_request_open", {root, githubUrl, gitlabUrl, branch, commit, destination:targetId, target, title, body, draft}),
    });
    render();
    const outcome = await promise;
    confirmedTarget.current = null;
    if (!outcome) return;
    const here = token === lifetime.current;
    if (outcome.kind === "refused") {
      refuse(delivery);
    } else if (outcome.kind === "changed") {
      if (here) setChanged(true);
    } else {
      delivery.receipt = {
        result: outcome, root, branch, destination, remote, label:info?.destination?.label, kind, target: create ? target : undefined,
        reference: options.own && open ? `${kind} ${crRef(open)}` : undefined,
      };
      setView(previous => previous ? "receipt" : null);
      if (outcome.kind === "opened") {
        try { localStorage.setItem(targetKey(projectId), target); } catch { /* Preferência opcional. */ }
        const { created, note, url } = outcome.result;
        if (here && created && !note && url) void openUrl(url).catch(() => {});
      }
      if (outcome.kind === "sent" || outcome.kind === "opened") {
        try { ship.onOpened(); } catch { /* A falha de atualização não desfaz a entrega. */ }
      }
    }
    delivery.update?.();
  };

  const viewRequest = open && {
    icon: <PullRequestIcon />, label: `Ver ${requestKind(open.provider)} ${crRef(open)}`,
    onClick: () => void openUrl(open.webUrl).catch(() => {}),
  };
  const prepare = !clean && !unavailable && !!count && !working;
  const extra = [
    ...(unsaved && prepare && !receipt ? [{icon:<CommitIcon />, label:"Preparar com a versão salva", onClick: show}] : []),
    ...(clean && (request || page) && !receipt ? [{
      icon:<PullRequestIcon />, label:page ? "Continuar no GitHub" : `Abrir ${kind} com o que já foi commitado`,
      onClick:show, disabled:working || reading,
    }] : []),
  ];
  const items = [...extra, ...(viewRequest ? [viewRequest] : [])];
  const branchLabel = <span className="ship-branch mono" title={branch ?? "HEAD destacado"}>
    <BranchIcon /><span>{branch || "Sem branch"}</span>{!!items.length && <DropdownIcon />}
  </span>;
  const reload = unavailable || (clean && !reading && !targetId);
  const [status, label, icon, action] = busy ? ["Entrega em andamento", "Aguardar", <TaskActivityIcon />, null] as const
    : receipt ? [pending ? "Push pendente" : uncertain ? "Resultado incerto" : "Entrega concluída",
      pending || uncertain ? "Ver pendência" : "Ver resultado", <CloudOffIcon />, show] as const
    : unsaved ? ["Edição não salva", "Ver edição", <EditIcon />, onEdit] as const
    : reload ? [unavailable ? "Lista indisponível" : "Destino indisponível", "Tentar novamente", <WarnIcon />, onRefresh] as const
    : working ? [`${ship.agent} trabalhando`, "Aguardar", <TaskActivityIcon />, null] as const
    : stale && !clean ? ["Lista alterada", "Conferir lista", <WarnIcon />, show] as const
    : clean ? [changes.length ? "Sem alterações na pasta" : lookup && "error" in lookup ? "Vínculo não confirmado" : "Tudo em dia", "Ver branch", <BranchIcon />, onBranch] as const
    : [count === 1 ? "1 selecionado" : `${count} selecionados`, "Preparar commit", <CommitIcon />, prepare ? show : null] as const;

  return <>
    <div className="ship-footer">
      <div className="ship-summary">
        {items.length ? <ActionMenu label="Mais opções de entrega" tip="Mais opções de entrega" buttonClass="ship-menu"
          menuKey={context} items={items} onLost={restoreFocus}>{branchLabel}</ActionMenu> : branchLabel}
        <span role="status" data-alert={!!(pending || uncertain || stale || unsaved || reload) || undefined}>{status}</span>
      </div>
      <button ref={trigger} type="button" className="btn btn-accent btn-small" disabled={!action}
        onClick={action ?? undefined}>{icon}{label}</button>
    </div>
    {visible && view && <ShipDialog ship={ship} info={info} options={options} kind={kind} clean={view === "clean"}
      included={included} excluded={excluded} unsaved={unsaved} busy={busy} check={check} receipt={receipt}
      changed={changed || (!busy && view !== "receipt" && !unavailable && (view === "clean") !== clean)}
      message={delivery.message ?? ""} onMessage={message => { delivery.message = message; render(); }}
      onClose={close} onReturn={restoreFocus}
      mode={mode} onMode={setMode} retry={retry} reading={reading}
      onRun={run} readHead={readHead} onRefresh={onRefresh}
      onRead={path => { close(); onRead(path); }}
      onDismiss={() => { delivery.receipt = undefined; close(); void onRefresh(); }} />}
  </>;
}
