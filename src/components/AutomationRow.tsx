import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { MeproFlow } from "../lib/mepro";
import { ago } from "../lib/glance";
import type { Project } from "../types";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import { Monogram } from "./Monogram";

export const MODES: Record<MeproFlow, string> = { off: "Desligada", ask: "Perguntar", auto: "Automática" };

type RowProps = {
  id: string;
  icon: ReactNode;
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
      requestAnimationFrame(() => heading?.focus());
    };
  }, [row]);
}

const since = (at: number) => ago(at).replace(/^(?=\d)/, "há ");

/** Uma automação: o que dispara, o que faz, onde vale e em que modo está. */
export function AutomationRow({ id, icon, title, detail, scope, last, onLast, modes, mode, onMode, disabled, busy, menu, children }: RowProps) {
  const row = useRef<HTMLDivElement>(null);
  useFocusBack(row);
  return (
    <div ref={row} className="auto-row" id={"auto-" + id} data-off={mode === "off" || !!disabled || undefined}>
      <span className="auto-icon">{icon}</span>
      <div className="auto-what">
        <strong>{title}</strong>
        <p>{disabled ?? detail}</p>
        {scope && <p className="auto-scope">{scope}</p>}
      </div>
      {last ? (
        <button type="button" className="auto-last" title={new Date(last).toLocaleString("pt-BR")} aria-label={`Última vez ${since(last)}. Ver a atividade`} onClick={onLast}>{since(last)}</button>
      ) : <span className="auto-last" />}
      {onMode ? (
        <div className="segmented segmented-sm auto-modes" role="group" aria-label={"Modo: " + title}>
          {modes.map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} disabled={!!disabled || busy} onClick={() => { if (m !== mode) onMode(m); }}>{MODES[m]}</button>
          ))}
        </div>
      ) : <span className="auto-fixed">{MODES[mode]}</span>}
      <ActionMenu label={"Mais ações: " + title} tip="Mais ações" items={menu} />
      {children && <div className="auto-extra">{children}</div>}
    </div>
  );
}

/** Confirmação na própria linha. Esc ou Cancelar volta ao modo sem mudar nada. */
export function InlineConfirm({ label, action, busy, error, onYes, onNo, children }: {
  label: string; action: string; busy?: boolean; error?: string; onYes: () => void; onNo: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const cancel = () => {
    const row = ref.current?.closest(".auto-row");
    onNo();
    requestAnimationFrame(() => row?.querySelector<HTMLElement>('.auto-modes [aria-pressed="true"], .menu-anchor button')?.focus());
  };
  return (
    <div ref={ref} className="auto-confirm" role="group" aria-label={label} tabIndex={-1}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
      {children}
      {error && <p role="alert">{error}</p>}
      <div className="auto-confirm-actions">
        <button type="button" className="btn btn-accent btn-small" disabled={busy} onClick={onYes}>{busy ? "Aguarde…" : action}</button>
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

/** Siglas dos projetos de uma regra; o nome fica na dica e para leitores de tela. */
export function ProjectMarks({ ids, projects }: { ids: string[]; projects: Project[] }) {
  return <>{ids.map((id) => {
    const project = projects.find((p) => p.id === id);
    return project
      ? <span key={id} className="auto-mark" role="img" aria-label={project.name} data-tip={project.name}><Monogram project={project} size={20} /></span>
      : <span key={id} className="muted">Projeto removido</span>;
  })}</>;
}
