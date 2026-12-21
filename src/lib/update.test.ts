import { describe, expect, it } from "vitest";
import { downloadPct, effectiveChannel, installQuestion, isPrerelease, updateLabel } from "./update";

const info = { version: "0.2.0", current: "0.1.0", notes: null, date: null };

describe("update", () => {
  it("canal: o escolhido vale; sem escolha, Beta só para quem está numa beta", () => {
    expect(isPrerelease("0.5.0-beta.2")).toBe(true);
    expect(isPrerelease("0.5.0")).toBe(false);
    expect(effectiveChannel(undefined, "0.5.0-beta.2")).toBe("beta");
    expect(effectiveChannel(undefined, "0.5.0")).toBe("stable");
    expect(effectiveChannel("stable", "0.5.0-beta.2")).toBe("stable");
    expect(effectiveChannel("beta", "0.5.0")).toBe("beta");
  });

  it("porcentagem do download só com o tamanho conhecido", () => {
    expect(downloadPct(50, 200)).toBe(25);
    expect(downloadPct(10, null)).toBeNull();
    expect(downloadPct(300, 200)).toBe(100);
  });
  it("texto da faixa de status", () => {
    expect(updateLabel({ kind: "available", info })).toBe("Atualizar para 0.2.0");
    expect(updateLabel({ kind: "installing", info, pct: 40 })).toBe("Baixando atualização 40%");
    expect(updateLabel({ kind: "installing", info, pct: null })).toBe("Baixando atualização…");
    expect(updateLabel({ kind: "error", message: "x", info })).toBe("Atualização falhou");
    expect(updateLabel({ kind: "error", message: "x" })).toBeNull();
    expect(updateLabel({ kind: "latest", at: 1 })).toBeNull();
  });
  it("avisa quantas sessões vão parar", () => {
    expect(installQuestion(info, 0)).toContain("As abas voltam como estavam.");
    expect(installQuestion(info, 1)).toContain("1 sessão está trabalhando");
    expect(installQuestion(info, 3)).toContain("3 sessões estão trabalhando");
  });
});
