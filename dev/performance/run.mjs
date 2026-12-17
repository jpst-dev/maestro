// Windows only. Run from the repository root with node dev/performance/run.mjs.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { createServer } from "node:http";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { resolve, extname } from "node:path";
import os from "node:os";
import { memoryWindow, percentile, summarize } from "./metrics.mjs";

const config = {
  identifier: "local.maestro.performance",
  productName: "Maestro Performance",
  build: { devUrl: "http://127.0.0.1:14386" },
  app: { windows: [{ title: "Maestro Performance", width: 1280, height: 800, focus: false, decorations: false }] }
};
const root = resolve("dev/performance");
const exe = resolve("src-tauri/target/debug/claude-workspace.exe");
const output = resolve("docs/evidence/performance-" + Date.now() + ".local");
const smoke = process.argv.includes("--smoke");
const investigate = process.argv.includes("--investigate");
const polling = process.argv.includes("--polling");
const cargo = env => execFileSync("cargo", ["build", "--locked", "--manifest-path", "src-tauri/Cargo.toml"], { env, stdio: "inherit" });
const ps = promisify(execFile);
const { output: assets } = await build({
  root, mode: "me", configFile: false, envDir: process.cwd(), logLevel: "error",
  build: { write: false, target: "esnext" },
  plugins: [react(), {
    name: "offline-fixtures", enforce: "pre",
    resolveId(id, importer) {
      if ((investigate && id === "@tauri-apps/plugin-dialog" && importer?.endsWith("/App.tsx")) ||
          id === "@tauri-apps/plugin-store" || (id === "@tauri-apps/api/core" && importer?.endsWith("/lib/diagnostics.ts"))) {
        return resolve(root, "fixture.js").replaceAll("\\", "/");
      }
    },
  }],
});
const files = new Map(assets.map(asset => ["/" + asset.fileName, asset.code ?? asset.source]));
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2" };
const threads = os.cpus().length;
const machine = { cpu: os.cpus()[0].model, threads, ramMiB: Math.round(os.totalmem()/2**20), os: os.version(), release: os.release(), node: process.version };
mkdirSync(output, {recursive:true});
console.log(output, machine);

async function run(open, active, view, round, fixed = false) {
  const duration = smoke ? 6500 : fixed ? 185000 : 63000;
  const work = resolve(os.tmpdir(), "maestro-performance-" + Date.now());
  mkdirSync(work);
  copyFileSync(resolve(root, "worker.cjs"), resolve(work, "worker.cjs"));
  const scenario = {open, active, duration, view, round, fixed};
  const sample = (ms, ids) => ps("powershell.exe", [
    "-NoProfile", "-File", resolve(root, "sample.ps1"), app.pid, ms, ...(ids ? [ids.join(",")] : []),
  ], {windowsHide:true}).then(r => JSON.parse(r.stdout)).catch(e => { failure = e; });
  let sampling, result, failure, baseline, closed;
  const server = createServer(async (req, res) => {
    const path = req.url === "/" ? "/index.html" : req.url;
    res.setHeader("Cache-Control", "no-store");
    if (files.has(path)) {
      res.setHeader("Content-Type", types[extname(path)] ?? "application/octet-stream");
      return res.end(files.get(path));
    }
    if (path === "/scenario") return res.end(JSON.stringify({...scenario, cwd:work.replaceAll("\\", "/")}));
    if (req.method !== "POST") { res.writeHead(404); return res.end(); }
    let text = "";
    for await (const data of req) text += data;
    if (path === "/ready" && !sampling) {
      console.log("Ready", text);
      sampling = sample(duration - 1300);
    } else if (view && path === "/baseline") {
      baseline = await sample(3700);
    } else if (view && path === "/closed") {
      console.log("Closed", text);
      closed = await sample(smoke ? 4300 : 31000, (await sampling)?.childIds);
    } else if (path === "/done") result = JSON.parse(text);
    else if (path === "/error") { failure = text; console.log(text); }
    res.end();
  });
  server.listen(14386, "127.0.0.1");
  await once(server, "listening");
  const app = spawn(exe, [], {cwd:work, windowsHide:true, env:{...process.env, TEMP:work, TMP:work,
    WEBVIEW2_USER_DATA_FOLDER:resolve(work, "profile")},stdio:"inherit"});
  console.log("Running",scenario,app.pid);
  const timeout = setTimeout(() => app.kill(), duration + (view ? 80000 : 32500));
  try {
    await once(app, "exit");
    const trace = await sampling;
    if (failure || !trace || !result) throw Error(failure || "Incomplete scenario");
    const time = result.switches.map(([,ms]) => ms);
    const count = phase => result.calls.filter(([,ms]) => phase === (ms >= result.start)).reduce((sum,[cmd]) => {
      sum[cmd] = (sum[cmd] ?? 0) + 1;
      return sum;
    }, {});
    const metrics = { ...summarize(trace.samples, threads), p50:fixed ? null : percentile(time,.5), p95:fixed ? null : percentile(time,.95),
      switches: time.length, startup:count(false), periodic:count(true) };
    if (view) {
      if (result.closure.hosts || !baseline || !closed) throw Error("Incomplete close");
      metrics.memory = {
        before: memoryWindow(baseline.samples), active: memoryWindow(trace.samples), after: memoryWindow(closed.samples),
        remainingChildren: closed.samples.at(-1).childCount,
      };
      metrics.closeCalls = result.closure.calls.filter(([cmd]) => cmd === "review_status" || cmd === "build_status").length;
      trace.baseline = baseline.samples;
      trace.closed = closed.samples;
    }
    console.log(open, metrics, trace.processes.length, "processes");
    writeFileSync(resolve(output, (view ? round + "-" + view : fixed ? "fixed" : open) + ".json"), JSON.stringify({machine,scenario,metrics,...result,...trace},null,2));
    if (["node.exe", "cmd.exe", "conhost.exe"].some(name => trace.processes.filter(v => v === name).length !== open) ||
        trace.samples.some(row => row.childCount !== open * 3) ||
        Object.keys(result.messages).filter(id => result.messages[id] > result.initial[id]).length !== active ||
        Object.values(result.initial).filter(n => n >= 40).length !== open ||
        new Set(result.switches.map(([id]) => id)).size !== (fixed ? 0 : open) ||
        result.visibility !== "visible" || (!smoke && !metrics.periodic.review_status)) throw Error("Check workload");
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}
try {
  cargo({...process.env, TAURI_CONFIG:JSON.stringify(config)});
  if (!existsSync(exe) || !readFileSync(exe).includes(config.identifier)) throw Error("Expected benchmark executable");
  if (investigate) {
    const views = smoke ? ["terminal", "chat"] : ["chat", "terminal", "terminal", "chat"];
    for (const [index, view] of views.entries()) await run(smoke ? 3 : 25, smoke ? 1 : 10, view, index + 1);
  }
  if (polling) await run(25, 10, undefined, undefined, true);
  if (!investigate && !polling) for (const [open, active] of (smoke ? [[3,1]] : [[3,1],[8,3],[15,5],[25,10]])) await run(open, active);
} finally {
  cargo(process.env);
}
