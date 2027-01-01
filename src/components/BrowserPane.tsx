import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  addressLabel, browserNote, currentUrl, isLocal, newBrowser, normalizeUrl, notePlace, openAddress, recentAddresses, reloadPage, showAddress, stepAddress,
  type BrowserState, type PageWidth,
} from "../lib/browser";
import { AddCommentIcon, BackIcon, BrowserIcon, CloseIcon, DropdownIcon, ForwardIcon, HistoryIcon, LinkIcon, NoteIcon, PhoneIcon, RefreshIcon, ScreenIcon, TabletIcon, TerminalIcon } from "./Icons";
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
  /** Deixa a anotação no rascunho do Chat, sem enviar. `false`: o Chat não pode receber. Ausente: a sessão não tem Chat. */
  onBring?: (text: string) => boolean;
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

const NOTE_WIDTH = 382;

/** Quadro da anotação, ao lado da página para não cobrir o que se anota. */
function NoteSheet({ state, url, size, wide, pane, onChange, onClose, onDone, onBring }: {
  state: BrowserState; url: string; size: string; wide: boolean; pane: RefObject<HTMLDivElement | null>;
  onChange: (change: Partial<Pick<BrowserState, "note" | "noteSize">>) => void; onClose: () => void;
  /** Levada: o foco segue para o Chat, e não de volta ao botão. */
  onDone: () => void; onBring: (text: string) => boolean;
}) {
  const sheet = useRef<HTMLElement>(null);
  const [refused, setRefused] = useState(false);
  useLayoutEffect(() => {
    const el = sheet.current!, root = pane.current!;
    // Na camada de cima, o painel não recorta o quadro.
    if (!el.matches(":popover-open")) el.showPopover();
    const place = () => {
      const area = root.getBoundingClientRect();
      const inside = wide || area.left < NOTE_WIDTH + 24;
      el.style.bottom = `${window.innerHeight - area.bottom + 12}px`;
      el.style.left = inside ? `${area.left + 14}px` : "auto";
      el.style.right = inside ? "auto" : `${window.innerWidth - area.left + 12}px`;
    };
    place();
    el.querySelector("textarea")?.focus({ preventScroll: true });
    const watch = new ResizeObserver(place);
    watch.observe(root);
    window.addEventListener("resize", place);
    return () => { watch.disconnect(); window.removeEventListener("resize", place); };
  }, [wide]);
  return (
    <section ref={sheet} className="browser-sheet" popover="manual" role="group" aria-label="Anotação para o Chat">
      <header><NoteIcon /><strong>Anotação para o Chat</strong>
        <button type="button" className="icon-btn" aria-label="Recolher anotação" onClick={onClose}><CloseIcon /></button>
      </header>
      <textarea aria-label="Anotação" placeholder="O que você observou nesta página?" rows={3} value={state.note}
        onChange={e => { setRefused(false); onChange({ note: e.target.value }); }} />
      <label>
        <input type="checkbox" checked={state.noteSize !== null} disabled={!size && !state.noteSize} onChange={e => onChange({ noteSize: e.target.checked ? size : null })} />
        <span>Incluir <code>{notePlace(url)}</code>{state.moved && ", endereço aberto pela barra,"} e {state.noteSize ? `${state.noteSize} px` : "o tamanho da tela"}</span>
      </label>
      {refused && <p role="status">O Chat não está disponível. Sua anotação está aqui.</p>}
      <footer>
        <button type="button" className="btn btn-quiet btn-small" onClick={() => { onChange({ note: "", noteSize: null }); onClose(); }}>Descartar</button>
        <button type="button" className="btn btn-accent btn-small" disabled={!state.note.trim()}
          onKeyDown={e => { if (e.repeat) e.preventDefault(); }}
          onClick={() => {
            if (!onBring(browserNote(state.note, state.noteSize ? { url, size: state.noteSize } : null))) return setRefused(true);
            onChange({ note: "", noteSize: null });
            onDone();
          }}><AddCommentIcon />Levar ao rascunho</button>
      </footer>
    </section>
  );
}

/**
 * Aba "Navegador" do painel da direita: abre o servidor de desenvolvimento da
 * sessão (ou qualquer página) num iframe, sem sair do app. O app não enxerga a
 * navegação dentro da página: a barra mostra o endereço que ele abriu.
 */
export function BrowserPane({ sessionId, found, wide, onWide, onBring }: Props) {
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
  // Recolher guarda o texto: só levar ou descartar limpa.
  const pane = useRef<HTMLDivElement>(null);
  const pen = useRef<HTMLButtonElement>(null);
  const [noting, setNoting] = useState(false);
  const closeNote = () => { pen.current?.focus({ preventScroll: true }); setNoting(false); };
  const chosen = WIDTHS.find(w => w.width === state.width)!;

  return (
    <div className="browser" ref={pane} onKeyDown={e => {
      if (e.key !== "Escape" || e.repeat || e.defaultPrevented || !noting || menu) return;
      e.preventDefault();
      closeNote();
    }}>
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
                else if (noting) return; // o Esc recolhe a anotação antes de sair do ampliado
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
            {onBring && (
              <button type="button" ref={pen} className="browser-pen" aria-expanded={noting} onClick={() => (noting ? closeNote() : setNoting(true))}>
                <AddCommentIcon />{state.note ? "Anotação" : "Anotar"}
              </button>
            )}
          </div>
          {onBring && noting && (
            <NoteSheet state={state} url={url} size={size} wide={wide} pane={pane} onClose={closeNote} onDone={() => setNoting(false)} onBring={onBring}
              onChange={change => update(s => ({ ...s, ...change }))} />
          )}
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
