import { describe, expect, it } from "vitest";
import { memoryWindow, summarize, percentile } from "./metrics.mjs";

describe("performance measurements", () => {
  it("uses nearest ranks without reordering the trace", () => {
    const values = [90, 1, 2, 3, 4];
    expect(percentile(values, .5)).toBe(3);
    expect(percentile(values, .95)).toBe(90);
    expect(values[0]).toBe(90);
    expect(() => percentile([], .95)).toThrow();
  });

  it("normalizes CPU to the machine and sums memory only within a group", () => {
    const samples = [
      { ms: 0, app: [100, 10], web: [20, 15], children: [30, 40] },
      { ms: 1000, app: [1100, 20], web: [520, 30], children: [30, 35] },
      { ms: 2000, app: [1100, 15], web: [520, 40], children: [530, 45] },
    ];
    expect(summarize(samples, 4)).toEqual({
      app: { cpu: 12.5, peakMiB: 20 },
      web: { cpu: 6.25, peakMiB: 40 },
      children: { cpu: 6.25, peakMiB: 45 },
    });
    expect(() => summarize(samples.slice(0, 1), 4)).toThrow();
  });
});

describe("memoryWindow", () => {
  it("uses the median of simultaneous private memory samples at the end of each phase", () => {
    const samples = [[500, 600], [8, 602], [12, 598], [11, 604]].map(([app, web]) => ({
      app: [0, app], web: [0, web], children: [0, 300],
    }));
    expect(memoryWindow(samples)).toEqual({ app: 11, web: 602, combined: 610, children: 300 });
    expect(() => memoryWindow(samples.slice(0, 2))).toThrow();
  });
});
