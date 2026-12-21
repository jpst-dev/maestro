import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Project, Session } from "../types";
import { LOGO } from "../lib/logo";
import { lookOf, statusLabel } from "../lib/attention";
import { EFFORTS } from "../lib/model";

const effortLabel = (e?: string | null) => (e ? EFFORTS.find((x) => x.level === e)?.label ?? e : null);
import type { FileTab } from "./code/CodePanel";
import { agentName, codexEffortLabel, isCodex } from "../lib/codex";
import { ModelMenu } from "./ModelMenu";
import { ClaudeCodeMark, CloseIcon, CodexMark, FileIcon, PlusIcon, TerminalIcon } from "./Icons";
import { StatusIcon } from "./StatusBadge";
import { ContextMenu, type MenuItem } from "./ActionMenu";

/** Aba do centro da sessão: o Claude, um terminal comum ou um arquivo. */
export type CenterTab = "claude" | `sh:${number}` | `file:${string}`;

type Props = {
  session: Session;
  /** Projeto da sessão: dá a sigla da aba e a cor da linha. */
  project?: Project;
  shells: number[];
  files: FileTab[];
  active: CenterTab;
  onSelect: (tab: CenterTab) => void;
  onClose: (tab: CenterTab) => void;
  onPin: (path: string) => void;
  onNewTerminal: () => void;
  /** Mesmo menu do "…" do cabeçalho, aberto pelo clique direito na aba do Claude. */
  menu: MenuItem[];
  /** Manda um comando (ex.: "/model opus") ao Claude da sessão: a 2ª linha da aba troca o modelo. */
  onCommand: (command: string) => void;
};

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Abas da sessão, como num navegador: o Claude primeiro, depois os terminais
 * abertos pelo "+" e os arquivos abertos pela coluna da direita.
 */
export function SessionTabs({ session, project, shells, files, active, onSelect, onClose, onPin, onNewTerminal, menu, onCommand }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  // Roda do mouse rola as abas na horizontal.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // Botão do meio fecha a aba, como no navegador.
  const middle = (tab: CenterTab) => (e: React.MouseEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      onClose(tab);
    }
  };

  // 2ª linha da aba: modelo e esforço. O Claude troca por aqui; o Codex troca no terminal (/model).
  const plain = (text: string, tip?: string) => <span className="tab-model" data-tip={tip}>{text}</span>;
  const model = isCodex(session)
    ? plain([session.usage?.model ?? session.launch?.model ?? "Modelo padrão", codexEffortLabel(session.usage?.effort ?? session.launch?.effort)].filter(Boolean).join(" · "), "Troque modelo e esforço no terminal do Codex, com /model.")
    : session.status === "exited" || session.view === "chat"
      ? plain(session.usage?.model ? [session.usage.model, effortLabel(session.usage.effort)].filter(Boolean).join(" · ") : statusLabel(session), session.view === "chat" && session.usage?.model ? "Troque o modelo no campo de mensagem." : undefined)
      : <ModelMenu session={session} onCommand={onCommand} compact />;

  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="Abas da sessão"
      ref={listRef}
      style={project ? ({ "--pc": project.color } as CSSProperties) : undefined}
    >
      <div
        className="tab tab-session"
        data-selected={active === "claude"}
        onMouseDown={middle("claude")}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuAt({ x: e.clientX, y: e.clientY });
        }}
      >
        {/* O botão cobre a aba toda (escolhe a aba); o menu de modelo fica por cima dele. */}
        <button
          type="button"
          role="tab"
          aria-selected={active === "claude"}
          className="tab-main tab-hit"
          aria-label={session.kind === "maestro" ? "Maestro" : agentName(session)}
          title={[session.title, session.summary].filter(Boolean).join("\n")}
          onClick={() => onSelect("claude")}
        />
        {session.kind === "maestro" ? (
          <img className="maestro-baton" src={LOGO} alt="" width={22} height={22} />
        ) : (
          <span className="tab-agent" data-agent={isCodex(session) ? "codex" : "claude"} aria-hidden="true">
            {isCodex(session) ? <CodexMark /> : <ClaudeCodeMark />}
          </span>
        )}
        <span className="tab-text tab-two">
          {/* O título da sessão já está no cabeçalho logo abaixo (e na dica desta aba): aqui a aba diz o agente e o modelo. */}
          <span className="tab-title">{session.kind === "maestro" ? "Maestro" : agentName(session)}</span>
          <span className="tab-sub">{model}</span>
        </span>
        {/* O status e o X dividem o lugar: com o mouse em cima, a bolinha vira o fechar. */}
        <span className="tab-end">
          <span className="tab-status">
            <StatusIcon look={lookOf(session)} label={statusLabel(session)} />
          </span>
          <button type="button" className="icon-btn tab-close" aria-label="Fechar a sessão" data-tip="Fechar a sessão" onClick={() => onClose("claude")}>
            <CloseIcon />
          </button>
        </span>
        {menuAt && <ContextMenu label="Opções da sessão" items={menu} at={menuAt} onClose={() => setMenuAt(null)} />}
      </div>
      {shells.map((n, i) => {
        const tab: CenterTab = `sh:${n}`;
        const label = shells.length > 1 ? `Terminal ${i + 1}` : "Terminal";
        return (
          <div key={tab} className="tab" data-selected={active === tab} onMouseDown={middle(tab)}>
            <button type="button" role="tab" aria-selected={active === tab} className="tab-main" onClick={() => onSelect(tab)}>
              <TerminalIcon />
              <span className="tab-title">{label}</span>
            </button>
            <button type="button" className="icon-btn" aria-label={`Fechar ${label}`} onClick={() => onClose(tab)}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
      {files.map((f) => {
        const tab: CenterTab = `file:${f.path}`;
        const name = baseName(f.path);
        return (
          <div key={tab} className="tab" data-selected={active === tab} data-preview={f.preview || undefined} onMouseDown={middle(tab)}>
            <button
              type="button"
              role="tab"
              aria-selected={active === tab}
              className="tab-main"
              title={f.preview ? `${f.path}\nPrévia: abrir outro arquivo troca esta aba. Clique duas vezes para fixar.` : f.path}
              onClick={() => onSelect(tab)}
              onDoubleClick={() => onPin(f.path)}
            >
              <FileIcon />
              <span className="tab-title">{name}</span>
              {f.dirty && <span className="tab-dirty" aria-label="Alterações não salvas" />}
            </button>
            <button type="button" className="icon-btn" aria-label={`Fechar ${name}`} onClick={() => onClose(tab)}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="icon-btn tabs-new"
        aria-label="Novo terminal"
        data-tip={`Novo terminal na pasta da sessão (Ctrl+Shift+\`)`}
        onClick={onNewTerminal}
      >
        <PlusIcon />
      </button>
    </div>
  );
}

/** Próxima (ou anterior) aba na ordem da barra. */
export function cycleTab(order: CenterTab[], active: CenterTab, step: 1 | -1): CenterTab {
  const i = Math.max(0, order.indexOf(active));
  return order[(i + step + order.length) % order.length] ?? "claude";
}

