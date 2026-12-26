import { describe, expect, it } from "vitest";
import { claudeLaunch, followupStarted, pausedLabel, restoreSessions, resumeRequest, resumeWithFollowup, sessionsOnOpen, toSaved } from "./restore";
import { launchArgs } from "./model";
import { decideFeedback, recordFeedback } from "./feedback";
import type { Session } from "../types";

const base: Session = { id: "a", projectId: "p", title: "PF-1", status: "working", branch: "feature/PF-1", cwd: "C:/wt/PF-1/meweb" };

describe("claudeLaunch", () => {
  const settings = { model: "", effort: "" };
  const args = (s: Session) => launchArgs("", settings, claudeLaunch(s));

  it("mantém a aprovação manual da conversa ao reabrir, mesmo sem histórico", () => {
    for (const claudeSession of [undefined, "sample-02"]) {
      const [s] = restoreSessions(toSaved([{ ...base, claudeSession, permissionMode: "default", launch: { mode: "auto" } }]), ["p"]);
      expect(args(s)).toBe("--permission-mode default");
    }
  });

  it("uma aba com acesso total volta a pedir aprovação a menos que haja argumentos explícitos", () => {
    for (const claudeSession of [undefined, "sample-02"]) {
      const [s] = restoreSessions(toSaved([{ ...base, claudeSession, permissionMode: "bypassPermissions" }]), ["p"]);
      expect(args(s)).toBe("--permission-mode default");
      for (const extra of ["--dangerously-skip-permissions", "--permission-mode=bypassPermissions", "--permission-mode plan"]) {
        expect(launchArgs(extra, settings, claudeLaunch(s))).toBe(extra);
      }
    }
  });

  it("não reaplica o modo inicial sobre o modo da conversa", () => {
    for (const permissionMode of ["plan", "acceptEdits", "auto", undefined]) {
      const [s] = restoreSessions(toSaved([{ ...base, permissionMode, launch: { mode: "default" } }]), ["p"]);
      expect(args(s)).toBe("");
    }
  });
});

describe("sessionsOnOpen", () => {
  it("ao recarregar sem abas, preserva só a consulta da janela e mantém a sessão pausada", async () => {
    const saved = toSaved([base, { ...base, id: "b" }, { ...base, id: "c", projectId: "removed" }]);
    const read = async () => restoreSessions(saved, ["p"]);
    const sessions = await sessionsOnOpen("off", read, async () => ["a", "c"]);
    expect(sessions.map(s => [s.id, s.status])).toEqual([["a", "paused"]]);
    expect(toSaved(sessions).map(s => s.id)).toEqual(["a"]);
    expect(await sessionsOnOpen("off", read, async () => [])).toEqual([]);
    expect(await sessionsOnOpen("lazy", read, async () => [])).toHaveLength(2);
  });
  it("se não puder confirmar a lista de consultas, preserva as abas pausadas no próximo salvamento", async () => {
    const read = async () => restoreSessions(toSaved([base]), ["p"]);
    const restored = await sessionsOnOpen("off", read, async () => null);
    expect(restored.map(s => [s.id, s.status])).toEqual([["a", "paused"]]);
  });
});

describe("toSaved", () => {
  it("não grava a abertura nem a recuperação de permissões do processo local", () => {
    const [saved] = toSaved([{ ...base, grantApplied: "old", grantOpening: "new", grantRetry: "stop" }]);
    expect(saved).not.toHaveProperty("grantOpening");
    expect(saved).not.toHaveProperty("grantRetry");
    expect(saved).not.toHaveProperty("grantApplied");
  });
  it("não guarda pedido inicial, estado nem limites", () => {
    const [s] = toSaved([
      {
        ...base,
        prompt: "leia o card",
        context: "texto da issue",
        unseen: true,
        tool: "Bash",
        claudeSession: "c1",
        usage: { model: "Opus", modelId: "claude-opus-5-5", effort: "high", contextPercent: 40, fiveHour: { usedPercentage: 10, resetsAt: 1 }, sevenDay: null, receivedAt: 5 },
      },
    ]);
    expect(s).not.toHaveProperty("prompt");
    expect(s).not.toHaveProperty("context");
    expect(s).not.toHaveProperty("status");
    expect(s.claudeSession).toBe("c1");
    expect(s.usage).toMatchObject({ modelId: "claude-opus-5-5", effort: "high", fiveHour: null, contextPercent: null });
    expect(s.interrupted).toBe(true);
  });

  it("aba ainda abrindo não é guardada", () => {
    expect(toSaved([base, { ...base, id: "b", opening: { steps: [] } }]).map((s) => s.id)).toEqual(["a"]);
  });

  it("marca interrompida só quem estava ocupado", () => {
    expect(toSaved([{ ...base, status: "finished" }])[0].interrupted).toBeUndefined();
    expect(toSaved([{ ...base, status: "input" }])[0].interrupted).toBe(true);
    // Aba que nem chegou a ser retomada mantém a marca.
    expect(toSaved([{ ...base, status: "paused", interrupted: true }])[0].interrupted).toBe(true);
  });
});

