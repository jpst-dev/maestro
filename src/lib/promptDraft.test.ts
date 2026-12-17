import { describe, expect, it } from "vitest";
import { canRestore, emptyDraft, finalPrompt, mustChoose, ownRequest, promptDraft, type PromptDraft, type Suggestion } from "./promptDraft";

const s = (origin: string, text: string, request = ""): Suggestion => ({ origin, text, request });
const suggest = (d: PromptDraft, sug: Suggestion, current = sug.origin) => promptDraft(d, { type: "suggest", current, suggestion: sug });
const edit = (d: PromptDraft, text: string) => promptDraft(d, { type: "edit", text });

describe("promptDraft", () => {
  it("sugestão inicial preenche o texto intocado", () => {
    const d = suggest(emptyDraft, s("jira:LOJA-876", "Leia a issue LOJA-876."));
    expect(d).toMatchObject({ text: "Leia a issue LOJA-876.", edited: false, pending: null });
    expect(d.base.origin).toBe("jira:LOJA-876");
    expect(finalPrompt(d)).toBe("Leia a issue LOJA-876.");
  });

  it("texto intocado acompanha a sugestão (título, template, detalhes da issue)", () => {
    const a = suggest(emptyDraft, s("jira:LOJA-876", "Leia a issue."));
    const b = suggest(a, s("jira:LOJA-876", "Leia o texto da issue (Frete em dobro)."));
    expect(b).toMatchObject({ text: "Leia o texto da issue (Frete em dobro).", edited: false, pending: null });
  });

  it("digitação antes do template carregar: o texto fica e a sugestão nova espera, sem bloquear", () => {
    const a = suggest(emptyDraft, s("card:PF-1", "Padrão do app para PF-1."));
    const b = edit(a, "Padrão do app para PF-1. Foque no backend.");
    const c = suggest(b, s("card:PF-1", "Modelo da pessoa para PF-1."));
    expect(c.text).toBe("Padrão do app para PF-1. Foque no backend.");
    expect(c.edited).toBe(true);
    expect(c.pending?.text).toBe("Modelo da pessoa para PF-1.");
    // Mesma origem: a pessoa pode abrir com o texto dela sem escolher.
    expect(mustChoose(c)).toBe(false);
  });

  it("troca rápida A → B: a resposta atrasada de A é ignorada", () => {
    const a = suggest(emptyDraft, s("jira:A-1", "Leia A-1."));
    const b = suggest(a, s("jira:B-2", "Leia B-2."));
    // Chega a leitura de A-1 com a origem já em B-2.
    const late = suggest(b, s("jira:A-1", "Leia o texto de A-1 (Título de A)."), "jira:B-2");
    expect(late).toBe(b);
    expect(late.text).toBe("Leia B-2.");
  });

  it("origem trocada depois de editar: guarda o texto e exige a escolha", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1.")), "Leia A-1 e rode os testes.");
    const b = suggest(a, s("jira:B-2", "Leia B-2."));
    expect(b.text).toBe("Leia A-1 e rode os testes.");
    expect(b.pending).toEqual(s("jira:B-2", "Leia B-2."));
    expect(mustChoose(b)).toBe(true);
    // Voltar para a origem do texto desfaz a pendência.
    const back = suggest(b, s("jira:A-1", "Leia A-1."));
    expect(back.pending).toBeNull();
    expect(mustChoose(back)).toBe(false);
  });

  it("manter meu texto: fica o texto e a sugestão nova vira a base da restauração", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1|investigar", "Leia A-1. Investigue.")), "Leia A-1. Investigue o frete.");
    const b = promptDraft(suggest(a, s("jira:A-1|revisar", "Leia A-1. Revise.")), { type: "keep" });
    expect(b).toMatchObject({ text: "Leia A-1. Investigue o frete.", edited: true, pending: null });
    expect(mustChoose(b)).toBe(false);
    expect(promptDraft(b, { type: "restore" }).text).toBe("Leia A-1. Revise.");
  });

  it("usar nova sugestão troca o texto e volta a acompanhar a origem", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1|investigar", "Leia A-1. Investigue.")), "Outro texto");
    const b = promptDraft(suggest(a, s("jira:A-1|revisar", "Leia A-1. Revise.")), { type: "use" });
    expect(b).toMatchObject({ text: "Leia A-1. Revise.", edited: false, pending: null });
    expect(suggest(b, s("jira:A-1|revisar", "Leia A-1 (Frete). Revise.")).text).toBe("Leia A-1 (Frete). Revise.");
  });

  it("restaurar volta à sugestão mais recente, inclusive a que esperava escolha", () => {
    const a = edit(suggest(emptyDraft, s("card:PF-1", "Leia PF-1.")), "x");
    expect(promptDraft(a, { type: "restore" })).toMatchObject({ text: "Leia PF-1.", edited: false });
    const b = suggest(a, s("card:PF-2", "Leia PF-2."));
    expect(promptDraft(b, { type: "restore" })).toMatchObject({ text: "Leia PF-2.", edited: false, pending: null });
  });

  it("limpeza intencional é uma edição: não volta a preencher e abre sem mensagem", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1.")), "");
    expect(a).toMatchObject({ text: "", edited: true });
    expect(finalPrompt(a)).toBeNull();
    const b = suggest(a, s("jira:A-1", "Leia o texto de A-1 (Título)."));
    expect(b.text).toBe("");
    expect(finalPrompt(b)).toBeNull();
    expect(finalPrompt(edit(a, "  \n "))).toBeNull();
  });

  it("troca de modelo ou esforço não gera sugestão nova: nada muda", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1.")), "Leia A-1 hoje.");
    expect(suggest(a, s("jira:A-1", "Leia A-1."))).toBe(a);
    const clean = suggest(emptyDraft, s("jira:A-1", "Leia A-1."));
    expect(suggest(clean, s("jira:A-1", "Leia A-1."))).toBe(clean);
  });

  it("voltar ao texto da sugestão desfaz a marca de edição", () => {
    const a = suggest(emptyDraft, s("card:PF-1", "Leia PF-1."));
    expect(edit(edit(a, "Leia PF-1!"), "Leia PF-1.").edited).toBe(false);
  });

  it("restaurar só aparece quando há sugestão diferente do texto", () => {
    const a = suggest(emptyDraft, s("card:PF-1", "Leia PF-1."));
    expect(canRestore(a)).toBe(false);
    expect(canRestore(edit(a, "Leia PF-1 hoje."))).toBe(true);
    expect(canRestore(edit(a, ""))).toBe(true);
    // Pedido livre: a sugestão é o próprio texto da pessoa, não há o que restaurar.
    expect(canRestore(edit(emptyDraft, "corrige o login "))).toBe(false);
    const own = suggest(edit(emptyDraft, "corrige"), s("nome", "corrige", "corrige"));
    expect(canRestore(edit(own, "corrige "))).toBe(false);
  });

  it("preserva quebras de linha e espaços internos no texto final", () => {
    const a = edit(emptyDraft, "linha 1\n\n  linha 2\n");
    expect(finalPrompt(a)).toBe("linha 1\n\n  linha 2");
  });
});

