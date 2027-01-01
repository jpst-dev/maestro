import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "./diagnostics";
import { isWebLink } from "./shortcuts";
import { forgetDraft, noteTerminalData } from "./feedbackDelivery";
import { composerDraft, composerText, promptSuggestion } from "./chat";
import { onThemeChange } from "./theme";
import { parseShellId } from "./centerTabs";
import { isLocal, localLinks } from "./browser";

/**
 * Um terminal por sessão, guardado fora do React para manter o histórico
 * quando a aba é trocada ou o componente remonta.
 */
type Entry = { launch: string; exited?: boolean; term: Terminal; fit: FitAddon; search: SearchAddon; spawned: boolean; gpu: boolean; waiting?: boolean;
  /** A seleção de agora é o resultado da busca, não a da pessoa. */
  finding?: boolean;
  /** Até qual saída do Rust esta tela já mostra (a contagem de pty://output). */
  shown?: number };

const registry = new Map<string, Entry>();

export function terminalLaunch(id: string) {
  const entry = registry.get(id);
  return entry?.spawned && !entry.exited ? entry.launch : undefined;
}

export function terminalExited(id: string, launch: string) {
  const entry = registry.get(id);
  if (entry?.launch === launch) entry.exited = true;
}

/** Só aguarda quando o Rust confirmou que a abertura ainda não começou. */
export async function startTerminal(spawn: () => Promise<boolean>, current: () => boolean) {
  const deadline = Date.now() + 30_000;
  while (current()) {
    if (await spawn() !== false) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (Date.now() >= deadline) throw new Error("O terminal anterior ainda está encerrando. Aguarde e abra a aba novamente.");
  }
}

export function killTerminal(id: string): Promise<void> {
  const launch = terminalLaunch(id);
  return launch ? invoke("pty_kill", { id, launch }) : Promise.resolve();
}

/** Cores do terminal a partir dos tokens de src/styles.css (docs/UI.md). */
function themeFromTokens() {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    background: token("--code", "#101114"),
    foreground: token("--text", "#ededf0"),
    cursor: token("--accent", "#a5b4f0"),
    selectionBackground: token("--border-strong", "#34343c"),
  };
}

// O xterm copia as cores ao nascer: os terminais já abertos precisam ser avisados.
onThemeChange(() => {
  const theme = themeFromTokens();
  for (const { term } of registry.values()) term.options.theme = theme;
});

/** Linhas visíveis do terminal da sessão (vazio se ele ainda não existe). */
export function terminalScreen(id: string): string[] {
  const term = registry.get(id)?.term;
  if (!term) return [];
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let y = buf.baseY; y < buf.baseY + term.rows; y++) out.push(buf.getLine(y)?.translateToString(true) ?? "");
  return out;
}

/** Sugestão de resposta que o Claude Code mostra em cinza na caixa de digitação (ver `promptSuggestion`). */
export function terminalSuggestion(id: string): string | null {
  const term = registry.get(id)?.term;
  if (!term) return null;
  const buf = term.buffer.active;
  // A caixa fica embaixo; linhas "❯ …" mais acima são pedidos antigos.
  for (let y = buf.baseY + term.rows - 1; y >= buf.baseY; y--) {
    const line = buf.getLine(y);
    const text = line?.translateToString(true) ?? "";
    if (!text.startsWith("❯")) continue;
    let dim = true;
    for (let x = 2; x < line!.length; x++) {
      const cell = line!.getCell(x);
      if (cell && cell.getChars().trim() && !cell.isDim()) dim = false;
    }
    return promptSuggestion(text, dim);
  }
  return null;
}

/** Texto digitado e não enviado na caixa do Claude (ver `composerDraft`). */
export function terminalDraft(id: string, automatic = false): boolean | null {
  const screen = composerRows(id);
  return screen && composerDraft(screen.rows, automatic ? screen.cursorRow : undefined);
}

/** Tudo o que está na caixa do Claude (ver `composerText`). `null` = não deu para ler. */
export function terminalDraftText(id: string): string | null {
  const screen = composerRows(id);
  return screen && composerText(screen.rows, screen.cursorRow);
}

