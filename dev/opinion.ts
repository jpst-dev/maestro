// Only loaded by dev/preview.html. No agent, file or network access.
import { emit } from "@tauri-apps/api/event";
import type { Consultation, ConsultationPage } from "../src/lib/consultations";

const folder = "C:/wt/LOJA-142/loja-web";
const branch = "feature/LOJA-142-desconto";
const question = "O cupom é aplicado depois do desconto do cliente. Em pedidos com os dois, o total pode ficar menor que zero? Confira também o arredondamento.";
const answer = [
  "Texto do agente, não conferido: o total pode ficar negativo se o cupom for maior que o saldo.",
  "## Achados", "- **src/desconto.ts:42** (gravidade alta)\n  Texto do agente, não conferido: o desconto é subtraído sem conferir o saldo.\n  > return subtotal - desconto - cupom;",
  "## Trechos conferidos", "- src/desconto.ts:42",
  "## Dúvidas do agente, não conferidas", "- O valor mínimo inclui o frete?",
].join("\n\n");

export function opinionMock(params: URLSearchParams, store: Record<string, unknown>) {
  const reverse = params.has("codex");
  const tab = "shop";
  store.projects = [{ id: "p1", name: "loja-web", path: "C:/repos/loja-web", mono: "LW", color: "#8fa8ff" }];
  store.sessions = [
    { id: tab, projectId: "p1", title: "Desconto do cliente no total", branch, cwd: folder, worktreePath: folder,
      claudeSession: "sample", view: reverse ? "terminal" : "chat", agent: reverse ? "codex" : "claude", permissionMode: params.has("broad") ? "bypassPermissions" : null },
    { id: "other", projectId: "p1", title: "Checkout em uma página", branch: "feature/LOJA-138", cwd: "C:/wt/LOJA-138/loja-web", view: "chat" },
  ];
  store.settings = { onboarded: true, theme: params.get("theme") || "grafite", notify: !params.has("quiet"), resumeMode: params.has("retain") ? "off" : "lazy" };
  let mode = params.get("opinion")!;
  let id = "sample-1";
  let since = Date.now();
  let denied = false;
  let hold = false;
  let release: (() => void) | undefined;
  const changed = () => emit("consultation://changed", { tab });
  const set = (state: string, next?: string) => {
    mode = state;
    if (next) id = next;
    since = Date.now();
    return changed();
  };
  const notices: unknown[] = [];
  Object.assign(window, { opinion: { set, changed, notices, stored: () => JSON.stringify(store),
    deny: () => { denied = true; },
    hold: () => { hold = true; }, release: () => release?.(),
    open: (common = false) => emit(common ? "notification://open" : "notification://opinion", tab) } });
  function read(): ConsultationPage {
    const running = mode === "running";
    const report = ["returned", "partial", "held", "kept", "uncertain", "pending", "long-report", "previous"].includes(mode);
    const record = mode === "storage" || mode === "newer" ? mode : null;
    const elapsed = Math.floor((Date.now() - since) / 1000);
    const expired = mode === "expires" && elapsed >= 1;
    const request: Consultation = {
      id, agent: reverse ? "Claude" : "Codex", running: running || mode === "held", waiting: mode === "busy",
      stage: running ? "running" : report ? { closed: "done" } : mode === "stopped" ? { closed: "cancelled" } : mode === "busy" || mode === "checking" ? "approved"
        : ["login", "cancelled"].includes(mode) || expired ? "discarded" : "proposed",
      delivery: mode === "partial" ? { kept: "partial" } : mode === "kept" ? { kept: "paused" } : mode === "uncertain" ? "uncertain"
        : report && mode !== "pending" ? "returned" : null,
      left: report || expired ? null : (running ? 560 : mode === "expires" ? 1 : 272) - elapsed,
      reason: mode === "cancelled" || mode === "stopped" ? "cancelled" : expired ? "expired" : null,
      content: mode === "hidden" ? null : {
        question: mode === "long" ? "A".repeat(20_000) : question, goal: "Conferir o cálculo do total", roles: ["Avaliar a revisão", "Revisar"],
        files: mode === "long" ? Array.from({ length: 50 }, (_, i) => "src/item-" + i + ".ts") : ["src/desconto.ts", "src/carrinho.ts"],
        folder, branch, model: "", effort: "", seconds: 600, rounds: 1, returns: true, current: mode !== "partial",
        answer: report ? mode === "long-report" ? answer.repeat(60) : answer : null,
        gaps: mode === "partial" ? ["Faltou conferir o arredondamento em src/carrinho.ts."] : [], cause: mode === "login" ? "login" : null,
      },
    };
    const history: ConsultationPage["history"] = report || mode === "history"
      ? [{ id: "old", tab, at: 1798243200, day: 20261225, state: "done", round: 1, ended: true }] : [];
    const requests = mode === "empty" || mode === "history" ? [] : [request];
    if (mode === "long" && params.has("prior")) requests.push({ ...request, id: "prior", stage: { closed: "done" },
      left: null, delivery: { kept: "paused" }, content: { ...request.content!, question, answer } });
    return { requests, used: record ? null : mode === "limit" ? 10 : 3, limit: 10, record, history };
  }
  return async (cmd: string, a: Record<string, unknown>) => {
    if (cmd === "notify_session") { notices.push(a); return; }
    if (mode === "off") throw "unsupported";
    if (cmd === "consultation_tabs") return [tab];
    if (cmd === "consultation_view") {
      if (a.tab !== tab) {
        const other = params.has("two") ? [{ ...read().requests[0], id: "other", agent: "Claude" }] : [];
        return { requests: other, history: [], limit: 10, used: 3, record: null };
      }
      if (mode === "error") throw "unconfirmed";
      if (hold) {
        hold = false;
        const stale = read();
        await new Promise<void>(resolve => { release = resolve; });
        return stale;
      }
      if (denied) {
        await new Promise(resolve => setTimeout(resolve, 350));
        return { ...read(), requests: read().requests.map(item => ({ ...item, content: null })) };
      }
      return read();
    }
    if (cmd === "consultation_recover") { await set("request"); return "example.json"; }
    if (a.id !== id) throw "unknown";
    if (cmd === "consultation_cancel") { await set(mode === "running" ? "stopped" : "cancelled"); return; }
    if (cmd !== "consultation_confirm" && cmd !== "consultation_retry") throw "unknown";
    const retry = params.has("busy") && cmd === "consultation_confirm";
    await set(retry ? "busy" : params.has("checking") ? "checking" : "running");
    return { started: !retry, retry, reason: retry ? "taskBusy" : null, cause: null };
  };
}
