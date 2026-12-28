import { expect, it, vi } from "vitest";
import type { Session } from "../types";
import { ConsultationBook, canStart, knownStop, opinionOf, opinionSignals, pickedTarget, secondsLeft, stops, tabPlace, type Consultation, type ConsultationPage } from "./consultations";

const request: Consultation = {
  id: "new", stage: "proposed", delivery: null, from: "Claude", agent: "Codex", tab: null, read: false, tabs: null, running: false, waiting: false, left: 300, reason: null,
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

it("asks nothing from the person once the other tab took the question, and still knows how to stop it", () => {
  const sent: Consultation = { ...request, tab: "b", running: true, stage: "running" };
  expect(opinionOf(entry(sent)).decision).toBe(sent);
  for (const more of [{ reading: true }, { read: true }]) {
    const taken = { ...sent, ...more };
    expect(opinionOf(entry(taken))).toMatchObject({ running: taken, decision: undefined });
    expect(knownStop(entry(taken))).toBe("new");
  }
});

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

it("keeps asking the person while the chosen tab has not read the question", () => {
  const sent: Consultation = { ...request, tab: "b", stage: "running", running: true };
  expect(opinionOf(entry(sent)).decision).toBe(sent);
  expect(opinionSignals(new Map([["a", entry(sent)]])).get("a")).toMatchObject({ request: "new", sent: true });
  expect(opinionSignals(new Map([["a", entry(request)]])).get("a")?.sent).toBe(false);
  expect(canStart(entry(sent), sent, 1000)).toBe(false);
  expect(knownStop(entry(sent))).toBe("new");
  expect(opinionOf(entry({ ...sent, read: true })).decision).toBeUndefined();
  expect(opinionOf(entry({ ...sent, tab: null })).decision).toBeUndefined();
});

it("sends exactly the tab on the card and never swaps one that closed or got busy for another target", async () => {
  const offer = { opening: 7, tab: "b", agent: "Claude" as const, busy: false };
  const item: Consultation = { ...request, tabs: [offer] };
  const pick = { id: "new", opening: 7, lost: false };
  expect(pickedTarget(item)).toEqual({ agent: "Codex", tab: null, open: true });
  expect(pickedTarget(item, pick)).toEqual({ agent: "Claude", tab: "b", open: true });
  expect(pickedTarget(item, { ...pick, lost: true })).toMatchObject({ open: false });
  expect(pickedTarget({ ...item, tabs: [{ ...offer, busy: true }] }, pick)).toMatchObject({ tab: "b", open: false });
  // The same tab with another conversation is another opening.
  expect(pickedTarget({ ...item, tabs: [{ ...offer, opening: 8 }] }, pick)).toMatchObject({ tab: null, open: false });
  expect(pickedTarget({ ...item, tab: "c", tabs: null }, pick)).toEqual({ agent: "Codex", tab: "c", open: true });

  let state = page(item);
  const send = vi.fn(async (cmd: string) => cmd === "consultation_view" ? state : undefined);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  await book.act("a", "new", "confirm");
  state = page({ ...item, tabs: [] });
  await book.refresh("a");
  await book.act("a", "new", "confirm");
  book.pick("a", "new", null);
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.filter(([cmd]) => cmd !== "consultation_view")).toEqual([
    ["consultation_confirm", { id: "new", opening: 7 }], ["consultation_confirm", { id: "new" }],
  ]);
});

const offers = [{ opening: 7, tab: "b", agent: "Claude" as const, busy: false }, { opening: 9, tab: "c", agent: "Codex" as const, busy: false }];
const offering: Consultation = { ...request, tabs: offers };
async function choosing() {
  const world = { page: page(offering) as ConsultationPage | null };
  const send = vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd !== "consultation_view") return undefined;
    if (!world.page) throw "unconfirmed";
    return world.page;
  });
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  const clicks = () => send.mock.calls.filter(([cmd]) => cmd === "consultation_confirm").map(([, args]) => args);
  return { world, book, clicks };
}

it("keeps the choice of the person through every new read of the same request", async () => {
  const { world, book, clicks } = await choosing();
  await book.recheck();
  await book.refresh("a", true);
  // A read that fails says nothing about the target. Nothing can be sent before another one works.
  world.page = null;
  await book.refresh("a");
  await book.act("a", "new", "confirm");
  expect(clicks()).toEqual([]);
  world.page = page({ ...offering, tabs: [...offers].reverse() });
  await book.refresh("a");
  expect(book.picked("a", "new")).toEqual({ id: "new", opening: 7, lost: false });
  await book.act("a", "new", "confirm");
  expect(clicks()).toEqual([{ id: "new", opening: 7 }]);
});

