import { describe, expect, it, beforeEach } from "vitest";
import { sidebarOverlay, clamp, loadFlag, loadNumber, saveFlag } from "./layout";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  } as Storage;
});

describe("layout", () => {
  it("sobrepõe a lateral só na janela pequena", () => {
    expect([900, 1000, 1001, 1140, 1141, 1440].map(sidebarOverlay)).toEqual([true, true, false, false, false, false]);
  });

  it("limita a largura", () => {
    expect(clamp(100, 220, 480)).toBe(220);
    expect(clamp(600, 220, 480)).toBe(480);
    expect(clamp(300, 220, 480)).toBe(300);
  });

  it("usa o padrão quando não há valor salvo válido", () => {
    expect(loadNumber("w", 280)).toBe(280);
    localStorage.setItem("w", "abc");
    expect(loadNumber("w", 280)).toBe(280);
    localStorage.setItem("w", "312");
    expect(loadNumber("w", 280)).toBe(312);
  });

  it("guarda o estado recolhido", () => {
    expect(loadFlag("c")).toBe(false);
    saveFlag("c", true);
    expect(loadFlag("c")).toBe(true);
  });
});
