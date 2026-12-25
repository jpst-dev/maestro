import { describe, expect, it } from "vitest";
import { addArchived, archiveGroup, archivePlan, canArchive, cleanupText, filterArchived, readArchived, toArchived, type ArchivedSession } from "./archive";
import type { Safety } from "./safety";
import type { ChangeRequest } from "./board";
import type { Session } from "../types";

const clean: Safety = { changeCount: 0, changes: [], unpushed: { count: 0, upstream: "origin/x", commits: [] }, orphanCommits: 0, localFiles: [], localFilesComplete: true, errors: [] };
const wt = { worktreePath: "C:/wt/PF-1/meweb", branch: "feature/PF-1" };
const cr = (state: ChangeRequest["state"]): ChangeRequest => ({
  provider: "gitlab", number: 42, title: "PF-1 Frete", state, draft: false, webUrl: "https://gitlab/x/-/merge_requests/42", targetBranch: "develop",
  headSha: "abc", conflict: false, blocker: null, review: "approved", approvedBy: [], comments: 0, ci: "passed",
});

describe("canArchive", () => {
  it("só com PR mergeado e fora do maestro", () => {
    expect(canArchive({}, cr("merged"))).toBe(true);
    expect(canArchive({}, cr("open"))).toBe(false);
    expect(canArchive({}, null)).toBe(false);
    expect(canArchive({ kind: "maestro" }, cr("merged"))).toBe(false);
  });
});

describe("archivePlan", () => {
  it("preserves a clean checkout and its branch when exit evidence is missing", () => {
    const plan = archivePlan(wt, clean, { exists: true, extra: 0, commits: [] }, "Sem prova de saída");
    expect(plan).toMatchObject({ removeWorktree: false, deleteBranch: false, note: "Sem prova de saída" });
    expect(plan.steps.map(s => s.done)).toEqual([true, false, false]);
  });

  it("tudo limpo: remove a worktree e apaga a branch", () => {
    const p = archivePlan(wt, clean, { exists: true, extra: 0, commits: [] });
    expect([p.removeWorktree, p.deleteBranch, p.note]).toEqual([true, true, null]);
    expect(p.steps.map((s) => s.done)).toEqual([true, true, true]);
  });

  it("alteração sem commit: mantém worktree e branch, sem forçar", () => {
    const p = archivePlan(wt, { ...clean, changeCount: 1, changes: [{ status: " M", path: "a.cs" }] }, { exists: true, extra: 0, commits: [] });
    expect([p.removeWorktree, p.deleteBranch]).toEqual([false, false]);
    expect(p.steps[1].text).toMatch(/Mantém a worktree/);
    expect(p.note).toBe("a worktree tinha algo que se perderia");
  });

  it("conferência incompleta ou com erro também mantém", () => {
    expect(archivePlan(wt, { ...clean, localFilesComplete: false }, null).removeWorktree).toBe(false);
    expect(archivePlan(wt, { ...clean, errors: ["x"] }, null).removeWorktree).toBe(false);
  });

  it("commit fora do PR: remove a worktree e mantém a branch", () => {
    const p = archivePlan(wt, clean, { exists: true, extra: 2, commits: ["a1 x", "b2 y"] });
    expect([p.removeWorktree, p.deleteBranch]).toEqual([true, false]);
    expect(p.steps[2].text).toBe("Mantém a branch local feature/PF-1: 2 commits ficaram fora do PR");
    expect(p.note).toBe("2 commits fora do PR");
  });

  it("branch que já não existe não aparece", () => {
    const p = archivePlan(wt, clean, { exists: false, extra: 0, commits: [] });
    expect(p.deleteBranch).toBe(false);
    expect(p.steps).toHaveLength(2);
  });

  it("sessão na pasta principal só fecha", () => {
    const p = archivePlan({ branch: "feature/x" }, null, null);
    expect([p.removeWorktree, p.deleteBranch]).toEqual([false, false]);
    expect(p.steps[1].text).toMatch(/pasta principal/);
  });
});

describe("registro", () => {
  const s = { id: "s1", projectId: "p1", title: "PF-1 Frete", branch: "feature/PF-1", cwd: "C:/wt", status: "idle", card: { key: "PF-1", url: "u" }, claudeSession: "c1", workedMs: 60000 } as Session;
  const a = toArchived(s, "meweb", cr("merged"), { worktree: "removed", branch: "deleted", note: null }, 1000);

  it("guarda PR, card e o que foi limpo", () => {
    expect(a.pr).toEqual({ kind: "MR", ref: "!42", url: "https://gitlab/x/-/merge_requests/42", title: "PF-1 Frete" });
    expect([a.projectName, a.card?.key, a.claudeSession, a.archivedAt]).toEqual(["meweb", "PF-1", "c1", 1000]);
    expect(cleanupText(a)).toBe("worktree removida · branch local apagada");
    expect(cleanupText({ worktree: "none", branchState: "none" })).toBe("só a sessão fechada");
  });

  it("não repete o id, põe o novo na frente e lê só o que é válido", () => {
    const b: ArchivedSession = { ...a, id: "s2", archivedAt: 2000 };
    const list = addArchived(addArchived([a], b), { ...a, archivedAt: 3000 });
    expect(list.map((x) => [x.id, x.archivedAt])).toEqual([["s1", 3000], ["s2", 2000]]);
    expect(readArchived([a, null, { id: 1 }, "x"])).toEqual([a]);
    expect(readArchived(undefined)).toEqual([]);
  });

  it("busca por card, PR, branch e projeto", () => {
    const list = [a, { ...a, id: "s2", title: "Outra", card: null, pr: null, branch: "main", projectName: "api" }];
    expect(filterArchived(list, "pf-1").map((x) => x.id)).toEqual(["s1"]);
    expect(filterArchived(list, "!42").map((x) => x.id)).toEqual(["s1"]);
    expect(filterArchived(list, "api").map((x) => x.id)).toEqual(["s2"]);
    expect(filterArchived(list, "  ")).toHaveLength(2);
  });
});

describe("archiveGroup", () => {
  const now = new Date(2026, 11, 16, 10).getTime();
  it("agrupa por dia recente e depois por mês", () => {
    expect(archiveGroup(new Date(2026, 11, 16, 1).getTime(), now)).toBe("Hoje");
    expect(archiveGroup(new Date(2026, 11, 15, 23).getTime(), now)).toBe("Ontem");
    expect(archiveGroup(new Date(2026, 11, 11).getTime(), now)).toBe("Nesta semana");
    expect(archiveGroup(new Date(2026, 10, 2).getTime(), now)).toBe("Novembro de 2026");
  });
});
