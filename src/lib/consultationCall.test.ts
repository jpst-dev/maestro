import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTab, ECHO_MS, type TabTerminal } from "./consultationCall";
import { noteTerminalData, noteUserInput } from "./feedbackDelivery";

const MESSAGE = "Atenda a consulta do Maestro. Código 7K3Q9FXDMB4T2W.";

/** A box that shows what was written in it, as Claude does. `echo` is how long it takes. */
function setup(changes: Partial<TabTerminal> = {}, answer: (command: string) => unknown = () => undefined, echo = 0) {
  const box = { text: "", sent: [] as string[], seen: [] as unknown[], calls: [] as string[] };
  const terminal: TabTerminal = { same: () => true, asks: () => false, draft: () => !!box.text, text: () => box.text, shown: () => 0, ...changes };
  const send = async (command: string, args: { id: string; seen?: string }) => {
    box.calls.push(command);
    await answer(command);
    const show = (text: string) => { if (echo) setTimeout(() => { box.text = text; }, echo); else box.text = text; };
    if (command === "consultation_call") show(box.text + MESSAGE);
    else { box.sent.push(box.text); box.seen.push(args.seen); show(""); }
  };
  return { box, terminal, send };
}
let tab = "";
let n = 0;
const never = () => false;
const run = async (it: ReturnType<typeof setup>, ms = 200) => {
  const done = callTab(tab, "one", it.terminal, it.send, never);
  await vi.advanceTimersByTimeAsync(ms);
  return done;
};

