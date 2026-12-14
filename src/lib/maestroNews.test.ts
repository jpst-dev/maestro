import { describe, expect, it } from "vitest";
import { childNews, childrenOf, newsMessage } from "./maestroNews";
import type { ChangeRequest } from "./board";
import type { Session } from "../types";

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab", number: 41, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "master",
  headSha: "abc", conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "none", ...over,
});
const tab = (id: string, key: string, over: Partial<Session> = {}): Session => ({
  id, projectId: "p", title: key, status: "finished", branch: `feature/${key}`, cwd: "x", card: { key, url: "" }, work: { key: "PI-1", kind: "pdd" }, ...over,
});

describe("avisos ao maestro", () => {
  it("MR aberto, mergeado, CI falhando e volta do QA viram uma linha cada", () => {
    const tabs = [tab("a", "PI-2"), tab("b", "PI-3"), tab("c", "PI-4"), tab("d", "PI-5", { mepro: { key: "PI-5", status: "Return QA", category: "in_progress", returns: 1, back: "qa" } })];
    const prs: Record<string, ChangeRequest> = { a: cr(), b: cr({ state: "merged", number: 7 }), c: cr({ ci: "failed" }) };
    const news = childNews(tabs, (s) => prs[s.id] ?? null);
    expect(news.map((n) => n.text)).toEqual([
      "PI-2: MR !41 aberto para revisão",
      "PI-3: MR !7 mergeado",
      "PI-4: MR !41 aberto para revisão",
      "PI-4: CI ou build falhando",
      "PI-5: Voltou do QA (Return QA)",
    ]);
    expect(new Set(news.map((n) => n.key)).size).toBe(news.length);
    // Rascunho não é novidade.
    expect(childNews([tab("a", "PI-2")], () => cr({ draft: true }))).toEqual([]);
  });

  it("filhas são as do mesmo PDD, sem o maestro", () => {
    const m = tab("m", "PI-1", { kind: "maestro" });
    const other = tab("x", "PI-9", { work: { key: "PI-8", kind: "pdd" } });
    expect(childrenOf(m, [m, tab("a", "PI-2"), other]).map((s) => s.id)).toEqual(["a"]);
  });

  it("mensagem pede para avisar as outras abas sem mexer em status", () => {
    expect(newsMessage("PI-1", [])).toBeNull();
    const text = newsMessage("PI-1", [{ key: "k", text: "PI-2: MR !41 mergeado" }])!;
    expect(text).toContain("Novidades nas abas do PDD PI-1:\n- PI-2: MR !41 mergeado");
    expect(text).toContain("send_to_session");
    expect(text).toContain("Não mude status");
  });
});