it("asks for another choice once the target was lost, even if it comes back", async () => {
  const losses: [string, ConsultationPage][] = [
    ["closed", page({ ...offering, tabs: [offers[1]] })],
    ["another conversation", page({ ...offering, tabs: [{ ...offers[0], opening: 8 }, offers[1]] })],
    ["busy", page({ ...offering, tabs: [{ ...offers[0], busy: true }, offers[1]] })],
    ["origin not proven", page({ ...offering, tabs: null })],
    ["no access", page()],
  ];
  for (const [what, lost] of losses) {
    const { world, book, clicks } = await choosing();
    for (const next of [lost, page(offering)]) {
      world.page = next;
      await book.refresh("a");
      await book.act("a", "new", "confirm");
      expect(clicks(), what).toEqual([]);
    }
    expect(pickedTarget(offering, book.picked("a", "new")).open, what).toBe(false);
    book.pick("a", "new", 9);
    await book.act("a", "new", "confirm");
    expect(clicks(), what).toEqual([{ id: "new", opening: 9 }]);
  }
});

it("does not pass the choice to another request or fall back when the tab that asked changes", async () => {
  const { world, book, clicks } = await choosing();
  expect(book.picked("a", "other")).toBeUndefined();
  book.sync(new Map([["a", "another branch"]]));
  await book.refresh("a");
  await book.act("a", "new", "confirm");
  expect(clicks()).toEqual([]);
  world.page = page({ ...offering, id: "next" });
  await book.refresh("a");
  expect(book.picked("a", "next")).toBeUndefined();
  await book.act("a", "next", "confirm");
  expect(clicks()).toEqual([{ id: "next" }]);
});

it("only takes a choice that is on the card and not while a click is on its way", async () => {
  const { book } = await choosing();
  book.pick("a", "new", 8);
  book.pick("a", "other", 9);
  expect(book.picked("a", "new")?.opening).toBe(7);
  const click = book.act("a", "new", "confirm");
  book.pick("a", "new", 9);
  expect(book.picked("a", "new")?.opening).toBe(7);
  await click;
});

it("hides an answer from the moment a change is told until it was checked again", async () => {
  const running: Consultation = { ...request, running: true, stage: "running" };
  const world: { answers: (() => Promise<unknown>)[] } = { answers: [] };
  const send = vi.fn((cmd: string) => cmd === "consultation_view" ? world.answers.shift()!() : Promise.resolve(undefined));
  const book = new ConsultationBook(send);
  const now = () => book.snapshot().get("a");
  book.sync(new Map([["a", "project"]]));
  world.answers = [async () => page(running, prior)];
  await book.refresh("a");
  expect(now()?.hidden).toBeFalsy();

  const slow = deferred<ConsultationPage>();
  world.answers = [() => slow.result, async () => page(running, prior)];
  const old = book.refresh("a", true);
  expect(now()?.hidden).toBe(true);
  // Stopping goes on.
  await book.act("a", "new", "cancel");
  expect(send).toHaveBeenCalledWith("consultation_cancel", { id: "new" });
  expect(now()?.hidden).toBe(false);
  slow.resolve(page(running, prior));
  await old;

  // A link that can not be told any more hides it for good, and says so.
  world.answers = [async () => { throw "unconfirmed"; }];
  const doubt = book.refresh("a", true);
  expect(now()?.hidden).toBe(true);
  await doubt;
  // It was already cancelled above, so there is nothing left to stop.
  expect(now()).toMatchObject({ page: undefined, problem: true, hidden: false, stopId: undefined });

  // Without a question or an answer there is nothing to hide, and a reading that nobody announced changes nothing.
  const over: Consultation = { ...request, stage: "discarded", reason: "cancelled" };
  world.answers = [async () => page(over), async () => page(over), async () => page(prior), async () => page(prior)];
  await book.refresh("a");
  const plain = book.refresh("a", true);
  expect(now()?.hidden).toBeFalsy();
  await plain;
  await book.refresh("a");
  const quiet = book.refresh("a");
  expect(now()?.hidden).toBeFalsy();
  await quiet;
});

it("hides a pending question and authorizes nothing from the moment a change is told, but still cancels", async () => {
  const sent: Consultation = { ...request, stage: "running", running: true, tab: "b" };
  for (const item of [request, busy, { ...request, stage: "approved" } as Consultation, sent]) {
    const slow = deferred<ConsultationPage>();
    const answers = [async () => page(item), () => slow.result, async () => page()];
    const send = vi.fn((cmd: string) => cmd === "consultation_view" ? answers.shift()!() : Promise.resolve(undefined));
    const book = new ConsultationBook(send);
    const now = () => book.snapshot().get("a")!;
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    const told = book.refresh("a", true);
    expect(now().hidden).toBe(true);
    expect(canStart(now(), item, performance.now())).toBe(false);
    await book.act("a", "new", item.waiting ? "retry" : "confirm");
    await book.act("a", "new", "cancel");
    expect(send.mock.calls.filter(([cmd]) => cmd !== "consultation_view")).toEqual([["consultation_cancel", { id: "new" }]]);
    slow.resolve(page(item));
    await told;
  }
});

