import { describe, expect, it } from "vitest";
import { defaultTemplate, TEMPLATE_ORIGINS } from "./source";
import { DEFAULT_MAESTRO_TEMPLATE } from "./maestro";
import { ABSENT, editDirty, insertVar, openTemplate, PROMPT_KINDS, promptIssues, promptVars, refreshTemplate, reloadTemplate, saveProblem, savedTemplate, TEMPLATE_LABELS, templatePreview, type TemplateState } from "./promptTemplates";

const file = (text: string | null, version: string, error: string | null = null): TemplateState => ({ text, version, error });
const absent = file(null, ABSENT);

describe("prévia fictícia do modelo", () => {
  it("preenche as variáveis da origem com dados de exemplo", () => {
    expect(templatePreview("jira", "Issue {chave} ({titulo})")).toBe("Issue LOJA-876 (Login com SSO quebra no Safari)");
    expect(templatePreview("card", "Card {chave}: {titulo}")).toBe("Card LOJA-142: Desconto do cliente no total");
    expect(templatePreview("issue", "Issue #{numero} ({titulo}). Closes #{numero}")).toBe("Issue #12 (Exportar faturas em CSV). Closes #12");
    expect(templatePreview("link", "Leia {url}")).toBe("Leia https://exemplo.dev/docs/frete");
  });
  it("variável de outra origem fica como texto", () => {
    expect(templatePreview("link", "Leia {url} do card {chave}")).toBe("Leia https://exemplo.dev/docs/frete do card {chave}");
    expect(templatePreview("jira", "{numero} {url} {chave}")).toBe("{numero} {url} LOJA-876");
  });
  it("o padrão de cada origem gera uma prévia sem variável sobrando", () => {
    for (const o of TEMPLATE_ORIGINS) expect(templatePreview(o, defaultTemplate(o))).not.toMatch(/\{\w+\}/);
  });
});

describe("inserir variável no cursor", () => {
  it("insere no ponto do cursor e deixa o cursor depois dela", () => {
    expect(insertVar("Leia  agora", 5, 5, "chave")).toEqual({ text: "Leia {chave} agora", caret: 12 });
    expect(insertVar("", 0, 0, "url")).toEqual({ text: "{url}", caret: 5 });
  });
  it("troca a seleção", () => {
    expect(insertVar("Leia XXXX agora", 5, 9, "titulo")).toEqual({ text: "Leia {titulo} agora", caret: 13 });
  });
});

describe("rascunho do modelo", () => {
  it("abre com o texto salvo, ou com o padrão do app se não há arquivo", () => {
    expect(savedTemplate("jira", absent)).toBe(defaultTemplate("jira"));
    expect(openTemplate("jira", absent)).toEqual({ origin: "jira", draft: defaultTemplate("jira"), base: absent, conflict: null });
    const custom = file("Meu jira {chave}", "v1");
    expect(openTemplate("jira", custom).draft).toBe("Meu jira {chave}");
    expect(editDirty(openTemplate("jira", custom))).toBe(false);
    expect(editDirty({ ...openTemplate("jira", custom), draft: "Meu jira {chave}!" })).toBe(true);
  });

  it("não deixa salvar vazio e aponta a restauração", () => {
    expect(saveProblem("  \n ")).toMatch(/Restaurar padrão/);
    expect(saveProblem("Leia {chave}")).toBeNull();
  });

  it("arquivo alterado por fora sem rascunho: a tela passa a mostrar o arquivo", () => {
    const edit = openTemplate("card", file("Do app", "v1"));
    const next = refreshTemplate(edit, file("De fora", "v2"));
    expect(next).toMatchObject({ draft: "De fora", conflict: null });
    expect(next.base.version).toBe("v2");
    // Mesma versão: nada muda.
    expect(refreshTemplate(edit, file("Do app", "v1"))).toBe(edit);
  });

  it("arquivo alterado por fora com rascunho: o rascunho fica e o conflito é avisado", () => {
    const edit = { ...openTemplate("card", file("Do app", "v1")), draft: "Meu rascunho" };
    const next = refreshTemplate(edit, file("De fora", "v2"));
    expect(next.draft).toBe("Meu rascunho");
    expect(next.base.version).toBe("v1");
    expect(next.conflict).toEqual(file("De fora", "v2"));
    // O arquivo muda de novo: vale a versão mais nova.
    expect(refreshTemplate(next, file("De fora 2", "v3")).conflict?.version).toBe("v3");
    // Voltou ao que a tela conhecia (alguém desfez): some o conflito.
    expect(refreshTemplate(next, file("Do app", "v1")).conflict).toBeNull();
    // Recarregar o arquivo descarta o rascunho de propósito.
    expect(reloadTemplate(next)).toEqual({ origin: "card", draft: "De fora", base: file("De fora", "v2"), conflict: null });
  });

  it("arquivo apagado por fora com rascunho: recarregar volta ao padrão", () => {
    const edit = { ...openTemplate("link", file("Meu link {url}", "v1")), draft: "Rascunho {url}" };
    const next = refreshTemplate(edit, absent);
    expect(next.conflict).toEqual(absent);
    expect(reloadTemplate(next).draft).toBe(defaultTemplate("link"));
  });

  it("erro de leitura não apaga o rascunho nem vira padrão em silêncio", () => {
    const broken = file(null, "v9", "não está em UTF-8");
    expect(openTemplate("jira", broken).base.error).toBe("não está em UTF-8");
    const edit = { ...openTemplate("jira", file("Meu", "v1")), draft: "Rascunho" };
    expect(refreshTemplate(edit, broken)).toMatchObject({ draft: "Rascunho", conflict: broken });
  });
});

describe("modelo do coordenador de PDD na Central", () => {
  it("fica à parte das origens de tarefa, com as suas variáveis", () => {
    expect(PROMPT_KINDS).toEqual([...TEMPLATE_ORIGINS, "maestro"]);
    expect(TEMPLATE_LABELS.maestro).toBe("Maestro de PDD");
    expect(promptVars("maestro")).toEqual(["pdd", "foco"]);
    expect(promptVars("issue")).toEqual(["numero", "titulo"]);
  });

  it("abre com o padrão do maestro e a prévia mostra o PDD, a história em foco e o PDD.md", () => {
    expect(savedTemplate("maestro", absent)).toBe(DEFAULT_MAESTRO_TEMPLATE);
    const preview = templatePreview("maestro", DEFAULT_MAESTRO_TEMPLATE);
    expect(preview).toContain("maestro do PDD LOJA-900");
    expect(preview).toContain("Comece pela história LOJA-912");
    expect(preview).toContain("PDD.md");
    expect(preview).not.toMatch(/\{\w+\}/);
    expect(templatePreview("maestro", "Coordene {pdd} pela {chave}")).toBe("Coordene LOJA-900 pela {chave}");
  });

  it("avisos por tipo: variável desconhecida na tarefa; o que falta no maestro", () => {
    expect(promptIssues("jira", "Leia {chave}")).toEqual([]);
    expect(promptIssues("jira", "Leia {chave} em {url}").join(" ")).toMatch(/desconhecida.*\{url\}/);
    expect(promptIssues("maestro", DEFAULT_MAESTRO_TEMPLATE)).toEqual([]);
    const issues = promptIssues("maestro", "Coordene.").join(" | ");
    expect(issues).toContain("{pdd}");
    expect(issues).toContain("{foco}");
    expect(issues).toContain("PDD.md");
  });
});