function composerRows(id: string) {
  const term = registry.get(id)?.term;
  if (!term) return null;
  const buf = term.buffer.active;
  const rows = [];
  for (let y = buf.baseY; y < buf.baseY + term.rows; y++) {
    const line = buf.getLine(y);
    let typed = false;
    let cursor = false;
    let full = "";
    for (let x = 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      // A segunda metade de um caractere largo não tem texto próprio.
      if (cell?.getWidth()) full += cell.getChars().replace("\u00a0", " ") || " ";
      if (x < 2 || !cell?.getChars().trim() || cell.isDim()) continue;
      if (cell.isInverse()) cursor = true;
      else typed = true;
    }
    rows.push({ text: line?.translateToString(true) ?? "", typed, cursor, full, wrapped: !!line?.isWrapped });
  }
  return { rows, cursorRow: buf.cursorY };
}

let openLocal: (terminalId: string, url: string) => boolean = () => false;

/** Quem recebe o clique num endereço local. Devolve false para abrir fora do app. */
export function onLocalLink(handler: typeof openLocal): () => void {
  openLocal = handler;
  return () => { if (openLocal === handler) openLocal = () => false; };
}

function openLink(id: string, uri: string) {
  if (isLocal(uri) && openLocal(id, uri)) return;
  if (isWebLink(uri)) openUrl(uri).catch(() => {});
}

/** Endereços locais em texto comum. Um endereço quebrado em várias linhas é um só. */
function linkLocalAddresses(id: string, term: Terminal) {
  term.registerLinkProvider({
    provideLinks(row, callback) {
      const buf = term.buffer.active;
      let y = row - 1;
      while (y > 0 && buf.getLine(y)?.isWrapped) y--;
      let text = "";
      const cells: { x: number; y: number }[] = [];
      for (let line = buf.getLine(y); line; line = buf.getLine(++y)) {
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const chars = cell.getChars() || " ";
          text += chars;
          for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
        }
        if (!buf.getLine(y + 1)?.isWrapped) break;
      }
      callback(localLinks(text).map(({ start, end, url }) => ({
        text: url,
        range: { start: cells[start], end: cells[end - 1] },
        // Arrastar por cima do endereço é selecionar, não abrir.
        activate: () => { if (!term.hasSelection()) openLink(id, url); },
      })));
    },
  });
}

