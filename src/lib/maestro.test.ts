import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "./mepro";
import { PROJECT_COLORS } from "./projects";
import { DEFAULT_MAESTRO_TEMPLATE, findMaestro, maestroFirstPrompt, maestroLaunch, maestroTemplateIssues, once, MAESTRO_PROJECT, MAESTRO_PROJECT_ID, maestroPrompt, pddMarkdown, withMaestroContext } from "./maestro";

const mc = (key: string, tipo: string, profundidade: string, paiKey: string, more: Partial<MeproCard>): MeproCard => ({
  key, titulo: null, macro: "PI", tipo, profundidade, status: "To Do", statusCategoria: "todo", responsavelNome: null, paiKey, raizKey: null, ...more,
});

const pi5877 = mc("PI-5877", "Iniciativa", "iniciativa", "PI-5302", { titulo: "Obrigatoriedade", status: "In Development", descricao: "Tornar o FRS obrigatório." });
const h6023 = mc("PI-6023", "Tarefa", "tarefa", "PI-5877", { titulo: "Configurar por nível" });
const t6034 = mc("PI-6034", "Tarefa", "subtarefa", "PI-6023", { titulo: "[meweb] [Backend] FRS", status: "Waiting for Build" });
const h6024 = mc("PI-6024", "Tarefa", "tarefa", "PI-5877", { titulo: "Replicar" });
const aba6034: Session = { id: "a", projectId: "p1", title: "PI-6034 · backend", status: "idle", branch: "feature/PI-6034", cwd: "c", card: { key: "PI-6034", url: "u" } };
const abaComum: Session = { id: "c", projectId: "p1", title: "PI-5877", status: "idle", branch: "x", cwd: "c", card: { key: "PI-5877", url: "u" } };
const maestro5877: Session = { id: "m", projectId: MAESTRO_PROJECT_ID, title: "PI-5877 · Maestro", status: "idle", branch: null, cwd: "d", kind: "maestro", work: { key: "PI-5877", kind: "pdd" } };

describe("maestro", () => {
  it("PDD.md traz descrição, docs, árvore e abas abertas", () => {
    const md = pddMarkdown(pi5877, "doc do PDD", [h6023, t6034, h6024], [aba6034]);
    expect(md).toContain("# PI-5877 · Obrigatoriedade");
    expect(md).toContain("In Development");
    expect(md).toContain("Tornar o FRS obrigatório.");
    expect(md).toContain("doc do PDD");
    expect(md).toMatch(/PI-6023.*\n.*PI-6034 .*Waiting for Build.*aba aberta/);
    expect(md).toContain("PI-6024");
    expect(md).not.toMatch(/PI-6023.*aba aberta/);
  });

  it("primeiro pedido conduz a divisão com uma aprovação só", () => {
    const p = maestroPrompt("PI-5877", null);
    for (const s of ["PDD.md", "contrato.md", "getIssueChildren", "createIssues", "create_task", "base", "where", "não edite código", "uma única aprovação", "add_project", "Time do pai"]) expect(p).toContain(s);
    expect(p).not.toContain("Comece pela história");
    expect(maestroPrompt("PI-5877", "PI-6024")).toContain("Comece pela história PI-6024");
  });

  it("contexto da pessoa vai no fim do primeiro pedido", () => {
    expect(withMaestroContext("P", "  ", [])).toBe("P");
    const p = withMaestroContext("P", "só o meweb", ["anexos/regras.pdf", "anexos/ata reunião.docx"])!;
    expect(p.startsWith("P\n")).toBe(true);
    expect(p).toContain("só o meweb");
    expect(p).toContain('@anexos/regras.pdf @"anexos/ata reunião.docx"');
    expect(withMaestroContext("P", "", ["anexos/a.png"])).toContain("@anexos/a.png");
  });

  it("modelo do maestro: escolhido, senão o padrão do maestro", () => {
    const s = { maestroModel: "fable", maestroEffort: "" };
    expect(maestroLaunch(s)).toEqual({ model: "fable", effort: null, mode: null });
    expect(maestroLaunch(s, { model: "sonnet", effort: "high" })).toEqual({ model: "sonnet", effort: "high", mode: null });
    expect(maestroLaunch({ maestroModel: "", maestroEffort: "" }, { model: "", effort: "" })).toEqual({ model: null, effort: null, mode: null });
  });

  it("acha o maestro do PDD", () => {
    expect(findMaestro([abaComum, maestro5877], "PI-5877")?.id).toBe(maestro5877.id);
    expect(findMaestro([abaComum], "PI-5877")).toBeNull();
    expect(findMaestro([maestro5877], "PI-1")).toBeNull();
  });

  it("projeto interno do maestro", () => {
    expect(MAESTRO_PROJECT).toMatchObject({ id: MAESTRO_PROJECT_ID, name: "Maestro", mono: "MA" });
  });
});

