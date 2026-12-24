import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { canDispatch, deliveryUpdate, initialNews, observeNews, pendingNews, verifyFeedback } from "./feedbackDispatch";
import type { ChangeRequest } from "./board";
import { feedbackFor, feedbacksFor, sameModes } from "./feedback";

import { templateRule } from "./rulePolicy";
import type { RuleBook } from "./automationApi";

const empty: RuleBook = { userId:7, version:0, base:"https://gl", rules:[] };
const tab: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };
const request = { id: "a", origin: "auto" as const, key: "ci:1:a" };

describe("destino de um retorno", () => {
  it("reconsulta a revisão após a rodada, mesmo que o quadro ainda mostre A", async () => {
    const a: ChangeRequest = {
      state: "open", number: 1, headSha: "a".repeat(40), ci: "failed", review: "pending", provider: "github",
      title: "", targetBranch: "main", draft: false, approvedBy: [], conflict: false, comments: 0, webUrl: "", blocker: null,
    };
    const fb = feedbackFor(a)!;
    const mr = { ...a, provider: "gitlab" as const };
    expect(await verifyFeedback(tab, fb, [], async () => "fix", async () => mr, a)).toBe(false);
    const own = { ...mr, gitlab: { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null } };
    const check = (fresh: ChangeRequest) => verifyFeedback(tab, feedbackFor(own)!, [], async () => "fix", async () => fresh, own);
    expect(await check(own)).toBe(true);
    expect(await check({ ...own, gitlab: { ...own.gitlab, accountId: 8 } })).toBe(false);
    expect(await check({ ...own, gitlab: { ...own.gitlab, role: "other" } })).toBe(false);
    expect(await check({ ...own, gitlab: { ...own.gitlab, projectId: 18 } })).toBe(false);
    const verify = (branch: string | null, cr: ChangeRequest | null) =>
      verifyFeedback(tab, fb, [], async () => branch, async () => cr, a);
    expect(await verify("fix", a)).toBe(true);
    expect(await verify("other", a)).toBe(false);
    expect(await verify(null, a)).toBe(false);
    expect(await verify("fix", { ...a, headSha: "b".repeat(40) })).toBe(false);
    expect(await verify("fix", { ...a, ci: "passed" })).toBe(false);
    expect(await verify("fix", null)).toBe(false);
  });
  it("confere o pedido escolhido, mesmo com o CI quebrado na frente", async () => {
    const own: ChangeRequest = {
      state: "open", number: 1, headSha: "a".repeat(40), ci: "failed", review: "changes", provider: "github",
      title: "", targetBranch: "main", draft: false, approvedBy: [], conflict: false, comments: 0, webUrl: "", blocker: null,
    };
    const changes = feedbacksFor(own).find((f) => f.kind === "changes")!;
    const check = (fresh: ChangeRequest) => verifyFeedback(tab, changes, [], async () => "fix", async () => fresh, own);
    expect(await check(own)).toBe(true);
    expect(await check({ ...own, review: "approved" })).toBe(false);
  });
  it("invalida a mensagem quando muda o destino, a rodada, o modo ou o motivo", () => {
    const valid = (current: Session | undefined, key = request.key, mode = "auto" as const) =>
      canDispatch(request, tab, current, key, mode);
    expect(valid(tab)).toBe(true);
    expect(valid(undefined)).toBe(false);
    expect(valid({ ...tab, branch: "other" })).toBe(false);
    expect(valid({ ...tab, restarts: 1 })).toBe(false);
    expect(valid({ ...tab, status: "input" })).toBe(false);
    expect(valid({ ...tab, statusAt: 15 })).toBe(false);
    expect(valid(tab, "ci:1:b")).toBe(false);
    expect(canDispatch(request, tab, tab, request.key, "button")).toBe(false);
    expect(canDispatch({ ...request, origin: "manual" }, tab, tab, request.key, "off")).toBe(false);
  });

  it("falha de preparo permite clique, entrega incerta exige conferência", () => {
    const failed = deliveryUpdate(tab, request, "failed", 1);
    const manual = { ...request, origin: "manual" as const };
    expect(failed.feedback).toBeUndefined();
    expect(canDispatch(request, failed, failed, request.key, "auto")).toBe(false);
    expect(canDispatch(manual, failed, failed, request.key, "button")).toBe(true);
    const uncertain = deliveryUpdate(tab, request, "uncertain", 2);
    expect(uncertain.feedback).toBeUndefined();
    expect(canDispatch(manual, uncertain, uncertain, request.key, "button")).toBe(false);
    expect(deliveryUpdate(failed, manual, "sent", 3).feedback).toEqual({ key: request.key, at: 3 });
  });

  it("primeiro evento após leitura vazia fica pendente enquanto ocupado e até o Enter", () => {
    const first: Session = { ...tab, kind: "maestro", work: { key: "P-1", kind: "pdd" } };
    const m = initialNews(first, pendingNews(first, [first], {}, {}, empty));
    const child = { ...tab, id: "b", work: m.work, mepro: { key: "P-2", category: "x", status: "QA", returns: 1, back: "qa" as const } };
    const news = pendingNews(m, [m, child], {}, {}, empty)!;
    expect(initialNews({ ...m, status: "working" }, news).news).toEqual([]);
    expect(initialNews(first, news).news).toEqual(["b:mepro:P-2:1"]);
    expect(news.keys).toEqual(["b:mepro:P-2:1"]);
    const event = { id: m.id, origin: "pdd" as const, key: news.key };
    expect(deliveryUpdate(m, event, "busy", 1, news.keys)).toBe(m);
    const sent = deliveryUpdate(m, event, "sent", 2, news.keys);
    expect(sent.feedback).toBeUndefined();
    expect(pendingNews(sent, [sent, child], {}, {}, empty)).toBeNull();
  });
});

