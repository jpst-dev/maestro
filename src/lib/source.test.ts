import { describe, expect, it } from "vitest";
import { cardUrl, DEFAULT_TEMPLATES, fillTemplate, parseSource, planTask, reuseTarget, withRequest, withTemplate } from "./source";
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

  it("o texto padrão de cada origem só usa variáveis conhecidas", () => {
    const known: Record<string, string[]> = { card: ["chave", "titulo"], jira: ["chave", "titulo"], issue: ["numero", "titulo"], link: ["url"] };
    for (const [o, text] of Object.entries(DEFAULT_TEMPLATES)) {
      for (const [, v] of text.matchAll(/\{(\w+)\}/g)) expect(known[o]).toContain(v);
    }
  });
});
