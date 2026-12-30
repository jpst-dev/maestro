import { expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest } from "./board";
import type { MeproCard } from "./mepro";
import { finishReveal, requestSummary, summaryStage, sameOrigin } from "./summaryStage";

const session = { id: "a", cwd: "C:/a", branch: "feature/PI-6034", mepro: { key: "PI-6034", back: "qa", status: "Return QA" } } as Session;
const card = { key: "PI-6034", status: "Return QA" } as MeproCard;
const cr = { provider: "gitlab", number: 418, webUrl: "https://example.test/418", state: "open", headSha: "a", gitlab: { accountId: 7, projectId: 1, iid: 418 } } as ChangeRequest;

it("prioritizes only a verified return, even after merge", () => {
  expect(summaryStage(session, { cr: { ...cr, state: "merged" } }, card)).toBe("qa");
  expect(summaryStage(session, { cr }, card)).toBe("qa");
  for (const unverified of [undefined, { ...card, key: "PI-6035" }, { ...card, status: "Done" }]) {
    expect(summaryStage(session, { cr }, unverified)).toBe("review");
    expect(summaryStage(session, { cr: null }, unverified)).toBe("development");
  }
  expect(summaryStage({ ...session, mepro: { ...session.mepro!, back: "reopened" } }, undefined, card)).toBe("development");
  expect(summaryStage({ ...session, branch: "PI-1" }, undefined, card)).toBe("development");
});

it("keeps the latest click even for the same target", () => {
  for (const part of ["ci", "review", "comments", undefined] as const) {
    const first = requestSummary(session, cr, part);
    const second = requestSummary(session, cr, part);
    expect(finishReveal(second, first)).toBe(second);
    expect(finishReveal(second, second)).toBeNull();
    expect(finishReveal(null, first)).toBeNull();
    expect(sameOrigin(second, session, { ...cr })).toBe(true);
    expect(sameOrigin(second, { ...session, id: "b" }, cr)).toBe(false);
    expect(sameOrigin(second, { ...session, cwd: "C:/b" }, cr)).toBe(false);
    expect(sameOrigin(second, { ...session, branch: "other" }, cr)).toBe(false);
    for (const changed of [null, { ...cr, number: 419 }, { ...cr, headSha: "b" }, { ...cr, webUrl: "other" },
      { ...cr, gitlab: { ...cr.gitlab!, accountId: 8 } }, { ...cr, gitlab: { ...cr.gitlab!, projectId: 8 } }])
      expect(sameOrigin(second, session, changed)).toBe(false);
  }
});
