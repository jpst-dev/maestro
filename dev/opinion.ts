// Only loaded by dev/preview.html. No agent, file or network access.
import { emit } from "@tauri-apps/api/event";
import type { Consultation, ConsultationPage, ExactReview } from "../src/lib/consultations";

const folder = "C:/wt/LOJA-142/loja-web";
const branch = "feature/LOJA-142-desconto";
const question = "O cupom é aplicado depois do desconto do cliente. Em pedidos com os dois, o total pode ficar menor que zero? Confira também o arredondamento.";
const message = "Atenda a consulta do Maestro. Código 7K3Q9FXDMB4T2W.";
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
    ...(params.has("tabs") ? [{ id: "third", projectId: "p1", title: "Regras de frete", branch: "feature/LOJA-150", cwd: "C:/wt/LOJA-150/loja-web", view: "terminal", agent: "codex" }] : []),
    // Same agent and same name as "other": one in another worktree, one in the very same folder.
    ...(params.has("twins") ? [
      { id: "twin", projectId: "p1", title: "Checkout em uma página", branch: "feature/LOJA-139", cwd: "C:/wt/LOJA-139/loja-web", view: "chat" },
      { id: "same", projectId: "p1", title: "Checkout em uma página", branch: "feature/LOJA-138", cwd: "C:/wt/LOJA-138/loja-web", view: "chat", summary: "Conferir o endereço de entrega" },
    ] : []),
    // Two pairs: this one repeats "twin".
    ...(params.has("pairs") ? [{ id: "again", projectId: "p1", title: "Checkout em uma página", branch: "feature/LOJA-139", cwd: "C:/wt/LOJA-139/loja-web", view: "chat" }] : []),
  ];
  store.settings = { onboarded: true, theme: params.get("theme") || "grafite", notify: !params.has("quiet"), resumeMode: params.has("retain") ? "off" : "lazy" };
  let mode = params.get("opinion")!;
  let id = "sample-1";
  let since = Date.now();
  let denied = false;
  let review: ExactReview | undefined;
  let duo: { reverse: boolean; rounds: number } | undefined;
  const analysis = "Análise: o desconto leva o total para 36.\nO cálculo confere?";
  let edited = false;
  let unread = false;
  let tiny = false;
  let hold = false;
  // Open tabs (?tabs): "sent" waits for the person, "read" for the answer, "answered" is over. In between, the call that
  // Maestro makes there: "typed", "called", "heard" and "missed".
  let picked: Consultation["tabs"] extends (infer T)[] | null ? T | undefined : never;
  // The click asked Maestro to call the tab. Another click gives it back to the person.
  let calls = false;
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
    deny: () => { denied = true; }, edit: () => { edited = true; }, unread: (value: boolean) => { unread = value; }, tiny: () => { tiny = true; },
    hold: () => { hold = true; }, release: () => release?.(),
    offer: (tabs: typeof offered) => { offered = tabs; return changed(); }, offered: () => offered,
    open: (common = false) => emit(common ? "notification://open" : "notification://opinion", tab) } });
  let offered: NonNullable<Consultation["tabs"]> = params.get("tabs") === "none" ? [] : [
    { opening: 7, tab: "other", agent: "Claude", busy: false }, { opening: 9, tab: "third", agent: "Codex", busy: true }];
  if (params.has("twins")) offered.push({ opening: 11, tab: "twin", agent: "Claude", busy: false }, { opening: 13, tab: "same", agent: "Claude", busy: false });
  if (params.has("pairs")) offered.push({ opening: 15, tab: "again", agent: "Claude", busy: false });
  const live = ["running", "sent", "typed", "called", "heard", "missed", "reading", "read"];
  function read(): ConsultationPage {
    const running = live.includes(mode);
    const report = ["returned", "partial", "held", "kept", "uncertain", "pending", "long-report", "previous", "answered"].includes(mode);
    const record = mode === "storage" || mode === "newer" ? mode : null;
    const elapsed = Math.floor((Date.now() - since) / 1000);
    const expired = mode === "expires" && elapsed >= 1;
    const request: Consultation = {
      id, from: reverse ? "Codex" : "Claude", agent: picked?.agent ?? (reverse ? "Claude" : "Codex"), tab: picked?.tab ?? null, reading: mode === "reading",
      calls, call: mode === "called" ? "sent" : mode === "typed" || mode === "heard" || mode === "missed" ? mode : null, read: mode === "read" || mode === "answered",
      tabs: mode === "request" && params.has("tabs") ? offered : null, running: running || mode === "held", waiting: mode === "busy",
      stage: running ? "running" : report ? { closed: "done" } : mode === "stopped" ? { closed: "cancelled" } : mode === "busy" || mode === "checking" ? "approved"
        : ["login", "cancelled"].includes(mode) || expired ? "discarded" : "proposed",
      delivery: mode === "partial" && review ? { kept: "changed" } : mode === "partial" ? { kept: "partial" } : mode === "kept" ? { kept: "paused" } : mode === "uncertain" ? "uncertain"
        : report && mode !== "pending" ? "returned" : null,
      left: report || expired ? null : (running ? 560 : mode === "expires" ? 1 : 272) - elapsed,
      reason: mode === "cancelled" || mode === "stopped" ? "cancelled" : expired ? "expired" : null,
      content: mode === "hidden" || unread ? null : {
        question: mode === "long" ? "A".repeat(20_000) : question, goal: "Conferir o cálculo do total", roles: ["Avaliar a revisão", "Revisar"],
        files: mode === "long" ? Array.from({ length: 50 }, (_, i) => "src/item-" + i + ".ts") : ["src/desconto.ts", "src/carrinho.ts"],
        review, folder, branch, model: "", effort: "", seconds: 600, rounds: 1, returns: true, current: !edited && mode !== "partial",
        answer: report && review ? "A versão analisada contém " + review.files["after/src/desconto.ts"]
          : report ? mode === "long-report" ? answer.repeat(60) : answer : null,
        gaps: !review && mode === "partial" ? ["Faltou conferir o arredondamento em src/carrinho.ts."] : [], cause: mode === "login" ? "login" : null,
      },
    };
    if (params.has("duo") && request.content) {
      const content = request.content;
      content.question = analysis;
      content.canReverse = true;
      content.rounds = duo?.rounds ?? 1;
      if (duo?.reverse) content.roles.reverse();
      if (duo?.rounds === 2 && review && ["reviewing", "clarifying", "resolved"].includes(mode)) {
        const second = mode !== "reviewing";
        const done = mode === "resolved";
        request.pending = !second;
        request.round = second ? 2 : 1;
        request.running = second && !done;
        request.stage = request.running ? "running" : { closed: "done" };
        request.delivery = request.running ? null : "returned";
        const citation = "after/src/desconto.ts:1";
        const first = "A regra dá 36 em " + citation;
        content.answer = done ? "O total já é inteiro em " + citation : first;
        content.question = second ? "Como o arredondamento afeta o resultado em " + citation + "?" : analysis;
        content.timeline = [{ number: 1, question: analysis, answer: first, delivery: "returned", ended: true, gaps: [], cause: null,
          reason: null, assessment: second ? { decision: "rounding", conclusion: "O desconto confere. Falta conferir os centavos.", citation } : null }];
        if (second) content.timeline.push({ number: 2, question: content.question, answer: done ? content.answer : null, delivery: request.delivery,
          ended: done, reason: null, cause: null, gaps: [], assessment: done ? { decision: "agree", conclusion: "O total não muda.", citation } : null });
      }
    }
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
    if (cmd === "consultation_review") {
      const kind = a.kind as ExactReview["kind"] | undefined;
      review = kind && {
        kind, key: "sample-" + kind, base: "abcdef1234567890abcdef1234567890abcdef12",
        files: tiny ? { "after/src/versao.ts": "v = 2;\n" } : {
          "before/src/desconto.ts": "const total = " + (kind === "local" ? 36 : 30) + ";\n",
          "after/src/desconto.ts": "const total = " + (kind === "local" ? 42 : 36) + ";\n",
          "after/src/cupom.ts": "const added = true;\n",
        },
        omitted: ["src/carrinho.ts — conflito"], fits: true, quotable: !tiny,
      };
      return changed();
    }
    if (cmd === "consultation_cancel") { await set(live.includes(mode) ? "stopped" : "cancelled"); return; }
    if (cmd === "consultation_by_hand" && picked && mode === "sent" && calls) { calls = false; await changed(); return; }
    if (cmd === "consultation_call" && picked && mode === "sent" && calls) {
      await window.preview.output(picked.tab, message);
      return set("typed");
    }
    if (cmd === "consultation_enter" && picked && mode === "typed") {
      if (a.shown !== window.preview.outputs(picked.tab)) throw "redrawn";
      if (a.seen !== message) throw "notReady";
      await window.preview.output(picked.tab, "\r\x1b[K❯ ");
      return set("called");
    }
    if (cmd !== "consultation_confirm" && cmd !== "consultation_retry") throw "unknown";
    if (cmd === "consultation_confirm" && a.review !== review?.key) throw "changed";
    if (cmd === "consultation_confirm") duo = a.duo as typeof duo;
    if (a.opening != null) {
      picked = offered.find(t => t.opening === a.opening);
      if (!picked) throw "unknown";
      if (a.call && picked.agent !== "Claude") throw "unsupported";
      calls = !!a.call;
      await set("sent");
      return { started: true, retry: false, reason: null, cause: null };
    }
    const retry = params.has("busy") && cmd === "consultation_confirm";
    await set(retry ? "busy" : params.has("checking") ? "checking" : "running");
    return { started: !retry, retry, reason: retry ? "taskBusy" : null, cause: null };
  };
}
