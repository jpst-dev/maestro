import { expect, it, vi } from "vitest";
import { ConsultationBook, canStart, knownStop, opinionOf, secondsLeft, type Consultation, type ConsultationPage } from "./consultations";

const request: Consultation = {
  id: "new", stage: "proposed", delivery: null, agent: "Codex", running: false, waiting: false, left: 300, reason: null,
  content: { question: "Private question", goal: "Check", roles: ["Assess", "Review"], files: ["secret.ts"], folder: "work",
    branch: "topic", model: "", effort: "", seconds: 600, rounds: 1, returns: true, current: true, answer: null, gaps: [], cause: null },
};
const prior: Consultation = {
  ...request, id: "old", stage: { closed: "done" }, left: null, delivery: { kept: "paused" },
  content: { ...request.content!, answer: "Private answer" },
};
const page = (...requests: Consultation[]): ConsultationPage => ({ requests, used: 1, limit: 10, record: null, history: [] });
const entry = (...requests: Consultation[]) => ({ page: page(...requests), readAt: 1000 });
const busy: Consultation = { ...request, stage: "approved", waiting: true, left: 11 };

it("selects a held reservation independently from a previous answer and its delivery", () => {
  const running: Consultation = { ...request, running: true, stage: "running" };
  expect(opinionOf(entry(prior, running))).toMatchObject({ running, result: prior, decision: undefined });
  expect(opinionOf(entry(request, prior))).toMatchObject({ decision: request, result: prior });
  expect(opinionOf(entry({ ...prior, running: true }))).toMatchObject({ running: { id: "old" }, result: { id: "old" } });
  expect(knownStop({ ...entry({ ...prior, running: true }), sending: "old" })).toBeUndefined();
  for (const delivery of [null, "returned", "uncertain"] as const) {
    expect(opinionOf(entry({ ...prior, delivery, content: { ...prior.content!, current: false } })).result).toBeUndefined();
  }
  expect(opinionOf(entry({ ...prior, content: null })).result).toBeUndefined();
  expect(opinionOf({ ...entry(prior), seen: "old" }).result).toBeUndefined();
  expect(opinionOf(entry()).visible).toBe(false);
  expect(opinionOf({ ...entry(), page: { ...page(), record: "storage", used: null } }).visible).toBe(false);
});

