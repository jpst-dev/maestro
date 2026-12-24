import { describe, expect, it } from "vitest";
import { cardProject, entryTitle, readEntry, storyNote, suggestions } from "./newTask";

const opts = { meproUrl: "https://mepro.exemplo/cards", jiraUrl: "" };
const read = (text: string, branches: string[] = []) => readEntry(text, branches, opts);

describe("campo da Nova tarefa", () => {
  it("card, issue, link e branch sozinhos são a origem, sem pedido", () => {
    expect(read(" pf-123 ")).toEqual({ source: { kind: "card", key: "PF-123" }, request: "" });
    expect(read("https://mepro.exemplo/cards/pf-123")).toEqual({ source: { kind: "card", key: "PF-123" }, request: "" });
    expect(read("#12")).toEqual({ source: { kind: "issue", number: 12 }, request: "" });
    expect(read("https://exemplo.com/a")).toEqual({ source: { kind: "link", url: "https://exemplo.com/a" }, request: "" });
    expect(read("feature/x", ["feature/x"])).toEqual({ source: { kind: "branch", branch: "feature/x" }, request: "" });
  });

  it("o que vem depois da origem é o pedido da pessoa", () => {
    expect(read("PF-123 mexa só no frete")).toEqual({ source: { kind: "card", key: "PF-123" }, request: "mexa só no frete" });
    expect(read("PF-123: mexa só no frete\n\nsem tocar no cupom")).toEqual({ source: { kind: "card", key: "PF-123" }, request: "mexa só no frete\n\nsem tocar no cupom" });
    expect(read("https://exemplo.com/a\nresuma")).toEqual({ source: { kind: "link", url: "https://exemplo.com/a" }, request: "resuma" });
  });

  it("texto comum é o pedido, mesmo citando um card no meio ou começando com o nome de uma branch", () => {
    expect(read("Corrigir o que o PF-123 quebrou")).toEqual({ source: null, request: "Corrigir o que o PF-123 quebrou" });
    expect(read("develop não compila", ["develop"])).toEqual({ source: null, request: "develop não compila" });
    expect(read("  ")).toEqual({ source: null, request: "" });
  });

  it("dá para dizer que o começo não é um card", () => {
    expect(readEntry("SHA-256 errado no upload", [], opts, true)).toEqual({ source: null, request: "SHA-256 errado no upload" });
  });
});

describe("nome da tarefa a partir do pedido", () => {
  it("usa a primeira linha, sem o ponto final", () => {
    expect(entryTitle("\nCorrigir o login SSO.\nO erro aparece no segundo acesso.")).toBe("Corrigir o login SSO");
    expect(entryTitle("   ")).toBe("");
  });
  it("corta pedido longo entre palavras", () => {
    const name = entryTitle("Adiciona o botão Exportar na lista de faturas respeitando os filtros da tela e a ordem escolhida");
    expect(name).toBe("Adiciona o botão Exportar na lista de faturas respeitando os");
    expect(name.length).toBeLessThanOrEqual(60);
    expect(entryTitle("x".repeat(90))).toHaveLength(60);
  });
});

describe("histórias escolhidas do PDD", () => {
  const stories = ["PI-1", "PI-2", "PI-3"];
  it("todas ou nenhuma: o maestro decide, sem nota", () => {
    expect(storyNote(stories, new Set())).toBe("");
    expect(storyNote(stories, new Set(stories))).toBe("");
  });
  it("diz por quais começar e quais ficam para depois", () => {
    expect(storyNote(stories, new Set(["PI-3"]))).toBe("Comece pelas histórias PI-1 e PI-2. Deixe para depois: PI-3.");
    expect(storyNote(stories, new Set(["PI-1", "PI-3"]))).toBe("Comece pela história PI-2. Deixe para depois: PI-1 e PI-3.");
  });
});

describe("sugestões", () => {
  const cards = [
    { key: "PF-1", title: "Frete em dobro", type: "Bug", status: "To Do", ready: true },
    { key: "PF-2", title: "Cálculo do cupom", type: "Iniciativa", status: "In Dev", ready: false },
  ];
  it("vazio, mostra só os cards prontos para começar", () => {
    expect(suggestions("", cards, ["develop"])).toEqual([{ kind: "bug", value: "PF-1", title: "Frete em dobro", note: "Bug · To Do" }]);
  });
  it("digitando, acha card pelo título ou número e branch pelo nome", () => {
    expect(suggestions("calculo", cards, []).map((x) => x.value)).toEqual(["PF-2"]);
    expect(suggestions("pf", cards, ["feature/PF-9"]).map((x) => x.value)).toEqual(["PF-1", "PF-2", "feature/PF-9"]);
    expect(suggestions("feat", cards, ["feature/a", "develop"])).toEqual([{ kind: "branch", value: "feature/a", title: "feature/a", note: "" }]);
  });
  it("a Iniciativa é o PDD", () => {
    expect(suggestions("cupom", cards, [])).toEqual([{ kind: "pdd", value: "PF-2", title: "Cálculo do cupom", note: "PDD · In Dev" }]);
  });
  it("uma letra, várias linhas ou o valor já completo não sugerem nada", () => {
    expect(suggestions("p", cards, [])).toEqual([]);
    expect(suggestions("frete\nx", cards, [])).toEqual([]);
    expect(suggestions("PF-1", cards, []).map((x) => x.value)).toEqual([]);
  });
  it("no máximo seis", () => {
    expect(suggestions("feature", [], Array.from({ length: 20 }, (_, i) => `feature/${i}`))).toHaveLength(6);
  });
});

describe("projeto pelo título do card", () => {
  const projects = [{ id: "a", name: "loja" }, { id: "b", name: "loja-web" }];
  it("o time escreve o repositório no começo do título", () => {
    expect(cardProject("[Loja-Web] Botão Exportar", projects)).toBe("b");
    expect(cardProject(" [loja] Frete", projects)).toBe("a");
  });
  it("sem repositório conhecido no título, não muda nada", () => {
    expect(cardProject("Frete em dobro", projects)).toBeNull();
    expect(cardProject("[QA] Frete na loja-web", projects)).toBeNull();
    expect(cardProject(null, projects)).toBeNull();
  });
});
