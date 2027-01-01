import { expect, it, vi } from "vitest";
import { clearTerminalFind, disposeTerminal, findCount, findInTerminal, getTerminal, startTerminal, terminalExited, terminalLaunch, terminalShown, watchSelection, writeToTerminal } from "./terminals";

vi.mock("./theme", () => ({ onThemeChange: vi.fn() }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));
vi.mock("@xterm/addon-search", () => ({ SearchAddon: class { findNext = vi.fn(); findPrevious = vi.fn(); clearDecorations = vi.fn(); } }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor(public options: Record<string, unknown>) {}
    loadAddon = vi.fn();
    registerLinkProvider = vi.fn();
    onData = vi.fn();
    onResize = vi.fn();
    dispose = vi.fn();
    write = vi.fn();
    selected = "";
    listeners = new Set<() => void>();
    getSelection = () => this.selected;
    onSelectionChange = (tell: () => void) => { this.listeners.add(tell); return { dispose: () => this.listeners.delete(tell) }; };
    select = (text: string) => { this.selected = text; this.listeners.forEach(tell => tell()); };
    clearSelection = () => this.select("");
  },
}));

it("waits only for an explicit closing status and abandons a replaced launch", async () => {
  vi.useFakeTimers();
  try {
    const spawn = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const started = startTerminal(spawn, () => true);
    await vi.advanceTimersByTimeAsync(500);
    await started;
    expect(spawn).toHaveBeenCalledTimes(2);

    let live = true;
    const delayed = vi.fn().mockResolvedValue(false);
    const cancelled = startTerminal(delayed, () => live);
    live = false;
    await vi.advanceTimersByTimeAsync(500);
    await cancelled;
    expect(delayed).toHaveBeenCalledTimes(1);

    const busy = vi.fn().mockResolvedValue(false);
    const timeout = expect(startTerminal(busy, () => true)).rejects.toThrow("terminal anterior");
    await vi.advanceTimersByTimeAsync(30_000);
    await timeout;
    const calls = busy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(busy).toHaveBeenCalledTimes(calls);

    const failed = vi.fn().mockRejectedValue(new Error("failed"));
    await expect(startTerminal(failed, () => true)).rejects.toThrow("failed");
    expect(failed).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("renders trailing output only in its own terminal, without restoring a closed launch", () => {
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  try {
    const old = getTerminal("tab");
    old.spawned = true;
    terminalExited("tab", old.launch);
    writeToTerminal("tab", "last line", old.launch);
    expect(old.term.write).toHaveBeenCalledWith("last line");
    expect(terminalLaunch("tab")).toBeUndefined();
    disposeTerminal("tab");
    const next = getTerminal("tab");
    next.spawned = true;
    writeToTerminal("tab", "late", old.launch);
    expect(next.term.write).not.toHaveBeenCalled();
  } finally {
    disposeTerminal("tab");
    vi.unstubAllGlobals();
  }
});

it("reports what the person selected, never a search result", () => {
  const win = new EventTarget();
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  try {
    const term = getTerminal("tab").term as unknown as { selected: string; select: (text: string) => void };
    const seen: string[] = [];
    const stop = watchSelection("tab", text => seen.push(text));
    term.select("erro");
    expect(seen).toEqual(["", "erro"]);
    findInTerminal("tab", "x", 1);
    term.select("achado");
    expect(seen[seen.length - 1]).toBe("");
    clearTerminalFind("tab");
    term.select("outro");
    expect(seen[seen.length - 1]).toBe("outro");
    term.selected = "igual";
    win.dispatchEvent(new Event("mouseup"));
    expect(seen[seen.length - 1]).toBe("igual");
    stop();
    term.select("depois");
    win.dispatchEvent(new Event("mouseup"));
    expect(seen[seen.length - 1]).toBe("igual");
  } finally {
    disposeTerminal("tab");
    vi.unstubAllGlobals();
  }
});

it("counts the matches, up to the highlight limit", () => {
  expect(findCount({ index: 0, count: 13 }, "a")).toBe("1 / 13");
  expect(findCount({ index: -1, count: 0 }, "a")).toBe("0 / 0");
  expect(findCount({ index: -1, count: 1000 }, "a")).toBe("1000+");
  expect(findCount({ index: -1, count: 0 }, "")).toBe("");
});

it("keeps more history on a shell than on the agent", () => {
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  try {
    expect(getTerminal("tab-sh1").term.options.scrollback).toBe(5000);
    expect(getTerminal("tab").term.options.scrollback).toBe(1000);
  } finally {
    disposeTerminal("tab-sh1");
    disposeTerminal("tab");
    vi.unstubAllGlobals();
  }
});

it("only counts an output once the terminal has it on the screen", () => {
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  try {
    expect(terminalShown("tab")).toBe(0);
    const entry = getTerminal("tab");
    entry.spawned = true;
    writeToTerminal("tab", "one", entry.launch, 1);
    writeToTerminal("tab", "two", entry.launch, 2);
    expect(terminalShown("tab")).toBe(0);
    const done = vi.mocked(entry.term.write).mock.calls.map(call => call[1]!);
    done[0]();
    expect(terminalShown("tab")).toBe(1);
    // What Maestro itself shows there is not an output of the agent.
    writeToTerminal("tab", "note", entry.launch);
    done[1]();
    expect(terminalShown("tab")).toBe(2);
    disposeTerminal("tab");
    expect(terminalShown("tab")).toBe(0);
  } finally {
    disposeTerminal("tab");
    vi.unstubAllGlobals();
  }
});