it("tells apart open tabs that have the same name", () => {
  const tab = (id: string, extra = {}) => ({ id, projectId: "p", title: "Checkout", branch: "main", cwd: "C:/shop", status: "idle", ...extra }) as Session;
  const title = (s: Session) => s.title;
  const mark = (sessions: Session[], id: string) => tabPlace(sessions, id, title);
  expect(mark([tab("a"), tab("b", { title: "Frete" })], "a")).toEqual({ where: "main · C:/shop", mark: "", last: "" });
  expect(mark([tab("a"), tab("b", { projectId: "q" })], "a")?.mark).toBe("");
  const branches = [tab("a"), tab("b", { branch: "feature/x", cwd: "C:/wt/x/shop" })];
  expect(branches.map(s => mark(branches, s.id)?.mark)).toEqual(["main", "feature/x"]);
  const folders = [tab("a"), tab("b", { cwd: "C:\\wt\\x\\shop" })];
  expect(folders.map(s => mark(folders, s.id)?.mark)).toEqual(["C:/shop", "C:\\wt\\x\\shop"]);
  const twins = [tab("a", { summary: "Cupom" }), tab("b", { summary: "Frete", cwd: "c:\\shop\\" }), tab("c", { branch: "other" })];
  expect(twins.map(s => mark(twins, s.id)?.mark)).toEqual(["1ª de 2 iguais, pela ordem de abertura", "2ª de 2 iguais, pela ordem de abertura", "other"]);
  expect(twins.map(s => mark(twins, s.id)?.last)).toEqual(["Cupom", "Frete", ""]);
  expect(mark(twins, "gone")).toBeUndefined();
});

it("gives every open tab a name of its own, however many share the title", () => {
  const tab = (id: string, extra = {}) => ({ id, projectId: "p", title: "Checkout", branch: "main", cwd: "C:/shop", status: "idle", ...extra }) as Session;
  const marks = (sessions: Session[]) => sessions.map(s => tabPlace(sessions, s.id, x => x.title)?.mark);
  const pairs = [tab("a"), tab("b", { branch: "x", cwd: "C:/wt/x" }), tab("c"), tab("d", { branch: "x", cwd: "C:/wt/x" })];
  expect(marks(pairs)).toEqual(["main, 1ª de 2 iguais, pela ordem de abertura", "x, 1ª de 2 iguais, pela ordem de abertura",
    "main, 2ª de 2 iguais, pela ordem de abertura", "x, 2ª de 2 iguais, pela ordem de abertura"]);
  const [main, x, one, two] = [{ branch: "main" }, { branch: "x" }, { cwd: "C:/one" }, { cwd: "C:/two" }];
  for (const places of [
    // Neither the branch nor the folder is enough alone.
    [{ ...main, ...one }, { ...main, ...two }, { ...x, ...one }, { ...x, ...two }],
    [{ ...main, ...one }, { ...main, ...two }, { ...x, ...two }, { ...x, ...one }, { ...x, ...one }, { ...main, ...one }],
    [{ branch: undefined, ...one }, { branch: undefined, ...one }, { branch: undefined, ...two }, { branch: undefined, ...two }],
    [{ branch: undefined, ...one }, { ...main, ...one }, { branch: undefined, ...one }, { ...main, ...one }],
  ]) {
    const found = marks(places.map((place, i) => tab("t" + i, place)));
    expect(found.every(Boolean)).toBe(true);
    expect(new Set(found).size, found.join(" | ")).toBe(places.length);
  }
});

it("names tabs without a branch apart, whether it is missing, null or empty", () => {
  const none = [undefined, null, ""];
  for (const a of none) for (const b of none) for (const more of [[], [{ branch: "main", cwd: "C:/wt/a" }], [{ branch: "main" }], [{ branch: "" }]]) {
    const places = [{ branch: a }, { branch: b }, ...more];
    const sessions = places.map((place, i) => ({ id: "t" + i, projectId: "p", title: "Loja", cwd: "C:/shop", status: "idle", ...place }) as Session);
    const found = sessions.map(s => tabPlace(sessions, s.id, x => x.title)?.mark);
    expect(found.every(Boolean)).toBe(true);
    expect(new Set(found).size, JSON.stringify(places) + " " + found.join(" | ")).toBe(places.length);
  }
});

