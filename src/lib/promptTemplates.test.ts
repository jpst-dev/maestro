import { describe, expect, it } from "vitest";
import { defaultTemplate, TEMPLATE_ORIGINS } from "./source";
import { DEFAULT_MAESTRO_TEMPLATE } from "./maestro";
import { ABSENT, afterReset, afterSave, editDirty, insertVar, openTemplate, PROMPT_KINDS, visibleKinds, promptIssues, promptVars, refreshTemplate, reloadTemplate, saveProblem, savedTemplate, TEMPLATE_LABELS, templatePreview, type TemplateState } from "./promptTemplates";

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

describe("gravar e restaurar", () => {
  const edited = { ...openTemplate("jira", file("Do app", "v1")), draft: "Meu rascunho" };

  it("gravado: o arquivo passa a ser o texto salvo e o rascunho deixa de estar pendente", () => {
    const r = afterSave(edited, "Meu rascunho", { status: "done", version: "v2" });
    expect(r.ok).toBe(true);
    expect(r.state).toEqual(file("Meu rascunho", "v2"));
    expect(editDirty(r.edit)).toBe(false);
    // A pessoa digitou enquanto gravava: o que está na tela fica, como não salvo.
    const late = afterSave({ ...edited, draft: "Meu rascunho e mais" }, "Meu rascunho", { status: "done", version: "v2" });
    expect(late.edit.draft).toBe("Meu rascunho e mais");
    expect(editDirty(late.edit)).toBe(true);
  });

  it("conflito ao gravar: nada muda no rascunho e o arquivo atual espera a decisão", () => {
    const r = afterSave(edited, "Meu rascunho", { status: "conflict", text: "De fora", version: "v9" });
    expect(r.ok).toBe(false);
    expect(r.edit.draft).toBe("Meu rascunho");
    expect(r.edit.conflict).toEqual(file("De fora", "v9"));
    // Arquivo que ficou ilegível: o conflito leva o erro, não parece apagado.
    const broken = afterSave(edited, "Meu rascunho", { status: "conflict", text: null, version: "v9", error: "não está em UTF-8" });
    expect(broken.edit.conflict?.error).toBe("não está em UTF-8");
  });

  it("restaurado: volta ao padrão do app, descartando o rascunho de propósito", () => {
    const r = afterReset(edited, { status: "done", version: ABSENT });
    expect(r).toMatchObject({ ok: true, state: absent });
    expect(r.edit).toEqual(openTemplate("jira", absent));
  });

  it("restaurar só descarta a edição confirmada e atualiza a base do novo rascunho", () => {
    const late = { ...edited, draft: "Texto novo {chave}", conflict: file("Outra versão", "v2") };
    const r = afterReset({ ...late, resetDraft: "pending" }, { status: "done", version: ABSENT });
    expect(r.edit).toEqual({ ...openTemplate("jira", absent), draft: late.draft });
    expect(editDirty(r.edit)).toBe(true);
    expect(afterSave(r.edit, late.draft, { status: "done", version: "v3" }).edit.base).toEqual(file(late.draft, "v3"));
  });

  it("preserva uma edição posterior mesmo se a pessoa voltou ao texto antes salvo", () => {
    const same = openTemplate("jira", file("Do app", "v1"));
    const r = afterReset({ ...same, resetDraft: "pending" }, { status: "done", version: ABSENT });
    expect(r.edit.draft).toBe("Do app");
    expect(editDirty(r.edit)).toBe(true);
    const conflict = afterReset({ ...same, resetDraft: "pending" }, { status: "conflict", text: "Externo", version: "v2" });
    expect(conflict.edit).toMatchObject({ draft: "Do app", conflict: file("Externo", "v2") });
    expect(editDirty(conflict.edit)).toBe(true);
    expect(refreshTemplate(conflict.edit, file("Externo", "v2")).draft).toBe("Do app");
    expect(editDirty(reloadTemplate(conflict.edit))).toBe(false);
  });

  it("protege a redigitação contra releitura e saída enquanto a restauração está pendente", () => {
    const pending = { ...openTemplate("jira", file("Anterior", "v1")), resetDraft: "pending" as const };
    expect(editDirty(pending)).toBe(true);
    const reread = refreshTemplate(pending, absent);
    expect(reread.draft).toBe("Anterior");
    expect(editDirty(reread)).toBe(true);
    const result = afterReset(reread, { status: "done", version: ABSENT });
    expect(result.edit).toEqual({ ...openTemplate("jira", absent), draft: "Anterior" });
    expect(editDirty({ ...result.edit, draft: defaultTemplate("jira") })).toBe(false);
  });

  it("encerra a proteção quando o texto redigitado coincide com o arquivo encontrado", () => {
    const pending = { ...openTemplate("jira", file("Anterior", "v1")), resetDraft: "pending" as const };
    const result = afterReset(pending, { status: "conflict", text: "Anterior", version: "v2" });
    expect(result.edit).toEqual(openTemplate("jira", file("Anterior", "v2")));
    expect(editDirty(result.edit)).toBe(false);
  });

  it("encerra o conflito pós-restauração já na primeira releitura válida que coincide", () => {
    const pending = { ...edited, resetDraft: "pending" as const };
    const conflict = afterReset(pending, { status: "conflict", text: "Outro", version: "v2" }).edit;
    expect(refreshTemplate(conflict, file(null, "v3", "erro")).draft).toBe(edited.draft);
    const matching = file(edited.draft, "v4");
    expect(refreshTemplate(conflict, matching)).toEqual(openTemplate("jira", matching));
  });

  it("reconcilia a restauração com o arquivo encontrado na conferência final", () => {
    const fresh = file("Novo externo", "v3");
    const done = { status: "done" as const, version: ABSENT };
    const clean = afterReset(edited, done, fresh);
    expect(clean.state).toEqual(fresh);
    expect(clean.edit).toEqual(openTemplate("jira", fresh));
    const late = afterReset({ ...edited, resetDraft: "pending" }, done, fresh);
    expect(late.edit).toMatchObject({ draft: edited.draft, conflict: fresh });
    expect(editDirty(late.edit)).toBe(true);
  });

  it("conflito ao restaurar: nada é apagado; sem rascunho, a tela mostra o arquivo atual", () => {
    const clean = openTemplate("jira", file("Do app", "v1"));
    const r = afterReset(clean, { status: "conflict", text: "De fora", version: "v9" });
    expect(r.ok).toBe(false);
    expect(r.edit).toMatchObject({ draft: "De fora", conflict: null });
    expect(afterReset(edited, { status: "conflict", text: "De fora", version: "v9" }).edit).toMatchObject({ draft: "Meu rascunho", conflict: file("De fora", "v9") });
  });
});

describe("edição pessoal", () => {
  it("sem ME.PRO, os modelos de card e do maestro de PDD não aparecem", () => {
    expect(visibleKinds(true)).toEqual(["card", "jira", "issue", "link", "maestro"]);
    expect(visibleKinds(false)).toEqual(["jira", "issue", "link"]);
  });
});
