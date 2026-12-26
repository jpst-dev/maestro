import { describe, expect, it } from "vitest";
import { addShell, centerTabs, cycleTab, dropShell, NEW_CENTER, parseShellId, selectTab, shellId, tabOf } from "./centerTabs";

const claude = { view: "terminal" as const };
const chat = { view: "chat" as const };
const codex = { agent: "codex" as const, view: "chat" as const };

describe("abas da tarefa", () => {
  it("adds the opinion only while available, preserving the agent and extra terminal", () => {
    expect(centerTabs(claude, true)).toEqual(["chat", "changes", "terminal", "browser", "opinion"]);
    expect(centerTabs(codex, true)).toEqual(["changes", "terminal", "browser", "opinion"]);
    const selected = selectTab(addShell(NEW_CENTER), "opinion");
    expect(tabOf(selected, chat)).toBe("opinion");
    expect(cycleTab(centerTabs(codex, true), "opinion", 1)).toBe("changes");
    expect(selectTab(selected, "terminal").active).toBe("sh:1");
  });
  it("são quatro, sempre na mesma ordem", () => {
    expect(centerTabs(claude)).toEqual(["chat", "changes", "terminal", "browser"]);
  });
  it("o Codex só tem terminal: a Conversa não aparece", () => {
    expect(centerTabs(codex)).toEqual(["changes", "terminal", "browser"]);
    expect(tabOf(NEW_CENTER, codex)).toBe("terminal");
  });
  it("a página do PDD troca o Navegador pelo Andamento, logo depois da conversa", () => {
    const maestro = { kind: "maestro" as const, view: "chat" as const };
    expect(centerTabs(maestro)).toEqual(["chat", "score", "changes", "terminal"]);
    expect(tabOf(selectTab(NEW_CENTER, "score"), maestro)).toBe("score");
  });
  it("o agente aparece na Conversa ou no Terminal, conforme a visão guardada na sessão", () => {
    expect(tabOf(NEW_CENTER, chat)).toBe("chat");
    expect(tabOf(NEW_CENTER, claude)).toBe("terminal");
    expect(tabOf(NEW_CENTER, {})).toBe("terminal");
  });
  it("Alterações e Navegador não mudam a visão do agente", () => {
    const c = selectTab(NEW_CENTER, "changes");
    expect(tabOf(c, chat)).toBe("changes");
    expect(tabOf(selectTab(c, "chat"), chat)).toBe("chat");
    expect(tabOf(selectTab(c, "browser"), claude)).toBe("browser");
  });
  it("os terminais extras vivem dentro da aba Terminal, que volta ao último escolhido", () => {
    const c = addShell(addShell(NEW_CENTER));
    expect(c).toMatchObject({ shells: [1, 2], active: "sh:2" });
    expect(tabOf(c, chat)).toBe("terminal");
    const back = selectTab(selectTab(c, "chat"), "terminal");
    expect(back.active).toBe("sh:2");
    expect(selectTab(selectTab({ ...c, active: "agent", shell: null }, "changes"), "terminal").active).toBe("agent");
  });
  it("fechar o terminal escolhido passa ao vizinho, e o último volta ao agente", () => {
    const c = addShell(addShell(NEW_CENTER));
    expect(dropShell(c, 2)).toMatchObject({ shells: [1], active: "sh:1", shell: 1 });
    expect(dropShell(dropShell(c, 2), 1)).toMatchObject({ shells: [], active: "agent", shell: null });
    // Em outra aba, o terminal que acabou sozinho não tira a pessoa de onde está.
    expect(dropShell(selectTab(c, "changes"), 2)).toMatchObject({ active: "changes", shell: 1 });
    // O número não é reaproveitado: o pty antigo pode ainda estar fechando.
    expect(addShell(dropShell(c, 2)).active).toBe("sh:3");
  });
  it("troca de aba em círculo", () => {
    const tabs = centerTabs(claude);
    expect(cycleTab(tabs, "browser", 1)).toBe("chat");
    expect(cycleTab(tabs, "chat", -1)).toBe("browser");
    expect(cycleTab(tabs, "chat", 1)).toBe("changes");
  });
  it("monta e lê o id do terminal", () => {
    expect(shellId("s-12", 4)).toBe("s-12-sh4");
    expect(parseShellId("s-12-sh4")).toEqual({ sessionId: "s-12", n: 4 });
    expect(parseShellId("s-12")).toBeNull();
  });
});
