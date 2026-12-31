import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  addressLabel, currentUrl, isLocal, newBrowser, normalizeUrl, openAddress, recentAddresses, reloadPage, showAddress, stepAddress,
  type BrowserState, type PageWidth,
} from "../lib/browser";
import { BackIcon, BrowserIcon, DropdownIcon, ForwardIcon, HistoryIcon, LinkIcon, PhoneIcon, RefreshIcon, ScreenIcon, TabletIcon, TerminalIcon } from "./Icons";
import { PickMenu } from "./PickMenu";
import { Popover } from "./Popover";

/** Navegador de cada sessão, guardado fora do React. */
const states = new Map<string, BrowserState>();

/** O painel que está montado, para o endereço que vem do terminal. */
let mounted: { sessionId: string; update: (change: (s: BrowserState) => BrowserState) => void } | null = null;

/** Mostra um endereço, com o painel montado ou não. O que já está aberto não recarrega. */
export function openInBrowser(sessionId: string, url: string) {
  const show = (s: BrowserState) => showAddress(s, url);
  if (mounted?.sessionId === sessionId) mounted.update(show);
  else states.set(sessionId, show(states.get(sessionId) ?? newBrowser()));
}

export function disposeBrowser(sessionId: string) {
  states.delete(sessionId);
}

type Props = {
  sessionId: string;
  /** Servidores locais que apareceram no terminal da sessão. */
  found: string[];
  /** Painel ampliado, seja qual for a ferramenta à vista. */
  wide: boolean;
  onWide: (wide: boolean) => void;
};

const WIDTHS: { width: PageWidth; label: string; icon: ReactNode }[] = [
  { width: 0, label: "Ajustar", icon: <ScreenIcon /> },
  { width: 390, label: "Celular", icon: <PhoneIcon /> },
  { width: 768, label: "Tablet", icon: <TabletIcon /> },
];
const SERVERS = "Servidores e páginas recentes";
const NO_SERVER = "Quando um servidor local (localhost) aparecer no terminal, ele vira um atalho aqui.";

/** Servidores do terminal e páginas já abertas: no menu do endereço e na tela inicial. */
function Addresses({ found, recent, menu, onOpen }: { found: string[]; recent: string[]; menu?: boolean; onOpen: (url: string) => void }) {
  if (!found.length && !recent.length) return <p className="browser-none muted small">{NO_SERVER}</p>;
  const group = (title: string, icon: ReactNode, urls: string[]) => urls.length > 0 && (
    <>
      <p className="menu-heading">{title}</p>
      {urls.map(url => (
        <button type="button" key={url} role={menu ? "menuitem" : undefined} title={url} onClick={() => onOpen(url)}>
          {icon}<span className="menu-label">{addressLabel(url)}</span>{!menu && <ForwardIcon />}
        </button>
      ))}
    </>
  );
  return <>{group("Do terminal desta sessão", <TerminalIcon />, found)}{group("Recentes", <HistoryIcon />, recent)}</>;
}

/**
 * Aba "Navegador" do painel da direita: abre o servidor de desenvolvimento da
 * sessão (ou qualquer página) num iframe, sem sair do app. O app não enxerga a
 * navegação dentro da página: a barra mostra o endereço que ele abriu.
 */
