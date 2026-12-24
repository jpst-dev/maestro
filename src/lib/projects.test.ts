import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "./mepro";
import { displayTitle, folderName, monogram, nextColor, PROJECT_COLORS, projectsFromPaths, samePath, slugify, splitTags, taskTitle } from "./projects";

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

describe("displayTitle", () => {
  it("troca a chave sozinha pelo título do card", () => {
    expect(displayTitle("PI-6034", "PI-6034", "meweb", "Ajustar frete")).toBe("Ajustar frete");
    expect(displayTitle("PI-6034 · Meu nome", "PI-6034", "meweb", "Ajustar frete")).toBe("Meu nome");
    expect(displayTitle("PI-6034", "PI-6034", "meweb", null)).toBe("PI-6034");
  });
  it("tira a chave e a etiqueta do próprio projeto", () => {
    expect(displayTitle("PI-6034 · [meweb] [Backend] FRS por nível", "PI-6034", "meweb")).toBe("[Backend] FRS por nível");
  });
  it("compara o projeto sem caixa", () => {
    expect(displayTitle("PI-6034 · [MEWEB] FRS", "PI-6034", "meweb")).toBe("FRS");
  });
  it("mantém a etiqueta de outro projeto", () => {
    expect(displayTitle("PF-1 · [service-sheet-api] X", "PF-1", "meweb")).toBe("[service-sheet-api] X");
  });
  it("nunca fica vazio", () => {
    expect(displayTitle("PI-6034", "PI-6034", "meweb")).toBe("PI-6034");
  });
  it("sem chave, devolve o título", () => {
    expect(displayTitle("Paginação da API", null, "meweb")).toBe("Paginação da API");
  });
  it("aceita a chave seguida de espaço, hífen ou dois-pontos", () => {
    expect(displayTitle("PF-1234 Corrigir frete", "PF-1234", "meweb")).toBe("Corrigir frete");
    expect(displayTitle("PF-1234 - Corrigir frete", "PF-1234", "meweb")).toBe("Corrigir frete");
    expect(displayTitle("PF-1234: Corrigir frete", "PF-1234", "meweb")).toBe("Corrigir frete");
    expect(displayTitle("PF-12345 Outro", "PF-1234", "meweb")).toBe("PF-12345 Outro");
  });
  it("prefixo de outra chave fica", () => {
    expect(displayTitle("PI-9 · Outro", "PI-6034", "meweb")).toBe("PI-9 · Outro");
  });
});

describe("taskTitle", () => {
  const cards = { "PI-6037": { titulo: "[loja-web] Alçada por nível" } } as unknown as Record<string, MeproCard>;
  const tab = (over: Partial<Session>) => ({ id: "a", projectId: "p", title: "feature/PI-6037", branch: "feature/PI-6037", status: "idle", cwd: "x", ...over }) as Session;
  it("aberta pela branch, a tarefa mostra o título do card em todas as telas", () => {
    expect(taskTitle(tab({}), cards, "loja-web")).toBe("Alçada por nível");
    expect(taskTitle(tab({ title: "PI-6037 · Minha versão" }), cards, "loja-web")).toBe("Minha versão");
    expect(taskTitle(tab({ branch: "x", title: "x" }), {}, "loja-web")).toBe("x");
  });
});

describe("splitTags", () => {
  it("o título vem antes das etiquetas", () => {
    expect(splitTags("[prefs] [BFF] Alçada por nível")).toEqual({ name: "Alçada por nível", tags: "prefs BFF" });
    expect(splitTags("[Backend] Alçada")).toEqual({ name: "Alçada", tags: "Backend" });
    expect(splitTags("Alçada [BFF]")).toEqual({ name: "Alçada [BFF]", tags: "" });
    expect(splitTags("[BFF]")).toEqual({ name: "[BFF]", tags: "" });
  });
});
