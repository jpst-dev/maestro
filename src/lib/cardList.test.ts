import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest, ChangeState } from "./board";
import type { CardNews } from "./cardBoard";
import { cardNow, cardRows, countCards, crState, lastWord, lateParent, lateParents, myName, type CardRow } from "./cardList";
import { decisionQueue } from "./decisionQueue";
import { deliverySteps } from "./deliverySteps";
import type { MeproCard } from "./mepro";
import { taskState, type TaskState } from "./taskState";

const card = (key: string, status: string, over: Partial<MeproCard> = {}): MeproCard => ({
  key, titulo: `Título ${key}`, tipo: "Tarefa", status, statusCategoria: /To Do|Ready for Dev/.test(status) ? "todo" : status === "Concluído" ? "done" : "in_progress",
  responsavelNome: "Ana", paiKey: null, macro: key.split("-")[0], profundidade: "tarefa", raizKey: null, ...over,
});
const task = (id: string, key: string | null, over: Partial<Session> = {}): Session => ({
  id, title: id, projectId: "p", cwd: "x", branch: "feature/" + id, status: "idle", card: key ? { key, url: "u/" + key } : null, ...over,
});
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: "a".repeat(40),
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
type More = { mine?: MeproCard[]; states?: Record<string, ChangeState>; trees?: Record<string, MeproCard[]> };
const byKey = (cards: MeproCard[]) => Object.fromEntries(cards.map((c) => [c.key, c]));
const rowsOf = (sessions: Session[], cards: MeproCard[], { mine = [], states = {}, trees = {} }: More = {}) => cardRows({
  sessions, cards: byKey(cards), mine, trees, states,
  stateOf: (s) => taskState({
    session: s, decision: decisionQueue({ sessions: [s], mrs: states })[0],
    steps: deliverySteps({ session: s, state: states[s.id], card: byKey(cards)[s.card?.key ?? ""], qa: true }),
  }),
});

