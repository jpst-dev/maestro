import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { MeproCard } from "./mepro";
import type { Step } from "./deliverySteps";
import { citeTask, columnsFor, filterPdd, marksOf, nextSteps, pddPage, storyRequest, trackOf } from "./pddPage";
import type { OpenRequest } from "./permissions";
import { taskItems, type TaskItem } from "./taskList";
import { taskState } from "./taskState";
import { groupByWork } from "./work";

const card = (key: string, paiKey: string | null, titulo: string, statusCategoria = "todo") => ({ key, paiKey, titulo, status: statusCategoria === "done" ? "Done" : "To Do", statusCategoria }) as MeproCard;
const tree = [
  card("PI-2", "PI-1", "Configurar os níveis", "in_progress"), card("PI-21", "PI-2", "[loja] Tela de níveis", "in_progress"), card("PI-22", "PI-2", "[api] Cadastro"),
  card("PI-3", "PI-1", "Replicar para as filiais"), card("PI-4", "PI-1", "Relatório antigo", "done"), card("PI-41", "PI-4", "[api] Relatório", "done"),
];
const tab = (id: string, key: string | null, over: Partial<Session> = {}): Session => ({
  id, projectId: "p", title: id, status: "idle", branch: `feature/${id}`, cwd: "x", card: key ? { key, url: "" } : null, parent: "PI-1", work: { key: "PI-1", kind: "pdd" }, ...over,
});
const steps = (at: number, state: Step["state"], ids: Step["id"][] = ["code", "mr", "ci", "review", "merge", "qa"]): Step[] =>
  ids.map((id, i) => ({ id, label: id, state: i < at ? "done" : i === at ? state : "todo" }));

function page(sessions: Session[], track: Record<string, Step[]> = {}) {
  const stepsOf = (s: Session) => track[s.id] ?? [];
  const group = groupByWork(sessions, {}, { "PI-1": tree }, false).pdds[0] ?? null;
  return pddPage(group, taskItems({ sessions: sessions.filter((s) => s.kind !== "maestro"), projects: [], cards: {}, states: {}, decisions: [], stepsOf, stateOf: (s) => taskState({ session: s, steps: stepsOf(s) }) }));
}
const maestro = tab("m", null, { kind: "maestro" });

describe("página do PDD", () => {
  it("mostra todas as histórias, com o que está aberto e o que falta abrir", () => {
    const p = page([maestro, tab("a", "PI-21", { status: "working" })]);
    expect(p.stories.map((h) => [h.key, h.title, h.items.map((t) => t.id), h.todo.map((c) => c.key), `${h.done}/${h.total}`])).toEqual([
      ["PI-2", "Configurar os níveis", ["a"], ["PI-22"], "0/2"],
      ["PI-3", "Replicar para as filiais", [], [], "0/0"],
      ["PI-4", "Relatório antigo", [], [], "1/1"],
    ]);
    // História sem nenhuma tarefa: falta dividir, não abrir.
    expect(p.stories.map((h) => h.split)).toEqual([false, true, false]);
    expect(p).toMatchObject({ tasks: 1, open: 1, work: 1, you: 0 });
  });

  it("tarefa do PDD sem história fica no fim, sem sumir", () => {
    const p = page([maestro, tab("solta", null)]);
    expect(p.stories[p.stories.length - 1]).toMatchObject({ key: null, title: "Fora das histórias", items: [{ id: "solta" }] });
    expect(p.tasks).toBe(1);
  });

  it("sem a leitura do ME.PRO ainda mostra as tarefas abertas", () => {
    expect(pddPage(null, []).stories).toEqual([]);
  });

  it("o pedido ao maestro diz a história e as tarefas", () => {
    const [levels, branches] = page([maestro, tab("a", "PI-21")]).stories;
    expect(storyRequest(levels)).toBe("Abra a tarefa que falta da história PI-2 (Configurar os níveis): PI-22 [api] Cadastro.");
    expect(storyRequest(branches)).toBe("Divida a história PI-3 (Replicar para as filiais) em tarefas. Mostre a tabela antes de criar os cards.");
    expect(storyRequest({ ...levels, todo: [{ key: "PI-8", title: "Um" }, { key: "PI-9", title: "Dois" }] })).toBe("Abra as tarefas que faltam da história PI-2 (Configurar os níveis): PI-8 Um; PI-9 Dois.");
  });
});