export function getTerminal(id: string): Entry {
  let entry = registry.get(id);
  if (!entry) {
    const term = new Terminal({
      // Fontes de terminal que já vêm com cada sistema (Windows, macOS, Linux).
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-code").trim() || "monospace",
      fontSize: 13,
      lineHeight: 1,
      // Desenha blocos e linhas (como o boneco do Claude) sem depender da fonte.
      customGlyphs: true,
      rescaleOverlappingGlyphs: true,
      cursorBlink: true,
      // O shell guarda mais: não tem o histórico do Chat para consultar depois.
      scrollback: parseShellId(id) ? 5000 : 1000,
      allowProposedApi: true,
      theme: themeFromTokens(),
      // Sem isto o xterm pergunta "Do you want to navigate…" e chama window.open, que o WebView ignora.
      linkHandler: { activate: (_e, uri) => openLink(id, uri) },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon({ highlightLimit: FIND_LIMIT });
    term.loadAddon(search);
    linkLocalAddresses(id, term);
    const launch = crypto.randomUUID();
    term.onData((data) => {
      if (registry.get(id)?.launch !== launch) return;
      const confirm = noteTerminalData(id, data);
      invoke("pty_write", { id, launch, data }).then(() => confirm?.()).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      invoke("pty_resize", { id, launch, cols, rows }).catch(() => {});
    });
    entry = { launch, term, fit, search, spawned: false, gpu: false };
    registry.set(id, entry);
  }
  return entry;
}

/** O leitor pode entregar as últimas linhas depois do aviso de saída do processo. */
export function writeToTerminal(id: string, data: string, launch: string, n?: number) {
  const entry = registry.get(id);
  if (!entry?.spawned || entry.launch !== launch) return;
  // O xterm mostra depois: só conta quando o texto já está na tela.
  if (n) entry.term.write(data, () => { entry.shown = n; });
  else entry.term.write(data);
}

/** Avisa agora e a cada mudança se a tela mostra o fim da saída. */
export function watchTerminalEnd(id: string, onChange: (atEnd: boolean) => void): () => void {
  const { term } = getTerminal(id);
  const report = () => onChange(term.buffer.active.viewportY >= term.buffer.active.baseY);
  // Limpar o histórico não rola a tela: só a escrita avisa.
  const watching = [term.onScroll(report), term.onWriteParsed(report), term.onResize(report), term.buffer.onBufferChange(report)];
  report();
  return () => watching.forEach(w => w.dispose());
}

/** Rola até o fim da saída e devolve o foco ao terminal. */
export function scrollTerminalToEnd(id: string) {
  const term = registry.get(id)?.term;
  term?.scrollToBottom();
  term?.focus();
}

/** Resultado da busca. `index` é -1 sem resultado atual ou acima do limite. */
export type TerminalFind = { index: number; count: number };
const FIND_LIMIT = 1000;
// O xterm pinta só o fundo e exige cores em hexadecimal. Servem aos três temas, todos escuros.
const FIND_COLORS = {
  matchBackground: "#4a3a1c", matchOverviewRuler: "#4a3a1c",
  activeMatchColorOverviewRuler: "#efb563",
};
// O resultado atual é a seleção do xterm, desenhada por cima do destaque. O foco está no campo, fora do terminal.
const FIND_SELECTION = { selectionBackground: "#efb563", selectionInactiveBackground: "#efb563", selectionForeground: "#1a1408" };

/** Busca no que o terminal guarda. 0 acompanha a digitação, 1 vai ao próximo e -1 ao anterior. */
export function findInTerminal(id: string, text: string, step: 0 | 1 | -1) {
  const entry = registry.get(id);
  if (!text || !entry) return clearTerminalFind(id);
  entry.finding = true;
  const { search, term } = entry;
  if (term.options.theme?.selectionForeground !== FIND_SELECTION.selectionForeground) term.options.theme = { ...themeFromTokens(), ...FIND_SELECTION };
  const options = { incremental: step === 0, decorations: FIND_COLORS };
  if (step < 0) search.findPrevious(text, options);
  else search.findNext(text, options);
}

export function onTerminalFind(id: string, onChange: (r: TerminalFind) => void): () => void {
  const watching = getTerminal(id).search.onDidChangeResults(r => onChange({ index: r.resultIndex, count: r.resultCount }));
  return () => watching.dispose();
}

/** Tira os destaques e a seleção que a busca fez. */
export function clearTerminalFind(id: string) {
  const entry = registry.get(id);
  if (!entry) return;
  entry.search.clearDecorations();
  entry.term.clearSelection();
  entry.finding = false;
  if (entry.term.options.theme?.selectionForeground) entry.term.options.theme = themeFromTokens();
}

export const findCount = ({ index, count }: TerminalFind, text: string) =>
  !text ? "" : index < 0 && count >= FIND_LIMIT ? `${count}+` : `${index + 1} / ${count}${count >= FIND_LIMIT ? "+" : ""}`;

/** O que a pessoa selecionou na tela. O resultado da busca não conta. */
export function watchSelection(id: string, onChange: (text: string) => void): () => void {
  const entry = getTerminal(id);
  const report = () => onChange(entry.finding ? "" : entry.term.getSelection());
  const watching = entry.term.onSelectionChange(report);
  // O xterm não avisa quando a seleção nova é igual à anterior, já levada e limpa.
  window.addEventListener("mouseup", report);
  report();
  return () => { watching.dispose(); window.removeEventListener("mouseup", report); };
}

export const clearSelection = (id: string) => registry.get(id)?.term.clearSelection();

/** Até qual saída do terminal a tela já mostra. O Rust recusa o Enter se houver outra depois dela. */
export function terminalShown(id: string): number {
  return registry.get(id)?.shown ?? 0;
}

export function disposeTerminal(id: string) {
  registry.get(id)?.term.dispose();
  registry.delete(id);
  forgetDraft(id);
}

/**
 * Liga a renderização por GPU (WebGL) depois que o terminal está na tela.
 * Ela desenha os caracteres de bloco certinhos e é mais rápida; se o WebGL
 * falhar, o terminal segue com a renderização padrão.
 */
export function enableGpu(entry: Entry) {
  if (entry.gpu) return;
  entry.gpu = true;
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    entry.term.loadAddon(webgl);
  } catch {
    // Sem WebGL: fica com o renderizador padrão.
  }
}
