import { expect, it } from "vitest";
import type { DecisionRow } from "./decisionQueue";
import { composeInbox, filterReviews, greeting, inboxGroup, inboxKey, inboxLook, inboxSummary, nextItem, reviewLabel, successor, type InboxItem, type ReviewItem } from "./reviewInbox";

const mr = { id: "one", iid: 42, title: "Cobrança", author: "Ana", localProjectIds: ["p"], projectName: "Loja",
  cardMatch: { state: "suggested", keys: ["PF-123"] }, works: [] } as unknown as ReviewItem;
const tasks = [{ sessionId: "t", group: 0 }, { sessionId: "qa", group: 1 }, { sessionId: "r", group: 2 }] as DecisionRow[];

it("priority_of_terminal", () => {
  const rows = composeInbox(tasks, [mr]);
  expect(rows.map(r => r.kind)).toEqual(["task", "task", "review", "task"]);
  expect(nextItem(rows, null)).toMatchObject({ row: { sessionId: "t" } });
  expect(nextItem(rows, "qa")).toMatchObject({ mr });
  expect(nextItem(rows, null, "one")).toMatchObject({ row: { sessionId: "r" } });
});
it("one_target_two_views", () => {
  const inbox = composeInbox([tasks[1]], [mr, { ...mr, id: "two" }, mr, { ...mr, id: "three", done: true }]);
  expect(inbox).toHaveLength(3);
  expect(inbox[1]).toEqual({ kind: "review", mr });
});
it("pdd_scope and search", () => {
  for (const q of ["loja", "!42", "Ana", "cobranca", "PF-123"]) expect(filterReviews([mr], q)).toHaveLength(1);
  expect(filterReviews([mr], "", "p")).toHaveLength(1);
  expect(filterReviews([mr], "", "w:PI-1")).toHaveLength(0);
  expect(filterReviews([{ ...mr, works: ["PI-1"] }], "Ana", "w:PI-1")).toHaveLength(1);
});

it("does not add an unconfirmed completion to the action queue", () => {
  const uncertain = { ...mr, historyUnavailable: true, completionUnconfirmed: true, done: false };
  expect(composeInbox([], [uncertain])).toHaveLength(0);
  expect(reviewLabel(uncertain)).toBe("Conclusão não confirmada");
  expect(composeInbox([], [{ ...uncertain, completionUnconfirmed: false }])).toHaveLength(1);
});

it("shows private review coverage without hiding urgent states",()=>{
  const ready={...mr,revision:"v1",automatic:{partial:false,findings:1}};
  expect(reviewLabel(ready)).toBe("Análise pronta · 1 achado");
  expect(reviewLabel({...ready,automatic:{partial:false}})).toBe("Análise pronta");
  expect(reviewLabel({...ready,automatic:{partial:true,findings:0}})).toBe("Análise parcial · 0 achados");
  expect(reviewLabel({...ready,stale:true})).toBe("Desatualizado");
  expect(reviewLabel({...ready,attention:"Aprovação retirada"})).toBe("Aprovação retirada");
  expect(reviewLabel({...ready,done:true})).toBe("Concluído aqui");
});

it("keeps scheduled proposals after urgent requests and before routine decisions",()=>{
  const proposal={id:"routine",title:"Daily",detail:"Private",dismiss:()=>{}};
  const queue=composeInbox(tasks,[mr],[proposal]);
  expect(queue.map(item=>item.kind)).toEqual(["task","task","review","routine","task"]);
  expect(nextItem(queue,null,mr.id)).toEqual({kind:"routine",proposal});
});

const task = (kind: string, id: string, group = 0) => ({ kind: "task", row: { sessionId: id, group, reasons: [{ kind, label: kind }] } }) as unknown as InboxItem;
const review = { kind: "review", mr } as InboxItem;
const routine = { kind: "routine", proposal: { id: "r", title: "Meus cards", dismiss: () => {} } } as unknown as InboxItem;

it("cada pendência entra em um filtro só, e lembrete é resultado", () => {
  const all = [task("input", "a"), task("error", "b"), task("qa", "c", 1), review, routine, task("result", "d", 2)];
  expect(all.map(inboxGroup)).toEqual(["now", "now", "review", "review", "result", "result"]);
  expect(new Set(all.map(inboxKey)).size).toBe(all.length);
});

it("ao resolver, sobe a próxima; no fim da fila, a anterior", () => {
  expect(successor(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
  expect(successor(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
  expect(successor(["a", "b", "c"], ["a", "b", "c"], "b")).toBe("b");
  expect(successor([], ["a"], null)).toBe("a");
  expect(successor(["a"], [], "a")).toBeNull();
  // Entrou outra pendência no topo no mesmo instante: a escolha continua no lugar dela.
  expect(successor(["a", "b", "c"], ["z", "a", "c"], "b")).toBe("c");
});

it("o resumo conta tudo o que está na fila", () => {
  expect(inboxSummary([task("input", "a"), task("qa", "b", 1), task("ci", "c", 1), review, task("review", "d", 1), task("base", "e", 1), routine, task("result", "f", 2)]))
    .toBe("1 decisão sua, 2 quebraram, 2 conversas de revisão, 1 aviso, 2 resultados");
  expect(inboxSummary([])).toBe("");
});

it("o tom e o texto dizem o tipo da pendência", () => {
  const ask = { toolName: "AskUserQuestion", toolInput: { questions: [{ question: "Qual?", options: [{ label: "A" }] }] } };
  expect(inboxLook(task("input", "a"), { toolName: "Bash", toolInput: { command: "ls" } } as never)).toMatchObject({ tone: "attention", icon: "permission", label: "Quer rodar um comando" });
  expect(inboxLook(task("input", "a"), ask as never)).toMatchObject({ icon: "question", label: "Fez uma pergunta" });
  expect(inboxLook(task("input", "a"))).toMatchObject({ icon: "question", label: "input" });
  expect(inboxLook(task("ci", "a", 1))).toMatchObject({ tone: "danger", icon: "failed" });
  expect(inboxLook(review)).toMatchObject({ tone: "talk", label: "Ana pediu sua revisão" });
  expect(inboxLook(routine)).toMatchObject({ tone: "calm", icon: "reminder" });
});

it("cumprimenta pela hora", () => {
  expect([2, 8, 12, 18].map(greeting)).toEqual(["Boa noite", "Bom dia", "Boa tarde", "Boa noite"]);
});