it("calls the chosen tab of Claude once, after the click was accepted, and keeps the reason when it could not", async () => {
  const offer = { opening: 7, tab: "b", agent: "Claude" as const, busy: false };
  for (const [agent, started, result, calls, problem] of [
    ["Claude", true, "sent", 1, undefined], ["Claude", true, "typed", 1, undefined], ["Claude", true, "draft", 1, "draft"],
    ["Claude", false, "sent", 0, undefined], ["Codex", true, "sent", 0, undefined],
  ] as const) {
    let sent = false;
    const seen: unknown[] = [];
    const running: Consultation = { ...request, agent, tab: "b", stage: "running", running: true };
    const book: ConsultationBook = new ConsultationBook(async command => {
      if (command === "consultation_view") return page(sent && started ? running : { ...request, tabs: [{ ...offer, agent }] });
      sent = true;
      return { started, retry: !started, reason: null, cause: null };
    }, async (tab, id) => { seen.push([tab, id, book.snapshot().get("a")?.sending]); return result; });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    await book.act("a", "new", "confirm");
    expect(seen).toEqual(calls ? [["b", "new", "new"]] : []);
    expect(book.snapshot().get("a")).toMatchObject({ sending: undefined });
    expect(book.snapshot().get("a")?.uncalled).toEqual(problem && { id: "new", why: problem });
    // Another click on the same request never calls again.
    await book.act("a", "new", "confirm");
    expect(seen).toHaveLength(calls);
  }
});

it("never calls a tab for the isolated agent and does not lose the request if the call itself fails", async () => {
  const calls: string[] = [];
  let tab: string | null = null;
  const book = new ConsultationBook(async command => command === "consultation_view"
    ? page(calls.length || tab === null && started ? { ...request, tab, stage: "running", running: true } : { ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }] })
    : (started = true, { started: true, retry: false, reason: null, cause: null }), async id => { calls.push(id); tab = "b"; throw new Error("broken"); });
  let started = false;
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.act("a", "new", "confirm");
  expect(calls).toEqual([]);
  started = false;
  await book.refresh("a");
  book.pick("a", "new", 7);
  await book.act("a", "new", "confirm");
  expect(calls).toEqual(["b"]);
  expect(book.snapshot().get("a")).toMatchObject({ sending: undefined, uncalled: { id: "new", why: "failed" } });
});

it("tells with the click whether Maestro calls the tab, and calls it only then", async () => {
  for (const [agent, able, call] of [["Claude", true, true], ["Codex", true, undefined], ["Claude", false, undefined]] as const) {
    const sent: unknown[] = [];
    const called: string[] = [];
    const book = new ConsultationBook(async (command, args) => {
      if (command === "consultation_view") return page({ ...request, tabs: [{ opening: 7, tab: "b", agent, busy: false }] });
      sent.push(args);
      return { started: true, retry: false, reason: null, cause: null };
    }, able ? async tab => { called.push(tab); return "sent"; } : undefined);
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    await book.act("a", "new", "confirm");
    expect(sent).toEqual([call ? { id: "new", opening: 7, call } : { id: "new", opening: 7 }]);
    expect(called).toEqual(call ? ["b"] : []);
  }
});

it("another attempt of the same click calls only the tab of a click that calls", async () => {
  for (const calls of [true, false]) {
    const called: string[] = [];
    const book = new ConsultationBook(async command => command === "consultation_view"
      ? page({ ...request, agent: "Claude", tab: "b", stage: "approved", waiting: true, calls }) : { started: true, retry: false, reason: null, cause: null },
    async tab => { called.push(tab); return "sent"; });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    await book.act("a", "new", "retry");
    expect(called).toEqual(calls ? ["b"] : []);
  }
});

it("only another click hands the request back to the person, and tells whether it did", async () => {
  const running: Consultation = { ...request, agent: "Claude", tab: "b", stage: "running", running: true, calls: true };
  let state = running;
  let refuse = false;
  const sent: unknown[] = [];
  const book = new ConsultationBook(async (command, args) => {
    if (command === "consultation_view") return page(state);
    sent.push([command, args]);
    if (refuse) throw "used";
    state = { ...running, calls: false };
  });
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  refuse = true;
  expect(await book.byHand("a", "new")).toBe(false);
  refuse = false;
  expect(await book.byHand("a", "new")).toBe(true);
  expect(book.snapshot().get("a")?.page?.requests[0].calls).toBe(false);
  // It is already with the person, and a message that Maestro wrote is never replaced.
  expect(await book.byHand("a", "new")).toBe(false);
  for (const call of ["typed", "sent", "heard", "missed"] as const) {
    state = { ...running, call };
    await book.refresh("a");
    expect(await book.byHand("a", "new")).toBe(false);
  }
  expect(sent).toEqual([["consultation_by_hand", { id: "new" }], ["consultation_by_hand", { id: "new" }]]);
});