describe("cardRows", () => {
  it("card que veio do disco aparece, mas só muda depois de confirmado no ME.PRO", () => {
    const list = cardRows({ sessions: [], cards: byKey([card("PF-1", "To Do")]), mine: [card("PF-1", "To Do"), card("PF-2", "To Do")], trees: {}, states: {}, stateOf: () => null as never, saved: true });
    expect(list.map((r) => [r.key, r.movable])).toEqual([["PF-1", true], ["PF-2", false]]);
  });

  it("junta os cards das tarefas abertas com os meus, sem repetir", () => {
    const list = rowsOf([task("a", "PF-1"), task("solta", null)], [card("PF-1", "In Development")], { mine: [card("PF-1", "To Do"), card("PF-2", "To Do")] });
    expect(list.map((r) => [r.key, r.group, r.session?.id])).toEqual([["PF-2", "ready", undefined], ["PF-1", "dev", "a"]]);
    expect(list[1].card?.status).toBe("In Development");
  });

  it("separa pela etapa do card; status que o app não conhece não vira etapa inventada", () => {
    const group = (status: string, over?: Partial<MeproCard>) => rowsOf([], [], { mine: [card("PF-1", status, over)] })[0].group;
    expect(group("Return QA")).toBe("back");
    expect(group("Ready for Development")).toBe("ready");
    expect(group("Em Andamento")).toBe("dev");
    expect(group("Code Review")).toBe("review");
    expect(group("Revisão de Código")).toBe("review");
    expect(group("Waiting for Build")).toBe("qa");
    expect(group("Ready for Testing")).toBe("qa");
    expect(group("Tests QA")).toBe("qa");
    expect(group("EM TESTES")).toBe("qa");
    // O QA já aprovou: só falta ir para produção.
    expect(group("LIBERADO EM STG")).toBe("released");
    expect(group("Preparation For Production")).toBe("released");
    expect(group("Devolvido N2")).toBe("other");
    expect(group("Concluído")).toBe("done");
  });

  it("a etapa é a do ME.PRO, mesmo com tarefa aberta aqui", () => {
    expect(rowsOf([task("a", "PF-1")], [card("PF-1", "To Do")])[0].group).toBe("ready");
  });

  it("card meu sem tarefa aqui também muda de status; o PDD com maestro não", () => {
    expect(rowsOf([], [], { mine: [card("PF-1", "To Do")] })[0].movable).toBe(true);
    expect(rowsOf([task("a", "PF-1", { opening: true } as never)], [card("PF-1", "To Do")])[0].movable).toBe(false);
  });

  it("a sprint e a data vêm da leitura dos meus cards; o status, da mais recente", () => {
    const mine = [card("PF-1", "To Do", { sprint: "Sprint 2 - Q4/2026", updatedAt: "2026-12-23T10:00:00Z" })];
    expect(rowsOf([task("a", "PF-1")], [card("PF-1", "In Development")], { mine })[0].card).toMatchObject({ status: "In Development", sprint: "Sprint 2 - Q4/2026", updatedAt: "2026-12-23T10:00:00Z" });
  });

  it("cancelado não é entrega: sai da página", () => {
    expect(rowsOf([], [], { mine: [card("PF-1", "Cancelado", { statusCategoria: "done" })] })).toEqual([]);
  });

  it("voltou do QA ou foi reaberto: precisa de você, na frente de todos", () => {
    const back = (b: "qa" | "reopened", status: string) => task("a", "PF-1", { mepro: { key: "PF-1", status, category: "in_progress", returns: 1, back: b } });
    const list = rowsOf([task("b", "PF-2"), back("reopened", "In Development")], [card("PF-1", "In Development"), card("PF-2", "In Development")]);
    expect(list.map((r) => [r.key, r.group, r.back])).toEqual([["PF-1", "back", "reopened"], ["PF-2", "dev", null]]);
    expect(rowsOf([back("qa", "Return QA")], [card("PF-1", "Return QA")])[0]).toMatchObject({ back: "qa", here: { brief: "Voltou do QA", tone: "danger" } });
    // O histórico salvo, sozinho, não confirma a volta.
    expect(rowsOf([back("qa", "Return QA")], [card("PF-1", "In Development")])[0]).toMatchObject({ back: null, group: "dev" });
  });

  it("status atrasado usa a regra do Quadro e nunca tira o card do QA", () => {
    const late = (status: string, c: Partial<ChangeRequest>) => rowsOf([task("a", "PF-1")], [card("PF-1", status)], { states: { a: { cr: cr(c) } } })[0].late;
    expect(late("In Development", {})).toEqual({ event: "review", to: "Code Review", why: "O MR !7 já está em revisão" });
    expect(late("Code Review", { state: "merged" })).toEqual({ event: "merged", to: "Waiting for Build", why: "O MR !7 já entrou" });
    expect(late("In Development", { draft: true })).toBeNull();
    expect(late("Return QA", {})).toBeNull();
    expect(late("Ready for Testing", { state: "merged" })).toBeNull();
  });

  it("não acompanha o status de MR de outra pessoa nem de investigação", () => {
    const states = { a: { cr: cr(), readOnly: true } as ChangeState };
    expect(rowsOf([task("a", "PF-1")], [card("PF-1", "In Development")], { states })[0].late).toBeNull();
    expect(rowsOf([task("a", "PF-1", { kind: "investigation" })], [card("PF-1", "In Development")], { states: { a: { cr: cr() } } })[0]).toMatchObject({ late: null, movable: false });
  });

  it("com a leitura dos cards em falha, mostra o último status mas não oferece mudar", () => {
    const c = card("PF-1", "In Development");
    const list = cardRows({ sessions: [task("a", "PF-1")], cards: { "PF-1": c }, mine: [], trees: {}, states: { a: { cr: cr() } }, stateOf: (s) => taskState({ session: s, steps: [] }), unverified: true });
    expect(list[0]).toMatchObject({ card: c, late: null, movable: false });
  });

  it("diz como a tarefa está aqui, com o mesmo estado de Tarefas", () => {
    const here = (s: Partial<Session>, c?: Partial<ChangeRequest>) => rowsOf([task("a", "PF-1", s)], [card("PF-1", "In Development")], c ? { states: { a: { cr: cr(c) } } } : {})[0].here;
    expect(here({ status: "working" })).toMatchObject({ brief: "Trabalhando", tone: "run" });
    expect(here({ status: "input" })).toMatchObject({ brief: "Pede resposta", tone: "attention" });
    expect(here({}, { ci: "failed" })).toMatchObject({ brief: "CI falhou", tone: "danger" });
    expect(here({}, { review: "approved" })).toMatchObject({ brief: "Falta o merge" });
    expect(here({})).toMatchObject({ brief: "Pronta", tone: "calm" });
    // Com dois motivos, vale o primeiro da fila, como nas outras telas.
    const thread = { id: "t", author: "Marina", path: "a.cs", line: 3, body: "x", replies: 0, lastNote: 1, webUrl: "u" };
    expect(here({}, { ci: "failed", threads: [thread] })).toMatchObject({ brief: "1 comentário", tone: "talk" });
    expect(rowsOf([], [], { mine: [card("PF-1", "In Development")] })[0].here).toBeNull();
  });

  it("card com tarefa aberta só pela branch não oferece começar de novo", () => {
    const s = task("a", null, { branch: "feature/PF-1" });
    expect(rowsOf([s], [], { mine: [card("PF-1", "To Do")] })).toMatchObject([{ key: "PF-1", session: { id: "a" }, group: "ready" }]);
    // A tarefa criada do card vale mais que a branch de outra.
    expect(rowsOf([s, task("b", "PF-1")], [], { mine: [card("PF-1", "To Do")] })[0].session?.id).toBe("b");
  });

  it("issue do Jira entra pela tarefa, sem status: a etapa vem da entrega", () => {
    const s = (id: string) => task(id, "LOJA-" + id, { card: { key: "LOJA-" + id, url: "j", tracker: "jira" } });
    const list = rowsOf([s("1"), s("2"), s("3")], [], { states: { 2: { cr: cr() }, 3: { cr: cr({ state: "merged" }) } } });
    expect(list.map((r) => [r.key, r.group, r.card, r.late])).toEqual([["LOJA-1", "dev", null, null], ["LOJA-2", "review", null, null], ["LOJA-3", "done", null, null]]);
  });

  it("PDD meu com maestro aberto leva ao maestro, e só entra se for meu", () => {
    const m = task("m", "PI-1", { kind: "maestro", work: { key: "PI-1", kind: "pdd" } });
    expect(rowsOf([m], [card("PI-1", "Em Andamento")])).toEqual([]);
    expect(rowsOf([m], [], { mine: [card("PI-1", "Em Andamento")] })[0]).toMatchObject({ session: { id: "m" }, movable: false });
  });

  it("a contagem da lateral deixa de fora os concluídos", () => {
    expect(countCards(rowsOf([task("a", "PF-1")], [card("PF-1", "Concluído")], { mine: [card("PF-2", "To Do")] }))).toBe(1);
  });
});

