import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "./diagnostics";
import { isWebLink } from "./shortcuts";
import { forgetDraft, noteTerminalData } from "./feedbackDelivery";
import { composerDraft, composerText, promptSuggestion } from "./chat";
import { onThemeChange } from "./theme";

/**
 * Um terminal por sessão, guardado fora do React para manter o histórico
 * quando a aba é trocada ou o componente remonta.
 */
type Entry = { launch: string; exited?: boolean; term: Terminal; fit: FitAddon; spawned: boolean; gpu: boolean; waiting?: boolean;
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
      allowProposedApi: true,
      theme: themeFromTokens(),
      // Sem isto o xterm pergunta "Do you want to navigate…" e chama window.open, que o WebView ignora.
      linkHandler: { activate: (_e, uri) => void (isWebLink(uri) && openUrl(uri).catch(() => {})) },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const launch = crypto.randomUUID();
    term.onData((data) => {
      noteTerminalData(id, data);
      invoke("pty_write", { id, launch, data }).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      invoke("pty_resize", { id, launch, cols, rows }).catch(() => {});
    });
    entry = { launch, term, fit, spawned: false, gpu: false };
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