it("lets the person stop while the other tab is being called", async () => {
  let release!: () => void;
  const commands: string[] = [];
  const book = new ConsultationBook(async command => {
    commands.push(command);
    return command === "consultation_view" ? page(commands.includes("consultation_confirm")
      ? { ...request, tab: "b", stage: "running", running: true } : { ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }] })
      : command === "consultation_confirm" ? { started: true, retry: false, reason: null, cause: null } : undefined;
  }, () => new Promise(resolve => { release = () => resolve("typed"); }));
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  const click = book.act("a", "new", "confirm");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  await book.refresh("a", true);
  await book.act("a", "new", "cancel");
  expect(commands).toContain("consultation_cancel");
  release();
  await click;
});

it("tells the call at once that the person stopped, whatever happens to the stop itself", async () => {
  for (const when of ["confirming", "calling"] as const) for (const fails of [false, true]) {
    const free: (() => void)[] = [];
    const wait = () => new Promise<void>(resolve => { free.push(resolve); });
    let stopped: (() => boolean) | undefined;
    let confirmed = false;
    const book = new ConsultationBook(async command => {
      if (command === "consultation_view") return page(confirmed ? { ...request, agent: "Claude", tab: "b", stage: "running", running: true, calls: true }
        : { ...request, tabs: [{ opening: 7, tab: "b", agent: "Claude", busy: false }] });
      if (command === "consultation_cancel") { await wait(); if (fails) throw "unknown"; return; }
      if (when === "confirming") await wait();
      confirmed = true;
      return { started: true, retry: false, reason: null, cause: null };
    }, async (_tab, _id, over) => { stopped = over; await wait(); return "typed"; });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    const click = book.act("a", "new", "confirm");
    await vi.waitFor(() => expect(free).toHaveLength(1));
    if (when === "calling") expect(stopped!()).toBe(false);
    const stop = book.act("a", "new", "cancel");
    // Before Rust answers.
    if (when === "calling") expect(stopped!()).toBe(true);
    free[0]();
    await vi.waitFor(() => expect(free).toHaveLength(2));
    free[1]();
    await Promise.all([click, stop]);
    if (when === "confirming") expect(stopped).toBeUndefined();
    else expect(stopped!()).toBe(true);
    expect(book.snapshot().get("a")?.uncalled).toBeUndefined();
  }
});

it("still lets the person stop at once, in the inbox too, when a read fails while the other tab is being called", async () => {
  for (const when of ["proposed", "running"] as const) for (const times of [1, 2]) {
    let release!: () => void;
    let stopped!: () => boolean;
    let fails = false;
    let confirmed = false;
    const sent: string[] = [];
    const book = new ConsultationBook(async command => {
      if (command === "consultation_view") {
        if (fails) throw "unconfirmed";
        return page(confirmed ? { ...request, agent: "Claude", tab: "b", stage: "running", running: true, calls: true } : offering);
      }
      sent.push(command);
      if (command === "consultation_confirm") confirmed = true;
      return command === "consultation_confirm" ? { started: true, retry: false, reason: null, cause: null } : undefined;
    }, (_tab, _id, over) => { stopped = over; return new Promise(resolve => { release = () => resolve("typed"); }); });
    const signal = () => opinionSignals(book.snapshot()).get("a");
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    const click = book.act("a", "new", "confirm");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    if (when === "running") await book.refresh("a", true);
    const before = signal();
    expect(before).toMatchObject({ request: "new", sent: false });
    fails = true;
    for (let i = 0; i < times; i++) await book.refresh("a", true);
    const left = book.snapshot().get("a")!;
    expect(left).toMatchObject({ page: undefined, problem: true });
    expect(JSON.stringify(left)).not.toContain("Private");
    expect(knownStop(left)).toBe("new");
    expect(book.asksTab("a", "new")).toBe(true);
    // The same row, so the person who was there loses nothing.
    expect(signal()).toEqual(before);
    expect(stopped()).toBe(false);
    const stop = book.act("a", "new", "cancel");
    expect(stopped()).toBe(true);
    expect(sent).toEqual(["consultation_confirm", "consultation_cancel"]);
    release();
    fails = false;
    await Promise.all([click, stop]);
    await book.refresh("a");
    expect(book.snapshot().get("a")).toMatchObject({ problem: false, page: expect.anything() });
  }
});