describe("restoreSessions", () => {
  it("volta pausada e ignora projeto removido e lixo", () => {
    const saved = [...toSaved([base, { ...base, id: "b", projectId: "outro" }]), null, { id: 1 }];
    const out = restoreSessions(saved, ["p"]);
    expect(out.map((s) => [s.id, s.status])).toEqual([["a", "paused"]]);
    expect(restoreSessions(undefined, ["p"])).toEqual([]);
  });

  it("mantém o limite e não repete A depois de B ao reabrir a conversa", () => {
    const second = recordFeedback(recordFeedback(base, "ci:1:a", true, 0), "changes:1:b", true, 60_000);
    const [restored] = restoreSessions(toSaved([second]), ["p"]);
    const resumed = { ...restored, status: "finished" as const };
    expect(decideFeedback(resumed, { key: "ci:1:a" }, "auto", 120_000).reason).toBe("duplicate");
    expect(decideFeedback(resumed, { key: "conflict:1:c" }, "auto", 120_000).reason).toBe("limit");
  });

  it("migra a última chave antiga sem presumir que o pedido foi automático", () => {
    const [restored] = restoreSessions(toSaved([{ ...base, feedback: { key: "ci:1:a", at: 1 } }]), ["p"]);
    expect(restored.automation).toEqual({ count: 0, keys: ["ci:1:a"] });
    const resumed = { ...restored, status: "finished" as const };
    expect(decideFeedback(resumed, { key: "ci:1:b" }, "auto", 2).action).toBe("auto");
    const sent = recordFeedback(resumed, "ci:1:b", true, 2);
    expect(decideFeedback(sent, { key: "ci:1:a" }, "auto", 61_000).reason).toBe("duplicate");
  });

  it("guarda a reserva, mas ao reabrir exige conferência sem registrar outro envio", () => {
    const previous = recordFeedback(base, "ci:1:a", true, 1);
    const saved = toSaved([{ ...previous, pendingFeedback: "ci:1:b" }]);
    expect(saved[0].pendingFeedback).toBe("ci:1:b");
    const [restored] = restoreSessions(saved, ["p"]);
    expect(restored.pendingFeedback).toBeUndefined();
    expect(restored.deliveryIssue).toBe("uncertain");
    expect(restored.feedback).toEqual({ key: "ci:1:a", at: 1 });
    expect(restored.automation).toEqual({ count: 1, lastAt: 1, keys: ["ci:1:a"] });
    expect(decideFeedback({ ...restored, status: "finished" }, { key: "ci:1:b" }, "button", 70_000).action).toBe("blocked");
  });
});

describe("resumeRequest", () => {
  it("leva modelo, esforço e modo", () => {
    expect(resumeRequest(base)).toBeNull();
    const s: Session = { ...base, claudeSession: "c1", transcript: "/t.jsonl", permissionMode: "plan", usage: { model: "Opus", modelId: "claude-opus-5-5", effort: "high", contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 } };
    expect(resumeRequest(s)).toEqual({ sessionId: "c1", transcript: "/t.jsonl", model: "claude-opus-5-5", effort: "high", permissionMode: "plan", followup: null });
  });

  it("retoma já com o pedido do MR e conta o envio quando o terminal abre", () => {
    const s: Session = { ...base, status: "paused", claudeSession: "c1", restarts: 1 };
    const next = resumeWithFollowup(s, "comments:4:9", "Ajuste os comentários");
    expect(next.restarts).toBe(2);
    expect(resumeRequest(next)?.followup).toBe("Ajuste os comentários");
    // Um terminal antigo que responde depois não conta.
    expect(followupStarted(next, 1, 5)).toBe(next);
    const started = followupStarted(next, 2, 5);
    expect(started.followup).toBeUndefined();
    expect(started.feedback).toEqual({ key: "comments:4:9", at: 5 });
    expect(started.automation).toEqual({ count: 0, keys: ["comments:4:9"] });
    // O pedido não vai para o disco: reabrir o app não manda de novo.
    expect(toSaved([next])[0]).not.toHaveProperty("followup");
  });

  it("explica a pausa", () => {
    expect(pausedLabel({ claudeSession: "c1", interrupted: true })).toMatch(/continuar/);
    expect(pausedLabel({ claudeSession: null })).toMatch(/abre o Claude/);
  });
});
