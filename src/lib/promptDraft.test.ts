import { describe, expect, it } from "vitest";
import { planTask } from "./source";
import { canRestore, draftPlan, emptyDraft, finalPrompt, mustChoose, promptDraft, promptToSend, tooLong, type PromptDraft, type Suggestion } from "./promptDraft";

const s = (origin: string, text: string, request = "", profile = ""): Suggestion => ({ origin, profile, text, request });
const suggest = (d: PromptDraft, sug: Suggestion, current: { origin: string; profile: string } = sug) =>
  promptDraft(d, { type: "suggest", origin: current.origin, profile: current.profile, suggestion: sug });
const edit = (d: PromptDraft, text: string) => promptDraft(d, { type: "edit", text });

/** O que a Nova tarefa faz a cada mudança: monta a sugestão com o que está no campo principal e manda ao rascunho. */
const step = (d: PromptDraft, origin: string, profile: string, request: string, build: (request: string) => string): PromptDraft =>
  suggest(d, { origin, profile, text: build(request), request });
const INV = "Investigue.";
const REV = "Revise.";
/** Sem origem: instruções do perfil e, se houver, o pedido (como `withRequest`). */
const free = (instr: string) => (r: string) => [instr, r && (instr ? `O que eu quero nesta tarefa: ${r}` : r)].filter(Boolean).join("\n\n");
const card = (key: string, instr = "") => (r: string) => [`Leia ${key}.`, instr, r && `O que eu quero nesta tarefa: ${r}`].filter(Boolean).join("\n\n");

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
    // Mesma origem e mesmo perfil: a pessoa pode abrir com o texto dela sem escolher.
    expect(mustChoose(c)).toBe(false);
  });

  it("troca rápida A → B: a resposta atrasada de A é ignorada", () => {
    const a = suggest(emptyDraft, s("jira:A-1", "Leia A-1."));
    const b = suggest(a, s("jira:B-2", "Leia B-2."));
    // Chega a leitura de A-1 com a origem já em B-2.
    const late = suggest(b, s("jira:A-1", "Leia o texto de A-1 (Título de A)."), { origin: "jira:B-2", profile: "" });
    expect(late).toBe(b);
    // E sugestão de outro perfil, com o perfil já trocado.
    expect(suggest(b, s("jira:B-2", "Leia B-2. Revise.", "", "revisar"), { origin: "jira:B-2", profile: "" })).toBe(b);
  });

  it("origem trocada depois de editar: guarda o texto e exige a escolha", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1.")), "Leia A-1 no backend.");
    const b = suggest(a, s("jira:B-2", "Leia B-2."));
    expect(b.text).toBe("Leia A-1 no backend.");
    expect(b.pending).toEqual(s("jira:B-2", "Leia B-2."));
    expect(mustChoose(b)).toBe(true);
    // Voltar para a origem do texto desfaz a pendência.
    const back = suggest(b, s("jira:A-1", "Leia A-1."));
    expect(back.pending).toBeNull();
    expect(mustChoose(back)).toBe(false);
  });

  it("perfil trocado depois de editar no meio do texto: também exige a escolha", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1. Investigue.", "", "investigar")), "Leia A-1 hoje. Investigue.");
    const b = suggest(a, s("jira:A-1", "Leia A-1. Revise.", "", "revisar"));
    expect(b.text).toBe("Leia A-1 hoje. Investigue.");
    expect(mustChoose(b)).toBe(true);
  });

  it("manter meu texto: fica o texto e a sugestão nova vira a base da restauração", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1. Investigue.", "", "investigar")), "Leia A-1. Investigue o frete, não o cupom.");
    const b = promptDraft(suggest(a, s("jira:B-2", "Leia B-2.")), { type: "keep" });
    expect(b).toMatchObject({ text: "Leia A-1. Investigue o frete, não o cupom.", edited: true, pending: null });
    expect(mustChoose(b)).toBe(false);
    expect(promptDraft(b, { type: "restore" }).text).toBe("Leia B-2.");
  });

  it("depois de manter, a sugestão da mesma origem atualiza em silêncio (o nome da tarefa sendo digitado)", () => {
    const a = edit(suggest(emptyDraft, s("card:PF-1", "Leia PF-1.")), "Leia PF-1 com calma.");
    const b = promptDraft(suggest(a, s("card:PF-1", "Leia PF-1 (L).")), { type: "keep" });
    const c = suggest(b, s("card:PF-1", "Leia PF-1 (Lo)."));
    expect(c).toMatchObject({ text: "Leia PF-1 com calma.", pending: null, edited: true });
    // Restaurar traz a mais recente.
    expect(promptDraft(suggest(c, s("card:PF-1", "Leia PF-1 (Login).")), { type: "restore" }).text).toBe("Leia PF-1 (Login).");
    // Trocar de origem volta a pedir a escolha.
    expect(mustChoose(suggest(c, s("card:PF-2", "Leia PF-2.")))).toBe(true);
  });

  it("usar nova sugestão troca o texto e volta a acompanhar a origem", () => {
    const a = edit(suggest(emptyDraft, s("jira:A-1", "Leia A-1.")), "Outro texto");
    const b = promptDraft(suggest(a, s("jira:B-2", "Leia B-2.")), { type: "use" });
    expect(b).toMatchObject({ text: "Leia B-2.", edited: false, pending: null });
    expect(suggest(b, s("jira:B-2", "Leia B-2 (Frete).")).text).toBe("Leia B-2 (Frete).");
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
    expect(promptToSend(b, true)).toBeNull();
    expect(finalPrompt(edit(a, "  \n "))).toBeNull();
    // Apagou e trocou de origem: escolhe antes de abrir.
    expect(mustChoose(suggest(a, s("jira:B-2", "Leia B-2.")))).toBe(true);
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
  });

  it("preserva quebras de linha e espaços internos no texto final", () => {
    expect(finalPrompt(edit(emptyDraft, "linha 1\n\n  linha 2\n"))).toBe("linha 1\n\n  linha 2");
  });

  it("avisa quando o pedido chega perto do limite da linha de comando do Windows", () => {
    expect(tooLong("x".repeat(100))).toBe(false);
    expect(tooLong("x".repeat(24_001))).toBe(true);
  });
});