it("keeps the stop of a call when the tab changes and the next read fails", async () => {
  let release!: () => void;
  let stopped!: () => boolean;
  let fails = false;
  const book = new ConsultationBook(async command => {
    if (command === "consultation_view") { if (fails) throw "unconfirmed"; return page(offering); }
    return command === "consultation_confirm" ? { started: true, retry: false, reason: null, cause: null } : undefined;
  }, (_tab, _id, over) => { stopped = over; return new Promise(resolve => { release = () => resolve("typed"); }); });
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  const click = book.act("a", "new", "confirm");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  fails = true;
  expect(book.sync(new Map([["a", "project, another branch"]]))).toEqual(["a"]);
  for (const read of [false, true]) {
    if (read) await book.refresh("a");
    const left = book.snapshot().get("a")!;
    expect(JSON.stringify(left)).not.toContain("Private");
    expect(knownStop(left)).toBe("new");
    expect(book.asksTab("a", "new")).toBe(true);
    expect(opinionSignals(book.snapshot()).get("a")).toMatchObject({ request: "new" });
  }
  void book.act("a", "new", "cancel");
  expect(stopped()).toBe(true);
  release();
  await click;
  // A tab that is gone leaves nothing behind.
  book.sync(new Map());
  expect(book.snapshot().size).toBe(0);
});

it("leaves nothing in the inbox after a failed read when nothing was being called there", async () => {
  const running: Consultation = { ...request, stage: "running", running: true };
  for (const item of [request, running, { ...running, agent: "Claude", tab: "b", call: "sent" }] as Consultation[]) {
    let fails = false;
    const book = new ConsultationBook(async () => { if (fails) throw "unconfirmed"; return page(item); });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    fails = true;
    await book.refresh("a", true);
    expect(opinionSignals(book.snapshot()).size).toBe(0);
    // The isolated agent keeps the pause before a stop counts.
    expect(book.asksTab("a", "new")).toBe(!!item.tab);
  }
});

it("lets the person stop right after the click, and only the second click of a double click does not count", () => {
  // The click that authorized a moment ago redrew the card.
  expect(stops(1, true, 1000, 1010)).toBe(true);
  expect(stops(0, true, 1000, 1010)).toBe(true);
  expect(stops(2, true, 1000, 1010)).toBe(false);
  expect(stops(3, true, 1000, 1010)).toBe(true);
  // A card that has just appeared.
  expect(stops(1, false, 1000, 1010)).toBe(false);
  expect(stops(1, false, 1000, 1400)).toBe(true);
  expect(stops(2, false, 1000, 1400)).toBe(false);
});

it("asks the person again only when the other tab was not called or did not start", () => {
  const running: Consultation = { ...request, agent: "Claude", tab: "b", running: true, stage: "running" };
  for (const call of ["sent", "heard"] as const) {
    expect(opinionOf(entry({ ...running, call }))).toMatchObject({ decision: undefined, visible: true });
    expect(knownStop(entry({ ...running, call }))).toBe("new");
  }
  for (const call of [null, "typed", "missed"] as const) expect(opinionOf(entry({ ...running, call })).decision).toMatchObject({ id: "new" });
  // While it is being called, the queue does not ask for anything yet.
  expect(opinionSignals(new Map([["a", { ...entry(running), sending: "new" }]])).get("a")).toMatchObject({ request: "new", sent: false });
  expect(opinionSignals(new Map([["a", entry(running)]])).get("a")).toMatchObject({ request: "new", sent: true });
});

it("keeps the stop in the inbox from the click to the Enter, whatever fails in between", async () => {
  // Reserving, being called, and after the screen did not show the message in time.
  for (const step of ["approved", "calling", "typed"] as const) for (const read of [true, false]) for (const times of [0, 1, 2]) {
    let release!: () => void;
    let confirm!: () => void;
    let now: ConsultationPage | undefined = page(offering);
    const sent: string[] = [];
    const tabbed: Consultation = { ...request, agent: "Claude", tab: "b", calls: true };
    const book = new ConsultationBook(async command => {
      if (command === "consultation_view") { if (!now) throw "unconfirmed"; return now; }
      sent.push(command);
      if (command === "consultation_confirm") {
        await new Promise<void>(resolve => { confirm = resolve; });
        return { started: true, retry: false, reason: null, cause: null };
      }
    }, () => new Promise(resolve => { release = () => resolve("typed"); }));
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    const click = book.act("a", "new", "confirm");
    now = page({ ...tabbed, stage: "approved" });
    await book.refresh("a", true);
    if (step !== "approved") {
      confirm();
      await vi.waitFor(() => expect(release).toBeTypeOf("function"));
      if (read) now = page({ ...tabbed, stage: "running", running: true });
      if (read) await book.refresh("a", true);
    }
    if (times) now = undefined;
    if (step === "typed") {
      if (times === 0) now = page({ ...tabbed, stage: "running", running: true, call: "typed" });
      release();
      await click;
    }
    for (let i = 0; i < times; i++) await book.refresh("a", true);
    const entry = book.snapshot().get("a")!;
    const what = [step, read, times].join(" ");
    expect(opinionSignals(book.snapshot()).get("a"), what).toMatchObject({ request: "new" });
    expect([knownStop(entry), book.asksTab("a", "new")], what).toEqual(["new", true]);
    if (times) expect(JSON.stringify(entry)).not.toContain("Private");
    void book.act("a", "new", "cancel");
    expect(sent[sent.length - 1], what).toBe("consultation_cancel");
  }
});

