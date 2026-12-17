export function percentile(values, p) {
  if (!values.length) throw new Error("No samples");
  return [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1];
}

export function summarize(samples, threads) {
  const first = samples[0];
  const last = samples.at(-1);
  const elapsed = last.ms - first.ms;
  if (!(elapsed > 0)) throw new Error("Missing time interval");
  return Object.fromEntries(["app", "web", "children"].map(group => {
    const cpu = (last[group][0] - first[group][0]) * 100 / (elapsed * threads);
    const peakMiB = Math.max(...samples.map(row => row[group][1]));
    return [group, { cpu: +cpu.toFixed(2), peakMiB: Math.round(peakMiB) }];
  }));
}

export function memoryWindow(samples) {
  if (samples.length < 3) throw new Error("Not enough memory samples");
  const median = read => Math.round(percentile(samples.slice(-3).map(read), .5));
  return {
    app: median(s => s.app[1]),
    web: median(s => s.web[1]),
    combined: median(s => s.app[1] + s.web[1]),
    children: median(s => s.children[1]),
  };
}
