import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";

/**
 * Um terminal por sessão, guardado fora do React para manter o histórico
 * quando a aba é trocada ou o componente remonta.
 */
type Entry = { term: Terminal; fit: FitAddon; spawned: boolean };

const registry = new Map<string, Entry>();

export function getTerminal(id: string): Entry {
  let entry = registry.get(id);
  if (!entry) {
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', Menlo, Consolas, monospace",
      fontSize: 13,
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
    entry = { term, fit, spawned: false };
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