describe("once", () => {
  it("clique duplo enquanto abre roda uma vez só; depois roda de novo", async () => {
    const running = new Map<string, Promise<void>>();
    let calls = 0;
    let finish!: () => void;
    const run = () => {
      calls++;
      return new Promise<void>((r) => (finish = r));
    };
    const a = once(running, "PI-5877", run);
    const b = once(running, "PI-5877", run);
    expect(calls).toBe(1);
    finish();
    await Promise.all([a, b]);
    void once(running, "PI-5877", run);
    expect(calls).toBe(2);
  });
});

describe("aba maestro na barra", () => {
  it("tem sigla neutra, que não se confunde com a cor de nenhum projeto", () => {
    expect(PROJECT_COLORS).not.toContain(MAESTRO_PROJECT.color);
  });
});

/** Texto do primeiro pedido do maestro antes do modelo editável (etapa 3.3): cópia fixa, para a mudança não alterar o que o maestro recebe. */
function fixedPrompt(key: string, focus: string | null): string {
  return [
    `Você é o maestro do PDD ${key} no Maestro: coordena o PDD inteiro (todas as histórias) a partir desta pasta.` +
      (focus ? ` Comece pela história ${focus}, que foi a colada na Nova tarefa.` : ""),
    "",
    "1. Leia o PDD.md desta pasta: descrição, docs, histórias e tarefas com status, e quais já têm aba aberta. Se precisar de mais, leia pelo MCP do ME.PRO (getIssue, getIssueChildren).",
    "2. Descubra os repositórios: list_projects do Maestro, os títulos e descrições das histórias (costumam listar os repositórios) e, se precisar, o código dos projetos (só leitura).",
    "3. Compare com o que já existe e proponha só o que falta, numa tabela com as colunas: história | tarefa ('[repo] [camada] descrição') | repositório | onde (worktree, o padrão, ou main) | base (a branch padrão do remoto, ou a branch de uma tarefa irmã ainda não mergeada) | abrir agora (sim/não). Ponha as tarefas na ordem sugerida (por exemplo backend → gRPC → BFF → front). História nova é do tipo Tarefa, filha do PDD, com a descrição 'Como <papel>, quero <o quê>, para <por quê>' e critérios de aceite.",
    "4. Espere o meu ok. Ele é uma única aprovação: com ele você cria os cards e abre as abas da tabela, sem perguntar card por card.",
    "5. Depois do ok:",
    "   - releia os filhos com getIssueChildren logo antes do createIssues, para não duplicar card (o que já existir, use);",
    "   - crie os cards com createIssues, com o pai certo, eu como responsável e o Time do pai (campo Time no getIssue do pai; sem Time o ME.PRO não deixa mudar o status). Se o createIssues não aceitar o Time, preencha logo depois com updateIssue (fields: time);",
    "   - escreva o contrato.md nesta pasta: flags, APIs e campos combinados entre os repositórios;",
    "   - abra as abas marcadas com create_task: project = o repositório, from = a chave da tarefa, parent = a história, where e base como na tabela, e instructions com o escopo daquele repositório, o que não é com ele e o caminho completo do contrato.md.",
    "",
    "Pergunte sempre, mesmo depois do ok: antes de clonar um repositório novo (add_project), de editar ou cancelar um card que já existe, de mudar o escopo de uma aba filha que está trabalhando e de mudar status de card.",
    "Você pode ler, comparar e escrever nesta pasta. Use send_to_session apenas como coordenador com concessão aplicada nas duas abas e dentro do escopo autorizado. Sem concessão, apresente o aviso aqui.",
    "Regra: não edite código. Você lê os repositórios e escreve só nesta pasta (o PDD.md é do app; o contrato.md e suas notas são seus).",
  ].join("\n");
}

describe("modelo do maestro", () => {
  it("o padrão explica os limites da concessão, com e sem história em foco", () => {
    expect(maestroPrompt("PI-5877", null)).toBe(fixedPrompt("PI-5877", null));
    expect(maestroPrompt("PI-5877", "PI-6024")).toBe(fixedPrompt("PI-5877", "PI-6024"));
    // Sem modelo salvo (ou com ele em branco), vale o padrão: é a restauração.
    expect(maestroPrompt("PI-5877", "PI-6024", null)).toBe(fixedPrompt("PI-5877", "PI-6024"));
    expect(maestroPrompt("PI-5877", null, "  \n")).toBe(fixedPrompt("PI-5877", null));
    expect(maestroPrompt("PI-5877", null, DEFAULT_MAESTRO_TEMPLATE)).toBe(fixedPrompt("PI-5877", null));
    expect(DEFAULT_MAESTRO_TEMPLATE).toContain("{pdd}");
    expect(DEFAULT_MAESTRO_TEMPLATE).toContain("{foco}");
    expect(maestroTemplateIssues(DEFAULT_MAESTRO_TEMPLATE)).toEqual([]);
  });

  it("modelo personalizado troca {pdd} e {foco}; sem história, o trecho de foco some", () => {
    const own = "Coordene o PDD {pdd}. {foco}\nLeia o PDD.md e proponha as tarefas.\n";
    expect(maestroPrompt("PI-1", "PI-2", own)).toBe("Coordene o PDD PI-1. Comece pela história PI-2, que foi a colada na Nova tarefa.\nLeia o PDD.md e proponha as tarefas.");
    expect(maestroPrompt("PI-1", null, own)).toBe("Coordene o PDD PI-1.\nLeia o PDD.md e proponha as tarefas.");
    expect(maestroTemplateIssues(own)).toEqual([]);
  });

  it("variável ausente ou desconhecida é avisada; a desconhecida fica como texto", () => {
    const own = "Coordene este PDD pela {chave}.";
    // Sem {foco}, a história colada não é citada; nada é acrescentado por conta própria.
    expect(maestroPrompt("PI-1", "PI-2", own)).toBe("Coordene este PDD pela {chave}.");
    const issues = maestroTemplateIssues(own).join(" | ");
    expect(issues).toContain("{pdd}");
    expect(issues).toContain("{foco}");
    expect(issues).toContain("PDD.md");
    expect(issues).toContain("{chave}");
    expect(maestroTemplateIssues("PDD {pdd}. {foco} Leia o PDD.md.")).toEqual([]);
  });
});

