// Only the isolated benchmark build imports this adapter. Keep providers offline.
import { invoke as native } from "@tauri-apps/api/core";

export const calls = [];
export const spawned = new Set();
const store = new Map();
let config;
let release;
const gate = new Promise(resolve => { release = resolve; });
export const restore = () => release();

// Only the synthetic sessions in this benchmark can confirm closure.
export { open, message } from "@tauri-apps/plugin-dialog";
export async function ask(text, options) {
  return !!config.view && options?.title === "Fechar a sessão?" && /"Session \d+"/.test(text);
}
export function setup(options) {
  config = options;
  store.set("projects", [{ id: "perf", name: "Performance", mono: "PE", color: "#8fa8ff",
    path: config.cwd, builds: { teamcity: ["Test"], jenkins: [] } }]);
  store.set("settings", { onboarded: true, resumeMode: "all", notify: false, teamcityUrl: "https://ci.invalid" });
  store.set("sessions", Array.from({ length: config.open }, (_, i) => ({
    id: "perf-" + i, projectId: "perf", title: "Session " + i, view: config.view ?? "chat",
    branch: "test/" + i, cwd: config.cwd + "/" + i,
  })));
}
export async function load() {
  return { get: async key => {
    if (key === "sessions" && config.view) await gate;
    return store.get(key);
  }, set: (key, value) => store.set(key, value), save() {} };
}
export async function invoke(cmd, args) {
  if (["git_branch", "review_status", "build_status", "update_check"].includes(cmd)) {
    calls.push([cmd, Math.round(performance.now()), args?.branch ?? args?.path?.split('/').at(-1)]);
  }
  switch (cmd) {
    case "pty_spawn": {
      const { id, cols, rows } = args;
      const n = Number(id.slice(5));
      if (!Number.isInteger(n) || n < 0 || n >= config.open) throw new Error("Unexpected session");
      const program = "node worker.cjs session#" + n + "# " + (n < config.active ? "active" : "idle") + (config.fixed ? " long" : "");
      await native(cmd, { id, cols, rows, cwd: config.cwd, program });
      spawned.add(id);
      return;
    }
    case "pty_write":
    case "pty_resize":
    case "pty_kill":
      return native(cmd, args);
    case "gitlab_status":
    case "teamcity_status":
      return { username: "test", name: "Test", scopes: [], expiresAt: null };
    case "git_branch": return "test/" + args.path.split("/").at(-1);
    case "build_status": return { builds: [], error: null };
    case "git_changes":
    case "slash_commands":
    case "fs_list": return [];
    default: return null;
  }
}
