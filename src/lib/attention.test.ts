import { describe, expect, it } from "vitest";
import type { ActivityPayload, Session } from "../types";
import { decisionQueue, nextDecision } from "./decisionQueue";
import { failOpening, openingSteps } from "./opening";
import { applyActivity, latestLimits, limitNow, lookOf, notificationFor, resetLabel, statusLabel, timeUntil, usageLevel } from "./attention";

const base: Session = { id: "a", projectId: "p", title: "t", status: "idle", branch: null, cwd: "/" };
const s = (over: Partial<Session>): Session => ({ ...base, ...over });
const ev = (status: ActivityPayload["status"], over: Partial<ActivityPayload> = {}): ActivityPayload => ({
  id: "a",
  status,
  summary: null,
  tool: null,
  subagents: 0,
  error: null,
  ...over,
});

describe("lookOf", () => {
  it("terminou só fica destacado até você ver", () => {
    expect(lookOf({ status: "finished", unseen: true })).toBe("finished");
    expect(lookOf({ status: "finished", unseen: false })).toBe("ready");
    expect(lookOf({ status: "idle" })).toBe("ready");
  });
  it("aba abrindo: trabalhando enquanto prepara, erro se uma etapa falhou", () => {
    const opening = openingSteps({ bug: "PF-1", worktree: null });
    expect(lookOf({ status: "idle", opening })).toBe("working");
    expect(lookOf({ status: "idle", opening: failOpening(opening, "sem token") })).toBe("error");
    expect(statusLabel({ ...base, opening })).toBe("Abrindo");
    expect(statusLabel({ ...base, opening: failOpening(opening, "sem token") })).toBe("Não abriu: sem token");
  });
});

describe("applyActivity", () => {
  it("clears the previous answer on explicit null even in the same conversation", () => {
    const old = s({ claudeSession: "one", lastMessage: "A", summary: "old" });
    expect(applyActivity(old, ev("working", { claudeSession: "one", summary: null, lastMessage: null }), false).summary).toBeNull();
    expect(applyActivity(old, ev("working", { claudeSession: "one", summary: "B", lastMessage: null }), false).lastMessage).toBeNull();
  });
  it("terminou fora da tela fica marcado e entra na fila", () => {
    const working = applyActivity(base, ev("working", { summary: "Corrige login" }), false, 1);
    expect(working).toMatchObject({ status: "working", unseen: false, summary: "Corrige login" });
    const done = applyActivity(working, ev("finished", { summary: "Corrige login" }), false, 5);
    expect(done).toMatchObject({ status: "finished", unseen: true, attentionAt: 5 });
  });
  it("terminou na sua frente não fica marcado", () => {
    expect(applyActivity(base, ev("finished"), true).unseen).toBe(false);
  });
  it("repetir o mesmo estado mantém a hora de entrada na fila", () => {
    const first = applyActivity(base, ev("input"), false, 10);
    const again = applyActivity(first, ev("input", { subagents: 1 }), false, 20);
    expect(again).toMatchObject({ attentionAt: 10, unseen: true, subagents: 1 });
  });
  it("novo pedido tira da fila", () => {
    const done = applyActivity(base, ev("finished"), false, 1);
    expect(applyActivity(done, ev("working"), false)).toMatchObject({ unseen: false, attentionAt: undefined });
  });
});

describe("fila", () => {
  const sessions = [
    s({ id: "1", status: "finished", unseen: true, attentionAt: 30 }),
    s({ id: "2", status: "input", attentionAt: 10 }),
    s({ id: "3", status: "finished", unseen: false, attentionAt: 5 }),
    s({ id: "4", status: "working" }),
    s({ id: "5", status: "error", unseen: true, attentionAt: 20 }),
  ];
  it("prioriza decisões e ignora resultados já vistos", () => {
    expect(decisionQueue({ sessions }).map((x) => x.sessionId)).toEqual(["2", "5", "1"]);
  });
  it("próxima pula a sessão atual", () => {
    expect(nextDecision(decisionQueue({ sessions }), "2")?.sessionId).toBe("5");
    expect(nextDecision(decisionQueue({ sessions }), null)?.sessionId).toBe("2");
    expect(nextDecision(decisionQueue({ sessions: [s({ id: "2", status: "input" })] }), "2")).toBeNull();
  });
});

