/**
 * Tema do app: só cores, em `[data-theme]` no `<html>` (src/styles.css).
 * O valor de verdade fica em `Settings.theme`; o localStorage guarda uma cópia
 * porque o workspace.json só é lido depois da primeira pintura.
 */
export const THEMES = [
  { id: "grafite", label: "Grafite", hint: "Cinza neutro" },
  { id: "noite", label: "Noite", hint: "Azul profundo" },
  { id: "cafe", label: "Café", hint: "Tons quentes" },
] as const;

export type Theme = (typeof THEMES)[number]["id"];

const KEY = "maestro.theme";

/** Tema guardado; ausente ou de outra versão vira o padrão. */
export function readTheme(value: unknown): Theme {
  return THEMES.find((t) => t.id === value)?.id ?? "grafite";
}

const listeners = new Set<() => void>();

/** Para quem copia as cores (o terminal desenha em canvas e não segue o CSS). */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function applyTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Sem a cópia, a próxima abertura começa em Grafite até ler as configurações.
  }
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  root.dataset.theme = theme;
  for (const listener of listeners) listener();
}

/** Antes do primeiro render: o último tema usado, para a tela não piscar. */
export function bootTheme() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Segue com o padrão.
  }
  document.documentElement.dataset.theme = readTheme(saved);
}
