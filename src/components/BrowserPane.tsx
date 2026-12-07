import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isLocal, normalizeUrl } from "../lib/browser";
import { BackIcon, ForwardIcon, LinkIcon, RefreshIcon } from "./Icons";

/** Histórico do navegador de cada sessão, guardado fora do React. */
type State = { history: string[]; index: number; reload: number };
const states = new Map<string, State>();

export function disposeBrowser(sessionId: string) {
  states.delete(sessionId);
}

type Props = {
  sessionId: string;
  /** Servidores locais que apareceram no terminal da sessão. */
  found: string[];
};

/**
 * Aba "Navegador" do painel da direita: abre o servidor de desenvolvimento da
 * sessão (ou qualquer página) num iframe, sem sair do app.
 */
export function BrowserPane({ sessionId, found }: Props) {
  let state = states.get(sessionId);
  if (!state) {
    state = { history: [], index: -1, reload: 0 };
    states.set(sessionId, state);
  }
  const s = state;
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const url = s.history[s.index] ?? null;
  const [text, setText] = useState(url ?? "");
  const [bad, setBad] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // O endereço mostrado acompanha a navegação (voltar, avançar, atalhos).
  useEffect(() => setText(url ?? ""), [url]);

  const go = (target: string) => {
    s.history = [...s.history.slice(0, s.index + 1), target];
    s.index = s.history.length - 1;
    setBad(false);
    bump();
  };
  const submit = () => {
    const target = normalizeUrl(text);
    if (!target) return setBad(true);
    go(target);
  };
  const step = (delta: number) => {
    s.index = Math.max(0, Math.min(s.history.length - 1, s.index + delta));
    bump();
  };

  return (
    <div className="browser">
      <div className="browser-bar">
        <button type="button" className="icon-btn" aria-label="Voltar" data-tip="Voltar" disabled={s.index <= 0} onClick={() => step(-1)}>
          <BackIcon />
        </button>
        <button type="button" className="icon-btn" aria-label="Avançar" data-tip="Avançar" disabled={s.index >= s.history.length - 1} onClick={() => step(1)}>
          <ForwardIcon />
        </button>
        <button type="button" className="icon-btn" aria-label="Recarregar" data-tip="Recarregar" disabled={!url} onClick={() => ((s.reload += 1), bump())}>
          <RefreshIcon />
        </button>
        <input
          ref={inputRef}
          className="browser-url mono"
          value={text}
          data-bad={bad || undefined}
          onChange={(e) => (setText(e.target.value), setBad(false))}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          onFocus={(e) => e.target.select()}
          placeholder="localhost:5173 ou um endereço"
          spellCheck={false}
          aria-label="Endereço"
        />
        <button type="button" className="icon-btn" aria-label="Abrir no navegador do sistema" data-tip="Abrir no navegador do sistema" data-tip-side="left" disabled={!url} onClick={() => url && openUrl(url)}>
          <LinkIcon />
        </button>
      </div>
      {url ? (
        <>
          {!isLocal(url) && (
            <div className="browser-note small">
              Se a página ficar em branco, o site não deixa abrir embutido.{" "}
              <button type="button" className="link-btn" onClick={() => openUrl(url)}>
                Abrir no navegador
              </button>
            </div>
          )}
          <iframe key={`${url}#${s.reload}`} className="browser-frame" src={url} title="Navegador da sessão" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
        </>
      ) : (
        <div className="browser-empty">
          <p className="muted small">Abra o servidor de desenvolvimento desta sessão para ver as mudanças sem sair do app.</p>
          {found.length > 0 ? (
            <div className="browser-found">
              <span className="small muted">Achados no terminal</span>
              {found.map((u) => (
                <button type="button" key={u} className="btn btn-ghost btn-xs mono" onClick={() => go(u)}>
                  {u.replace(/^https?:\/\//, "")}
                </button>
              ))}
            </div>
          ) : (
            <p className="muted small">Quando um servidor local (localhost) aparecer no terminal, ele vira um atalho aqui.</p>
          )}
        </div>
      )}
    </div>
  );
}
