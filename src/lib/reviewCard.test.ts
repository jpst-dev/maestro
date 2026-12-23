import { expect, it } from "vitest";
import { resolveReviewCard, reviewMatchesWork, keysToRead, parseReviewKey } from "./reviewCard";
import type { Session } from "../types";
import type { IncomingReview } from "./incomingReviews";
import type { ChangeState } from "./board";
import type { MeproCard } from "./mepro";

const options = { meproUrl: "https://cards.example", keys: "mepro" as const };
const mr = { sourceBranch: "fix/PF-123", title: "ME.PRO PI-456 - Ajustar cobrança", scope: {
  instance: "https://git.example", userId: 7, projectId: 3, edition: "me" },
  iid: 1, localProjectIds: ["p"] } as IncomingReview;
const session = { id: "a", projectId: "p", title: "task", status: "idle", cwd: "repo", branch: mr.sourceBranch,
  card: { key: "PF-123", url: "u" } } as Session;
const state = { cr: { number: 1, provider: "gitlab", gitlab: { iid: 1, accountId: 7, projectId: 3, instance: mr.scope.instance,
  branch: mr.sourceBranch, role: "other" } } } as ChangeState;

it("branch_and_title_disagree even for a linked task", () => {
  for (const task of [null, session]) {
    const match = resolveReviewCard(mr, task, options, state);
    expect(match).toEqual({ state: "ambiguous", keys: ["PF-123", "PI-456"] });
    expect(keysToRead([match], {}, true)).toEqual([]);
  }
});
it("compound_key and configured URLs", () => {
  expect(resolveReviewCard({ ...mr, title: "T", sourceBranch: "fix/pf-mw-901-fix" }, null, options))
    .toEqual({ state: "suggested", keys: ["PF-MW-901"] });
  expect(parseReviewKey("https://cards.example/pf-mw-901", options)).toBe("PF-MW-901");
  expect(parseReviewKey("https://fake.example/PF-1", options)).toBeNull();
  expect(parseReviewKey("PF-1", { ...options, keys: "jira", jiraUrl: "https://jira.example" })).toBeNull();
});
it("jira_or_coordinator_excluded and iid must match", () => {
  const same = { ...mr, title: "title" };
  expect(resolveReviewCard(same, session, options, state).state).toBe("linked");
  expect(resolveReviewCard({ ...same, iid: 2 }, session, options, state).state).toBe("suggested");
  for (const t of [{ ...session, kind: "maestro" as const }, { ...session, card: { key: "PF-123", url: "", tracker: "jira" as const } }])
    expect(resolveReviewCard(same, t, options, state).state).not.toBe("linked");
});
it("respects the tracker of the same MR without blacklisting valid ME.PRO keys", () => {
  const both = { ...options, jiraUrl: "https://jira.example" };
  const sourceBranch = "feature/MW-91140";
  const target = { ...mr, title: "Update", sourceBranch };
  const task = { ...session, branch: sourceBranch, card: { key: "MW-91140", tracker: "jira" as const, url: "" } };
  const exact = { cr: { number: 1, provider: "gitlab", gitlab: { iid: 1, accountId: 7, projectId: 3,
    instance: mr.scope.instance, branch: sourceBranch, role: "other" } } } as ChangeState;
  expect(resolveReviewCard({ ...target, title: "ME.PRO mw-91140 - Ajuste" }, task, both, exact).keys).toEqual([]);
  expect(resolveReviewCard(target, task, both, exact)).toEqual({ state: "none", keys: [] });
  expect(resolveReviewCard(target, null, { ...both, keys: "jira" }).state).toBe("none");
  expect(resolveReviewCard(target, null, both).state).toBe("suggested");
  expect(resolveReviewCard({ ...target, iid: 2 }, task, both, exact).state).toBe("suggested");
  expect(resolveReviewCard({ ...target, title: "ME.PRO PI-42 - Ajuste" }, task, both, exact).keys).toEqual(["PI-42"]);
});

it("mepro_offline and no_corporate_calls_personal", () => {
  const linked = { state: "linked" as const, keys: ["PF-123"] };
  expect(keysToRead([linked], {}, false)).toEqual([]);
  expect(keysToRead([linked], { "PF-123": {} as MeproCard }, true)).toEqual([]);
  expect(keysToRead([linked, linked], {}, true)).toEqual(["PF-123"]);
  expect(resolveReviewCard(mr, session, { meproUrl: "" }, state).state).toBe("none");
});
it("pdd_scope requires a known path through parents", () => {
  const work = { key: "PI-10", kind: "pdd" as const };
  const cards = [{ key: "PI-1", paiKey: "PI-2" }, { key: "PI-2", paiKey: "PI-10" }] as MeproCard[];
  expect(reviewMatchesWork("PI-1", work, cards)).toBe(true);
  expect(reviewMatchesWork("PI-1", work, cards.slice(0, 1))).toBe(false);
});

it("only reuses recent metadata for this review consultation", () => {
  const seen = { "PF-123": {} as MeproCard };
  const linked = [{ state: "linked" as const, keys: ["PF-123"] }];
  expect(keysToRead(linked, seen, true, 1_000, 120_999)).toEqual([]);
  expect(keysToRead(linked, seen, true, 1_000, 121_000)).toEqual(["PF-123"]);
});
