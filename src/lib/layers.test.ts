import { describe, expect, it } from "vitest";

// Menus que abrem de um botão vão num <Popover> (portal no <body>, fixo, z-index
// em --z-popover): dentro de um painel eles eram cortados pelo overflow e
// ficavam "por trás" do conteúdo, sem dar para clicar.
const sources = import.meta.glob<string>("../components/**/*.tsx", { query: "?raw", import: "default", eager: true });

describe("menus por cima de tudo", () => {
  it("lê os componentes", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(10);
  });

  it('todo role="menu" é um Popover', () => {
    const offenders = Object.entries(sources).flatMap(([file, src]) =>
      src
        .split("\n")
        .filter((line) => line.includes('role="menu"') && !line.includes("<Popover"))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });
});
