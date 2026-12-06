import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { invoke } from "@tauri-apps/api/core";

/**
 * Um terminal por sessão, guardado fora do React para manter o histórico
 * quando a aba é trocada ou o componente remonta.
 */
type Entry = { term: Terminal; fit: FitAddon; spawned: boolean; gpu: boolean };

const registry = new Map<string, Entry>();

export function getTerminal(id: string): Entry {
  let entry = registry.get(id);
  if (!entry) {
    const term = new Terminal({
      // Fontes de terminal que já vêm com cada sistema (Windows, macOS, Linux).
      fontFamily: "'Cascadia Mono', 'Cascadia Code', Menlo, 'DejaVu Sans Mono', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1,
      // Desenha blocos e linhas (como o boneco do Claude) sem depender da fonte.
      customGlyphs: true,
      rescaleOverlappingGlyphs: true,
      cursorBlink: true,
      allowProposedApi: true,
      theme: { background: "#0F0F12", foreground: "#EDEDF0", cursor: "#9DB4FF", selectionBackground: "#34343C" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.onData((data) => {
      invoke("pty_write", { id, data }).catch(() => {});
    });
    term.onResize(({ cols, rows }) => {
      invoke("pty_resize", { id, cols, rows }).catch(() => {});
    });
    entry = { term, fit, spawned: false, gpu: false };
    registry.set(id, entry);
  }
  return entry;
}

export function writeToTerminal(id: string, data: string) {
  registry.get(id)?.term.write(data);
}

export function disposeTerminal(id: string) {
  registry.get(id)?.term.dispose();
  registry.delete(id);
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
