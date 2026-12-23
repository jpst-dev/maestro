import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error sem @types/node: o Vitest esvazia o CSS importado, até com ?raw.
import { readFileSync } from "node:fs";
import { applyTheme, bootTheme, onThemeChange, readTheme, THEMES } from "./theme";

const styles: string = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

/** Cores de um tema: o bloco `[data-theme="x"]` do styles.css. */
function tokens(theme: string): Record<string, string> {
  const block = styles.match(new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
/** Luminância relativa (WCAG) de uma cor `#rrggbb`. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
});
const current = () => document.documentElement.dataset.theme;

describe("tema", () => {
  it("valor desconhecido ou ausente vira Grafite", () => {
    expect(readTheme(undefined)).toBe("grafite");
    expect(readTheme("claro")).toBe("grafite");
    expect(readTheme("cafe")).toBe("cafe");
  });

  it("abre com o último tema usado, antes de ler as configurações", () => {
    applyTheme("noite");
    document.documentElement.dataset.theme = "";
    bootTheme();
    expect(current()).toBe("noite");
  });

  it("sem localStorage, abre em Grafite e ainda troca", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("cheio"); } });
    bootTheme();
    expect(current()).toBe("grafite");
    applyTheme("cafe");
    expect(current()).toBe("cafe");
  });

  it("avisa quem copiou as cores só quando o tema muda", () => {
    const listener = vi.fn();
    const stop = onThemeChange(listener);
    applyTheme("cafe");
    applyTheme("cafe");
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    applyTheme("noite");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe.each(THEMES.map((t) => t.id))("cores do tema %s", (id) => {
  const t = tokens(id);

  it("define as mesmas cores que o Grafite", () => {
    expect(Object.keys(t).length).toBeGreaterThanOrEqual(12);
    expect(Object.keys(t).sort()).toEqual(Object.keys(tokens("grafite")).sort());
  });

  it("texto passa em 4,5:1 e ícone em 3:1", () => {
    for (const bg of ["--bg-deep", "--panel", "--code", "--raised", "--selected"])
      for (const fg of ["--text", "--text-secondary", "--muted"]) expect(contrast(t[fg], t[bg]), `${fg} em ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const bg of ["--bg-deep", "--panel", "--code"]) expect(contrast(t["--faint"], t[bg]), `--faint em ${bg}`).toBeGreaterThanOrEqual(3);
    expect(contrast(t["--accent-ink"], t["--accent"])).toBeGreaterThanOrEqual(4.5);
  });
});
