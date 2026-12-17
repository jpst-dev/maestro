import { describe, expect, it } from "vitest";
import { cardUrl, DEFAULT_TEMPLATES, defaultTemplate, fillTemplate, TEMPLATE_VARS, unknownVars, firstMessage, issueContext, parseSource, planTask, reuseTarget, TEMPLATE_ORIGINS, withRequest, withTemplate } from "./source";
import { ME_MEPRO_URL } from "./edition";

/** Como no ME.Maestro: ME.PRO configurado. */
const me = { meproUrl: ME_MEPRO_URL };

const branches = ["main", "develop", "feature/PF-77-relatorio", "origin/feature/PI-9-api", "origin/main"];

describe("parseSource", () => {
  it("vazio é opcional", () => {
    expect(parseSource("  ", branches)).toBeNull();
  });
  it("reconhece chave e link de card do ME.PRO", () => {
    expect(parseSource("pf-123", branches, me)).toEqual({ kind: "card", key: "PF-123" });
    expect(parseSource("MW-91140", branches, me)).toEqual({ kind: "card", key: "MW-91140" });
    expect(parseSource("PF-MW-91140", branches, me)).toEqual({ kind: "card", key: "PF-MW-91140" });
    expect(parseSource("https://me.pro.mercadoe.rocks/pi-45/", branches, me)).toEqual({ kind: "card", key: "PI-45" });
    expect(parseSource("https://outro.site/pi-45", branches, me)).toEqual({ kind: "link", url: "https://outro.site/pi-45" });
  });
  it("reconhece issue do Jira por link ou, se configurado, pela chave", () => {
    const jira = { ...me, jiraUrl: "https://acme.atlassian.net" };
    expect(parseSource("https://acme.atlassian.net/browse/app-7", branches, jira)).toEqual({ kind: "jira", key: "APP-7" });
    expect(parseSource("https://acme.atlassian.net/jira/software/projects/APP/boards/1?selectedIssue=APP-9", branches, jira)).toEqual({
      kind: "jira",
      key: "APP-9",
    });
    expect(parseSource("APP-7", branches, jira)).toEqual({ kind: "card", key: "APP-7" });
    expect(parseSource("APP-7", branches, { ...jira, keys: "jira" })).toEqual({ kind: "jira", key: "APP-7" });
  });
  it("reconhece link de issue do GitHub e do GitLab", () => {
    expect(parseSource("https://github.com/jp/app/issues/12", branches)).toEqual({ kind: "issue", number: 12 });
    expect(parseSource("https://gitlab.miisy.me/g/r/-/issues/3", branches)).toEqual({ kind: "issue", number: 3 });
  });
  it("reconhece branch existente, local ou remota", () => {
    expect(parseSource("develop", branches)).toEqual({ kind: "branch", branch: "develop" });
    expect(parseSource("feature/PI-9-api", branches)).toEqual({ kind: "branch", branch: "origin/feature/PI-9-api" });
  });
  it("sem ME.PRO configurado (Maestro pessoal), chave solta vai para o Jira ou vira nome", () => {
    expect(parseSource("PF-123", branches, { meproUrl: "" })).toEqual({ kind: "name", text: "PF-123" });
    expect(parseSource("APP-7", branches, { meproUrl: "", jiraUrl: "https://acme.atlassian.net" })).toEqual({ kind: "jira", key: "APP-7" });
    expect(parseSource("https://me.pro.mercadoe.rocks/pi-45", branches, { meproUrl: "" })).toEqual({ kind: "link", url: "https://me.pro.mercadoe.rocks/pi-45" });
  });
  it("chave solta do Jira sem Jira configurado vai para o ME.PRO", () => {
    expect(parseSource("PF-123", branches, { ...me, keys: "jira" })).toEqual({ kind: "card", key: "PF-123" });
  });
  it("issue e texto livre", () => {
    expect(parseSource("#42", branches)).toEqual({ kind: "issue", number: 42 });
    expect(parseSource("Corrigir login", branches)).toEqual({ kind: "name", text: "Corrigir login" });
  });
});

