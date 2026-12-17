import { describe, expect, it } from "vitest";
import { buildHint, cardStatus, ciKey, classifyBuild, currentBuilds, worstCi, type Build, type ChangeRequest } from "./board";
import { decideFeedback, feedbackFor } from "./feedback";

const headSha = "a".repeat(40);

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab",
  number: 42,
  title: "t",
  state: "open",
  draft: false,
  webUrl: "u",
  targetBranch: "master",
  headSha,
  conflict: false,
  blocker: null,
  review: "pending",
  approvedBy: [],
  comments: 0,
  ci: "none",
  ...over,
});

const build = (over: Partial<Build> = {}): Build => ({
  provider: "teamcity",
  config: "MeWeb_Build",
  name: "MeWeb Build",
  id: "981",
  number: "5120",
  ci: "passed",
  webUrl: "https://tc/981",
  revision: headSha,
  statusText: null,
  ...over,
});

const idle = { status: "finished", unseen: false } as const;

describe("revisão do build", () => {
  it("compara hashes completos normalizados", () => {
    expect(classifyBuild(build(), ` ${headSha.toUpperCase()} `)).toBe("current");
    expect(classifyBuild(build({ revision: ` ${"F".repeat(64)} ` }), "f".repeat(64))).toBe("current");
    expect(classifyBuild(build(), "b".repeat(40))).toBe("stale");
  });

  it("exige duas referências completas, sem inferir o commit de um merge sintético", () => {
    for (const revision of [null, "", "aaaaaaa", "z".repeat(40), "0".repeat(40), "refs/pull/42/merge"]) {
      expect(classifyBuild(build({ revision }), headSha)).toBe("unknown");
      expect(classifyBuild(build(), revision)).toBe("unknown");
    }
  });

  it("reserva os builds sem confirmação para investigação manual", () => {
    const stale = build({ revision: "c".repeat(40) });
    expect(buildHint(build(), null)).toBe("Revisão não confirmada");
    expect(buildHint(build(), cr({ state: "merged" }))).toBe("Revisão não confirmada");
    expect(buildHint(stale, cr())).toBe("Aguardando build atual");
    expect(buildHint(build(), cr())).toBeNull();
    expect(currentBuilds(cr(), [build(), stale, build({ revision: null })])).toEqual([build()]);
    expect(currentBuilds(cr({ state: "closed" }), [build()])).toEqual([]);
  });
});

describe("builds do TeamCity/Jenkins no quadro", () => {
  it("o pior resultado vale", () => {
    expect(worstCi("passed", "running")).toBe("running");
    expect(worstCi("none", "passed", "failed")).toBe("failed");
    expect(worstCi()).toBe("none");
  });

  it("build falhando pede ação só com PR aberto e revisão confirmada", () => {
    expect(cardStatus(idle, null, [build({ ci: "failed" })]).lane).toBe("idle");
    expect(cardStatus(idle, cr({ review: "approved" }), [build({ ci: "failed" })]).label).toBe("Build falhou");
    // CI do PR falhando tem o rótulo dele.
    expect(cardStatus(idle, cr({ ci: "failed" }), [build({ ci: "failed" })]).label).toBe("CI falhou");
  });

  it("build rodando segura o Pronto para merge", () => {
    expect(cardStatus(idle, cr({ review: "approved", ci: "none" }), [build()])).toMatchObject({ lane: "ready", label: "Pronto" });
    expect(cardStatus(idle, cr({ review: "approved", ci: "passed" }), [build({ ci: "running" })])).toMatchObject({ lane: "review", label: "CI rodando" });
    // Sem PR, build passando não muda nada.
    expect(cardStatus(idle, null, [build()]).lane).toBe("idle");
  });

  it("um build novo gera aviso novo; o mesmo build não repete", () => {
    const a = ciKey(cr(), [build({ ci: "failed" })]);
    const b = ciKey(cr(), [build({ ci: "failed", id: "982" })]);
    expect(a).not.toBe(b);
    expect(ciKey(cr({ ci: "failed" }))).toBe(`ci:42:${headSha}`);
    expect(ciKey(cr(), [build()])).toBeNull();
  });

  it("aviso ao Claude nomeia o build e o resumo do servidor", () => {
    const fb = feedbackFor(cr(), [build({ ci: "failed", statusText: "Tests failed: 2" }), build({ provider: "jenkins", config: "grpc/core", name: "grpc/core", id: "u", number: "7" })])!;
    expect(fb).toMatchObject({ kind: "ci", label: "Build falhou" });
    expect(fb.message).toContain("O build MeWeb Build (TeamCity #5120) desta branch falhou (Tests failed: 2).");
    expect(fb.message).not.toContain("grpc/core");
    const session = { ...idle, id: "a", projectId: "p", title: "A", cwd: "x", branch: "fix" };
    expect(decideFeedback(session, fb, "auto", 0).action).toBe("auto");
    expect(decideFeedback({ ...session, feedback: { key: fb.key, at: 1 } }, fb, "auto", 2).reason).toBe("duplicate");
  });

  it("o Claude corrigindo o build sai de Precisa de você", () => {
    const builds = [build({ ci: "failed" })];
    const key = ciKey(cr(), builds)!;
    expect(cardStatus({ status: "working", feedback: { key, at: 1 } }, cr(), builds)).toEqual({ lane: "working", label: "Corrigindo build", tone: "working" });
  });
});