it("allows a retry only while the original click is waiting and the terms are visible and valid", () => {
  expect(opinionOf(entry(busy)).decision).toBe(busy);
  expect(opinionOf(entry({ ...busy, waiting: false })).decision).toBeUndefined();
  expect(secondsLeft(busy, 1000, 8000)).toBe(4);
  expect(canStart(entry(busy), busy, 8000)).toBe(true);
  expect(canStart({ ...entry(busy), checking: true }, busy, 8000)).toBe(false);
  expect(canStart(entry(busy), busy, 12000)).toBe(false);
  for (const changed of [{ content: null }, { content: { ...request.content!, current: false } }, { left: null }, { left: 0 }]) {
    const item = { ...request, ...changed };
    expect(canStart(entry(item), item, 1000)).toBe(false);
  }
  for (const used of [null, 10]) expect(canStart({ ...entry(request), page: { ...page(request), used } }, request, 1000)).toBe(false);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const result = new Promise<T>(done => { resolve = done; });
  return { result, resolve };
}

it("ignores stale reads and late results after a tab changes scope or loses access", async () => {
  const slow = deferred<ConsultationPage>();
  const send = vi.fn().mockReturnValueOnce(slow.result).mockResolvedValueOnce(page({ ...request, content: null }));
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  const old = book.refresh("a");
  await book.refresh("a");
  slow.resolve(page(request));
  await old;
  expect(book.snapshot().get("a")?.page?.requests[0].content).toBeNull();
  send.mockResolvedValueOnce(page(prior));
  await book.refresh("a");
  expect(book.snapshot().get("a")?.page?.requests[0].id).toBe("old");
  send.mockRejectedValueOnce("private failure");
  await book.refresh("a");
  expect(book.snapshot().get("a")?.page).toBeUndefined();
  expect(JSON.stringify(book.snapshot().get("a"))).not.toContain("private");
  send.mockResolvedValueOnce(page(request));
  const pending = book.refresh("a");
  book.sync(new Map([["a", "other"]]));
  await pending;
  expect(book.snapshot().has("a")).toBe(false);
  book.sync(new Map());
  await book.refresh("a");
  expect(send).toHaveBeenCalledTimes(5);
});

it("serializes both surfaces by request, keeps cancellation available and never repeats an uncertain click", async () => {
  let state = page(request);
  const check = deferred<unknown>();
  const send = vi.fn(async (cmd: string) => cmd === "consultation_view" ? state : cmd === "consultation_confirm" ? check.result : undefined);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  const first = book.act("a", "new", "confirm");
  await book.act("a", "new", "confirm");
  await book.act("a", "new", "retry");
  await book.act("a", "wrong", "cancel");
  state = page({ ...request, stage: "discarded", reason: "cancelled" });
  await book.act("a", "new", "cancel");
  check.resolve({ started: false, retry: true, reason: "full", cause: null });
  await first;
  expect(send.mock.calls.filter(([cmd]) => cmd !== "consultation_view")).toEqual([
    ["consultation_confirm", { id: "new" }], ["consultation_cancel", { id: "new" }],
  ]);
  expect(opinionOf(book.snapshot().get("a")).decision).toBeUndefined();
});

it("refreshes after a transport error and does not recover a future record", async () => {
  const send = vi.fn().mockResolvedValueOnce(page(busy)).mockRejectedValueOnce("connection")
    .mockResolvedValueOnce({ ...page(prior), used: null, record: "newer" });
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.act("a", "new", "retry");
  await book.recover("a");
  expect(send.mock.calls.map(([cmd]) => cmd)).toEqual(["consultation_view", "consultation_retry", "consultation_view"]);
  expect(book.snapshot().get("a")?.page?.record).toBe("newer");
});

it("keeps an uncertain stop visible when the run is still active without repeating cancellation", async () => {
  const running = page({ ...request, stage: "running", running: true });
  const send = vi.fn().mockResolvedValueOnce(running).mockRejectedValueOnce("wire").mockResolvedValueOnce(running);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.act("a", "new", "cancel");
  expect(book.snapshot().get("a")?.reply?.value.reason).toBe("unknown");
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_cancel")).toHaveLength(1);
});

it("allows only stopping the known run while access is still being checked", async () => {
  const active = page({ ...request, stage: "running", running: true });
  const read = deferred<ConsultationPage>();
  const send = vi.fn().mockResolvedValueOnce(active).mockReturnValueOnce(read.result).mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(page({ ...request, stage: { closed: "cancelled" } }));
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  const focus = book.recheck();
  await book.act("a", "other", "cancel");
  await book.act("a", "new", "confirm");
  await book.act("a", "new", "cancel");
  expect(send.mock.calls.filter(([cmd]) => cmd !== "consultation_view")).toEqual([["consultation_cancel", { id: "new" }]]);
  read.resolve(active);
  await focus;
  expect(opinionOf(book.snapshot().get("a")).running).toBeUndefined();
});

it("keeps a disabled build quiet and ignores a damaged record without a consultation", async () => {
  const send = vi.fn().mockRejectedValue("unsupported");
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.refresh("a");
  expect(send).toHaveBeenCalledTimes(1);
  expect(book.snapshot().size).toBe(0);
});

it("clears text after a failed read but still permits stopping only the last known run", async () => {
  const send = vi.fn().mockResolvedValueOnce(page({ ...request, stage: "running", running: true }))
    .mockRejectedValueOnce("unconfirmed").mockResolvedValueOnce(undefined).mockResolvedValueOnce(page());
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.refresh("a");
  const entry = book.snapshot().get("a");
  expect(JSON.stringify(entry)).not.toContain("Private");
  expect(entry?.stopId).toBe("new");
  await book.act("a", "new", "confirm");
  await book.act("a", "other", "cancel");
  await book.act("a", "new", "cancel");
  expect(send.mock.calls.filter(([cmd]) => cmd !== "consultation_view")).toEqual([["consultation_cancel", { id: "new" }]]);
  expect(book.snapshot().has("a")).toBe(false);
});

it("allows rereading after a missed first event without manufacturing decisions on unrelated tabs", async () => {
  const send = vi.fn().mockRejectedValue("unconfirmed");
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"], ["b", "project"]]));
  await book.refresh("a", true);
  await book.refresh("b");
  expect(book.snapshot().get("a")?.problem).toBe(true);
  expect(book.snapshot().has("b")).toBe(false);
});

it("rechecks tabs missing on first read and only offers recovery for a known retained consultation", async () => {
  const send = vi.fn().mockRejectedValueOnce("unconfirmed").mockRejectedValueOnce("unconfirmed")
    .mockResolvedValueOnce(["a"]).mockResolvedValueOnce(page(prior)).mockResolvedValueOnce(page());
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"], ["b", "project"]]));
  await book.refresh("a");
  await book.refresh("b");
  await book.checkRetained();
  expect(book.snapshot().get("a")?.problem).toBe(true);
  expect(book.snapshot().has("b")).toBe(false);
  await book.recheck();
  expect(opinionOf(book.snapshot().get("a")).result).toBe(prior);
  expect(book.snapshot().has("b")).toBe(false);
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_view")).toHaveLength(4);
});

it("clears only the result actually seen and refreshes the shared quota after manual recovery", async () => {
  let damaged = true;
  const send = vi.fn(async (cmd: string) => {
    if (cmd === "consultation_recover") { damaged = false; return "backup.json"; }
    return { ...page(request, prior), record: damaged ? "storage" : null, used: damaged ? null : 0 };
  });
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"], ["b", "project"]]));
  await book.refresh("a");
  await book.refresh("b");
  book.seen("a", "new");
  expect(opinionOf(book.snapshot().get("a")).result).toBeTruthy();
  book.seen("a", "old");
  await book.recover("a");
  expect(opinionOf(book.snapshot().get("a")).result).toBeUndefined();
  expect(opinionOf(book.snapshot().get("b")).result).toBeTruthy();
  expect(book.snapshot().get("b")?.page?.used).toBe(0);
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_recover")).toHaveLength(1);
});