describe("callTab", () => {
  beforeEach(() => { vi.useFakeTimers(); tab = "tab-" + ++n; });

  it("writes the message, sees it in the box and only then sends it", async () => {
    const it = setup();
    const done = callTab(tab, "one", it.terminal, it.send, never);
    await vi.advanceTimersByTimeAsync(100);
    expect(it.box.calls).toEqual(["consultation_call"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(await done).toBe("sent");
    // Rust compares what the screen saw with the code of this request.
    expect(it.box).toMatchObject({ calls: ["consultation_call", "consultation_enter"], sent: [MESSAGE], seen: [MESSAGE] });
  });

  it("writes nothing when the tab can not be proven to be free, and tells why", async () => {
    for (const [changes, why] of [
      [{ same: () => false }, "away"], [{ asks: () => true }, "dialog"],
      [{ draft: () => true }, "draft"], [{ draft: () => null }, "unreadable"],
    ] as const) {
      const it = setup(changes);
      expect(await run(it)).toBe(why);
      expect(it.box.calls).toEqual([]);
    }
  });

  it("waits for nobody who has just typed there, even before the screen shows it", async () => {
    const it = setup();
    noteTerminalData(tab, "o");
    expect(await run(it)).toBe("draft");
    expect(it.box.calls).toEqual([]);
  });

  it("never sends a draft that the screen shows late together with the message", async () => {
    for (const late of [1100, 1600, 3000]) {
      tab = "tab-" + ++n;
      const it = setup();
      noteTerminalData(tab, "rascunho ");
      // The person typed more than a second ago, and the screen did not show it yet.
      await vi.advanceTimersByTimeAsync(1050);
      let shown = "";
      const terminal: TabTerminal = { ...it.terminal, draft: () => !!shown, text: () => shown };
      const done = callTab(tab, "one", terminal, async (command, args) => {
        await it.send(command, args);
        setTimeout(() => { shown = "rascunho"; }, late - 1050);
        setTimeout(() => { shown = "rascunho " + MESSAGE; }, late - 1040);
      }, never);
      await vi.advanceTimersByTimeAsync(ECHO_MS + 500);
      expect(await done).toBe("typed");
      expect(it.box.calls).toEqual(["consultation_call"]);
    }
  });

  it("waits for a slow screen, so that the person has nothing else to do, but not forever", async () => {
    const slow = setup({}, undefined, 1500);
    expect(await run(slow, 1700)).toBe("sent");
    expect(slow.box.sent).toEqual([MESSAGE]);
    tab = "tab-" + ++n;
    const never = setup({}, undefined, ECHO_MS + 1000);
    expect(await run(never, ECHO_MS + 500)).toBe("typed");
    expect(never.box.calls).toEqual(["consultation_call"]);
  });

  it("sends nothing but the whole message, alone", async () => {
    for (const text of ["x" + MESSAGE, " " + MESSAGE, MESSAGE + " x", MESSAGE + MESSAGE, MESSAGE.slice(0, -1), "Atenda a consulta do Maestro.",
      MESSAGE.toLowerCase(), MESSAGE.replace("7K3Q9FXDMB4T2W", "7K3Q9FXDMB4T2"), MESSAGE.replace("Código", "Codigo"), "", null]) {
      tab = "tab-" + ++n;
      const it = setup({ draft: () => it.box.calls.length ? !!text : false, text: () => text });
      expect(await run(it, ECHO_MS + 500), String(text)).toBe("typed");
      expect(it.box.calls).toEqual(["consultation_call"]);
    }
  });

  it("does not press Enter after anything that happens in between", async () => {
    const changes: ((state: { same: boolean; asks: boolean; text: string | null; stopped: boolean }) => void)[] = [
      s => { s.same = false; }, s => { s.asks = true; }, s => { s.text = null; }, s => { s.text = ""; }, s => { s.stopped = true; }, () => noteUserInput(tab),
    ];
    for (const change of changes) for (const after of [0, 100, 149]) {
      tab = "tab-" + ++n;
      const state = { same: true, asks: false, text: "" as string | null, stopped: false };
      const it = setup({ same: () => state.same, asks: () => state.asks, draft: () => !!state.text, text: () => state.text });
      const done = callTab(tab, "one", it.terminal, async (command, args) => {
        await it.send(command, args);
        state.text = MESSAGE;
        setTimeout(() => change(state), after);
      }, () => state.stopped);
      await vi.advanceTimersByTimeAsync(ECHO_MS + 500);
      expect(await done).toBe("typed");
      expect(it.box.calls).toEqual(["consultation_call"]);
    }
  });

  it("stops at once when the person stops, before the message or while the screen is slow", async () => {
    const before = setup();
    expect(await callTab(tab, "one", before.terminal, before.send, () => true)).toBe("cancelled");
    expect(before.box.calls).toEqual([]);
    tab = "tab-" + ++n;
    const slow = setup({}, undefined, 3000);
    let stopped = false, over = "";
    void callTab(tab, "one", slow.terminal, slow.send, () => stopped).then(result => { over = result; });
    await vi.advanceTimersByTimeAsync(1000);
    stopped = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(over).toBe("typed");
    await vi.advanceTimersByTimeAsync(ECHO_MS);
    expect(slow.box.calls).toEqual(["consultation_call"]);
  });

  it("tells what Maestro refused before writing apart from a terminal that failed", async () => {
    for (const reason of ["tabBusy", "notReady", "cancelled", "paused", "changed", "unconfirmed"]) {
      const it = setup({}, () => { throw reason; });
      expect(await run(it)).toBe(reason);
      expect(it.box.calls).toEqual(["consultation_call"]);
    }
    expect(await run(setup({}, () => { throw "notSent"; }))).toBe("typed");
    expect(await run(setup({}, command => { if (command === "consultation_enter") throw "tabBusy"; }))).toBe("typed");
  });

  /** A terminal that counts what it shows, and a Maestro that takes long to check the access before the Enter. */
  const redrawing = (during: (n: number, show: (text: string) => void) => void, slow = 300) => {
    let output = 0, tries = 0;
    const it = setup({ shown: () => output });
    const show = (text: string) => { it.box.text = text; output++; };
    const send = async (command: string, args: { id: string; seen?: string; shown?: number }) => {
      if (command === "consultation_call") { it.box.calls.push(command); show(MESSAGE); return; }
      it.box.calls.push(command);
      setTimeout(() => during(tries++, show), slow / 2);
      await new Promise(resolve => setTimeout(resolve, slow));
      if (args.shown !== output) throw "redrawn";
      it.box.sent.push(it.box.text);
    };
    return { ...it, send };
  };

  it("looks again when the terminal shows something while the access is checked, and never writes twice", async () => {
    // The same box, drawn again.
    const again = redrawing((n, show) => { if (n < 2) show(MESSAGE); });
    expect(await run(again, 1500)).toBe("sent");
    expect(again.box).toMatchObject({ calls: ["consultation_call", ...Array(3).fill("consultation_enter")], sent: [MESSAGE] });
    // Something else in the box, a question of the agent, and a screen that never rests.
    const others: [Parameters<typeof redrawing>[0], number?][] = [
      [(_, show) => show(MESSAGE + " RASCUNHO"), 1], [(_, show) => show(""), 1], [(_, show) => show(MESSAGE)],
    ];
    for (const [during, tries] of others) {
      tab = "tab-" + ++n;
      const it = redrawing(during);
      expect(await run(it, ECHO_MS + 1000)).toBe("typed");
      expect(it.box.sent).toEqual([]);
      expect(it.box.calls.filter(command => command === "consultation_call")).toHaveLength(1);
      if (tries) expect(it.box.calls).toHaveLength(1 + tries);
      const before = it.box.calls.length;
      await vi.advanceTimersByTimeAsync(ECHO_MS);
      expect(it.box.calls).toHaveLength(before);
    }
  });

  it("does not look again after the person stops or types there", async () => {
    for (const how of ["stop", "type"]) {
      tab = "tab-" + ++n;
      let stopped = false;
      const it = redrawing((_, show) => { show(MESSAGE); if (how === "stop") stopped = true; else noteUserInput(tab); });
      const done = callTab(tab, "one", it.terminal, it.send, () => stopped);
      await vi.advanceTimersByTimeAsync(1500);
      expect(await done).toBe("typed");
      expect(it.box.calls).toEqual(["consultation_call", "consultation_enter"]);
    }
  });

  it("does not compete with another message on its way to the same tab", async () => {
    const first = setup(), second = setup();
    const done = callTab(tab, "one", first.terminal, first.send, never);
    expect(await callTab(tab, "two", second.terminal, second.send, never)).toBe("busy");
    await vi.advanceTimersByTimeAsync(200);
    expect(await done).toBe("sent");
    expect(second.box.calls).toEqual([]);
  });
});