import { describe, expect, it } from "vitest";
import { MODELS, effortCommand, effortShort, modelAlias, modelCommand, launchArgs, sessionArgs, switchBlocked } from "./model";

describe("modelAlias", () => {
  it("reconhece o modelo pelo nome da statusLine", () => {
    expect(modelAlias("Opus 5.5")).toBe("opus");
    expect(modelAlias("Sonnet 5.5 (1M context)")).toBe("sonnet");
    expect(modelAlias("Fable 5.2")).toBe("fable");
    expect(modelAlias("Claude Haiku 5.5")).toBe("haiku");
    expect(modelAlias("Outro")).toBeNull();
    expect(modelAlias(null)).toBeNull();
  });
});

describe("comandos", () => {
  it("monta /model e /effort só com valores conhecidos", () => {
    expect(modelCommand("opus")).toBe("/model opus");
    expect(modelCommand("default")).toBe("/model default");
    expect(modelCommand("opus; rm -rf /")).toBeNull();
    expect(effortCommand("xhigh")).toBe("/effort xhigh");
    expect(effortCommand("auto")).toBe("/effort auto");
    expect(effortCommand("turbo")).toBeNull();
  });

  it("nome curto do esforço", () => {
    expect(effortShort("medium")).toBe("médio");
    expect(effortShort("xhigh")).toBe("muito alto");
    expect(effortShort("novo")).toBe("novo");
  });
});

describe("switchBlocked", () => {
  it("só deixa trocar com o Claude parado", () => {
    expect(switchBlocked("idle")).toBeNull();
    expect(switchBlocked("finished")).toBeNull();
    expect(switchBlocked("error")).toBeNull();
    expect(switchBlocked("working")).toMatch(/Espere/);
    expect(switchBlocked("input")).toMatch(/Espere/);
    expect(switchBlocked("exited")).toMatch(/não está rodando/);
  });
});

describe("sessionArgs", () => {
  it("junta o padrão com os argumentos extras", () => {
    expect(sessionArgs("", "", "")).toBe("");
    expect(sessionArgs("", "opus", "high")).toBe("--model opus --effort high");
    expect(sessionArgs("--verbose", "sonnet", "")).toBe("--model sonnet --verbose");
  });

  it("os argumentos extras ganham quando escolhem o mesmo", () => {
    expect(sessionArgs("--model haiku", "opus", "low")).toBe("--effort low --model haiku");
    expect(sessionArgs("--effort=max", "", "low")).toBe("--effort=max");
  });

  it("ignora valores desconhecidos", () => {
    expect(sessionArgs("", "gpt", "turbo")).toBe("");
  });
});

describe("menu de modelo", () => {
  it("todo modelo tem descrição", () => {
    expect(MODELS.every((m) => m.description.length > 0)).toBe(true);
  });
});

describe("launchArgs", () => {
  const settings = { model: "opus", effort: "high" };
  it("a escolha da Nova tarefa vale mais que o padrão", () => {
    expect(launchArgs("", settings, { model: "sonnet", effort: "low", mode: "plan" })).toBe("--permission-mode plan --model sonnet --effort low");
  });
  it("sem escolha usa as Configurações e não passa modo", () => {
    expect(launchArgs("", settings, null)).toBe("--model opus --effort high");
    expect(launchArgs("", settings, { mode: null })).toBe("--model opus --effort high");
  });
  it("Pedir aprovação é uma escolha explícita mesmo com modelo e esforço herdados", () => {
    expect(launchArgs("", settings, { mode: "default" })).toBe("--permission-mode default --model opus --effort high");
    expect(launchArgs("--permission-mode=plan", settings, { mode: "default" })).toBe("--model opus --effort high --permission-mode=plan");
  });
  it("não repete o que já está nos argumentos extras nem aceita modo desconhecido", () => {
    expect(launchArgs("--permission-mode bypassPermissions", settings, { mode: "plan" })).toBe("--model opus --effort high --permission-mode bypassPermissions");
    expect(launchArgs("", settings, { mode: "plan; rm -rf /" })).toBe("--model opus --effort high");
  });
  it("Acesso total escolhido na Nova tarefa abre o Claude nesse modo", () => {
    expect(launchArgs("", settings, { mode: "bypassPermissions" })).toBe("--permission-mode bypassPermissions --model opus --effort high");
  });
});
