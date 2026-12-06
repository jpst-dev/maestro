import { describe, expect, it } from "vitest";
import { folderName, monogram, nextColor, parseHookStatus, PROJECT_COLORS } from "./projects";

describe("monogram", () => {
  it("usa a inicial das duas primeiras palavras", () => {
    expect(monogram("api-pagamentos")).toBe("AP");
    expect(monogram("design_system")).toBe("DS");
  });
  it("usa as duas primeiras letras de uma palavra só", () => {
    expect(monogram("infra")).toBe("IN");
  });
});

describe("nextColor", () => {
  it("pega a primeira cor livre", () => {
    expect(nextColor([{ color: PROJECT_COLORS[0] }])).toBe(PROJECT_COLORS[1]);
  });
  it("recomeça quando todas foram usadas", () => {
    const all = PROJECT_COLORS.map((color) => ({ color }));
    expect(PROJECT_COLORS).toContain(nextColor(all));
  });
});

describe("folderName", () => {
  it("funciona com caminhos Unix e Windows", () => {
    expect(folderName("/home/joao/dev/portal-cliente/")).toBe("portal-cliente");
    expect(folderName("C:\\dev\\infra")).toBe("infra");
  });
});

describe("parseHookStatus", () => {
  it("aceita só os estados conhecidos", () => {
    expect(parseHookStatus("working")).toBe("working");
    expect(parseHookStatus("waiting")).toBe("waiting");
    expect(parseHookStatus("outra coisa")).toBeNull();
  });
});
