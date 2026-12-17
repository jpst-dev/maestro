import { describe, expect, it, vi } from "vitest";
import { planReviews, readBuilds, visibleReviews } from "./reviewPoll";
import { buildsOf, cardStatus, type Build, type ChangeRequest } from "./board";

describe("atualização do quadro", () => {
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
