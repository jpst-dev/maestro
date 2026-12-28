import { expect, it, vi } from "vitest";
import { disposeTerminal, getTerminal, startTerminal, terminalExited, terminalLaunch, terminalShown, writeToTerminal } from "./terminals";

vi.mock("./theme", () => ({ onThemeChange: vi.fn() }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    loadAddon = vi.fn();
    onData = vi.fn();
    onResize = vi.fn();
    dispose = vi.fn();
    write = vi.fn();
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
