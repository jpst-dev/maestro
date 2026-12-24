import { describe, expect, it } from "vitest";
import { paletteItems, type PaletteInput } from "./palette";
import type { TaskItem } from "./taskList";

const project = { id: "p", name: "loja-web", path: "/p", color: "#88f", mono: "LW" };
const task = (id: string, over: { title?: string; key?: string | null; situation?: string; branch?: string; label?: string; brief?: string; action?: string } = {}) => ({
  id, title: over.title ?? id, key: over.key ?? null, project, steps: [], stage: "code", origin: null,
  session: { id, title: id, projectId: "p", cwd: "x", status: "idle", branch: over.branch ?? null },
  state: { situation: over.situation ?? "idle", tone: "calm", icon: "ready", label: over.label ?? "Pronta", brief: over.brief ?? "Pronta" },
  action: over.action ? { kind: "ask", label: over.action } : null,
}) as unknown as TaskItem;
const ACTIONS: PaletteInput["actions"] = [
  { id: "new", label: "Nova tarefa" }, { id: "inbox", label: "Precisa de você" }, { id: "tasks", label: "Tarefas" },
  { id: "settings", label: "Configurações" }, { id: "prompts", label: "Configurações: Prompts", quiet: true }, { id: "theme-noite", label: "Tema Noite", quiet: true },
];
const find = (query: string, over: Partial<PaletteInput> = {}) => paletteItems({ query, tasks: [], pdds: [], reviews: [], links: [], cards: [], source: null, actions: ACTIONS, ...over });
const names = (query: string, over?: Partial<PaletteInput>) => find(query, over).map((x) => x.label);

describe("busca do Ctrl+K", () => {
  it("vazia, mostra até quatro tarefas que precisam de você e as ações principais", () => {
    const tasks = [...["a", "b", "c", "d", "e"].map((id) => task(id, { situation: "you", key: "PF-1", brief: "Pede resposta" })), task("quieta")];
    const items = find("", { tasks });
    expect(items.slice(0, 4).map((x) => [x.kind, x.label, x.note])).toEqual(["a", "b", "c", "d"].map((id) => ["task", id, "Pede resposta · PF-1 · loja-web"]));
    expect(items.slice(4).map((x) => x.label)).toEqual(["Nova tarefa", "Precisa de você", "Tarefas", "Configurações"]);
  });

  it("acha a tarefa pelo título sem acento, card, branch, MR e projeto", () => {
    const tasks = [task("a", { title: "Cálculo de frete", key: "PF-12", branch: "feature/PF-12" }), task("b", { title: "Outra" })];
    const links = [{ id: "mr:a", kind: "mr" as const, task: "a", label: "Abrir MR !418 no GitLab", words: "!418" }];
    for (const q of ["calculo", "pf-12", "feature/pf", "!418", "loja frete"]) expect(find(q, { tasks, links })[0], q).toMatchObject({ kind: "task", id: "a", note: "PF-12 · loja-web" });
    expect(find("calculo", { tasks })).toHaveLength(1);
  });

  it("depois da tarefa, abre o MR e o card dela lá fora", () => {
    const tasks = [task("a", { title: "Frete", key: "PF-12" })];
    const links = [{ id: "mr:a", kind: "mr" as const, task: "a", label: "Abrir MR !418 no GitLab", words: "!418" }, { id: "card:a", kind: "card" as const, task: "a", label: "Abrir PF-12 no ME.PRO", words: "" }];
    expect(names("frete", { tasks, links })).toEqual(["Frete", "Abrir MR !418 no GitLab", "Abrir PF-12 no ME.PRO"]);
    expect(find("", { tasks, links }).some((x) => x.kind === "mr" || x.kind === "card")).toBe(false);
  });

  it("card colado que ninguém abriu vira a primeira linha, com o título quando já é conhecido", () => {
    const source = { kind: "card" as const, key: "PI-77" };
    expect(find("PI-77", { source })[0]).toEqual({ kind: "new", id: "PI-77", label: "Abrir tarefa de PI-77", note: "" });
    const cards = [{ key: "PI-77", title: "Filtro por filial", note: "To Do" }];
    expect(find("PI-77", { source, cards })).toEqual([{ kind: "new", id: "PI-77", label: "Abrir tarefa de PI-77: Filtro por filial", note: "To Do" }]);
  });

  it("link de um card que já tem tarefa ou PDD leva até ele, sem oferecer outra", () => {
    const query = "https://mepro.exemplo/PF-12";
    expect(find(query, { source: { kind: "card", key: "PF-12" }, tasks: [task("a", { title: "Frete", key: "PF-12" })] })).toMatchObject([{ kind: "task", id: "a" }]);
    expect(find(query, { source: { kind: "card", key: "PI-9" }, pdds: [{ id: "m", key: "PI-9", title: "Alçada" }] })).toMatchObject([{ kind: "pdd", id: "m", label: "Alçada", note: "PDD PI-9" }]);
  });

  it("chave ainda pela metade mostra primeiro as tarefas que casam", () => {
    const items = find("PF-1", { source: { kind: "card", key: "PF-1" }, tasks: [task("a", { title: "Frete", key: "PF-12" })] });
    expect(items.map((x) => x.kind)).toEqual(["task", "new"]);
  });

  it("issue e link também abrem uma tarefa", () => {
    expect(find("#12", { source: { kind: "issue", number: 12 } })[0]).toMatchObject({ kind: "new", id: "#12", label: "Abrir tarefa da issue #12" });
    const url = "https://exemplo.com/a";
    expect(find(url, { source: { kind: "link", url } })[0]).toMatchObject({ kind: "new", id: url, label: "Abrir tarefa deste link" });
  });

  it("acha o meu card sem tarefa, o PDD e a revisão de colega", () => {
    expect(find("filial", { cards: [{ key: "PI-77", title: "Filtro por filial", note: "To Do" }] })).toMatchObject([{ kind: "new", id: "PI-77" }]);
    expect(find("pdd alcada", { pdds: [{ id: "m", key: "PI-9", title: "Alçada" }] })).toMatchObject([{ kind: "pdd", id: "m" }]);
    const reviews = [{ id: "r", iid: 7, title: "Troca o cache", author: "Marina", projectName: "api" }];
    for (const q of ["marina", "!7", "revisar cache"]) expect(find(q, { reviews }), q).toEqual([{ kind: "review", id: "r", label: "Troca o cache", note: "Revisar !7 · Marina" }]);
  });

  it("ações entram pelo nome, e as que só aparecem na busca ficam fora da lista vazia", () => {
    expect(names("tema")).toEqual(["Tema Noite"]);
    expect(names("prompts")).toEqual(["Configurações: Prompts"]);
    expect(names("nada disso")).toEqual([]);
  });

  it("no máximo doze linhas, e muitas tarefas não escondem a ação", () => {
    const tasks = Array.from({ length: 30 }, (_, i) => task(`t${i}`, { title: `Tema ${i}` }));
    const items = find("tema", { tasks });
    expect(items).toHaveLength(8);
    expect(items[7]).toMatchObject({ kind: "action", id: "theme-noite" });
    const links = tasks.map((t) => ({ id: `mr:${t.id}`, kind: "mr" as const, task: t.id, label: "Abrir", words: "" }));
    expect(find("tema", { tasks, links })).toHaveLength(12);
  });
});
