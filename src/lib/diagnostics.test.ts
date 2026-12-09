import { describe, expect, it } from "vitest";
import { diagnosticsText, errorText, REPEAT_MS, shouldLog, type EnvReport } from "./diagnostics";

describe("shouldLog", () => {
  it("registra o mesmo erro de novo só depois do intervalo", () => {
    const seen = new Map<string, number>();
    expect(shouldLog(seen, "review_status\nsem token", 0)).toBe(true);
    expect(shouldLog(seen, "review_status\nsem token", 1000)).toBe(false);
    expect(shouldLog(seen, "review_status\noutro erro", 1000)).toBe(true);
    expect(shouldLog(seen, "review_status\nsem token", REPEAT_MS)).toBe(true);
  });
});

describe("errorText", () => {
  it("aceita texto, Error e objeto", () => {
    expect(errorText("falhou")).toBe("falhou");
    expect(errorText({ code: 1 })).toBe('{"code":1}');
    const e = new Error("x");
    e.stack = undefined;
    expect(errorText(e)).toBe("Error: x");
  });
});

describe("diagnosticsText", () => {
  const env: EnvReport = {
    os: "windows x86_64 · Microsoft Windows [versão 10.0.26100]",
    claude: { version: "2.1.326 (Claude Code)", path: "C:\\Users\\ana\\.local\\bin\\claude.exe" },
    git: { version: "git version 2.47.1.windows.1", path: null },
    gitBash: null,
    longpaths: false,
    gh: null,
    glab: { version: "glab 1.50.0", path: null },
  };

  it("lista o ambiente e o log", () => {
    const text = diagnosticsText({ app: "ME.Maestro", version: "0.1.1", env, logPath: "C:\\logs", log: ["a", "b"], now: new Date(0) });
    expect(text).toContain("ME.Maestro 0.1.1");
    expect(text).toContain("- Claude Code: 2.1.326 (Claude Code) · C:\\Users\\ana\\.local\\bin\\claude.exe");
    expect(text).toContain("- Git Bash: não encontrado");
    expect(text).toContain("- core.longpaths: desligado");
    expect(text).toContain("- gh: não instalado");
    expect(text).toContain("Log (2 linhas mais recentes em C:\\logs)\na\nb");
  });

  it("sem Git Bash fora do Windows e sem ambiente", () => {
    const mac = diagnosticsText({ app: "Maestro", version: "0.1.1", env: { ...env, os: "macos aarch64" }, logPath: null, log: [], now: new Date(0) });
    expect(mac).not.toContain("Git Bash");
    expect(mac).toContain("(vazio)");
    const none = diagnosticsText({ app: "Maestro", version: "0.1.1", env: null, logPath: null, log: [], now: new Date(0) });
    expect(none).toContain("- não foi possível conferir");
  });
});
