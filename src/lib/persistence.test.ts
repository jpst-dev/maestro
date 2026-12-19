import { describe, expect, it } from "vitest";
import { loadProblemMessage, saveDelay } from "./persistence";

describe("saveDelay", () => {
  it("espera meio segundo depois da primeira mudança", () => {
    expect(saveDelay(1000, 1000)).toBe(500);
  });
  it("com mudanças sem parar, grava no máximo 2 s depois da primeira", () => {
    expect(saveDelay(1900, 0)).toBe(100);
    expect(saveDelay(2500, 0)).toBe(0);
  });
});

describe("loadProblemMessage", () => {
  it("diz o que não abriu e onde ficou a cópia", () => {
    const text = loadProblemMessage([{ part: "abas", error: 'Error: "sessions" está num formato inesperado' }], "C:/dados/workspace.json.guardado-1");
    expect(text).toBe('Não deu para ler abas da última vez (abas: "sessions" está num formato inesperado). O Maestro abriu sem isso. Uma cópia do arquivo anterior ficou em C:/dados/workspace.json.guardado-1.');
  });
  it("avisa quando nem a cópia deu certo", () => {
    expect(loadProblemMessage([{ part: "projetos", error: "x" }], null)).toContain("Não deu para guardar uma cópia");
  });
});
