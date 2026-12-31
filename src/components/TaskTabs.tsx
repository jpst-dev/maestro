import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { Session } from "../types";
import { shellName, toolsFor, type Center, type Place, type Tool } from "../lib/centerTabs";
import { baseName } from "../lib/code";
import { agentName, isCodex } from "../lib/codex";
import type { NextAction } from "../lib/nextAction";
import { shortcutLabel } from "../lib/shortcuts";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import type { FileTab } from "./code/CodePanel";
import { BrowserIcon, ChatIcon, CloseIcon, CodexMark, DiffIcon, ExpandIcon, FilesIcon, FindingsIcon, ProgressIcon, SourceFileIcon, ShrinkIcon, SidePanelIcon, TerminalIcon } from "./Icons";
import { Ponto } from "./Ponto";
import { TerminalBar } from "./TerminalBar";

type Props = {
  session: Session;
  center: Center;
  tabs: Place[];
  active: Place;
  files: FileTab[];
  opinionPending?: boolean;
  pdd?: { tasks: number; asking: boolean };
  onSelect: (tab: Place) => void;
  onClose: (tab: Place) => void;
  onPin: (path: string) => void;
  onRename: (shell: number) => void;
  onNew: () => void;
  onMode: (mode: "chat" | "terminal") => void;
  action: NextAction | null;
  onAction: (action: NextAction) => void;
  detailsOpen: boolean;
  onDetails: () => void;
  menu: MenuItem[];
  children?: ReactNode;
};

/** As setas movem só o foco. Enter ou espaço ativa o botão nativo. */
function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  const current = e.target as HTMLButtonElement;
  if (current.role !== "tab" || e.ctrlKey || e.metaKey || e.altKey) return;
  const vertical = e.currentTarget.getAttribute("aria-orientation") === "vertical";
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const i = tabs.indexOf(current);
  const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
    : e.key === (vertical ? "ArrowDown" : "ArrowRight") ? (i + 1) % tabs.length
    : e.key === (vertical ? "ArrowUp" : "ArrowLeft") ? (i + tabs.length - 1) % tabs.length : -1;
  if (next < 0) return;
  e.preventDefault();
  tabs[next].focus();
}

