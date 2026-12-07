import { describe, expect, it } from "vitest";
import { pausedLabel, restoreSessions, resumeRequest, toSaved } from "./restore";
import type { Session } from "../types";

const base: Session = { id: "a", projectId: "p", title: "PF-1", status: "working", branch: "feature/PF-1", cwd: "C:/wt/PF-1/meweb" };

describe("toSaved", () => {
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
});

describe("resumeRequest", () => {
  it("leva modelo, esforço e modo", () => {
    expect(resumeRequest(base)).toBeNull();
    const s: Session = { ...base, claudeSession: "c1", transcript: "/t.jsonl", permissionMode: "plan", usage: { model: "Opus", modelId: "claude-opus-5-5", effort: "high", contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 0 } };
    expect(resumeRequest(s)).toEqual({ sessionId: "c1", transcript: "/t.jsonl", model: "claude-opus-5-5", effort: "high", permissionMode: "plan" });
  });

  it("explica a pausa", () => {
    expect(pausedLabel({ claudeSession: "c1", interrupted: true })).toMatch(/continuar/);
    expect(pausedLabel({ claudeSession: null })).toMatch(/abre o Claude/);
  });
});
