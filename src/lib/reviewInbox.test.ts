import { expect, it } from "vitest";
import type { DecisionRow } from "./decisionQueue";
import { composeInbox, filterReviews, nextItem, reviewLabel, type ReviewItem } from "./reviewInbox";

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