describe("limites", () => {
  it("usa os limites mais recentes de qualquer sessão", () => {
    const lim = (p: number) => ({ usedPercentage: p, resetsAt: null });
    const usage = (p: number, at: number) => ({ model: null, effort: null, contextPercent: null, fiveHour: lim(p), sevenDay: null, receivedAt: at });
    expect(latestLimits([s({})])).toBeNull();
    expect(latestLimits([s({ usage: usage(10, 1) }), s({ usage: usage(30, 2) })])?.fiveHour?.usedPercentage).toBe(30);
  });
  it("nível de alerta", () => {
    expect([usageLevel(10), usageLevel(69), usageLevel(70), usageLevel(89), usageLevel(90)]).toEqual(["ok", "ok", "warn", "warn", "high"]);
  });
  it("reinício: hoje, amanhã, outro dia e já passou", () => {
    const now = new Date(2026, 11, 8, 18, 0);
    const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;
    expect(resetLabel(at(8, 20, 30), now)).toBe("reinicia às 20:30");
    expect(resetLabel(at(9, 9), now)).toBe("reinicia amanhã, 09:00");
    expect(resetLabel(at(10, 14), now)).toBe("reinicia qui, 14:00");
    expect(resetLabel(at(8, 17), now)).toBe("reiniciou às 17:00");
    expect(resetLabel(null, now)).toBe("");
  });
  it("quanto falta e uso zerado depois do reinício", () => {
    const now = new Date(2026, 11, 8, 18, 0).getTime();
    expect(timeUntil(now / 1000 + 45 * 60, now)).toBe("em 45 min");
    expect(timeUntil(now / 1000 + 130 * 60, now)).toBe("em 2 h 10 min");
    expect(timeUntil(now / 1000 + 76 * 3600, now)).toBe("em 3 dias e 4 h");
    expect(limitNow({ usedPercentage: 72, resetsAt: now / 1000 + 60 }, now)).toEqual({ pct: 72, reset: false });
    expect(limitNow({ usedPercentage: 72, resetsAt: now / 1000 - 60 }, now)).toEqual({ pct: 0, reset: true });
    expect(limitNow({ usedPercentage: 140, resetsAt: null }, now).pct).toBe(100);
  });
});

describe("conversa para retomar", () => {
  const s: Session = { id: "a", projectId: "p", title: "t", status: "paused", branch: null, cwd: "/x", claudeSession: "c1", transcript: "/c1.jsonl", interrupted: true };
  const ev = { id: "a", status: "idle" as const, summary: null, tool: null, subagents: 0, error: null };
  it("guarda o id novo e esquece o arquivo do antigo", () => {
    const out = applyActivity(s, { ...ev, claudeSession: "c2", transcript: null }, false);
    expect([out.claudeSession, out.transcript, out.interrupted]).toEqual(["c2", null, false]);
  });
  it("only restores a saved Codex answer on reopening the same conversation", () => {
    const saved = { ...s, agent: "codex" as const, lastMessage: "saved" };
    expect(applyActivity(saved, { ...ev, claudeSession: "c1", lastMessage: null }, false).lastMessage).toBe("saved");
    expect(applyActivity(saved, { ...ev, claudeSession: "c2", lastMessage: null }, false).lastMessage).toBeNull();
    expect(applyActivity(saved, { ...ev, status: "working", claudeSession: "c1", lastMessage: null }, false).lastMessage).toBeNull();
  });
  it("retomada mantém o resumo; conversa nova limpa", () => {
    const withSummary = { ...s, summary: "Ajusta o frete" };
    expect(applyActivity(withSummary, { ...ev, claudeSession: "c1" }, false).summary).toBe("Ajusta o frete");
    expect(applyActivity(withSummary, { ...ev, claudeSession: "c2" }, false).summary).toBeNull();
  });
  it("mantém o que o evento não traz", () => {
    const out = applyActivity(s, ev, false);
    expect([out.claudeSession, out.transcript]).toEqual(["c1", "/c1.jsonl"]);
  });
  it("pausada aparece como pausada, com dica", () => {
    expect(lookOf(s)).toBe("paused");
    expect(statusLabel(s)).toMatch(/continuar/);
  });
});

describe("notificationFor", () => {
  const p = (over: Partial<ActivityPayload>): ActivityPayload => ({ id: "a", status: "working", summary: null, tool: null, subagents: 0, error: null, ...over });
  const working = s({ status: "working", title: "Login", summary: "Corrige login" });

  it("avisa quando termina, pede algo ou erra fora da tela", () => {
    expect(notificationFor(working, p({ status: "finished" }), false, "meweb")).toEqual({ title: "meweb · Login", body: "Terminou: Corrige login" });
    expect(notificationFor(working, p({ status: "input", tool: "Bash" }), false)).toEqual({ title: "Login", body: "Precisa de você: aprovar Bash" });
    expect(notificationFor(working, p({ status: "error", error: "Limite de uso atingido" }), false)?.body).toBe("Erro: Limite de uso atingido");
  });

  it("não avisa a sessão que você está vendo", () => {
    expect(notificationFor(working, p({ status: "finished" }), true)).toBeNull();
  });

  it("não repete nem avisa trabalho, início ou saída", () => {
    expect(notificationFor(s({ status: "input" }), p({ status: "input" }), false)).toBeNull();
    expect(notificationFor(s({ status: "idle" }), p({ status: "working" }), false)).toBeNull();
    expect(notificationFor(working, p({ status: "idle" }), false)).toBeNull();
    expect(notificationFor(working, p({ status: "exited" }), false)).toBeNull();
  });
});