export function BrowserPane({ sessionId, found, wide, onWide }: Props) {
  // Montar de novo (outra sessão no meio) recarrega a página no endereço da barra.
  const [state, setState] = useState(() => {
    const kept = { ...(states.get(sessionId) ?? newBrowser()), moved: false };
    states.set(sessionId, kept);
    return kept;
  });
  const update = (change: (s: BrowserState) => BrowserState) => {
    const next = change(states.get(sessionId) ?? newBrowser());
    states.set(sessionId, next);
    setState(next);
  };
  const url = currentUrl(state);
  const recent = recentAddresses(state, found);
  const [bad, setBad] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const location = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const me = { sessionId, update: (change: (s: BrowserState) => BrowserState) => { setBad(false); update(change); } };
    mounted = me;
    return () => { if (mounted === me) mounted = null; };
  }, [sessionId]);

  // Ao entrar no campo, o endereço curto vira o completo, já selecionado.
  useLayoutEffect(() => { if (editing) input.current?.select(); }, [editing]);
  useEffect(() => { if (menu) list.current?.querySelector("button")?.focus(); }, [menu]);

  /** O botão usado pode sumir ou desligar: o foco fica no campo, nunca solto na janela. */
  const holdFocus = () => input.current?.focus({ preventScroll: true });
  const go = (address: string) => {
    const target = normalizeUrl(address, window.location.origin);
    setMenu(false);
    setBad(!target);
    if (target) update(s => openAddress(s, target));
    else update(s => ({ ...s, draft: address }));
    holdFocus();
  };
  const step = (delta: 1 | -1) => {
    setBad(false);
    update(s => stepAddress(s, delta));
    const last = delta < 0 ? state.index <= 1 : state.index >= state.history.length - 2;
    if (last) holdFocus();
  };

  // Só o primeiro carregamento é o que o app pediu. Os outros são da própria página.
  const frameKey = `${url}#${state.reload}`;
  const loaded = useRef(false);
  useLayoutEffect(() => { loaded.current = false; }, [frameKey]);
  const onLoad = () => {
    if (loaded.current) update(s => (s.moved ? s : { ...s, moved: true }));
    loaded.current = true;
  };

  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState("");
  const measure = useRef(() => {});
  measure.current = () => {
    const room = stage.current?.clientWidth;
    // Escondido, o painel mede zero: a escolha espera ele voltar.
    if (!room || !frame.current) return;
    if (!wide && state.width > room) update(s => ({ ...s, width: 0 }));
    setSize(`${frame.current.offsetWidth} × ${frame.current.offsetHeight}`);
  };
  useLayoutEffect(() => {
    if (!stage.current || !frame.current) return;
    const watch = new ResizeObserver(() => measure.current());
    watch.observe(stage.current);
    watch.observe(frame.current);
    return () => watch.disconnect();
  }, [frameKey]);
  const pickWidth = (width: PageWidth) => {
    update(s => ({ ...s, width }));
    if (!wide && stage.current && width > stage.current.clientWidth) onWide(true);
  };
  const chosen = WIDTHS.find(w => w.width === state.width)!;

  return (
    <div className="browser">
      <div className="browser-bar">
        <button type="button" className="icon-btn" aria-label="Voltar" data-tip="Endereço anterior" disabled={state.index <= 0} onClick={() => step(-1)}>
          <BackIcon />
        </button>
        <button type="button" className="icon-btn" aria-label="Avançar" data-tip="Próximo endereço" disabled={state.index >= state.history.length - 1} onClick={() => step(1)}>
          <ForwardIcon />
        </button>
        <button type="button" className="icon-btn" aria-label="Recarregar" data-tip="Recarregar o endereço da barra" disabled={!url} onClick={() => { setBad(false); update(reloadPage); }}>
          <RefreshIcon />
        </button>
        <div className="browser-location" ref={location} data-bad={bad || undefined}>
          <input
            ref={input}
            className="browser-url"
            value={state.draft ?? (url ? (editing ? url : addressLabel(url)) : "")}
            onChange={e => { const draft = e.target.value; setBad(false); update(s => ({ ...s, draft })); }}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onKeyDown={e => {
              // Uma tecla segurada não abre de novo nem desfaz dois passos.
              if (e.key === "Enter") { if (!e.repeat) go(e.currentTarget.value); }
              else if (e.key === "ArrowDown") { e.preventDefault(); setMenu(true); }
              else if (e.key === "Escape" && !e.repeat) {
                if (menu) return; // o menu vazio deixa o foco aqui: este Esc é só dele
                if (state.draft !== null || bad) { setBad(false); update(s => ({ ...s, draft: null })); }
                else if (wide) onWide(false);
                else return;
                e.preventDefault();
              }
            }}
            placeholder="Endereço ou porta"
            title={url ?? undefined}
            autoComplete="off"
            spellCheck={false}
            aria-label="Endereço"
            aria-invalid={bad || undefined}
          />
          <button type="button" className="icon-btn" aria-label={SERVERS} data-tip={menu ? undefined : SERVERS} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <DropdownIcon />
          </button>
        </div>
        {menu && (
          <Popover anchor={location} className="menu browser-menu" role="menu" aria-label={SERVERS}
            onClose={() => { setMenu(false); location.current?.querySelector("button")?.focus(); }}
            onKeyDown={e => {
              const move = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (!move) return;
              e.preventDefault();
              const all = [...e.currentTarget.querySelectorAll("button")];
              all[(all.indexOf(e.target as HTMLButtonElement) + move + all.length) % all.length]?.focus();
            }}>
            <div ref={list}><Addresses menu found={found} recent={recent} onOpen={go} /></div>
          </Popover>
        )}
        <button type="button" className="icon-btn" aria-label="Abrir no navegador do sistema" data-tip="Abrir no navegador do sistema" data-tip-side="left" disabled={!url} onClick={() => url && openUrl(url)}>
          <LinkIcon />
        </button>
      </div>
      {bad && <p className="browser-note" role="alert" data-bad>Digite uma porta ou um endereço válido.</p>}
      {url ? (
        <>
          {!isLocal(url) && (
            <p className="browser-note">
              Página em branco? Alguns sites só abrem em uma janela própria.{" "}
              <button type="button" className="link-btn" onClick={() => openUrl(url)}>Abrir no navegador do sistema</button>
            </p>
          )}
          <div className="browser-stage" ref={stage} data-fixed={state.width > 0 || undefined}>
            <iframe key={frameKey} ref={frame} className="browser-frame" src={url} title="Navegador da sessão" onLoad={onLoad} style={state.width ? { width: state.width } : undefined}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
          </div>
          <div className="browser-bottom">
            <PickMenu label="Largura da página" value={String(state.width)} onPick={width => pickWidth(Number(width) as PageWidth)}
              options={WIDTHS.map(w => ({ id: String(w.width), label: w.label, icon: w.icon, code: w.width ? `${w.width} px` : "ao painel" }))}>
              {chosen.icon}{chosen.label}
            </PickMenu>
            <span className="browser-size mono" data-tip="Largura e altura da página, em pixels">{size}</span>
            {state.moved && (
              <span className="browser-moved" role="status" data-tip-side="left"
                data-tip="Ela carregou de novo por conta própria, por um link ou uma atualização. A barra mostra o endereço em que foi aberta.">
                A página pode ter mudado
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="browser-empty">
          <div className="browser-start">
            <BrowserIcon />
            <h3>Abrir uma página</h3>
            <p className="muted">Escolha um servidor desta sessão ou digite um endereço na barra acima.</p>
            <Addresses found={found} recent={[]} onOpen={go} />
          </div>
        </div>
      )}
    </div>
  );
}