describe("PDD coordinator and project rules", () => {
  const work = {kind:"pdd" as const, key:"PI-1"};
  const m: Session = {...tab, work, kind:"maestro", news:[]};
  const child: Session = {...tab, id:"b", work, mepro:{key:"PI-2", status:"Return QA", category:"in_progress", returns:1, back:"qa"}};
  const second = {...tab, id:"c", projectId:"q", work};
  const gitlab = { role:"self" as const, accountId:7, projectId:17, project:"g/r", instance:empty.base,
    iid:1, branch:"fix", targetBranch:"main", headSha:"a".repeat(40), mergeCommitSha:null };
  const cr: ChangeRequest = {
    gitlab, state:"open", number:1, headSha:gitlab.headSha, ci:"failed", review:"pending", provider:"gitlab",
    title:"", targetBranch:"main", draft:true, approvedBy:[], conflict:false, comments:1, webUrl:"", blocker:null,
    threads:[{id:"1", author:"Ana", path:null, line:null, body:"b", replies:0, lastNote:7, webUrl:"u"}],
  };
  const rule = {...templateRule("comment"), mode:"ask" as const, id:"rule", version:1, projectIds:["p"], remoteIds:[17]};
  const scoped = {...empty, rules:[rule]};
  const other = {...cr, ci:"passed" as const, gitlab:{...gitlab,projectId:18}, threads:[{...cr.threads![0],author:"Leo"}]};
  it("never treats a child as its own coordinator", () => {
    expect(pendingNews(child,[m,child,second],{c:{cr:other}}, {},empty)).toBeNull();
  });
  it("does not replay a protected event on pause, including the first snapshot", () => {
    const only = {...tab, id:"b", work};
    const comment = {...cr, ci:"passed" as const};
    for (const parent of [m,{...m,news:undefined}]) {
      const { pending, observed } = observeNews(parent,[parent,only],{b:{cr:comment}}, {},scoped);
      expect(pending).toBeNull();
      expect(observed.news).toEqual(["b:comments:1:7"]);
      expect(pendingNews(observed,[observed,only],{b:{cr:comment}}, {},empty)).toBeNull();
      const changed = {...comment, threads:[{...comment.threads![0],lastNote:8}]};
      expect(pendingNews(observed,[observed,only],{b:{cr:changed}}, {},empty)?.text).toContain("Ana");
    }
  });
  it("records only excluded keys until the eligible batch is delivered", () => {
    const { pending, observed } = observeNews(m,[m,child,second],{b:{cr},c:{cr:other}}, {},scoped);
    expect(observed.news).toEqual(["b:comments:1:7"]);
    expect(pending?.text).toContain("Leo");
    const sent = deliveryUpdate(observed,{id:m.id,key:pending!.key,origin:"pdd"},"sent",3,pending!.keys);
    expect(pendingNews(sent,[sent,child,second],{b:{cr},c:{cr:other}}, {},empty)).toBeNull();
  });
  it("filters each event separately, keeping unrelated projects and signals", () => {
    const news = pendingNews(m,[m,child,second],{b:{cr}, c:{cr:other}}, {},scoped)!;
    expect(news.text).not.toContain("Ana");
    expect(news.text).toContain("Leo");
    expect(news.text).toContain("CI ou build falhando");
    expect(news.text).toContain("Voltou do QA");
    expect(news.keys).not.toContain("b:comments:1:7");
  });
  it("handles a mixed batch, an unknown book and a policy change before Enter", () => {
    const checked = {...scoped,rules:[rule,{...rule,trigger:"qa" as const},{...rule,trigger:"ci" as const}]};
    const pending = (book:RuleBook|undefined) => pendingNews(m,[m,child],{b:{cr}}, {},book);
    expect(pending(empty)?.key).not.toEqual(pending(scoped)?.key);
    expect(pending(undefined)).toBeNull();
    expect(pending(checked)).toBeNull();
    const news = pendingNews(m,[m,child,second],{b:{cr},c:{cr:other}}, {},checked)!;
    expect(news.sources.map(s=>s.id)).toEqual(["c"]);
  });
  it("keeps merge suggestions local and preserves unrelated open notifications", () => {
    const book = {...empty,rules:[{...rule,trigger:"merged" as const,action:"suggestArchive" as const,instructions:""}]};
    const clean = {...tab, id:"b", work};
    expect(pendingNews(m,[m,clean],{b:{cr:{...cr,state:"merged"}}}, {},book)).toBeNull();
    expect(pendingNews(m,[m,clean],{b:{cr:{...cr,draft:false,threads:[],ci:"passed"}}}, {},book)?.keys).toEqual(["b:review:1"]);
  });
  it("o coordenador recebe só os assuntos no automático, e o resto espera sem se perder", () => {
    const modes = {...sameModes("button"), ci:"auto" as const};
    const { pending, observed } = observeNews(m,[m,child],{b:{cr}}, {},empty,modes);
    expect(pending?.text).toContain("CI ou build falhando");
    expect(pending?.text).not.toContain("Ana");
    expect(pending?.text).not.toContain("Voltou do QA");
    const sent = deliveryUpdate(observed,{id:m.id,key:pending!.key,origin:"pdd"},"sent",3,pending!.keys);
    expect(pendingNews(sent,[sent,child],{b:{cr}}, {},empty,modes)).toBeNull();
    expect(pendingNews(sent,[sent,child],{b:{cr}}, {},empty,{...modes,comments:"auto"})?.text).toContain("Ana");
    expect(pendingNews(m,[m,child],{b:{cr}}, {},empty,sameModes("button"))).toBeNull();
  });
  it("o que já existia ao abrir não vira novidade quando o assunto passa ao automático", () => {
    const first = {...m,news:undefined};
    const { observed } = observeNews(first,[first,child],{b:{cr}}, {},empty,sameModes("button"));
    expect(pendingNews(observed,[observed,child],{b:{cr}}, {},empty,sameModes("auto"))).toBeNull();
  });
});
