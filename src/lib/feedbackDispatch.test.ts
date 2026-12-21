import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { canDispatch, deliveryUpdate, initialNews, pendingNews, verifyFeedback } from "./feedbackDispatch";
import type { ChangeRequest } from "./board";
import { feedbackFor } from "./feedback";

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
    const m = initialNews(first, pendingNews(first, [first], {}, {}));
    const child = { ...tab, id: "b", work: m.work, mepro: { key: "P-2", category: "x", status: "QA", returns: 1, back: "qa" as const } };
    const news = pendingNews(m, [m, child], {}, {})!;
    expect(initialNews({ ...m, status: "working" }, news).news).toEqual([]);
    expect(initialNews(first, news).news).toEqual(["b:mepro:P-2:1"]);
    expect(news.keys).toEqual(["b:mepro:P-2:1"]);
    const event = { id: m.id, origin: "pdd" as const, key: news.key };
    expect(deliveryUpdate(m, event, "busy", 1, news.keys)).toBe(m);
    const sent = deliveryUpdate(m, event, "sent", 2, news.keys);
    expect(sent.feedback).toBeUndefined();
    expect(pendingNews(sent, [sent, child], {}, {})).toBeNull();
  });
});