it("uses the confirmed Enter only for a running call without a more recent outcome", async () => {
  for (const call of [null, undefined, "typed", "heard", "missed"] as const) {
    const active: Consultation = { ...request, agent: "Claude", tab: "b", stage: "running", running: true, calls: true, call };
    let now = page(offering);
    const book = new ConsultationBook(async command => command === "consultation_view" ? now : { started: true },
      async () => { now = page(prior, active); return "sent"; });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    book.pick("a", "new", 7);
    await book.act("a", "new", "confirm");
    const items = book.snapshot().get("a")!.page!.requests;
    expect(items[0]).toBe(prior);
    expect(items[1].call).toBe(call === "heard" || call === "missed" ? call : "sent");
    expect(active.call).toBe(call);
  }
});

it("leaves the inbox after the Enter, even when nothing can be read", async () => {
  let fails = false;
  const book = new ConsultationBook(async command => {
    if (command !== "consultation_view") return { started: true, retry: false, reason: null, cause: null };
    if (fails) throw "unconfirmed";
    return page(offering);
  }, async () => { fails = true; return "sent"; });
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  await book.act("a", "new", "confirm");
  for (let i = 0; i < 2; i++) {
    expect(opinionSignals(book.snapshot()).size).toBe(0);
    expect(knownStop(book.snapshot().get("a")!)).toBe("new");
    await book.refresh("a", true);
  }
});

it("takes the stop away once the cancellation is confirmed, whatever the next reads do", async () => {
  const tabbed: Consultation = { ...request, agent: "Claude", tab: "b", calls: true, stage: "running", running: true, call: "typed" };
  const alone: Consultation = { ...request, stage: "running", running: true };
  for (const item of [tabbed, alone]) for (const reads of ["fail", "hang", "late"] as const) for (const confirmed of [true, false]) {
    let now: ConsultationPage | undefined = page(item);
    let hang = false;
    const book = new ConsultationBook(async command => {
      if (command !== "consultation_view") { if (!confirmed) throw "unknown"; return; }
      if (hang) await new Promise(() => {});
      if (!now) throw "unconfirmed";
      return now;
    });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    if (reads === "fail") now = undefined;
    if (reads === "hang") hang = true;
    const what = [item.tab, reads, confirmed].join(" ");
    const click = book.act("a", "new", "cancel");
    await new Promise(resolve => setTimeout(resolve));
    const stops = () => [knownStop(book.snapshot().get("a")!), opinionSignals(book.snapshot()).get("a")?.request];
    if (reads === "hang") {
      if (confirmed) expect(stops(), what).toEqual([undefined, undefined]);
      continue;
    }
    await click;
    now = undefined;
    for (let i = 0; i < 2; i++) await book.refresh("a", true);
    expect(stops(), what).toEqual(confirmed ? [undefined, undefined] : ["new", item.tab ? "new" : undefined]);
    // Another request is not hidden, and it can be stopped.
    now = page({ ...tabbed, id: "next", stage: "proposed", running: false });
    await book.refresh("a");
    expect(opinionSignals(book.snapshot()).get("a"), what).toMatchObject({ request: "next" });
    now = page({ ...tabbed, id: "next" });
    await book.refresh("a");
    now = undefined;
    await book.refresh("a", true);
    expect(stops(), what).toEqual(["next", "next"]);
  }
});

it("remembers a confirmed cancellation only while the tab is there", async () => {
  for (const next of [undefined, "other project"]) {
    const answer = deferred<void>();
    const running: Consultation = { ...request, agent: "Claude", tab: "b", calls: true, stage: "running", running: true };
    let left = 1;
    const book = new ConsultationBook(async command => {
      if (command !== "consultation_view") return answer.result;
      if (!left--) throw "unconfirmed";
      return page(running);
    });
    book.sync(new Map([["a", "project"]]));
    await book.refresh("a");
    const click = book.act("a", "new", "cancel");
    book.sync(new Map(next ? [["a", next]] : []));
    expect(opinionSignals(book.snapshot()).get("a")?.request).toBe(next && "new");
    answer.resolve();
    await click;
    expect(book.snapshot().has("a")).toBe(!!next);
    expect(opinionSignals(book.snapshot()).get("a")).toBeUndefined();
  }
});

