import { describe, expect, it } from "vitest";
import { folderName, monogram, nextColor, PROJECT_COLORS, projectsFromPaths, samePath, slugify } from "./projects";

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

describe("slugify", () => {
  it("gera nome de branch sem acentos nem espaços", () => {
    expect(slugify("Corrigir login SSO")).toBe("corrigir-login-sso");
    expect(slugify("  Ação: revisão #142! ")).toBe("acao-revisao-142");
  });
  it("tem um nome padrão e limite de tamanho", () => {
    expect(slugify("!!!")).toBe("tarefa");
    expect(slugify("a".repeat(60)).length).toBe(40);
  });
});

describe("samePath", () => {
  it("ignora barras e maiúsculas no Windows", () => {
    expect(samePath("C:\\www\\Loja\\", "c:/www/loja")).toBe(true);
  });
  it("respeita maiúsculas fora do Windows", () => {
    expect(samePath("/home/joao/Loja", "/home/joao/loja")).toBe(false);
    expect(samePath("/home/joao/loja/", "/home/joao/loja")).toBe(true);
  });
});

describe("projectsFromPaths", () => {
  it("pula os já adicionados e repetidos, e dá cores diferentes", () => {
    const existing = [{ id: "1", name: "api", path: "C:\\www\\api", mono: "AP", color: PROJECT_COLORS[0] }];
    const added = projectsFromPaths(existing, ["c:/www/api", "C:\\www\\loja-web", "C:\\www\\loja-web", "C:\\www\\admin"]);
    expect(added.map((p) => [p.name, p.mono])).toEqual([
      ["loja-web", "LW"],
      ["admin", "AD"],
    ]);
    expect(added.map((p) => p.color)).toEqual([PROJECT_COLORS[1], PROJECT_COLORS[2]]);
  });
});