describe("andamento", () => {
  it("as colunas seguem a entrega da edição", () => {
    expect(columnsFor(true, "MR").map((c) => c.label)).toEqual(["Código", "MR", "CI", "Revisão", "Merge", "QA"]);
    expect(columnsFor(false, "PR").map((c) => c.label)).toEqual(["Código", "PR", "CI", "Revisão", "Merge"]);
  });

  it("a nota fica na etapa em que a tarefa está, e o texto troca de lado depois do meio", () => {
    const p = page([maestro, tab("a", "PI-21"), tab("b", null), tab("c", null)], { a: steps(2, "run"), b: steps(4, "now"), c: steps(6, "done") });
    const all = p.stories.flatMap((h) => h.items);
    const of = (id: string) => trackOf(all.find((t) => t.id === id)!, 6);
    expect(of("a")).toMatchObject({ at: 2, left: false, state: "run" });
    expect(of("b")).toMatchObject({ at: 4, left: true });
    // Tudo entregue: a nota fica na última coluna.
    expect(of("c")).toMatchObject({ at: 5, left: true, state: "done" });
  });

  it("com dois motivos, a nota fica na etapa do que está escrito", () => {
    const both = steps(2, "you");
    both[3] = { ...both[3], state: "you", tone: "talk" };
    const [item] = page([maestro, tab("a", null)], { a: both }).stories.flatMap((h) => h.items);
    const row = (kind: string) => ({ ...item, row: { reasons: [{ kind }] } }) as unknown as typeof item;
    expect(trackOf(row("review"), 6).at).toBe(3);
    expect(trackOf(row("ci"), 6).at).toBe(2);
    expect(trackOf(row("conflict"), 6).at).toBe(4);
    // O pedido do agente não é de uma etapa: fica onde a tarefa está.
    expect(trackOf(row("input"), 6).at).toBe(2);
  });

  it("sem branch ainda, a tarefa está no Código", () => {
    const [item] = page([maestro, tab("a", null, { branch: null })]).stories.flatMap((h) => h.items);
    expect(trackOf(item, 6)).toMatchObject({ at: 0, left: false });
  });

  it("trabalhando, o texto é o que o agente está fazendo", () => {
    const [item] = page([maestro, tab("a", null, { status: "working", summary: "Escrevendo o teste do rateio" })]).stories.flatMap((h) => h.items);
    expect(trackOf(item, 6).said).toBe("Escrevendo o teste do rateio");
  });
});

describe("filtros e próximos passos", () => {
  const project = (id: string, name: string) => ({ id, name, path: id, mono: "X", color: "#888" });
  const tree = [
    card("PI-6023", "PI-5877", "Alçada por nível"), card("PI-6034", "PI-6023", "[meweb] [Backend] FRS por nível"), card("PI-6037", "PI-6023", "[prefs] [BFF] FRS por nível"),
    card("PI-6024", "PI-5877", "Preferências do comprador"), card("PI-6042", "PI-6024", "Validar o limite"),
    card("PI-6025", "PI-5877", "Replicar para filiais"),
  ];
  const pdd = (id: string, key: string | null, story: string, over: Partial<Session> = {}) => tab(id, key, { parent: story, work: { key: "PI-5877", kind: "pdd" }, ...over });
  const sessions = [
    pdd("r6", "PI-6034", "PI-6023", { status: "working", title: "[Backend] FRS por nível" }),
    pdd("r7", "PI-6037", "PI-6023", { status: "input", title: "[BFF] FRS por nível", projectId: "prefs" }),
    pdd("r3", "PI-6024", "PI-6024", { title: "Cadastro" }),
  ];
  const stepsOf = () => steps(0, "now");
  const group = groupByWork(sessions, {}, { "PI-5877": tree }, false).pdds[0];
  const row = (s: Session) => ({ sessionId: s.id, session: s, target: "chat", group: 0, reasons: [{ kind: "input", key: "input", label: "Claude aguarda resposta", action: "", target: "chat" }] }) as const;
  const asking = { ...row(sessions[1]), reasons: [...row(sessions[1]).reasons] };
  const page = pddPage(group, taskItems({
    sessions, projects: [project("p", "meweb"), project("prefs", "prefs")], cards: {}, states: {}, decisions: [asking], stepsOf,
    stateOf: (s) => taskState({ session: s, steps: stepsOf(), decision: s.id === "r7" ? asking : undefined }),
  }));

  it("o próximo passo é abrir o que falta ou dividir a história vazia", () => {
    expect(nextSteps(page).map(({ story, said, action }) => [story.key, said, action])).toEqual([
      ["PI-6024", "1 tarefa sem sessão", "Abrir"], ["PI-6025", "Sem tarefas", "Dividir"],
    ]);
  });

  it("o que espera a pessoa segue a ordem da fila, não a das histórias", () => {
    const first = { ...row(sessions[2]), reasons: [...row(sessions[2]).reasons] };
    const queue = [first, asking];
    const queued = pddPage(group, taskItems({
      sessions, projects: [], cards: {}, states: {}, decisions: queue, stepsOf, stateOf: (s) => taskState({ session: s, steps: stepsOf(), decision: queue.find((r) => r.sessionId === s.id) }),
    }));
    expect(queued.stories.flatMap((h) => h.items.map((t) => t.id))).toEqual(["r6", "r7", "r3"]);
    expect(queued.asks.map((t) => t.id)).toEqual(["r3", "r7"]);
    expect(queued.you).toBe(2);
  });

  it("o filtro de situação esconde as histórias sem tarefa à vista", () => {
    expect(filterPdd(page, "all", "")).toEqual(page.stories);
    expect(filterPdd(page, "you", "").flatMap((h) => h.items.map((t) => t.key))).toEqual(["PI-6037"]);
    expect(filterPdd(page, "work", "").map((h) => [h.key, h.items.map((t) => t.id)])).toEqual([["PI-6023", ["r6"]]]);
    expect(filterPdd(page, "work", "nada")).toEqual([]);
  });

  it("a busca acha história, tarefa, projeto e o que falta abrir, sem depender de acento", () => {
    const found = filterPdd(page, "all", "6042");
    expect(found.map((h) => [h.key, h.items.length, h.todo.map((c) => c.key)])).toEqual([["PI-6024", 0, ["PI-6042"]]]);
    expect(filterPdd(page, "all", "alcada")[0].title).toBe("Alçada por nível");
    // O nome da história traz as tarefas dela; o da tarefa, só ela.
    expect(filterPdd(page, "all", "alcada")[0].items).toHaveLength(2);
    expect(filterPdd(page, "all", "bff")[0].items.map((t) => t.id)).toEqual(["r7"]);
    expect(filterPdd(page, "all", "prefs").flatMap((h) => h.items.map((t) => t.id))).toEqual(["r7"]);
    expect(filterPdd(page, "all", "filiais").map((h) => h.key)).toEqual(["PI-6025"]);
    // Com filtro de situação, o que falta abrir não aparece.
    expect(filterPdd(page, "you", "6042")).toEqual([]);
  });
});

