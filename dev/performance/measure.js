import { terminalScreen } from "../../src/lib/terminals";
import { EDITION } from "../../src/lib/edition";
import { getIdentifier } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { setup, restore, calls, spawned, invoke } from "./fixture.js";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const post = (path, data) => fetch(path, { method: "POST", body: JSON.stringify(data) });
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
function showing(next, view) {
  const tag = "session#" + next + "#";
  if (view !== "terminal") return document.querySelector(".chat-col")?.textContent.includes(tag);
  const host = document.querySelectorAll(".terminals .terminal-host")[next];
  return host?.offsetWidth > 0 && terminalScreen("perf-" + next).some(line => line.includes(tag));
}

async function closeAll(rows) {
  const start = performance.now();
  for (let n = rows().length; n > 0; n--) {
    document.querySelector('.task-actions [aria-label="Opções da tarefa"]').click();
    await frame();
    document.querySelector('.menu .menu-danger').click();
    for (let i = 0; i < 100 && rows().length === n; i++) await delay(20);
    if (rows().length !== n - 1) throw new Error("Close failed at " + n);
    await delay(60);
  }
  await frame();
  return { elapsed: performance.now() - start, hosts: document.querySelectorAll(".terminal-host").length };
}

async function measure() {
  if (EDITION.id !== "me") throw new Error("Expected ME edition");
  if (await getIdentifier() !== "local.maestro.performance") throw new Error("Unexpected app ID");
  const config = await (await fetch("/scenario")).json();
  setup(config);
  const messages = {};
  await listen("pty://transcript", ({payload: p}) => {
    messages[p.id] = (p.reset ? 0 : messages[p.id] ?? 0) + p.entries.length;
  });
  // Aba restaurada sem data entra em "paradas há dias": a medição conta todas as linhas.
  localStorage.setItem("collapsedProjects", JSON.stringify(["open:parked"]));
  await import("../../src/main.tsx");
  if (config.view) {
    await delay(1500);
    await post("/baseline", {});
    restore();
  }
  const rows = () => [...document.querySelectorAll(".session-row")];
  for (let i = 0; i < 180 && !(rows().length === config.open &&
    spawned.size === config.open && Object.values(messages).filter(n => n >= 40).length === config.open); i++) {
    await delay(100);
  }
  if (rows().length !== config.open || spawned.size !== config.open || Object.keys(messages).length !== config.open) {
    throw new Error(JSON.stringify({rows: rows().length, spawned: spawned.size, messages}));
  }
  await delay(2500);
  await post("/ready", { open: config.open, messages, visible: document.visibilityState });
  const start = performance.now();
  const initial = { ...messages };
  const switches = [];
  if (config.fixed) {
    await delay(config.duration);
    if (!showing(0, config.view)) throw new Error("Unexpected fixed session");
  }
  for (let i = 0; !config.fixed && performance.now() - start < config.duration; i++) {
    const next = (i + 1) % config.open;
    const row = rows().find(el => el.querySelector(".session-title")?.textContent === "Session " + next);
    if (!row || row.matches('[aria-current="page"]')) throw new Error("Unexpected selection " + next);
    const before = performance.now();
    row.click();
    for (let frames = 0; ; frames++) {
      await frame();
      if (showing(next, config.view) && row.matches('[aria-current="page"]')) break;
      if (frames > 90) throw new Error("Missing conversation " + next);
    }
    await frame();
    if (!showing(next, config.view)) throw new Error("Unstable chat");
    switches.push([next, +(performance.now() - before).toFixed(2)]);
    await delay(Math.max(0, start + (i + 1) * 600 - performance.now()));
  }
  const end = performance.now();
  const result = { edition: EDITION.name, start, end, calls: [...calls], initial, messages: { ...messages }, switches, browser: navigator.userAgent,
    viewport: [innerWidth, innerHeight], visibility: document.visibilityState };
  if (config.view) {
    result.closure = await closeAll(rows);
    await post("/closed", result.closure);
    result.closure.calls = calls.slice(result.calls.length);
  }
  return result;
}

try {
  const result = await measure();
  await post("/done", result);
} catch (error) {
  await post("/error", String(error));
} finally {
  await Promise.allSettled([...spawned].map(id => invoke("pty_kill", { id })));
  await getCurrentWindow().close();
}