describe("lateParent", () => {
  it("o pai ficou para trás quando todas as filhas já avançaram", () => {
    const bug = card("PF-7", "In Development");
    const kid = (key: string, status: string) => card(key, status, { paiKey: "PF-7" });
    expect(lateParent(bug, [kid("PF-8", "Code Review"), kid("PF-9", "Waiting for Build")])).toEqual({ child: "PF-8", to: "Code Review" });
    expect(lateParent(bug, [kid("PF-8", "Code Review"), kid("PF-9", "In Development")])).toBeNull();
    expect(lateParent(bug, [])).toBeNull();
    expect(lateParent(card("PF-7", "Return QA"), [kid("PF-8", "Code Review")])).toBeNull();
    // Status sem etapa conhecida não vira destino do pai.
    expect(lateParent(bug, [kid("PF-8", "LIBERADO EM STG")])).toBeNull();
  });
});

it("numa faixa, diz se quem ficou para trás é o Bug ou uma história", () => {
  const story = card("PI-2", "In Development", { paiKey: "PI-1" });
  const tree = [story, card("PI-3", "Code Review", { paiKey: "PI-2" })];
  expect(lateParents("PI-1", byKey([card("PI-1", "Em Andamento", { profundidade: "iniciativa" })]), tree)).toEqual([{ key: "PI-2", title: "Título PI-2", child: "PI-3", to: "Code Review" }]);
  expect(lateParents("PF-7", byKey([card("PF-7", "In Development"), card("PF-8", "Code Review", { paiKey: "PF-7" })]), [])).toMatchObject([{ key: "PF-7", child: "PF-8" }]);
  expect(lateParents("PF-7", {}, [])).toEqual([]);
});

it("o ponto do MR resume o estado dele em uma cor e uma palavra", () => {
  expect(crState(cr({ state: "merged" }))).toEqual({ tone: "success", text: "Mergeado" });
  expect(crState(cr({ ci: "failed" }))).toEqual({ tone: "danger", text: "CI falhou" });
  expect(crState(cr({ threads: [{}, {}] as never }))).toEqual({ tone: "talk", text: "2 comentários" });
  expect(crState(cr({ review: "changes" }))).toEqual({ tone: "talk", text: "Mudanças pedidas" });
  expect(crState(cr({ ci: "running", review: "approved" }))).toEqual({ tone: "working", text: "CI rodando" });
  expect(crState(cr({ review: "approved" }))).toEqual({ tone: "success", text: "Aprovado" });
  expect(crState(cr({ draft: true }))).toEqual({ tone: "calm", text: "Rascunho" });
  expect(crState(cr())).toEqual({ tone: "calm", text: "Esperando revisão" });
});

