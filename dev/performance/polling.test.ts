import { describe, expect, it } from "vitest";
import type { Session } from "../../src/types";
import type { ChangeRequest } from "../../src/lib/board";
import { decideFeedback, feedbackFor } from "../../src/lib/feedback";
import { pendingNews } from "../../src/lib/feedbackDispatch";
import { shouldRead, simulate, type Observation } from "./polling";

const session: Session = { id: "child", title: "T", projectId: "p", cwd: "work", status: "idle", branch: "fix" };
const quiet: Observation = { session, change: { cr: null }, build: { builds: [], error: null } };
const failed: ChangeRequest = {
  provider: "gitlab", gitlab: { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 23, branch: "fix", targetBranch: "main", headSha: "abc", mergeCommitSha: null },
  number: 23, state: "open", draft: false, targetBranch: "main",
  title: "T", webUrl: "u", headSha: "abc", conflict: false, blocker: null, review: "pending",
  approvedBy: [], comments: 0, ci: "failed",
};

describe("offline polling experiment", () => {
  it("measures timer requests over 12 cycles and staggers idle sessions", () => {
    expect(simulate(25, 10, 0)).toEqual({ current: 600, candidate: 360, busiest: 30 });
    expect(simulate(25, 10, 5)).toEqual({ current: 600, candidate: 440, busiest: 38 });
    expect(simulate(25, 10, 15)).toEqual({ current: 600, candidate: 600, busiest: 50 });
  });

  it("keeps a session eligible for automatic feedback on the fast path", () => {
    const finished = { ...session, status: "finished" } as const;
    expect(decideFeedback(finished, feedbackFor(failed), "auto", 0).action).toBe("auto");
    expect(shouldRead({ ...quiet, session: finished }, 1, 0)).toBe(true);
  });

  it("keeps a PDD child visible to its maestro even while idle", () => {
    const work = { kind: "pdd", key: "PI-8" } as const;
    const child = { ...session, work };
    const book = { userId:7, base:"https://gl", version:0, rules:[] };
    const parent = { ...session, id: "parent", work, kind: "maestro", status: "finished" } as const;
    expect(pendingNews(parent, [parent, child], { child: { cr: failed } }, {}, book)).not.toBeNull();
    const other = { ...failed, gitlab: { ...failed.gitlab!, role: "other" as const } };
    expect(pendingNews(parent, [parent, child], { child: { cr: other } }, {}, book)).toBeNull();
    expect(shouldRead({ ...quiet, session: child }, 1, 0)).toBe(true);
  });

  it("only slows verified empty snapshots and never delays explicit reads", () => {
    expect(shouldRead(quiet, 1, 0)).toBe(false);
    expect(shouldRead(quiet, 3, 0)).toBe(true);
    for (const event of ["manual", "focus", "resume", "configuration", "branch"] as const) {
      expect(shouldRead(quiet, 1, 0, event)).toBe(true);
    }
    for (const override of [
      { change: undefined }, { change: { loading: true } }, { change: { cr: failed } },
      { build: { builds: [], error: "offline" } }, { change: { error: "offline" } },
      { build: undefined }, { visible: true }, { session: { ...session, pendingFeedback: "test" } },
    ] satisfies Partial<Observation>[]) expect(shouldRead({ ...quiet, ...override }, 1, 0)).toBe(true);
  });
});
