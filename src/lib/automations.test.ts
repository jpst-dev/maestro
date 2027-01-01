import { expect, it, vi } from "vitest";
import { filterActivity, lastTimes, listAutomations, recentActivity, reportActivity, reviewActivity, modePatch, waitingActivity } from "./automations";
import type { Session } from "../types";
import { decideFeedback } from "./feedback";
import { feedbackTransaction } from "./feedbackDispatch";
import { DEFAULT_SETTINGS } from "./storage";
import type { HistoryEvent } from "./sessionHistory";

const me = { me: true, reviews: true, mepro: true };
const projects = [{ id: "a" }, { id: "b" }];
const list = (settings = DEFAULT_SETTINGS) => listAutomations(settings, projects, me);

it("cada assunto troca só o próprio modo", () => {
  for (const mode of ["ask", "off", "auto"] as const) for (const row of list()) {
    const next = { ...DEFAULT_SETTINGS, ...modePatch(DEFAULT_SETTINGS, row.id, mode) };
    for (const other of list(next)) expect(other.mode).toBe(other.id === row.id ? mode : "ask");
  }
});

it("CI e conflito são linhas separadas, e a confirmação diz o que vai junto", () => {
  expect(list().map((r) => r.id)).toEqual(["comments", "ci", "conflict", "qa", "status"]);
  const [comments, ci, conflict, qa] = list();
  for (const row of [comments, ci, conflict]) expect(row.impact).toContain("push");
  for (const row of [comments, ci, qa]) expect(row.impact).toContain("coordenador do PDD");
  // O coordenador não recebe aviso de conflito.
  expect(conflict.impact).not.toContain("deste assunto");
  expect(qa.impact).toContain("plano");
});

it("legacy_has_no_second_dispatch", async () => {
  let session: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };
  let settings = DEFAULT_SETTINGS;
  const request = { id: session.id, key: "comments:x", origin: "auto" as const };
  const events: string[] = [];
  const deliver = () => feedbackTransaction(request, {
    current: () => session,
    mode: () => settings.feedbackModes.comments,
    update: change => { session = change(session); },
    valid: () => true,
    prepare: async () => "test",
    save: async () => {},
    write: async () => events.push("text"),
    enter: async () => events.push("enter"),
  });
  vi.useFakeTimers();
  try {
    settings = { ...settings, ...modePatch(settings, "comments", "auto") };
    const first = deliver();
    await vi.advanceTimersByTimeAsync(150);
    expect(await first).toBe("sent");
    await vi.advanceTimersByTimeAsync(61_000);
    for (const mode of ["auto", "off", "auto"] as const) {
      settings = { ...settings, ...modePatch(settings, "comments", mode) };
      expect(decideFeedback(session, request, settings.feedbackModes.comments, Date.now()).reason)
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
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, me: false }).map(r => r.id)).toEqual(["comments", "ci", "conflict"]);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, me: false }).map(r => r.impact).join()).not.toMatch(/QA|PDD/);
  expect(listAutomations(DEFAULT_SETTINGS, projects, { ...me, mepro: false })[3].disabled).toContain("ME.PRO");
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
  expect(lastTimes(rows)).toEqual({ comments: 5, ci: 3, conflict: 2, qa: 4, job: 9 });
});

it("filtra o que espera a pessoa e o que falhou, sem uma segunda fila", () => {
  const rows = [
    ...waitingActivity([{ id: "x", title: "Meus cards · LOJA", run() {}, detail: "", at: 7, dismiss() {} }]),
    ...recentActivity([delivery(1, "ci", "failed"), delivery(2, "comments")], [reportActivity("sprint", "Falha"), reportActivity("sprint", "Parcial")]),
  ];
  expect(rows[0]).toMatchObject({ state: "Aguardando você", target: { inbox: "routine:x" }, source: "x" });
  expect(filterActivity(rows, "all")).toHaveLength(5);
  expect(filterActivity(rows, "waiting").map(r => r.title)).toEqual(["Relatório de Meus cards"]);
  expect(filterActivity(rows, "failed").map(r => r.title).sort()).toEqual(["Falha de CI", "Resumo da sprint"]);
  expect(filterActivity(rows, "all", "ci")).toHaveLength(1);
});

it("keeps the QA preference independent", () => {
  const settings = { ...DEFAULT_SETTINGS, ...modePatch(DEFAULT_SETTINGS, "qa", "auto") };
  expect(list(settings).map(r => r.mode)).toEqual(["ask","ask","ask","auto","ask"]);
});

it("retains the reminder title and directs only the actual proposal", () => {
  expect(waitingActivity([{ id:"u/7/r/2", at: 1, title: "Daily", detail:"not for history", dismiss() {} }]))
    .toEqual([{ at:1, title:"Daily", state:"Aguardando você", waiting:true, source:"u/7/r/2", target:{inbox:"routine:u/7/r/2"} }]);
});