describe("cardNow", () => {
  const base: CardRow = { key: "PF-1", card: null, session: null, group: "dev", back: null, late: null, movable: true, here: null, cr: null };
  const state = (over: Partial<TaskState>): TaskState => ({ situation: "idle", tone: "calm", icon: "ready", label: "Pronta", brief: "Pronta", ...over });
  const cr = (over = {}) => ({ provider: "gitlab", number: 7, state: "open", draft: false, targetBranch: "develop", review: "pending", ci: "passed", ...over }) as unknown as ChangeRequest;
  const last: CardNews = { key: "PF-1", author: "Paula Nunes", at: "2026-12-24T10:00:00Z", body: "Ainda sai errado", comments: { n: 2, more: false }, files: { n: 1, more: false } };
  const of = (row: Partial<CardRow>, talk: { last?: CardNews; fresh?: boolean; me?: string } = {}) => {
    const now = cardNow({ ...base, ...row }, { me: "Ana", ...talk });
    return now && [now.tone, now.text, now.ref ?? now.said ?? ""];
  };

  it("de volta do QA, vale o que o colega escreveu; o meu comentário não", () => {
    const back = { group: "back", back: "qa", here: state({ situation: "you", icon: "qa", label: "Voltou do QA", brief: "Voltou do QA" }), cr: cr() } as const;
    expect(of(back, { last })).toEqual(["danger", "Paula comentou", "Ainda sai errado"]);
    expect(of(back, { last: { ...last, author: "Ana" } })).toEqual(["calm", "Esperando revisão", "!7"]);
  });
  it("comentário novo vem antes da tarefa; o já visto não", () => {
    const row = { here: state({ situation: "work", tone: "run", icon: "work", label: "Trabalhando", brief: "Trabalhando" }) };
    expect(of(row, { last, fresh: true })).toEqual(["talk", "Paula comentou", "Ainda sai errado"]);
    expect(of(row, { last })).toEqual(["run", "Trabalhando", "1 anexo, 2 comentários"]);
  });
  it("a tarefa parada dá lugar ao MR, e o que entrou diz em que branch", () => {
    expect(of({ here: state({}), cr: cr({ ci: "failed" }) })).toEqual(["danger", "CI falhou", "!7"]);
    expect(of({ here: state({}), cr: cr({ state: "merged" }) })).toEqual(["calm", "Entrou em develop", "!7"]);
    expect(of({ here: state({}) })).toEqual(["calm", "Aberta, parada", ""]);
    expect(of({ here: state({ situation: "merge", tone: "success", icon: "merge", brief: "Falta o merge" }), cr: cr() })).toEqual(["success", "Falta o merge", "!7"]);
  });
  it("sem tarefa: só o que o ME.PRO garante", () => {
    expect(of({}, { last })).toEqual(["calm", "Sem tarefa no Maestro", "1 anexo, 2 comentários"]);
    expect(of({ group: "released" }, { last })).toEqual(["success", "O QA aprovou", "Paula: Ainda sai errado"]);
    expect(of({ group: "done" })).toBeNull();
  });
});

describe("o último comentário do card, no Resumo da tarefa", () => {
  const news = { key: "PF-1", author: "Paula", at: "2026-12-30T10:00:00Z", body: "Falhou com vírgula", comments: { n: 1, more: false }, files: { n: 0, more: false } };
  it("é de outra pessoa e tem texto", () => {
    expect(lastWord(news, "Ana")).toEqual({ author: "Paula", at: news.at, body: "Falhou com vírgula" });
    expect(lastWord(news, "Paula")).toBeNull();
    expect(lastWord({ ...news, body: "" }, "Ana")).toBeNull();
    expect(lastWord(undefined, "Ana")).toBeNull();
  });

  it("sem saber quem eu sou, não é dado como fala de outra pessoa", () => expect(lastWord(news, null)).toBeNull());

  it("quem eu sou vem da lista dos meus cards como ela chegou, não das linhas já juntas", () => {
    const mine = [card("PF-1", "Return QA", { responsavelNome: "Ana", updatedAt: news.at })];
    // O mesmo card, lido logo depois com a tarefa daqui, já passou para outra pessoa.
    const [row] = cardRows({ sessions: [task("t", "PF-1")], cards: { "PF-1": card("PF-1", "Return QA", { responsavelNome: "Bruna" }) }, mine, trees: {}, states: {}, stateOf: () => ({}) as TaskState });
    expect(row.card).toMatchObject({ responsavelNome: "Bruna", updatedAt: news.at });
    expect(myName(mine)).toBe("Ana");
  });

  it("sem a lista, ou com ela dividida, não diz quem eu sou", () => {
    const of = (...names: (string | null)[]) => names.map((responsavelNome, i) => card("PF-" + i, "To Do", { responsavelNome }));
    expect(myName([])).toBeNull();
    expect(myName(of(null, null))).toBeNull();
    expect(myName(of("Ana", "Bruna"))).toBeNull();
    expect(myName(of("Bruna", "Ana", null, "Ana"))).toBe("Ana");
  });
});