describe("pedido livre (texto todo da pessoa)", () => {
  // Sem origem nem perfil, o que a pessoa escreve é o pedido: a sugestão seguinte o leva junto.
  const typed = (text: string) => {
    const d = edit(emptyDraft, text);
    return suggest(d, s("nome", text, ownRequest(d)));
  };

  it("o pedido digitado entra na sugestão seguinte", () => {
    const d = edit(emptyDraft, "corrige o login");
    expect(ownRequest(d)).toBe("corrige o login");
    expect(typed("corrige o login")).toMatchObject({ text: "corrige o login", edited: false });
  });

  it("o espaço no fim não some enquanto a pessoa digita", () => {
    const d = edit(typed("corrige"), "corrige ");
    const next = suggest(d, s("nome", "corrige", ownRequest(d)));
    expect(next.text).toBe("corrige ");
    expect(next.pending).toBeNull();
    expect(mustChoose(next)).toBe(false);
  });

  it("escolher perfil ou origem depois de digitar junta os dois sem pedir escolha (nada se perde)", () => {
    const a = typed("corrige o login");
    const b = suggest(a, s("nome|investigar", "Investigue.\n\nO que eu quero nesta tarefa: corrige o login", ownRequest(a)));
    expect(b).toMatchObject({ text: "Investigue.\n\nO que eu quero nesta tarefa: corrige o login", edited: false, pending: null });
    expect(ownRequest(b)).toBe("corrige o login");
  });

  it("remoção de perfil devolve só o pedido da pessoa", () => {
    const a = typed("corrige o login");
    const b = suggest(a, s("nome|investigar", "Investigue.\n\nO que eu quero nesta tarefa: corrige o login", ownRequest(a)));
    const c = suggest(b, s("nome", "corrige o login", ownRequest(b)));
    expect(c).toMatchObject({ text: "corrige o login", edited: false, pending: null });
    // Continua sendo o pedido: o que for digitado agora acompanha a próxima sugestão.
    expect(ownRequest(edit(c, "corrige o login SSO"))).toBe("corrige o login SSO");
  });

  it("edição no meio da sugestão combinada não vira pedido: trocar o perfil pede a escolha", () => {
    const a = typed("corrige o login");
    const b = suggest(a, s("nome|investigar", "Investigue.\n\nO que eu quero nesta tarefa: corrige o login", ownRequest(a)));
    const c = edit(b, "Investigue com calma.\n\nO que eu quero nesta tarefa: corrige o login");
    expect(ownRequest(c)).toBe("corrige o login");
    const d = suggest(c, s("nome|revisar", "Revise.\n\nO que eu quero nesta tarefa: corrige o login", ownRequest(c)));
    expect(d.text).toBe("Investigue com calma.\n\nO que eu quero nesta tarefa: corrige o login");
    expect(mustChoose(d)).toBe(true);
  });

  it("sugestão montada com um pedido antigo não apaga o que foi digitado depois", () => {
    const a = typed("corrige");
    const b = edit(a, "corrige o login");
    const stale = suggest(b, s("nome|investigar", "Investigue.\n\nO que eu quero nesta tarefa: corrige", "corrige"));
    expect(stale.text).toBe("corrige o login");
  });
});