it("waits for the exact preview on both surfaces and authorizes only its key", async () => {
  const gate = deferred<void>();
  const review = { kind: "staged" as const, key: "only-this", base: "abc", files: { "after/x": "36" }, omitted: [], fits: true, quotable: true };
  let state = page(request);
  const send = vi.fn(async (cmd: string, _args?: unknown) => {
    if (cmd === "consultation_review") await gate.result;
    if (cmd === "consultation_view") return state;
  });
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  const pending = book.selectReview("a", "new", "staged");
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.map(([cmd]) => cmd)).toEqual(["consultation_view", "consultation_review"]);
  state = page({ ...request, content: { ...request.content!, review } });
  gate.resolve();
  await pending;
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_confirm")).toEqual([
    ["consultation_confirm", { id: "new", review: "only-this" }],
  ]);
  const empty = { ...request, content: { ...request.content!, review: { ...review, files: {} } } };
  expect(canStart(entry(empty), empty, 1100)).toBe(false);
});

it("does not fall back to the whole project when a review cannot be read", async () => {
  const send = vi.fn(async (cmd: string) => {
    if (cmd === "consultation_review") throw "unconfirmed";
    return page(request);
  });
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.selectReview("a", "new", "local");
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.some(([cmd]) => cmd === "consultation_confirm")).toBe(false);
});

it("sends a version that no quote can prove only to an open tab that the person picks", async () => {
  const offer = { opening: 7, tab: "b", agent: "Claude" as const, busy: false };
  const review = { kind: "local" as const, key: "tiny", base: "abc", files: { "after/x": "x = 1;" }, omitted: [], fits: true, quotable: false };
  const send = vi.fn(async (cmd: string) => cmd === "consultation_view"
    ? page({ ...request, tabs: [offer], content: { ...request.content!, review } }) : undefined);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.some(([cmd]) => cmd === "consultation_confirm")).toBe(false);
  book.pick("a", "new", 7);
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_confirm")).toHaveLength(1);
});

it("never swaps the target of a version that does not fit in the chosen tab", async () => {
  const offer = { opening: 7, tab: "b", agent: "Claude" as const, busy: false };
  const review = { kind: "staged" as const, key: "large", base: "abc", files: { "after/x": "36" }, omitted: [], fits: false, quotable: true };
  let state = page({ ...request, tabs: [offer] });
  const send = vi.fn(async (cmd: string) => cmd === "consultation_view" ? state : undefined);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.pick("a", "new", 7);
  state = page({ ...request, tabs: [offer], content: { ...request.content!, review } });
  await book.selectReview("a", "new", "staged");
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.some(([cmd]) => cmd === "consultation_confirm")).toBe(false);
  // Only another click of the person sends it to the isolated agent.
  book.pick("a", "new", null);
  await book.act("a", "new", "confirm");
  expect(send.mock.calls.filter(([cmd]) => cmd === "consultation_confirm")).toHaveLength(1);
});

it("shares one explicit authorization across surfaces and never carries two rounds to a different version", async () => {
  const review = { key: "index", kind: "staged" as const, files: { "after/a": "total = 36" }, omitted: [], base: "base", fits: true, quotable: true };
  const exact = { ...request, content: { ...request.content!, review, canReverse: true } };
  let state = page(exact);
  const send = vi.fn(async (cmd: string) => cmd === "consultation_view" ? state : undefined);
  const book = new ConsultationBook(send);
  book.sync(new Map([["a", "project"]]));
  await book.refresh("a");
  book.chooseDuo("a", "new", { reverse: true, rounds: 2 });
  expect(book.snapshot().get("a")?.duo).toMatchObject({ id: "new", key: "index", reverse: true, rounds: 2 });
  await book.act("a", "new", "confirm");
  expect(send).toHaveBeenCalledWith("consultation_confirm", { id: "new", review: "index", duo: { reverse: true, rounds: 2 } });
  state = page(request);
  await book.refresh("a");
  book.chooseDuo("a", "new", { reverse: true, rounds: 2 });
  expect(book.snapshot().get("a")?.duo).toBeUndefined();
});

it("keeps stop available while evaluating and never asks the person to start the clarification", () => {
  const pending = { ...prior, pending: true, tab: "b", delivery: "returned" as const };
  expect(knownStop(entry(pending))).toBe("old");
  for (const stage of ["approved", "running"] as const) {
    const next = { ...pending, pending: false, round: 2, running: stage === "running", stage };
    expect(opinionOf(entry(next)).decision).toBeUndefined();
    expect(knownStop(entry(next))).toBe("old");
  }
});