describe("etapas", () => {
  const columns = columnsFor(true, "MR");
  const item = (list: Step[], over: Partial<TaskItem> = {}) => {
    const session = tab("a", null);
    return { id: "a", session, state: taskState({ session, steps: list }), stage: "code", steps: list, title: "a", key: null, origin: null, action: null, ...over } as TaskItem;
  };
  const looks = (t: TaskItem) => marksOf(t, columns).map((m) => m.look);

  it("a volta do QA depois do merge mantém o merge feito", () => {
    expect(looks(item(steps(5, "you")))).toEqual(["done", "done", "done", "done", "done", "now"]);
  });

  it("tudo concluído não tem etapa atual", () => {
    expect(looks(item(steps(6, "done")))).toEqual(Array(6).fill("done"));
  });

  it("uma etapa não fica feita só por vir antes da atual", () => {
    const list = steps(3, "now");
    list[2] = { ...list[2], state: "todo" }; // MR sem CI
    expect(looks(item(list))).toEqual(["done", "done", "wait", "now", "wait", "wait"]);
  });

  it("sem branch, só o Código é a atual", () => {
    expect(looks(item([]))).toEqual(["now", "wait", "wait", "wait", "wait", "wait"]);
  });
});

describe("citar no Maestro", () => {
  const item = (key: string | null, project: string, session: Partial<Session>, kind?: string, label = "Parada") => ({
    id: "a", key, title: "Título do card", project: { name: project }, steps: [], stage: "code",
    session: tab("a", key, session), state: { situation: kind ? "you" : "idle", label },
    row: kind ? { reasons: [{ kind, label }] } : undefined,
  }) as unknown as TaskItem;
  const ask = (...questions: string[]) => ({ id: 1, session: "a", toolName: "AskUserQuestion", toolInput: { questions: questions.map((question) => ({ question, options: [{ label: "Sim" }] })) }, suggestions: null, baseline: 0 }) as OpenRequest;
  const asking = item("PI-6037", "prefs", { status: "input" }, "input", "Claude aguarda resposta");

  it("leva a chave, o projeto e o que a tarefa pede agora, sem o título do card", () => {
    expect(citeTask(asking, [ask("Filial sem configuração segue a matriz?")])).toBe("Sobre PI-6037 · prefs\n> Filial sem configuração segue a matriz?");
    expect(citeTask(asking, [ask("Uma?", "Duas?")])).toBe("Sobre PI-6037 · prefs\n> Uma?\n> Duas?");
    expect(citeTask(item(null, "service-sheet-api", { status: "error", error: "limite de uso" }, "error"), [])).toBe("Sobre service-sheet-api\n> A sessão parou com erro: limite de uso");
    expect(citeTask(item("PI-6034", "meweb", {}, "qa", "Voltou do QA"), [])).toBe("Sobre PI-6034 · meweb\n> Voltou do QA");
  });

  it("um pedido de permissão vai com o comando", () => {
    const bash = { ...ask(), toolName: "Bash", toolInput: { command: "dotnet test\n--filter Frete" } } as OpenRequest;
    expect(citeTask(asking, [bash])).toBe("Sobre PI-6037 · prefs\n> Rodar este comando?\n> dotnet test\n> --filter Frete");
  });

  it("sem o pedido na mão, diz só que ela espera", () => {
    expect(citeTask(asking, [])).toBe("Sobre PI-6037 · prefs\n> Claude aguarda resposta");
  });

  it("caracteres de controle não chegam ao campo", () => {
    const text = citeTask(asking, [ask("Certo?\x1b[201~\r\nrm -rf")]);
    expect(text).not.toMatch(/[\x1b\r]/);
    expect(text.split("\n").slice(1).every((line) => line.startsWith("> "))).toBe(true);
    expect(citeTask({ ...asking, project: { ...asking.project!, name: "pre\nfs\x1b" } }, [])).toMatch(/^Sobre PI-6037 · pre fs\n/);
  });
});
