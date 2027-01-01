import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { MeproFlow } from "../lib/mepro";
import { CheckIcon, SidebarQuestionIcon } from "./Icons";
import { CircleOff, Zap } from "lucide-react";
import { ago } from "../lib/glance";
import { ActionMenu, type MenuItem } from "./ActionMenu";

export const MODES: Record<MeproFlow, string> = { off: "Desligada", ask: "Perguntar", auto: "Automática" };

export function ModeIcon({ mode }: { mode: MeproFlow }) {
  if (mode === "ask") return <SidebarQuestionIcon />;
  return mode === "auto" ? <Zap size={14} aria-hidden /> : <CircleOff size={14} aria-hidden />;
}

type RowProps = {
  exception?: boolean;
  tools?: ReactNode;
  pending?: MeproFlow;
  onCancel?: () => void;
  id: string;
  icon?: ReactNode;
  title: string;
  detail: string;
  /** Onde vale e com que condição. */
  scope?: ReactNode;
  /** Quando agiu pela última vez, se o histórico souber. */
  last?: number;
  onLast?: () => void;
  modes: MeproFlow[];
  mode: MeproFlow;
  /** Sem ele, o modo só é mostrado. */
  onMode?: (mode: MeproFlow) => void;
  /** Por que não dá para usar agora. */
  disabled?: string;
  busy?: boolean;
  menu: MenuItem[];
  /** Confirmação, aviso ou resultado, embaixo da linha. */
  children?: ReactNode;
};

/** Ao remover a linha em que estava, o foco vai para o título do assunto em vez de se perder. */
export function useFocusBack(row: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = row.current;
    return () => {
      if (!el?.contains(document.activeElement)) return;
      const heading = el.closest("section")?.querySelector<HTMLElement>("h2");
      requestAnimationFrame(() => { if (document.activeElement === document.body) {
        if (heading?.isConnected) heading.focus();
        else document.querySelector<HTMLElement>(".auto-pane .auto-back")?.focus();
      } });
    };
  }, [row]);
}

const since = (at: number) => ago(at).replace(/^(?=\d)/, "há ");

/** Uma automação: o que dispara, o que faz, onde vale e em que modo está. */
export function AutomationRow({ exception, tools, pending, onCancel, id, icon, title, detail, scope, last, onLast, modes, mode, onMode, disabled, busy, menu, children }: RowProps) {

  const row = useRef<HTMLDivElement>(null);
  useFocusBack(row);
  const selected = pending ?? mode;
  const cancel = () => {
    if (busy) return;
    onCancel?.();
    requestAnimationFrame(() => row.current?.querySelector<HTMLElement>(".auto-switch, .auto-modes [aria-pressed=true]")?.focus());
  };
  return <div ref={row} className="auto-row" id={"auto-" + id} data-control={!!onMode || undefined}
    onKeyDown={e => {
      if (pending && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
    }}>
    {onMode ? <>
      {!exception && <div className="auto-modes" role="group" aria-label={"Modo: " + title}>
        {modes.map(m => <button key={m} type="button" aria-pressed={selected === m} disabled={!!disabled || busy}
          onClick={() => m === mode ? onCancel?.() : onMode(m)}>
          {selected === m ? <CheckIcon /> : <ModeIcon mode={m} />}{MODES[m]}
        </button>)}
      </div>}
      {!pending && <div className="auto-what"><p>{disabled ?? detail}</p></div>}
      {!pending && <div className="auto-tools">
        {tools}
        {exception && <button type="button" className={"auto-switch btn btn-small " + (mode === "off" ? "btn-accent" : "btn-ghost")}
          disabled={busy} onClick={() => onMode(mode === "off" ? "ask" : "off")}>
          {mode === "off" ? "Ativar em Perguntar" : "Desligar regra"}
        </button>}
        {!!menu.length && <ActionMenu label={"Mais ações: " + title} tip="Mais ações" items={menu} />}
      </div>}
    </> : <>
      <span className="auto-icon">{icon}</span>
      <div className="auto-what"><strong>{title}</strong><p>{detail}</p>{scope}</div>
      {last ? <button type="button" className="auto-last" title={new Date(last).toLocaleString("pt-BR")} onClick={onLast}>{since(last)}</button> : <span />}
      <span className="auto-fixed">{MODES[mode]}</span>
      <ActionMenu label={"Mais ações: " + title} tip="Mais ações" items={menu} />
    </>}
    {children && <div className="auto-extra">{children}</div>}
  </div>;
}

/** Confirmação na própria linha. Esc ou Cancelar volta ao modo sem mudar nada. */
export function InlineConfirm({ label, action, busy, error, onYes, onNo, children }: {
  label: string; action: string; busy?: boolean; error?: string; onYes: () => void; onNo: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    panel.focus();
    const row = panel.closest<HTMLElement>(".auto-row[data-control]");
    const workspace = row?.closest(".auto-workspace");
    return () => {
      if (!row || !workspace || !panel.contains(document.activeElement)) return;
      // The saved mode can replace the row in this commit. Never follow the user to another target.
      queueMicrotask(() => {
        if (document.activeElement !== document.body || !workspace.isConnected) return;
        const target = document.getElementById(row.id);
        if (!target || !workspace.contains(target)) return;
        target.querySelector<HTMLElement>('.auto-modes [aria-pressed="true"]:enabled, .auto-switch:enabled')?.focus();
      });
    };
  }, []);
  const submit = () => {
    // The submit button is disabled while waiting. Keep keyboard ownership in the group.
    if (busy !== undefined) ref.current?.focus({ preventScroll: true });
    onYes();
  };
  const cancel = () => {
    const row = ref.current?.closest(".auto-row");
    onNo();
    requestAnimationFrame(() => row?.querySelector<HTMLElement>('.auto-modes [aria-pressed="true"], .auto-switch, .menu-anchor button')?.focus());
  };
  return (
    <div ref={ref} className="auto-confirm" role="group" aria-label={label} tabIndex={-1}
      onKeyDown={e => {
        if (e.key !== "Escape" && !(busy && e.key === "Enter")) return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy) cancel();
      }}>
      {children}
      {error && <p role="alert">{error}</p>}
      <div className="auto-confirm-actions">
        <button type="button" className="btn btn-accent btn-small" disabled={busy} onKeyDown={e => { if (e.repeat) e.preventDefault(); }} onClick={submit}>{busy ? "Aguarde…" : action}</button>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={cancel}>Cancelar</button>
      </div>
    </div>
  );
}

/** Uma ação que grava: guarda o motivo da falha e não repete enquanto espera. */
export function useSaving() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (task: () => Promise<unknown>, fallback: string) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await task();
      return true;
    } catch (reason) {
      if (alive.current) setError(typeof reason === "string" ? reason : fallback);
      return false;
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return { busy, error, setError, run };
}
