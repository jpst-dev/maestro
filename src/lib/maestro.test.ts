import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "./mepro";
import { PROJECT_COLORS } from "./projects";
import { findMaestro, maestroLaunch, once, MAESTRO_PROJECT, MAESTRO_PROJECT_ID, maestroPrompt, pddMarkdown, withMaestroContext } from "./maestro";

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
    const p = withMaestroContext("P", "só o meweb", ["anexos/regras.pdf", "anexos/ata reunião.docx"]);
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
