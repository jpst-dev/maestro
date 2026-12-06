import { describe, expect, it } from "vitest";
import { cardUrl, parseSource, planTask } from "./source";

const branches = ["main", "develop", "feature/PF-77-relatorio", "origin/feature/PI-9-api", "origin/main"];

describe("parseSource", () => {
  it("vazio é opcional", () => {
    expect(parseSource("  ", branches)).toBeNull();
  });
  it("reconhece chave e link de card do ME.PRO", () => {
    expect(parseSource("pf-123", branches)).toEqual({ kind: "card", key: "PF-123" });
    expect(parseSource("MW-91140", branches)).toEqual({ kind: "card", key: "MW-91140" });
    expect(parseSource("PF-MW-91140", branches)).toEqual({ kind: "card", key: "PF-MW-91140" });
    expect(parseSource("https://me.pro.mercadoe.rocks/pi-45/", branches)).toEqual({ kind: "card", key: "PI-45" });
    expect(parseSource("https://outro.site/pi-45", branches)).toEqual({ kind: "link", url: "https://outro.site/pi-45" });
  });
  it("reconhece branch existente, local ou remota", () => {
    expect(parseSource("develop", branches)).toEqual({ kind: "branch", branch: "develop" });
    expect(parseSource("feature/PI-9-api", branches)).toEqual({ kind: "branch", branch: "origin/feature/PI-9-api" });
  });
  it("issue e texto livre", () => {
    expect(parseSource("#42", branches)).toEqual({ kind: "issue", number: 42 });
    expect(parseSource("Corrigir login", branches)).toEqual({ kind: "name", text: "Corrigir login" });
  });
});

describe("planTask", () => {
  it("card: branch no padrão da empresa e pedido para ler o card", () => {
    const p = planTask("Login SSO", { kind: "card", key: "PF-123" });
    expect(p.title).toBe("PF-123 · Login SSO");
    expect(p.branch).toBe("feature/PF-123-login-sso");
    expect(p.dirName).toBe("PF-123-login-sso");
    expect(p.existingBranch).toBe(false);
    expect(p.prompt).toContain("card PF-123");
    expect(p.prompt).toContain("ME.PRO PF-123 - descrição");
    expect(p.card).toEqual({ key: "PF-123", url: "https://me.pro.mercadoe.rocks/pf-123" });
    expect(planTask("", { kind: "card", key: "PF-123" })).toMatchObject({ title: "PF-123", branch: "feature/PF-123" });
  });
  it("branch existente abre a própria branch", () => {
    expect(planTask("", { kind: "branch", branch: "origin/feature/PI-9-api" })).toMatchObject({
      title: "feature/PI-9-api",
      branch: "origin/feature/PI-9-api",
      dirName: "pi-9-api",
      existingBranch: true,
      prompt: null,
    });
  });
  it("sem origem funciona como antes", () => {
    expect(planTask("Corrigir login", null)).toMatchObject({ title: "Corrigir login", branch: "corrigir-login", prompt: null, card: null });
    expect(planTask("", { kind: "name", text: "Ajustar CSS" })).toMatchObject({ title: "Ajustar CSS", branch: "ajustar-css" });
    expect(planTask("", null).title).toBe("Nova sessão");
  });
  it("issue pede para ler a issue", () => {
    expect(planTask("", { kind: "issue", number: 7 }).prompt).toContain("issue #7");
  });
  it("endereço do ME.PRO configurável", () => {
    expect(cardUrl("PF-1", "https://mepro.exemplo.com/")).toBe("https://mepro.exemplo.com/pf-1");
  });
});
