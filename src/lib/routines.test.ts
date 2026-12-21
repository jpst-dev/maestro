import { expect, it, vi } from "vitest";
import snapshot from "../../dev/fixtures/mepro-team.json";
import { buildTeamReport, type FixedReport } from "./teamReport";
import { exampleDrafts, previewRoutine, routineFacts, sourceKeys, verifiedFacts } from "./routines";
import { composeReport } from "./reportApi";
import { invoke } from "./diagnostics";
import { EDITION } from "./edition";

vi.mock("./diagnostics", () => ({ invoke: vi.fn() }));
const request: FixedReport = { kind:"sprint", groupBy:"assignee", staleDays:3, types:{ mode:"exclude", values:[] },
  selection:{ kind:"team", team:"Privado", projectCodes:["ALFA","BETA","GAMA"], sprint:{ kind:"all" } } };
const report = buildTeamReport(snapshot, request, snapshot.checkedAt);
const facts = routineFacts(report, false);

it("fixed_report_unchanged, projection contains only local counts", () => {
  const before = JSON.stringify(report);
  expect(facts["Itens de trabalho"]).toBe(report.work.length);
  expect(facts["Impedimentos confirmados"]).toBe(report.blocked.length);
  expect(JSON.stringify(facts)).not.toMatch(/Privado|DEMO-|ALFA|Ana/);
  expect(JSON.stringify(report)).toEqual(before);
});
it("each local reference expands to exactly the matching report items", () => {
  for (const [label, count] of Object.entries(facts)) {
    const keys = sourceKeys(report, label);
    expect(new Set(keys).size).toBe(count);
  }
  expect(sourceKeys(report, "Impedimentos confirmados")).toEqual(report.blocked.map(row => row.key));
  expect(sourceKeys(report, "Outra fonte")).toEqual([]);
});
it("partial_no_composition on scope, count or source changes", () => {
  expect(verifiedFacts(report, false, facts)).toEqual(facts);
  expect(verifiedFacts(report, false, { ...facts, "QA":999 })).toBeNull();
  expect(verifiedFacts(report, false, { ...facts, "Ana":1 })).toBeNull();
  expect(verifiedFacts({ ...report, sprintMisses:[{ project:"X",sprint:"Y" }] }, false, facts)).toBeNull();
  expect(verifiedFacts(report, false, undefined)).toBeNull();
});
it("preview_zero_calls and instructions_do_not_refetch", () => {
  for (const draft of exampleDrafts) expect(previewRoutine(draft.text).length).toBeGreaterThan(0);
  expect(JSON.stringify(previewRoutine("Leia o projeto Privado"))).not.toContain("Privado");
  expect(invoke).not.toHaveBeenCalled();
});
it("model_failure_keeps_counts and the personal edition never invokes the runner", async () => {
  const before = JSON.stringify(report);
  vi.mocked(invoke).mockRejectedValueOnce("changed");
  const call = composeReport({ revision:"v", model:"", effort:"", instructions:"Pauta" });
  await expect(call.promise).rejects.toBe(EDITION.mepro ? "changed" : "denied");
  expect(invoke).toHaveBeenCalledTimes(EDITION.mepro ? 1 : 0);
  expect(JSON.stringify(report)).toBe(before);
});
