export type ShortcutAction =
  | { type: "new-task" }
  | { type: "close-session" }
  | { type: "select-tab"; index: number }
  | { type: "toggle-attention" }
  | { type: "next-attention" }
  | { type: "toggle-board" }
  | { type: "toggle-code" }
  | { type: "toggle-chat" }
  | { type: "find-file" }
  | { type: "find-terminal" }
  | { type: "toggle-sidebar" }
  | { type: "search" }
  | { type: "new-terminal" }
  | { type: "cycle-tab"; step: 1 | -1 };

type KeyLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/**
 * Atalhos do app. No macOS usam Cmd; no Windows/Linux, Ctrl+Shift, para não
 * roubar atalhos do terminal (Ctrl+W apaga palavra, Ctrl+T etc.). A busca é a
 * exceção: Ctrl+K vale em qualquer lugar, menos com o foco no terminal, onde
 * ele apaga até o fim da linha.
 */
export function matchShortcut(e: KeyLike, mac: boolean, terminal = false): ShortcutAction | null {
  // Abas da sessão, iguais nos dois sistemas: Ctrl+Tab e Ctrl+Shift+Tab
  // trocam de aba, Ctrl+Shift+` abre um terminal (como no VS Code).
  if (e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.code === "Tab") return { type: "cycle-tab", step: e.shiftKey ? -1 : 1 };
    if (e.shiftKey && e.code === "Backquote") return { type: "new-terminal" };
  }
  if (!mac && !terminal && e.code === "KeyK" && e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey) return { type: "search" };
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  if (e.code === "KeyT") return { type: "new-task" };
  if (e.code === "KeyW") return { type: "close-session" };
  if (e.code === "KeyE") return { type: "toggle-attention" };
  if (e.code === "KeyU") return { type: "next-attention" };
  if (e.code === "KeyB") return { type: "toggle-board" };
  if (e.code === "KeyO") return { type: "toggle-code" };
  if (e.code === "KeyM") return { type: "toggle-chat" };
  if (e.code === "KeyP") return { type: "find-file" };
  if (e.code === "KeyF") return { type: "find-terminal" };
  if (e.code === "KeyL") return { type: "toggle-sidebar" };
  if (e.code === "KeyK") return { type: "search" };
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit) return { type: "select-tab", index: Number(digit[1]) - 1 };
  return null;
}

/** Texto do atalho para mostrar na interface. */
export function shortcutLabel(key: string, mac = isMac): string {
  if (mac) return `⌘${key}`;
  return key === "K" ? "Ctrl+K" : `Ctrl+Shift+${key}`;
}

/**
 * Teclas que o terminal trata diferente do xterm puro:
 * - "paste": Ctrl+V no Windows/Linux vira o colar do sistema (o xterm mandaria ^V);
 * - "newline": Shift+Enter quebra linha no Claude Code (ESC+Enter, como o /terminal-setup).
 */
export function terminalKey(e: KeyLike, mac: boolean): "paste" | "newline" | null {
  if (!mac && e.code === "KeyV" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) return "paste";
  if ((e.code === "Enter" || e.code === "NumpadEnter") && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) return "newline";
  return null;
}

/** Link do terminal que pode abrir no navegador do sistema. */
export const isWebLink = (uri: string) => /^https?:\/\//i.test(uri);
