import { describe, expect, it } from "vitest";
import { EDITION } from "./edition";
import { diagnosticsText, hasSensitiveData, supportText, errorText, REPEAT_MS, shouldLog, type EnvReport } from "./diagnostics";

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

  const sample = {
    version: "0.1.1",
    now: new Date(0),
    integrations: { github: true, gitlab: false, jira: false, teamcity: false, jenkins: false },
    env: {
      ...env,
      login: { loggedIn: true, detail: "ana@empresa.test" },
      gitBash: "C:\\Git\\bash.exe",
      gh: { version: "gh version 2.60.1 (2024-12-01)", path: "/home/ana/gh" },
    },
    logPath: "C:\\logs",
    log: ["secret text"],
  };

  it("inclui apenas versões e estados locais conhecidos", () => {
    const text = diagnosticsText(sample);
    expect(text).toContain(EDITION.name + " 0.1.1");
    expect(text).toContain("windows x86_64");
    expect(text).toContain("Claude Code: 2.1.326");
    expect(text).toContain("Login do Claude Code: sim");
    expect(text).toContain("Git: 2.47.1");
    expect(text).toContain("Git Bash: instalado");
    expect(text).toContain("core.longpaths: desligado");
    expect(text).toContain("gh: 2.60.1");
    expect(text).toContain("glab: 1.50.0");
    expect(text).toContain("GitHub: configurado");
    expect(text).toContain("GitLab: não configurado");
    expect(text).not.toMatch(/ana|C:|\/home|secret|Microsoft|@|ME\.PRO/);
    expect(hasSensitiveData(text)).toBe(false);
  });

  it("não repassa saídas livres nem nomes de integração desconhecidos", () => {
    const integrations = { ...sample.integrations, mepro: false, "internal.test": true };
    const git = { version: "git version 2.47.1\nsecret", path: null };
    const text = diagnosticsText({ ...sample, integrations, version: "secret", env: { ...env, os: "secret", git } });
    expect(text).toContain("ME.PRO: não configurado");
    expect(text).not.toMatch(/internal|secret|Git Bash/);
  });

  it("distingue ausência de ferramenta, login desconhecido e falha na coleta", () => {
    const mac = diagnosticsText({ ...sample, env: { ...env, os: "macos aarch64" } });
    expect(mac).not.toMatch(/Git Bash|longpaths/);
    expect(mac).toContain("gh: não instalado");
    expect(mac).toContain("Login do Claude Code: não conferido");
    const none = diagnosticsText({ ...sample, env: null });
    expect(none).toContain("não foi possível conferir");
    expect(none).toContain("GitHub: configurado");
  });
});

describe("supportText", () => {
  it("separa o diagnóstico do relato e aceita feedback sem ambiente", () => {
    expect(supportText("diagnostic", "rascunho", "Ambiente")).toBe("Ambiente");
    expect(supportText("problem", "  Falhou ao abrir. ", "Ambiente")).toBe("Problema\nFalhou ao abrir.\n\nAmbiente");
    expect(supportText("suggestion", "Adicionar busca.", "")).toBe("Sugestão\nAdicionar busca.");
  });

  it.each([
    "ana@empresa.test", "https://host.test/card", "C:\\Users\\ana", "\\\\host\\share",
    "/Users/ana", "/home/dev", "Bearer exemplo", "token: teste", "senha=exemplo",
    "glpat-exemplo", "ghp_exemplo", "github_pat_exemplo", "sk-ant-exemplo", "mepro_pat_exemplo", "gloas-exemplo",
    "Basic ZXhhbXBsZQ==", "access_token=exemplo", '{"password":"exemplo"}', "eyJhbGciOi.test.demo",
  ])("sinaliza %s inclusive em edições da prévia", (value) => {
    expect(hasSensitiveData("Falha\n" + value)).toBe(true);
  });

  it("permite relatos comuns", () => {
    expect(hasSensitiveData("Fiz login e troquei o token. O quadro de CI/CD não atualizou.")).toBe(false);
  });
});
