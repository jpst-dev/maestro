import { expect, it, vi } from "vitest";
import { filterActivity, lastTimes, listAutomations, recentActivity, reportActivity, reviewActivity, updateLegacy, waitingActivity } from "./automations";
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
    expect(list({ ...DEFAULT_SETTINGS, ...feedback, meproFlow: mode }).map(row => row.mode)).toEqual([mode, mode, mode, mode]);
  }
});

it("shared_scope_before_save", () => {
  const [comments, ci, qa, status] = list();
  expect([ci.key, qa.key]).toEqual([comments.key, comments.key]);
  expect(status.key).not.toBe(qa.key);
  // Trocar um troca os outros: cada linha diz com quem divide o modo.
  expect(comments.shared).toContain("CI");
  expect(ci.shared).toContain("QA");
  expect(qa.shared).toContain("comentários");
  expect(status.shared).toBeUndefined();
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
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, me: false }).map(r => r.id)).toEqual(["comments", "ci"]);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, me: false })[0].shared).not.toMatch(/QA|PDD/);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, mepro: false })[2].disabled).toContain("ME.PRO");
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

const delivery = (at: number, kind: "ci" | "changes" | "conflict" | "comments" | "mepro", result: "sent" | "failed" = "sent"): HistoryEvent =>
  ({ sessionId: "s", projectId: "p", at, seq: at, type: "delivery", origin: "app", result, kind });

it("cada assunto mostra a última vez que ele agiu", () => {
  const rows = recentActivity([delivery(1, "comments"), delivery(5, "changes"), delivery(3, "ci"), delivery(2, "conflict"), delivery(4, "mepro")],
    [{ at: 9, title: "Meus cards", state: "Concluído", source: "job" }]);
  expect(lastTimes(rows)).toEqual({ comments: 5, ci: 3, qa: 4, job: 9 });
});

it("filtra o que espera a pessoa e o que falhou, sem uma segunda fila", () => {
  const rows = [
    ...waitingActivity([{ id: "x", title: "Meus cards · LOJA", detail: "", at: 7, dismiss() {} }]),
    ...recentActivity([delivery(1, "ci", "failed"), delivery(2, "comments")], [reportActivity("sprint", "Falha"), reportActivity("sprint", "Parcial")]),
  ];
  expect(rows[0]).toMatchObject({ state: "Aguardando você", target: { inbox: "routine:x" }, source: "x" });
  expect(filterActivity(rows, "all")).toHaveLength(5);
  expect(filterActivity(rows, "waiting").map(r => r.title)).toEqual(["Meus cards · LOJA"]);
  expect(filterActivity(rows, "failed").map(r => r.title).sort()).toEqual(["Falha de CI", "Resumo da sprint"]);
  expect(filterActivity(rows, "all", "ci")).toHaveLength(1);
});