export function TaskTabs({ session, center, tabs, active, files, opinionPending, pdd, onSelect, onClose, onPin, onRename, onNew, onMode, action, onAction, detailsOpen, onDetails, menu, children }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = strip.current!;
    const reveal = () => {
      const item = el.querySelector<HTMLElement>(".session-tab:focus-within") ?? el.querySelector<HTMLElement>(".session-tab[data-selected]");
      item?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, tabs.length]);

  const agent = pdd ? "Maestro" : agentName(session);
  const options: MenuItem[] = pdd && !session.opening
    ? [{ label: "Novo terminal", hint: "Ctrl+Shift+`", icon: <TerminalIcon />, onClick: onNew }, ...menu] : menu;
  const items: MenuItem[] = action && !action.urgent
    ? [{ label: action.label, icon: <FindingsIcon />, onClick: () => onAction(action) }, "separator", ...options] : options;
  return (
    <div className="task-tabs session-bar">
      <div className="session-strip" role="tablist" aria-label="Abas da sessão" ref={strip} onKeyDown={moveFocus}>
        {tabs.map(tab => {
          const file = tab.startsWith("file:") ? files.find(f => f.path === tab.slice(5)) : undefined;
          const diff = tab.startsWith("diff:") ? tab.slice(tab.indexOf(":", 5) + 1) : "";
          const comparison = tab.startsWith("diff:committed:") ? "Na branch" : "Local";
          const shell = tab.startsWith("sh:");
          const name = diff ? baseName(diff) : file ? baseName(file.path) : shell ? shellName(center, Number(tab.slice(3)))
            : tab === "opinion" ? "Opinião" : tab === "score" ? "Andamento" : agent;
          const icon = diff ? <DiffIcon /> : file ? <SourceFileIcon /> : shell ? <TerminalIcon /> : tab === "opinion" ? <ChatIcon />
            : tab === "score" ? <ProgressIcon /> : pdd ? <Ponto size={19} /> : isCodex(session) ? <CodexMark size={16} /> : <span aria-hidden="true" className="session-star">✳</span>;
          const selected = active === tab;
          const closable = shell || !!file || !!diff;
          return (
            <div key={tab} className="session-tab" data-selected={selected || undefined} data-preview={file?.preview || undefined}
              onMouseDown={e => { if (closable && e.button === 1) { e.preventDefault(); onClose(tab); } }}>
              <button type="button" role="tab" data-tab={tab} aria-selected={selected} tabIndex={selected ? 0 : -1}
                aria-label={diff ? `${diff} · ${comparison}` : undefined} data-tip={diff ? `${diff} · ${comparison}` : file ? file.path + (file.preview ? " · Clique duas vezes para manter aberto" : "") : name}
                onClick={() => onSelect(tab)} onDoubleClick={() => file ? onPin(file.path) : shell && onRename(Number(tab.slice(3)))}
                onKeyDown={e => { if (shell && e.key === "F2") { e.preventDefault(); onRename(Number(tab.slice(3))); } }}>
                {icon}<span className="session-label">{name}</span>
                {tab === "agent" && !pdd && session.status === "working" && <span className="session-busy" role="img" aria-label="Trabalhando" />}
                {tab === "opinion" && opinionPending && !selected && <span className="tab-dirty" role="img" aria-label="Pedido de opinião aguardando decisão" />}
                {tab === "score" && !!pdd?.tasks && <span className="task-tab-count">{pdd.tasks}</span>}
                {tab === "agent" && pdd?.asking && !selected && <span className="tab-dirty" role="img" aria-label="O maestro espera sua resposta" />}
                {file?.dirty && <span className="tab-dirty" role="img" aria-label="Alterações não salvas" />}
              </button>
              {closable && (
                <button type="button" className="icon-btn" aria-label={`Fechar ${diff ? `${diff} · ${comparison}` : file?.path ?? name}`} data-tip={`Fechar ${name}`} onClick={() => onClose(tab)}>
                  <CloseIcon />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {active !== "score" && <TerminalBar session={session} onAgent={active === "agent"} onNew={onNew} onMode={onMode} />}
      <div className="task-actions">
        {children}
        {action?.urgent && <button type="button" className="btn btn-small btn-attention" onClick={() => onAction(action)}>{action.label}</button>}
        {active !== "score" && !session.opening && (
          <button type="button" className="icon-btn task-details-btn" aria-pressed={detailsOpen} aria-label={pdd ? "Histórias" : "Detalhes"} onClick={onDetails}
            data-tip={`${detailsOpen ? "Recolher" : "Mostrar"} painel direito (${shortcutLabel("O")})`}>
            <SidePanelIcon open={detailsOpen} />
          </button>
        )}
        <ActionMenu label="Opções da tarefa" tip="Mais opções" buttonClass="icon-btn" items={items} />
      </div>
    </div>
  );
}

type ToolProps = {
  pdd: boolean;
  tool: Tool;
  open: boolean;
  wide: boolean;
  changes: number;
  unsaved: number;
  onTool: (tool: Tool) => void;
  onExpand: () => void;
  onCollapse?: () => void;
};

export function ToolTabs({ pdd, tool, open, wide, changes, unsaved, onTool, onExpand, onCollapse }: ToolProps) {
  const expand = wide ? "Voltar ao lado da sessão" : "Ampliar painel";
  const labels = { summary: "Resumo", changes: pdd ? "Arquivos" : "Alterações", browser: "Navegador" };
  return (
    <div className="session-tool-tabs">
      <div role="tablist" aria-label="Ferramentas da sessão" aria-orientation={open ? "horizontal" : "vertical"} onKeyDown={moveFocus}>
        {toolsFor(pdd).map(id => {
          const dirty = id === "changes" && unsaved > 0;
          return (
            <button type="button" role="tab" key={id} data-tab={id} aria-selected={open && tool === id} tabIndex={tool === id ? 0 : -1}
              aria-label={labels[id]} data-tip={dirty ? `${labels[id]} · ${unsaved === 1 ? "1 arquivo não salvo" : `${unsaved} arquivos não salvos`}` : labels[id]} onClick={() => onTool(id)}>
              {id === "summary" ? <FindingsIcon /> : id === "browser" ? <BrowserIcon /> : pdd ? <FilesIcon /> : <DiffIcon />}
              <span>{labels[id]}</span>
              {id === "changes" && changes > 0 && <small>{changes}</small>}
              {dirty && <span className="tab-dirty" role="img" aria-label="Alterações não salvas" />}
            </button>
          );
        })}
      </div>
      {onCollapse && <button type="button" className="icon-btn" aria-label="Recolher painel" data-tip="Recolher painel" onClick={onCollapse}><CloseIcon /></button>}
      {open && <button type="button" className="icon-btn" aria-label={expand} data-tip={expand} onClick={onExpand}>{wide ? <ShrinkIcon /> : <ExpandIcon />}</button>}
    </div>
  );
}