describe("o pedido escrito no campo principal", () => {
  it("vai para o Claude como está, e o perfil entra antes dele", () => {
    let d = emptyDraft;
    for (const text of ["c", "corrige ", "corrige o login"]) d = step(d, "livre", "", text, free(""));
    expect(d).toMatchObject({ text: "corrige o login", edited: false, pending: null });
    expect(promptToSend(d, false)).toBe("corrige o login");
    d = step(d, "livre", "investigar", "corrige o login", free(INV));
    expect(d.text).toBe("Investigue.\n\nO que eu quero nesta tarefa: corrige o login");
    expect(step(d, "livre", "", "corrige o login", free("")).text).toBe("corrige o login");
  });

  it("só o perfil, sem pedido: as instruções aparecem, mas não vão sozinhas", () => {
    const d = step(emptyDraft, "livre", "investigar", "", free(INV));
    expect(d.text).toBe("Investigue.");
    expect(promptToSend(d, false)).toBeNull();
    expect(promptToSend(step(d, "livre", "investigar", "corrige", free(INV)), false)).toContain("corrige");
  });

  it("entra na sugestão do card, e trocar o perfil ou o card leva junto", () => {
    const a = step(emptyDraft, "card:PF-1", "", "foque no backend", card("PF-1"));
    expect(a.text).toBe("Leia PF-1.\n\nO que eu quero nesta tarefa: foque no backend");
    expect(step(a, "card:PF-1", "revisar", "foque no backend", card("PF-1", REV)).text).toBe("Leia PF-1.\n\nRevise.\n\nO que eu quero nesta tarefa: foque no backend");
  });

  it("mudar o pedido depois de editar o texto final exige a escolha: senão ele ficaria de fora sem aviso", () => {
    const edited = edit(step(emptyDraft, "card:PF-1", "", "foque no backend", card("PF-1")), "Leia PF-1 e mexa só no frete.");
    const changed = step(edited, "card:PF-1", "", "foque no front", card("PF-1"));
    expect(changed.text).toBe("Leia PF-1 e mexa só no frete.");
    expect(mustChoose(changed)).toBe(true);
    // Mesmo depois de já ter escolhido manter.
    const kept = promptDraft(changed, { type: "keep" });
    expect(mustChoose(kept)).toBe(false);
    expect(mustChoose(step(kept, "card:PF-1", "", "foque no front e no CSS", card("PF-1")))).toBe(true);
    // Voltar ao pedido de antes desfaz a pendência.
    expect(step(changed, "card:PF-1", "", "foque no backend", card("PF-1")).pending).toBeNull();
  });

  it("texto editado para o card A não entra no card B sem escolha", () => {
    const a = edit(step(emptyDraft, "card:PF-1", "", "", card("PF-1")), "Leia PF-1 e mexa só no frete.");
    const cleared = step(a, "livre", "", "", free(""));
    expect(mustChoose(cleared)).toBe(true);
    const b = step(promptDraft(cleared, { type: "keep" }), "card:PF-2", "", "", card("PF-2"));
    expect(b.text).toBe("Leia PF-1 e mexa só no frete.");
    expect(b.pending?.text).toBe("Leia PF-2.");
    expect(mustChoose(b)).toBe(true);
  });

  it("editado até ficar igual à sugestão nova: nada a escolher", () => {
    const a = edit(step(emptyDraft, "card:PF-1", "", "", card("PF-1")), "Leia PF-2.");
    expect(step(a, "card:PF-2", "", "", card("PF-2"))).toMatchObject({ text: "Leia PF-2.", edited: false, pending: null });
  });
});

