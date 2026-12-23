import { describe, expect, it, vi } from "vitest";
import { canApplyTaskEffect, requiresMoveApproval, taskMrKey, planReviews, readBuilds, visibleReviews } from "./reviewPoll";
import { buildsOf, cardStatus, crOf, laneSessions, sameReplyTarget, sameReview, type Build, type ChangeRequest } from "./board";

describe("atualização do quadro", () => {
  it("other_before_first_poll and unknown_after_switch block transitions", () => {
    expect(canApplyTaskEffect("reused", undefined, "open")).toBe(false);
    expect(canApplyTaskEffect("reused", { error: "offline" }, "open")).toBe(false);
    expect(canApplyTaskEffect("investigation", { cr: null }, "open")).toBe(false);
  });
  it("own_task_no_mr still starts development", () => {
    expect(canApplyTaskEffect("new", undefined, "open", false)).toBe(true);
    expect(canApplyTaskEffect("new", undefined, "open", true)).toBe(false);
    expect(canApplyTaskEffect("reused", { cr: null }, "open")).toBe(true);
    expect(canApplyTaskEffect("reused", { cr: null }, "merged")).toBe(false);
  });
  it("requires explicit approval for a reused branch without an MR, even in automatic mode", () => {
    expect(requiresMoveApproval("auto", "reused", { cr: null }, "open")).toBe(true);
    expect(requiresMoveApproval("auto", "new", { cr: null }, "open")).toBe(false);
    expect(requiresMoveApproval("ask", "new", { cr: null }, "open")).toBe(true);
    expect(canApplyTaskEffect("reused", { unsupported: true }, "open")).toBe(false);
    expect(canApplyTaskEffect("new", { unsupported: true }, "open")).toBe(true);
  });
  it("preserva os jobs esperados mesmo sem conexão, com erro ou resposta parcial", async () => {
    const expected = { teamcity: ["api"], jenkins: ["tests"] };
    const read = vi.fn(async () => ({ builds: [], error: "parcial" }));
    expect(await readBuilds(expected, false, false, read)).toMatchObject({ expected, builds: [], error: expect.any(String) });
    expect(read).not.toHaveBeenCalled();
    expect(await readBuilds(expected, true, false, read)).toMatchObject({ expected, error: "parcial" });
    expect(read).toHaveBeenCalledWith({ teamcity: ["api"], jenkins: [] });
    expect(await readBuilds(expected, true, true, async () => { throw Error("falhou"); })).toMatchObject({ expected, builds: [], error: "Error: falhou" });
    expect(await readBuilds(undefined, true, true, read)).toBeNull();
  });
});

