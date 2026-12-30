import { describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { BuildState, ChangeRequest, ChangeState } from "../lib/board";
import { decisionQueue } from "../lib/decisionQueue";
import { deliverySteps } from "../lib/deliverySteps";
import { taskItems } from "../lib/taskList";
import { taskState } from "../lib/taskState";
import type { Session } from "../types";
import { resolveDeliveryStep, taskDelivery } from "./taskDelivery";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const sha = "a".repeat(40);
const request: ChangeRequest = {
  provider: "github", number: 64, title: "Example", state: "open", draft: false, webUrl: "https://example.test/pull/64",
  targetBranch: "main", headSha: sha, conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 2, ci: "failed",
};
function example(state: ChangeState = { cr: request }, revision: string | null = sha, over: Partial<Session> = {}, opinion: boolean | "kept" = false) {
  const s: Session = { id: "clicked", projectId: "p", title: "Example", status: "idle", branch: "feature", cwd: "C:/example", ...over };
  const builds: BuildState = { builds: [{ provider: "jenkins", config: "c", name: "Test", id: "4", number: "4", revision,
    webUrl: "https://example.test/build/4", ci: "failed", statusText: null }], error: null };
  const decisions = decisionQueue({ sessions: [s], mrs: { clicked: state }, opinions: opinion ? new Map([[s.id, opinion === "kept" ? { result: "kept" } : { request: "ask" }]]) : undefined });
  const steps = deliverySteps({ session: s, state, builds, opinion: opinion === true, qa: !!s.card }).reverse();
  const [task] = taskItems({ sessions: [s], projects: [], cards: {}, states: { clicked: state }, decisions, stepsOf: () => steps,
    stateOf: session => taskState({ session, steps, decision: decisions[0] }) });
  const onDelivery = vi.fn(), onMr = vi.fn();
  const project = (compact = false) => taskDelivery({ task, state, builds, onDelivery, onMr, compact });
  return { task, state, builds, project, onDelivery, onMr };
}

describe("task delivery destinations", () => {
  it("keeps the same controls across status updates but replaces them when the review or access changes", () => {
    const gitlab = { role: "self" as const, accountId: 7, instance: "example.test", project: "g/p", projectId: 2,
      iid: 64, branch: "feature", targetBranch: "main", headSha: sha, mergeCommitSha: null };
    const cr = { ...request, provider: "gitlab" as const, gitlab };
    const key = (state: ChangeState, session = {}) => example(state, sha, session).project().requestKey;
    const original = key({ cr });
    expect(key({ cr: { ...cr, comments: 9, ci: "passed", updatedAt: "later" } })).toBe(original);
    for (const change of [{ number: 65 }, { headSha: "b".repeat(40) }, { webUrl: "new" }, { state: "merged" as const }])
      expect(key({ cr: { ...cr, ...change } })).not.toBe(original);
    for (const change of [{ accountId: 8 }, { projectId: 3 }, { role: "other" as const }, { headSha: "c".repeat(40) }])
      expect(key({ cr: { ...cr, gitlab: { ...gitlab, ...change } } })).not.toBe(original);
    expect(key({ cr, readOnly: true })).not.toBe(original);
    expect(key({ cr: null })).not.toBe(original);
    expect(key({ cr }, { restarts: 2 })).not.toBe(original);
  });

  it("identifies a build independently of its status and display number", () => {
    const { project, builds } = example();
    const { buildKey, requestKey } = project();
    const original = builds.builds[0];
    builds.builds[0] = { ...original, ci: "passed", statusText: "OK" };
    expect(project().buildKey).toBe(buildKey);
    for (const change of [{ id: "5" }, { config: "other" }, { webUrl: "new" }, { revision: null }]) {
      builds.builds[0] = { ...original, ...change };
      expect(project().buildKey).not.toBe(buildKey);
      expect(project().requestKey).toBe(requestKey);
    }
  });

  it("uses step identity, keeps approval internal and never dispatches a merge command", () => {
    const { task, project, onDelivery, onMr } = example();
    const { points, menu } = project();
    expect(onDelivery).not.toHaveBeenCalled();
    for (const [id, step, part] of [["ci", "ci", "ci"], ["comments", "review", "comments"], ["merge", "merge", undefined]]) {
      points.find(p => p.id === id)!.destination!.run();
      expect(onDelivery).toHaveBeenLastCalledWith({ session: task.session, step: task.steps.find(x => x.id === step), request, part });
    }
    expect(points.find(p => p.id === "approval")?.destination).toBeUndefined();
    expect(menu.map(x => x.label)).toEqual(["Abrir Alterações", "Abrir o build"]);
    expect(onMr).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    menu[1].onClick();
    expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://example.test/build/4");
  });

  it.each([null, "b".repeat(40), "short"])("keeps CI in Summary without a verified build (%s)", revision => {
    const { project, onDelivery } = example({ cr: request }, revision);
    const { menu, points } = project();
    expect(menu.map(x => x.label)).not.toContain("Abrir o build");
    const ci = points.find(p => p.id === "ci")!;
    expect(ci.url).toBeUndefined();
    ci.destination!.run();
    expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ part: "ci" }));
  });

  it("leaves the current routes in place without a consumer or delivery steps", () => {
    const { task, state, builds, project } = example();
    const current = taskDelivery({ task, state, builds, compact: false });
    expect(current.menu).toEqual([]);
    expect(current.points.every(p => !p.destination)).toBe(true);
    expect(current.points.find(p => p.id === "ci")?.url).toBe("https://example.test/build/4");
    task.steps = [];
    expect(project().menu).toEqual([]);
    expect(project().points.every(p => !p.destination)).toBe(true);
  });

  it.each(["merged", "closed"] as const)("keeps both Summary intents for a %s request without points", state => {
    const seen = { ...request, state };
    const { project, onDelivery, onMr } = example({ cr: seen }, sha, { card: { key: "DS-31", url: "https://example.test/card" } });
    const { points, menu } = project(state === "merged");
    expect(points).toEqual([]);
    expect(menu.map(x => x.label)).not.toContain("Abrir o build");
    for (const item of menu) item.onClick();
    expect(onDelivery.mock.calls.map(([d]) => [d.step.id, d.part])).toEqual([["code", undefined], ["ci", "ci"], ["review", "comments"]]);
    expect(onMr).toHaveBeenCalledTimes(state === "merged" ? 1 : 0);
    if (state === "merged") expect(onMr).toHaveBeenCalledWith("clicked");
    expect(project(false).menu.some(x => x.label.includes("#64"))).toBe(false);
  });

  it("adds the provider link only for a reference missing from the common menu", () => {
    const { project, onDelivery } = example({ cr: request, readOnly: true });
    project().menu.find(x => x.label.includes("GitHub"))!.onClick();
    expect(onDelivery).toHaveBeenCalledWith(expect.objectContaining({ step: expect.objectContaining({ id: "mr" }), request }));
    expect(example({ cr: { ...request, webUrl: "" }, readOnly: true }).project().menu.some(x => x.label.includes("GitHub"))).toBe(false);
  });

  it("uses the first decision, including a kept opinion, instead of guessing from the step tone", () => {
    const waiting = example({ cr: null }, null, { status: "input" }, true);
    expect(waiting.task.row?.reasons.map(r => r.kind)).toEqual(["input", "opinion"]);
    expect(waiting.project().menu.map(x => x.label)).toEqual(["Abrir agente", "Abrir Alterações"]);
    const kept = example({ cr: null }, null, {}, "kept");
    expect(kept.task.row?.reasons[0].kind).toBe("opinionResult");
    expect(kept.project().menu.map(x => x.label)).toEqual(["Abrir Opinião", "Abrir Alterações"]);
    const blocked = example({ cr: request }, sha, {}, "kept");
    expect(blocked.task.row?.target).not.toBe("opinion");
    expect(blocked.project().menu.map(x => x.label)).not.toContain("Abrir Opinião");
  });

  it("keeps a verified build in the menu even when the worst CI comes from the provider", () => {
    const { project, builds } = example({ cr: request }, "b".repeat(40));
    builds.builds.push({ ...builds.builds[0], ci: "passed", revision: sha, webUrl: "https://example.test/build/5" });
    expect(project().points.find(p => p.id === "ci")?.url).toBeUndefined();
    project().menu.find(x => x.label === "Abrir o build")!.onClick();
    expect(openUrl).toHaveBeenLastCalledWith("https://example.test/build/5");
  });

  it("keeps Changes available alongside the primary opinion or agent without a request", () => {
    for (const [status, opinion, label] of [["idle", true, "Abrir Opinião"], ["working", false, "Abrir agente"]] as const) {
      const { project, onDelivery } = example({ cr: null }, null, { status }, opinion);
      const { menu, points } = project();
      expect(points).toEqual([]);
      expect(menu.map(x => x.label)).toEqual([label, "Abrir Alterações"]);
      for (const action of menu) action.onClick();
      expect(onDelivery.mock.calls.map(([d]) => [d.step.id, d.request])).toEqual([["code", null], ["mr", null]]);
    }
    expect(example({ cr: null }).project().menu.map(x => x.label)).toEqual(["Abrir Alterações"]);
  });
});
describe("resolveDeliveryStep", () => {
  it("requires the same live session, origin, version, read access and step", () => {
    const { task, state, project, onDelivery } = example();
    project().points.find(p => p.id === "comments")!.destination!.run();
    const [intent] = onDelivery.mock.calls[0];
    const resolve = (session: Session | undefined, current: ChangeState | undefined, steps = task.steps, connected = true) =>
      resolveDeliveryStep(intent, session, current, steps, { github: connected ? { username: null } : null, gitlab: null });
    expect(resolve({ ...task.session }, state)).toBe(task.steps.find(s => s.id === "review"));
    for (const change of [{ id: "other" }, { cwd: "other" }, { projectId: "p2" }, { branch: "other" }, { restarts: 1 }])
      expect(resolve({ ...task.session, ...change }, state)).toBeUndefined();
    expect(resolve(undefined, state)).toBeUndefined();
    expect(resolve(task.session, undefined)).toBeUndefined();
    expect(resolve(task.session, { cr: null })).toBeUndefined();
    expect(resolve(task.session, { cr: request, readOnly: true })).toBeUndefined();
    expect(resolve(task.session, state, [])).toBeUndefined();
    expect(resolve(task.session, state, task.steps, false)).toBeUndefined();
    for (const change of [{ number: 65 }, { headSha: "b".repeat(40) }, { webUrl: "https://example.test/replaced" }, { targetBranch: "next" }])
      expect(resolve(task.session, { cr: { ...request, ...change } })).toBeUndefined();
  });

  it("allows a current PR on profile failure but never substitutes another known GitHub login", () => {
    const { task, state, builds, onDelivery } = example();
    const forLogin = (githubLogin?: string) => taskDelivery({ task, state, builds, onDelivery, compact: false, githubLogin });
    const resolve = (github: { username: string } | null | undefined | "failed", current = state) =>
      resolveDeliveryStep(onDelivery.mock.lastCall![0], task.session, current, task.steps, { github, gitlab: null });
    forLogin().points.find(p => p.id === "ci")!.destination!.run();
    expect(resolve("failed")?.id).toBe("ci");
    expect(resolve("failed", { error: "denied" })).toBeUndefined();
    expect(resolve("failed", { cr: { ...request, headSha: "b".repeat(40) } })).toBeUndefined();
    expect(resolve(undefined)).toBeUndefined();
    expect(resolve(null)).toBeUndefined();
    forLogin("alice").points.find(p => p.id === "ci")!.destination!.run();
    expect(resolve({ username: "alice" })?.id).toBe("ci");
    expect(resolve({ username: "bob" })).toBeUndefined();
    expect(resolve("failed")).toBeUndefined();
    expect(forLogin("bob").requestKey).not.toBe(forLogin("alice").requestKey);
  });

  it("accepts the current GitLab reference without promoting it to an owned request", () => {
    const gitlab = { role: "other" as const, accountId: 7, instance: "example.test", project: "g/p", projectId: 2,
      iid: 64, branch: "feature", targetBranch: "main", headSha: sha, mergeCommitSha: null };
    const cr = { ...request, provider: "gitlab" as const, gitlab };
    const { task, state, project, onDelivery } = example({ cr, readOnly: true });
    project().points.find(p => p.id === "merge")!.destination!.run();
    const [intent] = onDelivery.mock.calls[0];
    const resolve = (account: number | null | undefined | "failed", current = state) => resolveDeliveryStep(intent, task.session, current, task.steps, { github: null, gitlab: account });
    expect(resolve(7)?.id).toBe("merge");
    expect(resolve("failed")?.id).toBe("merge");
    expect(resolve(undefined)).toBeUndefined();
    expect(resolve("failed", { cr: null })).toBeUndefined();
    expect(resolve("failed", { cr: { ...cr, gitlab: { ...gitlab, accountId: 8 } }, readOnly: true })).toBeUndefined();
    expect(resolve("failed", { cr: { ...cr, gitlab: { ...gitlab, role: "self" } } })).toBeUndefined();
    expect(resolve(8)).toBeUndefined();
    expect(resolve(null)).toBeUndefined();
    expect(resolve(7, { cr: { ...cr, gitlab: { ...gitlab, projectId: 3 } }, readOnly: true })).toBeUndefined();
    expect(resolve(7, { cr: { ...cr, gitlab: { ...gitlab, role: "self" } } })).toBeUndefined();
  });

  it("does not substitute a newly discovered request for Changes", () => {
    const { task, state, project, onDelivery } = example({ cr: null });
    project().menu[0].onClick();
    const [intent] = onDelivery.mock.calls[0];
    const auth = { github: null, gitlab: null };
    expect(resolveDeliveryStep(intent, task.session, state, task.steps, auth)?.id).toBe("code");
    expect(resolveDeliveryStep(intent, task.session, { cr: request }, task.steps, auth)).toBeUndefined();
  });
});