describe("plano da abertura a partir do rascunho", () => {
  const launch = { model: "opus", effort: null, mode: "default" };
  const jira = planTask("", { kind: "jira", key: "LOJA-876" }, "", { key: "LOJA-876", title: "Frete", body: "Passos", url: "u", kind: "Bug", status: "To Do" });

  it("o texto do editor vai como firstPrompt; apagado, null", () => {
    const d = suggest(emptyDraft, s("jira:LOJA-876", jira.prompt!));
    expect(draftPlan(jira, d, launch)).toMatchObject({ firstPrompt: jira.prompt, launch });
    expect(draftPlan(jira, edit(d, "Só o frete."), launch).firstPrompt).toBe("Só o frete.");
    expect(draftPlan(jira, edit(d, ""), launch).firstPrompt).toBeNull();
    // O plano não leva pedido nem instruções à parte: o texto já tem tudo.
    expect(draftPlan(jira, d, launch).request).toBeUndefined();
    expect(draftPlan(jira, d, launch).profileInstructions).toBeUndefined();
  });

  it("perfil sem origem e sem pedido: abre sem mensagem; com pedido, vai o texto", () => {
    const livre = planTask("Tarefa", null);
    const profiled = suggest(emptyDraft, s("livre", "Investigue.", "", "investigar"));
    expect(draftPlan(livre, profiled, launch).firstPrompt).toBeNull();
    expect(draftPlan(livre, edit(profiled, "Investigue.\n\ncorrige o login"), launch).firstPrompt).toBe("Investigue.\n\ncorrige o login");
    expect(draftPlan(livre, edit(emptyDraft, "corrige o login"), launch).firstPrompt).toBe("corrige o login");
    expect(draftPlan(livre, emptyDraft, launch).firstPrompt).toBeNull();
  });

  it("anexos entram no fim do texto, pelo caminho inteiro", () => {
    const d = suggest(emptyDraft, s("jira:LOJA-876", jira.prompt!));
    const files = ["C:\\Users\\ana\\tela 1.png", "/home/ana/log.txt"];
    expect(draftPlan(jira, d, launch, files).firstPrompt).toBe(`${jira.prompt}\n\n@"C:/Users/ana/tela 1.png" @/home/ana/log.txt`);
    // Sem texto, vão só eles: a pessoa anexou de propósito.
    expect(draftPlan(planTask("Tarefa", null), emptyDraft, launch, files.slice(1)).firstPrompt).toBe("@/home/ana/log.txt");
  });
});