describe("primeiro pedido do maestro na abertura", () => {
  const refs = ["anexos/regras.pdf", "anexos/ata reunião.docx", "anexos/política de preço.pdf"];

  it("barra lateral e Quadro (sem editor): modelo salvo, ou o padrão", () => {
    expect(maestroFirstPrompt("PI-5877", "PI-6024", { refs: [] })).toBe(fixedPrompt("PI-5877", "PI-6024"));
    expect(maestroFirstPrompt("PI-5877", null, { template: "Coordene {pdd}. {foco}", refs: [] })).toBe("Coordene PI-5877.");
  });

  it("Nova tarefa: o texto do editor vai como está, com cada anexo uma vez no fim", () => {
    const sent = maestroFirstPrompt("PI-5877", null, { template: "Modelo salvo {pdd}", firstPrompt: "Coordene PI-5877.\n\nO front é só o loja-web.", refs: [...refs, "anexos/regras.pdf"] })!;
    expect(sent.startsWith("Coordene PI-5877.\n\nO front é só o loja-web.\n")).toBe(true);
    expect(sent).not.toContain("Modelo salvo");
    // Espaços e acentos: entre aspas, para o Claude Code ler o caminho inteiro.
    expect(sent).toContain('@anexos/regras.pdf @"anexos/ata reunião.docx" @"anexos/política de preço.pdf"');
    expect(sent.split("anexos/regras.pdf")).toHaveLength(2);
    expect(sent.split("Coordene PI-5877.")).toHaveLength(2);
  });

  it("anexo que a pessoa já citou no texto não é repetido", () => {
    const sent = maestroFirstPrompt("PI-1", null, { firstPrompt: "Leia @anexos/regras.pdf primeiro.", refs: ["anexos/regras.pdf", "anexos/a.png"] })!;
    expect(sent.split("@anexos/regras.pdf")).toHaveLength(2);
    expect(sent).toContain("@anexos/a.png");
  });

  it("contexto já escrito no pedido: o cabeçalho não se repete ao entrar os anexos", () => {
    const withContext = withMaestroContext("Coordene PI-1.", "o front é só o loja-web", [])!;
    const sent = maestroFirstPrompt("PI-1", null, { firstPrompt: withContext, refs: ["anexos/a.png"] })!;
    expect(sent.split("Contexto que eu trouxe para este PDD")).toHaveLength(2);
    expect(sent).toContain("o front é só o loja-web");
    expect(sent.endsWith("Arquivos anexados (cópias na pasta anexos/ desta pasta):\n@anexos/a.png")).toBe(true);
  });

  it("anexo com nome parecido com um já citado ainda entra", () => {
    const sent = maestroFirstPrompt("PI-1", null, { firstPrompt: "Leia @anexos/ata.docx primeiro.", refs: ["anexos/ata.doc", "anexos/ata.docx"] })!;
    expect(sent).toContain("\n@anexos/ata.doc");
    expect(sent.split("@anexos/ata.docx")).toHaveLength(2);
    // Citado no fim da frase, com ponto: conta como citado.
    expect(maestroFirstPrompt("PI-1", null, { firstPrompt: "Veja @anexos/a.png.", refs: ["anexos/a.png"] })).toBe("Veja @anexos/a.png.");
  });

  it("texto vazio: nada é enviado, nem uma mensagem só com os anexos", () => {
    expect(maestroFirstPrompt("PI-1", null, { firstPrompt: null, refs })).toBeNull();
    expect(maestroFirstPrompt("PI-1", null, { firstPrompt: "  \n", refs })).toBeNull();
    expect(withMaestroContext(null, "", refs)).toBeNull();
    expect(withMaestroContext("  ", "contexto", [])).toBeNull();
  });

  it("falha na cópia dos anexos (nenhuma referência): o texto vai sem a seção de anexos", () => {
    expect(maestroFirstPrompt("PI-1", null, { firstPrompt: "Coordene PI-1.", refs: [] })).toBe("Coordene PI-1.");
  });
});