describe("builds visíveis durante a atualização do quadro", () => {
  const sessions = [{ id: "s", projectId: "p", cwd: "x", branch: "main" }, { id: "other", projectId: "other", cwd: "y", branch: null }];
  const jobs = { teamcity: ["api"], jenkins: [] };
  const projects = [{ id: "p", builds: jobs }];
  const servers = { connected: true, githubUrl: "", gitlabUrl: "", teamcity: true, jenkins: false, teamcityUrl: "https://tc", jenkinsUrl: "" };
  const approved: ChangeRequest = {
    provider: "gitlab", number: 1, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "main",
    headSha: "b".repeat(40), conflict: false, blocker: null, review: "approved", approvedBy: [], comments: 0, ci: "passed",
  };
  const build: Build = {
    provider: "teamcity", config: "api", name: "api", id: "1", number: "1",
    ci: "passed", webUrl: "u", revision: approved.headSha, statusText: null,
  };

  it("keeps an unresolved author visible without creating an author action", () => {
    const cr = { ...approved, gitlab: { ...{ role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null }, role: "unknown" as const }, conflict: true };
    const session = { ...sessions[0], title: "test", status: "idle" as const };
    expect(laneSessions([session], "review", { s: { cr } })).toEqual([session]);
    expect(laneSessions([session], "action", { s: { cr } })).toEqual([]);
    expect(crOf({ cr })).toBeNull();
  });

  it("separates an MR conversation from a revision-specific action", () => {
    const mr = { ...approved, gitlab: { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null } };
    const pushed = { ...mr, headSha: "c".repeat(40), gitlab: { ...mr.gitlab, headSha: "c".repeat(40) } };
    expect(sameReplyTarget(mr, pushed)).toBe(true);
    expect(sameReview(mr, pushed)).toBe(false);
    expect(sameReplyTarget(mr, { ...pushed, state: "closed" })).toBe(false);
    expect(sameReplyTarget(mr, { ...pushed, number: 2 })).toBe(false);
    for (const change of [{ role: "other" as const }, { accountId: 9 }, { projectId: 5 }, { instance: "https://other" }, { branch: "other" }]) {
      expect(sameReplyTarget(mr, { ...pushed, gitlab: { ...pushed.gitlab, ...change } })).toBe(false);
    }
  });

  it("only carries an observed open MR across pushes on the same task and account", () => {
    const session = { ...sessions[0], title: "test", status: "idle" as const, branch: "fix", card: { key: "PF-1", url: "u" } };
    const gitlab = { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl",
      iid: 1, branch: "fix", targetBranch: "main", headSha: approved.headSha, mergeCommitSha: null };
    const observed = taskMrKey(session, { cr: { ...approved, gitlab } });
    expect(observed).toBeTruthy();
    const pushed = "c".repeat(40);
    const cr = { ...approved, state: "merged" as const, headSha: pushed, gitlab: { ...gitlab, headSha: pushed, mergeCommitSha: "d".repeat(40) } };
    expect(taskMrKey(session, { cr })).toBe(observed);
    expect(taskMrKey({ ...session, card: { key: "PF-2", url: "u" } }, { cr })).not.toBe(observed);
    expect(taskMrKey({ ...session, branch: "another" }, { cr })).toBeNull();
    expect(taskMrKey(session, { cr, readOnly: true })).toBeNull();
    for (const change of [{ iid: 2 }, { accountId: 8 }, { projectId: 18 }, { instance: "https://gl2" }, { targetBranch: "develop" }]) {
      expect(taskMrKey(session, { cr: { ...cr, gitlab: { ...cr.gitlab, ...change } } })).not.toBe(observed);
    }
  });

  it("reused_branch_with_merged_mr_asks_in_auto until the same MR was observed open for this task", () => {
    const gitlab = { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null };
    const cr = { ...approved, gitlab, state: "merged" as const };
    for (const event of ["merged", "deployed"] as const) {
      expect(requiresMoveApproval("auto", "reused", { cr }, event)).toBe(true);
      expect(requiresMoveApproval("auto", "reused", { cr }, event, true)).toBe(false);
      expect(requiresMoveApproval("ask", "reused", { cr }, event, true)).toBe(true);
      expect(requiresMoveApproval("auto", "reused", { cr: { ...cr, provider: "github" } }, event)).toBe(false);
    }
  });

  it("limits MR effects to development on a verified author's current MR", () => {
    const gitlab = { role: "self" as const, accountId: 7, projectId: 17, project: "g/r", instance: "https://gl", iid: 1, branch: "fix", targetBranch: "main", headSha: "a".repeat(40), mergeCommitSha: null };
    for (const role of ["other", "unknown", "self"] as const) {
      const cr = { ...approved, gitlab: { ...gitlab, role } };
      const merged = { ...cr, state: "merged" as const };
      for (const event of ["open", "review", "merged", "deployed"] as const) {
        const state = { cr: event === "merged" || event === "deployed" ? merged : cr };
        expect(canApplyTaskEffect("reused", state, event)).toBe(role === "self");
        expect(canApplyTaskEffect("investigation", state, event)).toBe(false);
      }
    }
  });

  it("não libera o merge quando o primeiro job é configurado, antes da leitura", () => {
    const plan = planReviews(sessions, projects, servers);
    const pending = visibleReviews(plan).builds;
    expect(cardStatus({ status: "finished" }, approved, pending.s).lane).toBe("review");
    expect(cardStatus({ status: "finished" }, approved, pending.other).lane).toBe("ready");
  });

  it("oculta resultados anteriores ao trocar jobs, servidor ou conexão até nova leitura", () => {
    const plan = planReviews(sessions, projects, servers);
    const snapshot = new Map([["s", { ...plan.get("s")!, change: { cr: approved }, build: { expected: jobs, builds: [build], error: null }, at: 1 }]]);
    expect(cardStatus({ status: "finished" }, approved, visibleReviews(plan, snapshot).builds.s).lane).toBe("ready");
    for (const next of [
      planReviews(sessions, [{ id: "p", builds: { ...jobs, jenkins: ["tests"] } }], servers),
      planReviews(sessions, projects, { ...servers, teamcityUrl: "https://new" }),
      planReviews(sessions, projects, { ...servers, teamcity: false }),
      planReviews(sessions, projects, { ...servers }),
    ]) {
      const pending = visibleReviews(next, snapshot).builds;
      expect(cardStatus({ status: "finished" }, approved, pending.s).lane).toBe("review");
      expect(buildsOf(pending.s)).toEqual([]);
    }
    expect(visibleReviews(planReviews(sessions, [], servers), snapshot).builds.s).toBeUndefined();
  });
});
