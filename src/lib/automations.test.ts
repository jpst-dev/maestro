import { expect, it, vi } from "vitest";
import { listAutomations, recentActivity, reviewActivity, updateLegacy } from "./automations";
import type { Session } from "../types";
import { decideFeedback } from "./feedback";
import { feedbackTransaction } from "./feedbackDispatch";
import { DEFAULT_SETTINGS } from "./storage";
import type { HistoryEvent } from "./sessionHistory";

const me = { me: true, reviews: true, mepro: true };
const projects = [{ id: "a" }, { id: "b" }];
const list = (settings = DEFAULT_SETTINGS) => listAutomations(settings, projects, me);

it("legacy_modes_roundtrip", () => {
  for (const mode of ["ask", "off", "auto"] as const) {
    const feedback = updateLegacy("feedbackMode", mode);
    expect(feedback).toEqual({ feedbackMode: mode === "ask" ? "button" : mode });
    expect(updateLegacy("meproFlow", mode)).toEqual({ meproFlow: mode });
    expect(list({ ...DEFAULT_SETTINGS, ...feedback, meproFlow: mode }).map(row => row.mode)).toEqual([mode, mode, mode]);
  }
});

it("shared_scope_before_save", () => {
  const [comments, qa, status] = list();
  expect(qa.key).toBe(comments.key);
  expect(status.key).not.toBe(qa.key);
  for (const term of ["QA", "CI", "conflito", "coordenador", "push"]) expect(qa.impact).toContain(term);
});

it("legacy_has_no_second_dispatch", async () => {
  let session: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };
  let settings = DEFAULT_SETTINGS;
  const request = { id: session.id, key: "comments:x", origin: "auto" as const };
  const events: string[] = [];
  const deliver = () => feedbackTransaction(request, {
    current: () => session,
    mode: () => settings.feedbackMode,
    update: change => { session = change(session); },
    valid: () => true,
    prepare: async () => "test",
    save: async () => {},
    write: async () => events.push("text"),
    enter: async () => events.push("enter"),
  });
  vi.useFakeTimers();
  try {
    settings = { ...settings, ...updateLegacy("feedbackMode", "auto") };
    const first = deliver();
    await vi.advanceTimersByTimeAsync(150);
    expect(await first).toBe("sent");
    await vi.advanceTimersByTimeAsync(61_000);
    for (const mode of ["auto", "off", "auto"] as const) {
      settings = { ...settings, ...updateLegacy("feedbackMode", mode) };
      expect(decideFeedback(session, request, settings.feedbackMode, Date.now()).reason)
        .toBe(mode === "off" ? "off" : "duplicate");
      expect(await deliver()).toBe("cancelled");
    }
    expect(events).toEqual(["text", "enter"]);
  } finally {
    vi.useRealTimers();
  }
});

it("scope_all_projects", () => {
  expect(list().every(row => row.scope === "Todos os projetos")).toBe(true);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, me: false })).toHaveLength(1);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, mepro: false })[1].disabled).toContain("ME.PRO");
  expect(listAutomations(DEFAULT_SETTINGS, [], me)[0].disabled).toBeTruthy();
});

it("history_links_to_original", () => {
  const row = { sessionId: "s", projectId: "p", at: 1, seq: 7, type: "delivery", origin: "app", result: "sent" } as const;
  const events: HistoryEvent[] = [row, { ...row, at: 2, seq: 8, result: "uncertain" }, { ...row, type: "opened" }];
  const runs = reviewActivity("r", "v", [
    { reviewId: "r", revision: "v", createdAt: 3, state: "partial", turn: { question: "secret", answer: "secret" } },
    { reviewId: "r", revision: "v", createdAt: 4, state: "complete" },
    { reviewId: "r", revision: "old", createdAt: 4, state: "complete" },
    { reviewId: "other", revision: "v", createdAt: 4, state: "complete" },
  ]);
  const result = recentActivity(events, runs);
  expect(result.map(r => r.state)).toEqual(["Concluído", "Parcial", "Incerto", "Entregue"]);
  expect(result.map(r => r.target)).toEqual([
    { review: "r", revision: "v", panel: "findings" },
    { review: "r", revision: "v", panel: "conversation" },
    { session: "s" }, { session: "s" },
  ]);
  expect(JSON.stringify(result)).not.toContain("secret");
});
