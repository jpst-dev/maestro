import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clearTerminalFind, findCount, findInTerminal, getTerminal, onTerminalFind, scrollTerminalToEnd, watchTerminalEnd } from "../lib/terminals";
import { shortcutLabel } from "../lib/shortcuts";
import { addressLabel } from "../lib/browser";
import { BrowserIcon, ChatIcon, CloseIcon, CollapseUpIcon, DropdownIcon, EditIcon, EndIcon, SearchIcon, TerminalIcon } from "./Icons";

export type FootProps = {
  terminalId: string;
  label: string;
  /** Só no terminal comum, que tem nome próprio. */
  rename?: { name: string; open: () => void };
  /** Situação do agente. O terminal comum não tem. */
  status?: { text: string; asking: boolean };
  /** Só com um pedido esperando e com Chat disponível. */
  onChat?: () => void;
  /** Último servidor local que apareceu neste terminal. */
  url?: string;
  onUrl?: (url: string) => void;
  /** Cresce a cada pedido de busca pelo atalho. */
  findSignal: number;
};

/** Rodapé do terminal. A altura é fixa: mudar as linhas redimensionaria o programa. */
export function TerminalFoot({ terminalId, label, rename, status, onChat, url, onUrl, findSignal }: FootProps) {
  const [atEnd, setAtEnd] = useState(true);
  const [finding, setFinding] = useState(false);
  const [text, setText] = useState("");
  const [found, setFound] = useState({ index: -1, count: 0 });
  const field = useRef<HTMLInputElement>(null);
  const seen = useRef(findSignal);

  useEffect(() => watchTerminalEnd(terminalId, setAtEnd), [terminalId]);
  useEffect(() => onTerminalFind(terminalId, setFound), [terminalId]);
  const open = () => {
    setFinding(true);
    // Já aberta: o atalho volta ao campo com o texto selecionado.
    field.current?.focus();
    field.current?.select();
  };
  // Antes da próxima tecla: num efeito comum, a digitação rápida ainda cairia no terminal.
  useLayoutEffect(() => {
    if (findSignal > seen.current) {
      seen.current = findSignal;
      open();
    }
  }, [findSignal]);
  const close = () => {
    setFinding(false);
    setText("");
    setFound({ index: -1, count: 0 });
    clearTerminalFind(terminalId);
    getTerminal(terminalId).term.focus();
  };

  return (
    <div className="terminal-foot">
      {rename ? (
        // Enter segurado ao confirmar o nome volta a este botão: só a primeira pressão abre.
        <button type="button" className="terminal-foot-btn terminal-foot-name" aria-label={`Renomear ${rename.name}`} data-tip="Renomear terminal"
          onClick={rename.open} onKeyDown={e => { if (e.repeat) e.preventDefault(); }}>
          <TerminalIcon />{label}<EditIcon />
        </button>
      ) : <span className="terminal-foot-name"><TerminalIcon />{label}</span>}
      {!finding && status && <span className="terminal-foot-status" data-asking={status.asking || undefined} data-tip={status.text}>{status.text}</span>}
      <span className="spacer" />
      {!atEnd && (
        <button type="button" className="terminal-foot-btn" aria-label="Ir ao fim da saída" onClick={() => { if (finding) close(); scrollTerminalToEnd(terminalId); }}>
          <EndIcon />Ir ao fim
        </button>
      )}
      {!finding && onChat && <button type="button" className="terminal-foot-btn" onClick={onChat}><ChatIcon />Ver no Chat</button>}
      {!finding && url && onUrl && (
        <button type="button" className="terminal-foot-btn terminal-foot-url" aria-label={`Abrir ${addressLabel(url)} no Navegador`} data-tip="Abrir no painel Navegador" onClick={() => onUrl(url)}>
          <BrowserIcon /><span>{addressLabel(url)}</span>
        </button>
      )}
      {!finding && (
        <button type="button" className="icon-btn" aria-label="Buscar neste terminal" data-tip={`Buscar neste terminal (${shortcutLabel("F")})`} onClick={open}>
          <SearchIcon />
        </button>
      )}
      {finding && (
        <div className="terminal-find" role="search" onKeyDown={e => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          close();
        }}>
          <SearchIcon />
          <input ref={field} autoFocus value={text} placeholder="Buscar na saída" aria-label="Buscar neste terminal" autoComplete="off" spellCheck={false}
            onChange={e => { setText(e.target.value); findInTerminal(terminalId, e.target.value, 0); }}
            onKeyDown={e => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              findInTerminal(terminalId, text, e.shiftKey ? -1 : 1);
            }} />
          <span className="terminal-find-count" aria-live="polite">{findCount(found, text)}</span>
          <button type="button" className="icon-btn" aria-label="Anterior" data-tip="Anterior (Shift+Enter)" disabled={!found.count} onClick={() => findInTerminal(terminalId, text, -1)}><CollapseUpIcon /></button>
          <button type="button" className="icon-btn" aria-label="Próximo" data-tip="Próximo (Enter)" disabled={!found.count} onClick={() => findInTerminal(terminalId, text, 1)}><DropdownIcon /></button>
          <button type="button" className="icon-btn" aria-label="Fechar a busca" data-tip="Fechar (Esc)" onClick={close}><CloseIcon /></button>
        </div>
      )}
    </div>
  );
}
