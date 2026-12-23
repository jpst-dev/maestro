import { describe, expect, it } from "vitest";
import { agentName, codexEffortLabel, codexLaunch, isCodex } from "./codex";
import { resumeRequest, restoreSessions, toSaved } from "./restore";
import type { Session } from "../types";

const settings = { codexModel: "", codexEffort: "", codexHookTrust: true };

describe("codexLaunch", () => {
  it("a Nova tarefa vale mais que as Configurações", () => {
    expect(codexLaunch({ ...settings, codexModel: "gpt-5.4", codexEffort: "low" }, { model: "gpt-5.5", effort: "high" })).toEqual({ model: "gpt-5.5", effort: "high", bypassHookTrust: true });
    expect(codexLaunch({ ...settings, codexModel: "gpt-5.4", codexEffort: "low" }, null)).toEqual({ model: "gpt-5.4", effort: "low", bypassHookTrust: true });
  });
  it("modelo ou esforço estranho não vai, e a confiança dos hooks segue a configuração", () => {
    expect(codexLaunch({ ...settings, codexHookTrust: false }, { model: "x; rm -rf /", effort: "max" })).toEqual({ model: null, effort: null, bypassHookTrust: false });
  });
});

describe("abas do Codex", () => {
  const s: Session = { id: "a", projectId: "p", title: "t", status: "finished", branch: null, cwd: "c", agent: "codex", claudeSession: "019a-b", usage: { model: "gpt-5.5", modelId: "gpt-5.5", effort: "high", contextPercent: null, fiveHour: null, sevenDay: null, receivedAt: 1 } };
  it("nome e rótulos", () => {
    expect(isCodex(s)).toBe(true);
    expect(agentName(s)).toBe("Codex");
    expect(agentName({})).toBe("Claude");
    expect(codexEffortLabel("xhigh")).toBe("Extra alto");
  });
  it("voltam como Codex ao reabrir o app e retomam a mesma conversa e modelo", () => {
    const [back] = restoreSessions(JSON.parse(JSON.stringify(toSaved([s]))), ["p"]);
    expect(back.agent).toBe("codex");
    expect(resumeRequest(back)).toMatchObject({ sessionId: "019a-b", model: "gpt-5.5", effort: "high" });
  });
});
