import { describe, expect, it } from "vitest";
import { changesReason, daysToExpire, expiryWarning, stageOf, type MergeRequest } from "./board";

const mr = (over: Partial<MergeRequest> = {}): MergeRequest => ({
  iid: 1,
  title: "t",
  state: "opened",
  draft: false,
  webUrl: "u",
  hasConflicts: false,
  mergeStatus: "mergeable",
  comments: 0,
  approvedBy: [],
  targetBranch: "master",
  ...over,
});

describe("stageOf", () => {
  it("sem MR ou MR fechado é construindo", () => {
    expect(stageOf(null)).toBe("building");
    expect(stageOf(undefined)).toBe("building");
    expect(stageOf(mr({ state: "closed" }))).toBe("building");
  });
  it("MR aberto sem nada é revisão", () => {
    expect(stageOf(mr())).toBe("review");
  });
  it("conflito, rascunho e discussões são ajustes, mesmo aprovado", () => {
    expect(stageOf(mr({ hasConflicts: true, approvedBy: ["Maria"] }))).toBe("changes");
    expect(stageOf(mr({ draft: true }))).toBe("changes");
    expect(stageOf(mr({ mergeStatus: "discussions_not_resolved" }))).toBe("changes");
  });
  it("aprovado e mergeado", () => {
    expect(stageOf(mr({ approvedBy: ["Maria"] }))).toBe("approved");
    expect(stageOf(mr({ state: "merged", hasConflicts: true }))).toBe("merged");
  });
  it("motivo dos ajustes", () => {
    expect(changesReason(mr({ hasConflicts: true }))).toBe("Conflito");
    expect(changesReason(mr({ mergeStatus: "discussions_not_resolved" }))).toBe("Discussões abertas");
    expect(changesReason(mr({ draft: true }))).toBe("Rascunho");
    expect(changesReason(mr())).toBeNull();
  });
});

describe("vencimento do token", () => {
  const now = Date.parse("2026-12-06T10:00:00");
  it("conta os dias", () => {
    expect(daysToExpire("2026-12-16", now)).toBe(10);
    expect(daysToExpire(null, now)).toBeNull();
  });
  it("avisa só nos últimos 14 dias", () => {
    expect(expiryWarning("2027-06-01", now)).toBeNull();
    expect(expiryWarning("2026-12-16", now)).toBe("O token do GitLab vence em 10 dias");
    expect(expiryWarning("2026-12-07", now)).toBe("O token do GitLab vence em 1 dia");
    expect(expiryWarning("2026-12-06", now)).toBe("O token do GitLab vence hoje");
    expect(expiryWarning("2026-12-01", now)).toBe("O token do GitLab venceu");
  });
});
