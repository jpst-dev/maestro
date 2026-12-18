import { describe, expect, it } from "vitest";
import type { EnvReport } from "./diagnostics";
import { canContinue, envChecks, envDoneRow, envSummary, listPt, shouldOnboard } from "./onboarding";

const ok: EnvReport = {
  os: "windows x86_64 · Microsoft Windows [versão 10.0.26100]",
  claude: { version: "2.1.326 (Claude Code)", path: "C:\\Users\\ana\\.local\\bin\\claude.exe" },
  login: { loggedIn: true, detail: "ana@ex.com" },
  git: { version: "git version 2.47.1.windows.1", path: null },
  gitBash: "C:\\Program Files\\Git\\bin\\bash.exe",
  longpaths: true,
  gh: null,
  glab: null,
};

const state = (env: EnvReport, id: string) => envChecks(env).find((c) => c.id === id);

describe("shouldOnboard", () => {
  it("só na primeira abertura e sem projetos", () => {
    expect(shouldOnboard(undefined, 0)).toBe(true);
    expect(shouldOnboard(false, 3)).toBe(false);
    expect(shouldOnboard(true, 0)).toBe(false);
  });
});

describe("envChecks", () => {
  it("tudo certo no Windows", () => {
    expect(envChecks(ok).map((c) => `${c.id}:${c.state}`)).toEqual(["claude:ok", "login:ok", "git:ok", "gitBash:ok", "longpaths:ok", "gh:optional"]);
    expect(envSummary(ok)).toBe("ok");
    expect(canContinue(ok)).toBe(true);
  });

  it("sem Claude Code nem Git: instalar e o resto espera", () => {
    const env = { ...ok, claude: null, login: null, git: null, gitBash: null, longpaths: null };
    expect(state(env, "claude")).toMatchObject({ state: "missing", action: "install-claude" });
    expect(state(env, "login")?.state).toBe("pending");
    expect(state(env, "git")).toMatchObject({ state: "missing", action: "download-git" });
    expect(state(env, "longpaths")?.state).toBe("pending");
    expect(canContinue(env)).toBe(false);
    expect(envSummary(env)).toBe("warn");
  });

  it("login, caminhos longos e Claude recém-instalado têm ação", () => {
    expect(state({ ...ok, login: { loggedIn: false, detail: null } }, "login")).toMatchObject({ state: "warn", action: "login" });
    expect(state({ ...ok, longpaths: null }, "longpaths")).toMatchObject({ state: "warn", action: "longpaths" });
    expect(state({ ...ok, claude: { ...ok.claude!, needsRestart: true } }, "claude")).toMatchObject({ state: "warn", action: "restart" });
    expect(state({ ...ok, login: null }, "login")?.state).toBe("optional");
  });

  it("fora do Windows não fala de Git Bash nem de caminhos longos", () => {
    const ids = envChecks({ ...ok, os: "macos aarch64" }).map((c) => c.id);
    expect(ids).not.toContain("gitBash");
    expect(ids).not.toContain("longpaths");
  });

  it("gh ausente não deixa a etapa pendente", () => {
    expect(envSummary({ ...ok, gh: null })).toBe("ok");
  });
});

describe("listPt", () => {
  it("junta com vírgula e 'e'", () => {
    expect(listPt(["A"])).toBe("A");
    expect(listPt(["A", "B"])).toBe("A e B");
    expect(listPt(["A", "B", "C"])).toBe("A, B e C");
  });
});

describe("ambiente na etapa Pronto", () => {
  it("um erro na nova conferência invalida o sucesso anterior", () => {
    expect(envDoneRow(ok, "falhou").state).toBe("warn");
  });
  it("sem resultado nunca diz pronto", () => {
    expect(envDoneRow(null, "falhou")).toMatchObject({ state: "warn" });
    expect(envDoneRow(null, "falhou").detail).toContain("Verifique de novo");
    expect(envDoneRow(null, null)).toMatchObject({ state: "pending" });
  });
  it("com resultado, pronto só sem pendência", () => {
    expect(envDoneRow(ok, null)).toMatchObject({ state: "ok" });
    expect(envDoneRow({ ...ok, claude: null }, null)).toMatchObject({ state: "warn" });
  });
});
