/**
 * Navegador do painel da direita: endereço digitado vira URL, e os servidores
 * locais que aparecem no terminal da sessão viram atalhos.
 */
import { cleanExternal, opensCommand } from "./chatDraft";

/** Largura da página no painel. 0 = ajustar ao painel. */
export type PageWidth = 0 | 390 | 768;

/** Navegador de uma sessão. O histórico só tem os endereços abertos pelo app. */
export type BrowserState = {
  history: string[];
  index: number;
  /** Muda para recarregar o mesmo endereço. */
  reload: number;
  /** A página saiu do endereço de abertura por um link. */
  moved: boolean;
  width: PageWidth;
  /** Texto digitado na barra e ainda não aberto. */
  draft: string | null;
  /** Anotação ainda não levada ao Chat. */
  note: string;
  /** Tamanho da página quando a pessoa escolheu incluir o caminho na anotação. */
  noteSize: string | null;
};

const MAX_HISTORY = 50;
const MAX_RECENT = 3;

export const newBrowser = (): BrowserState => ({ history: [], index: -1, reload: 0, moved: false, width: 0, draft: null, note: "", noteSize: null });

export const currentUrl = (s: BrowserState): string | null => s.history[s.index] ?? null;

export const reloadPage = (s: BrowserState): BrowserState => ({ ...s, reload: s.reload + 1, moved: false, draft: null });

export function openAddress(s: BrowserState, url: string): BrowserState {
  if (url === currentUrl(s)) return reloadPage(s);
  const history = [...s.history.slice(0, s.index + 1), url].slice(-MAX_HISTORY);
  return { ...s, history, index: history.length - 1, moved: false, draft: null, noteSize: null };
}

/** Mostra um endereço sem perder a página que já está nele. */
export const showAddress = (s: BrowserState, url: string): BrowserState =>
  url === currentUrl(s) ? { ...s, draft: null } : openAddress(s, url);

export function stepAddress(s: BrowserState, delta: 1 | -1): BrowserState {
  const index = s.index + delta;
  if (index < 0 || index >= s.history.length) return { ...s, moved: false, draft: null };
  return { ...s, index, moved: false, draft: null, noteSize: null };
}

/** Últimos endereços abertos, sem o atual e sem os servidores que o menu já lista. */
export function recentAddresses(s: BrowserState, found: string[]): string[] {
  const listed = new Set([currentUrl(s), ...found.map(u => normalizeUrl(u))]);
  return [...new Set([...s.history].reverse())].filter(u => !listed.has(u)).slice(0, MAX_RECENT);
}

/** Endereço sem o protocolo e sem a barra final, só para leitura. */
export const addressLabel = (url: string) => url.replace(/^https?:\/\//i, "").replace(/\/$/, "");

/** Página da anotação: sem busca nem âncora, que podem trazer dados da pessoa. O site só aparece quando não é local. */
export function notePlace(url: string): string {
  const { host, pathname } = new URL(url);
  return isLocal(url) ? pathname : host + pathname;
}

/** Começa sempre por uma palavra: uma página `/clear` não pode virar comando do Claude Code. */
export function browserNote(note: string, place: { url: string; size: string } | null): string {
  const text = cleanExternal(note).trim();
  if (place) return `Página ${notePlace(place.url)} · ${place.size} px\n${text}`;
  return opensCommand(text) ? `Anotação: ${text}` : text;
}

function withProtocol(text: string): string | null {
  if (/^\d{2,5}$/.test(text)) return `http://localhost:${text}/`;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(text)) return `https://${text}`;
  return null;
}

/**
 * "localhost:5173", "5173" ou "exemplo.com" viram uma URL que o iframe abre.
 * Recusa senha no endereço e a origem do próprio app (`self`): uma cópia do
 * Maestro no painel teria acesso aos comandos.
 */
export function normalizeUrl(input: string, self?: string): string | null {
  const text = withProtocol(input.trim());
  if (!text || !URL.canParse(text)) return null;
  const url = new URL(text);
  return url.username || url.password || url.origin === self ? null : url.href;
}

/** Endereço local (o servidor de desenvolvimento): abre embutido sem problema. */
export const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(url);

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[^\s'"`<>)\]]*)?/gi;

/** Endereços locais (com porta) numa linha e onde ficam nela; 0.0.0.0 vira localhost. */
export function localLinks(line: string): { start: number; end: number; url: string }[] {
  return [...line.matchAll(LOCAL_URL)].flatMap(m => {
    const text = m[0].replace(/[.,;:]+$/, "");
    const url = normalizeUrl(text.replace("0.0.0.0", "localhost"));
    return url ? [{ start: m.index, end: m.index + text.length, url }] : [];
  });
}

/** Só a cor some sem deixar espaço: os outros códigos levam o texto seguinte a outro ponto da tela. */
const plain = (output: string) => output.replace(ANSI, code => /^\x1b\[[0-9;]*m$/.test(code) ? "" : " ");

/** URLs locais na saída do terminal, sem repetir pela barra final. */
export const findLocalUrls = (output: string): string[] => [...new Set(localLinks(plain(output)).map(l => l.url))];

const MAX_TAIL = 500;

/**
 * Lê a saída em pedaços. `tail` é a palavra que ficou aberta no fim e volta na
 * próxima leitura. `open` é o endereço que está nela e ainda pode crescer.
 */
export function readServers(tail: string, data: string): { urls: string[]; open?: string; tail: string } {
  const text = tail + data;
  const word = text.slice(Math.max(...[" ", "\n", "\r", "\t"].map(c => text.lastIndexOf(c))) + 1);
  const rest = word.length > MAX_TAIL ? "" : word;
  // Roda em toda saída: sem endereço à vista, nem tira as cores.
  if (!/https?:/i.test(text)) return { urls: [], tail: rest };
  return { urls: findLocalUrls(text), open: findLocalUrls(rest)[0], tail: rest };
}