describe("planTask", () => {
  it("card: branch no padrão da empresa e pedido para ler o card", () => {
    const p = planTask("Login SSO", { kind: "card", key: "PF-123" }, ME_MEPRO_URL);
    expect(p.title).toBe("PF-123 · Login SSO");
    expect(p.branch).toBe("feature/PF-123");
    expect(p.dirName).toBe("PF-123");
    expect(p.existingBranch).toBe(false);
    expect(p.prompt).toContain("card PF-123");
    expect(p.prompt).toContain("[TIME] ME.PRO PF-123 - Tempo HHhMM - descrição");
    expect(p.prompt).toContain("commit_info");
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
  it("Jira: com a issue lida, o título vira o nome e o texto vai no contexto", () => {
    const details = { key: "APP-7", title: "Login com SSO", body: "Passos", url: "https://acme.atlassian.net/browse/APP-7", kind: "Bug", status: "To Do" };
    const p = planTask("", { kind: "jira", key: "APP-7" }, undefined, details);
    expect(p).toMatchObject({ title: "APP-7 · Login com SSO", branch: "feature/APP-7-login-com-sso" });
    expect(p.card).toEqual({ key: "APP-7", url: details.url, tracker: "jira" });
    expect(p.context).toContain("Passos");
    expect(p.context).toContain("Bug · To Do");
    expect(p.prompt).toContain("Leia o texto dela");
    const semDetalhes = planTask("", { kind: "jira", key: "APP-7" });
    expect(semDetalhes).toMatchObject({ title: "APP-7", context: null, card: null });
    expect(semDetalhes.prompt).toContain("MCP do Jira");
  });
  it("issue do repositório lida vira o nome da tarefa", () => {
    const details = { key: "#12", title: "Quebra no Safari", body: "", url: "u", kind: null, status: "open" };
    const p = planTask("", { kind: "issue", number: 12 }, undefined, details);
    expect(p).toMatchObject({ title: "Quebra no Safari", branch: "issue-12-quebra-no-safari" });
    expect(p.context).toContain("(sem descrição)");
    expect(p.prompt).toContain("Closes #12");
  });
  it("issue pede para ler a issue", () => {
    expect(planTask("", { kind: "issue", number: 7 }).prompt).toContain("issue #7");
  });
  it("endereço do ME.PRO configurável", () => {
    expect(cardUrl("PF-1", "https://mepro.exemplo.com/")).toBe("https://mepro.exemplo.com/pf-1");
  });
});

describe("reuseTarget", () => {
  const nova = { kind: "new-worktree", dirName: "PI-1", branch: "feature/PI-1", existing: false } as const;
  it("usa a worktree que já está na branch", () => {
    expect(reuseTarget(nova, [], [{ path: "C:/wt/PI-1", branch: "feature/PI-1", main: false }])).toEqual({ kind: "existing", path: "C:/wt/PI-1", branch: "feature/PI-1" });
    // A pasta principal na mesma branch não conta: abre outra worktree.
    expect(reuseTarget(nova, ["feature/PI-1"], [{ path: "C:/repo", branch: "feature/PI-1", main: true }])).toMatchObject({ kind: "new-worktree", existing: true });
  });
  it("abre a branch local ou só remota sem criar outra", () => {
    expect(reuseTarget(nova, ["feature/PI-1"], [])).toMatchObject({ kind: "new-worktree", existing: true });
    expect(reuseTarget(nova, ["origin/feature/PI-1"], [])).toMatchObject({ kind: "new-worktree", existing: true, branch: "feature/PI-1" });
  });
  it("branch nova continua nova; outros alvos não mudam", () => {
    expect(reuseTarget(nova, ["main"], [])).toEqual(nova);
    expect(reuseTarget({ kind: "main" }, ["feature/PI-1"], [])).toEqual({ kind: "main" });
  });
});

describe("withRequest", () => {
  it("sem origem, o pedido é o prompt", () => {
    expect(withRequest(null, "  corrige o login  ")).toBe("corrige o login");
  });
  it("com origem, o pedido vai depois da leitura do card", () => {
    expect(withRequest("Leia o card PI-1.", "foque no backend")).toBe("Leia o card PI-1.\n\nO que eu quero nesta tarefa: foque no backend");
  });
  it("pedido vazio não muda nada", () => {
    expect(withRequest("Leia o card PI-1.", "   ")).toBe("Leia o card PI-1.");
    expect(withRequest(null, "")).toBeNull();
  });
});

describe("firstMessage (o que vai para o Claude ao abrir)", () => {
  const details = { key: "LOJA-876", title: "Frete em dobro", body: "Passos…", url: "https://jira/browse/LOJA-876", kind: "Bug", status: "To Do" };
  const jira = planTask("", { kind: "jira", key: "LOJA-876" }, "", details);

  it("sem firstPrompt, monta como antes (MCP, quadro): origem, perfil e pedido", () => {
    const m = firstMessage({ ...jira, request: "foque no backend", profileInstructions: "Investigue." });
    expect(m.prompt).toBe(`${jira.prompt}\n\nInvestigue.\n\nO que eu quero nesta tarefa: foque no backend`);
    expect(m.context).toBe(issueContext(details, "Jira"));
    expect(firstMessage(planTask("Login", null))).toEqual({ prompt: null, context: null });
  });

  it("texto explícito prevalece sobre template, perfil e pedido, sem duplicar nada", () => {
    const edited = `${jira.prompt}\n\nInvestigue só o frete.\n\nO que eu quero nesta tarefa: foque no backend`;
    const m = firstMessage({ ...jira, request: "foque no backend", profileInstructions: "Investigue.", firstPrompt: edited });
    expect(m.prompt).toBe(edited);
    expect(m.prompt!.split("foque no backend")).toHaveLength(2);
    expect(m.prompt!.split("Vamos trabalhar na issue")).toHaveLength(2);
    expect(m.prompt).not.toContain("Investigue.\n");
    // A issue lida continua indo no arquivo de contexto.
    expect(m.context).toBe(jira.context);
  });

  it("pedido apagado numa issue com descrição: nenhum envio, nem a referência ao arquivo", () => {
    expect(firstMessage({ ...jira, request: "x", profileInstructions: "Investigue.", firstPrompt: null })).toEqual({ prompt: null, context: null });
    expect(firstMessage({ ...jira, firstPrompt: "  \n " })).toEqual({ prompt: null, context: null });
  });

  it("mantém as quebras de linha do texto editado", () => {
    expect(firstMessage({ ...planTask("Login", null), firstPrompt: "linha 1\n\n  linha 2\n" }).prompt).toBe("linha 1\n\n  linha 2");
  });
});

describe("modelos do primeiro pedido", () => {
  it("troca as variáveis e some com o parêntese vazio", () => {
    expect(fillTemplate("Card {chave} ({titulo}). {nada}", { chave: "PF-1", titulo: "" })).toBe("Card PF-1. {nada}");
    expect(fillTemplate("Card {chave} ({titulo})", { chave: "PF-1", titulo: "Login" })).toBe("Card PF-1 (Login)");
  });

  it("usa o modelo só da origem personalizada", () => {
    const card = planTask("Login", { kind: "card", key: "PF-1" });
    const own = withTemplate(card, "Login", { kind: "card", key: "PF-1" }, { card: "Faça o card {chave}: {titulo}" });
    expect(own.prompt).toBe("Faça o card PF-1: Login");
    expect(own.branch).toBe(card.branch);
    // Jira sem modelo: segue o padrão.
    const jira = planTask("", { kind: "jira", key: "APP-7" });
    expect(withTemplate(jira, "", { kind: "jira", key: "APP-7" }, { card: "x" }).prompt).toBe(jira.prompt);
    // Modelo em branco vale como padrão.
    expect(withTemplate(card, "Login", { kind: "card", key: "PF-1" }, { card: "  \n" }).prompt).toBe(card.prompt);
  });

  it("issue e link têm as suas variáveis, branch não tem modelo", () => {
    expect(withTemplate(planTask("", { kind: "issue", number: 12 }), "", { kind: "issue", number: 12 }, { issue: "Issue #{numero}" }).prompt).toBe("Issue #12");
    expect(withTemplate(planTask("", { kind: "link", url: "https://x.dev/a" }), "", { kind: "link", url: "https://x.dev/a" }, { link: "Leia {url}" }).prompt).toBe("Leia https://x.dev/a");
    const br = planTask("", { kind: "branch", branch: "feature/x" });
    expect(withTemplate(br, "", { kind: "branch", branch: "feature/x" }, { card: "x" })).toBe(br);
  });

  it("parênteses do título e do texto ficam; só some o da variável vazia", () => {
    expect(fillTemplate("Card {chave} ({titulo})", { chave: "PF-1", titulo: "Corrigir foo()" })).toBe("Card PF-1 (Corrigir foo())");
    expect(fillTemplate("Chame init() no card {chave} ({titulo}).", { chave: "PF-1", titulo: "" })).toBe("Chame init() no card PF-1.");
    // O valor não é expandido de novo.
    expect(fillTemplate("({titulo})", { titulo: "{chave}", chave: "X" })).toBe("({chave})");
  });

  it("o padrão exibido é exatamente o que o app gera, com e sem a issue lida", () => {
    const jira = { key: "APP-7", title: "Login com SSO", body: "Passos", url: "u", kind: "Bug", status: "To Do" };
    const issue = { key: "#12", title: "Quebra no Safari", body: "", url: "u", kind: null, status: "open" };
    // Textos de hoje, fixados: alinhar o padrão não muda o que as tarefas recebem.
    expect(planTask("", { kind: "jira", key: "APP-7" }, "", jira).prompt).toBe(
      "Vamos trabalhar na issue APP-7 do Jira (Login com SSO). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto. Não altere código antes de eu confirmar. Use a chave APP-7 nos commits e no título do PR.",
    );
    expect(planTask("", { kind: "jira", key: "APP-7" }, "").prompt).toBe(
      "Vamos trabalhar na issue APP-7 do Jira. Leia a issue (pelo MCP do Jira, se houver) e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. Use a chave APP-7 nos commits e no título do PR.",
    );
    expect(planTask("", { kind: "issue", number: 12 }, "", issue).prompt).toBe(
      "Vamos trabalhar na issue #12 deste repositório (Quebra no Safari). Leia o texto dela e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código. No PR, referencie a issue (Closes #12).",
    );
    expect(planTask("", { kind: "issue", number: 12 }, "").prompt).toBe(
      "Vamos trabalhar na issue #12 deste repositório. Leia a issue (gh ou glab, conforme o remoto) e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.",
    );
    expect(planTask("Login", { kind: "card", key: "PF-1" }, "").prompt).toBe(
      'Vamos trabalhar no card PF-1 do ME.PRO (Login). Leia o card pelo MCP do ME.PRO (getIssue; vínculos e filhos se ajudarem) e me traga um resumo do que precisa ser feito e um plano curto. Não altere código nem o status do card antes de eu confirmar. Nos commits, use a mensagem no formato "[TIME] ME.PRO PF-1 - Tempo HHhMM - descrição": pegue o começo pronto (sigla do time e tempo trabalhado) com a ferramenta commit_info do MCP do Maestro (claude-workspace) e confirme o tempo comigo.',
    );
    expect(planTask("", { kind: "card", key: "PF-1" }, "").prompt).toContain("Vamos trabalhar no card PF-1 do ME.PRO. Leia o card");
    expect(planTask("", { kind: "link", url: "https://x.dev/a" }, "").prompt).toBe(
      "Vamos trabalhar a partir deste link: https://x.dev/a. Leia o conteúdo e me traga um resumo do que precisa ser feito e um plano curto antes de mudar código.",
    );
    // E o padrão que as Configurações mostram gera esses mesmos textos.
    expect(fillTemplate(defaultTemplate("jira"), { chave: "APP-7", titulo: "Login com SSO" })).toBe(planTask("", { kind: "jira", key: "APP-7" }, "", jira).prompt);
    expect(fillTemplate(defaultTemplate("jira", false), { chave: "APP-7", titulo: "" })).toBe(planTask("", { kind: "jira", key: "APP-7" }, "").prompt);
    expect(fillTemplate(defaultTemplate("issue"), { numero: "12", titulo: "Quebra no Safari" })).toBe(planTask("", { kind: "issue", number: 12 }, "", issue).prompt);
    expect(fillTemplate(defaultTemplate("issue", false), { numero: "12", titulo: "" })).toBe(planTask("", { kind: "issue", number: 12 }, "").prompt);
    expect(fillTemplate(defaultTemplate("card"), { chave: "PF-1", titulo: "Login" })).toBe(planTask("Login", { kind: "card", key: "PF-1" }, "").prompt);
    expect(fillTemplate(defaultTemplate("link"), { url: "https://x.dev/a" })).toBe(planTask("", { kind: "link", url: "https://x.dev/a" }, "").prompt);
    // Card e link não têm variante sem leitura.
    expect(defaultTemplate("card", false)).toBe(DEFAULT_TEMPLATES.card);
    expect(defaultTemplate("link", false)).toBe(DEFAULT_TEMPLATES.link);
  });

  it("variável desconhecida é avisada e fica como texto", () => {
    expect(unknownVars("jira", "Leia {chave} ({titulo}) em {url} e {numero}. {url}")).toEqual(["url", "numero"]);
    expect(unknownVars("link", "Leia {url}")).toEqual([]);
    expect(unknownVars("issue", "#{numero} {titulo} {chave}")).toEqual(["chave"]);
    expect(TEMPLATE_VARS.card).toEqual(["chave", "titulo"]);
    const plan = withTemplate(planTask("", { kind: "link", url: "https://x.dev/a" }), "", { kind: "link", url: "https://x.dev/a" }, { link: "Leia {url} do {cliente}" });
    expect(plan.prompt).toBe("Leia https://x.dev/a do {cliente}");
  });

  it("o texto padrão de cada origem só usa variáveis conhecidas", () => {
    for (const o of TEMPLATE_ORIGINS) for (const read of [true, false]) expect(unknownVars(o, defaultTemplate(o, read))).toEqual([]);
  });
});
