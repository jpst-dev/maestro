import { describe, expect, it } from "vitest";
import { cardStatus, ciKey, worstCi, type Build, type ChangeRequest } from "./board";
import { feedbackFor, shouldAutoSend } from "./feedback";

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab",
  number: 42,
  title: "t",
  state: "open",
  draft: false,
  webUrl: "u",
  targetBranch: "master",
  headSha: "abc",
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
  revision: null,
  statusText: null,
  ...over,
});

const idle = { status: "finished", unseen: false } as const;

describe("builds do TeamCity/Jenkins no quadro", () => {
  it("o pior resultado vale", () => {
    expect(worstCi("passed", "running")).toBe("running");
    expect(worstCi("none", "passed", "failed")).toBe("failed");
    expect(worstCi()).toBe("none");
  });

  it("build falhando pede ação mesmo sem PR (o MR do meweb não tem pipeline)", () => {
    expect(cardStatus(idle, null, [build({ ci: "failed" })])).toEqual({ lane: "action", label: "Build falhou", tone: "danger" });
    expect(cardStatus(idle, cr({ review: "approved" }), [build({ ci: "failed" })]).label).toBe("Build falhou");
    // CI do PR falhando tem o rótulo dele.
    expect(cardStatus(idle, cr({ ci: "failed" }), [build({ ci: "failed" })]).label).toBe("CI falhou");
  });

  it("build rodando segura o Pronto para merge", () => {
    expect(cardStatus(idle, cr({ review: "approved", ci: "none" }), [build()])).toMatchObject({ lane: "ready", label: "Pronto" });
    expect(cardStatus(idle, cr({ review: "approved", ci: "passed" }), [build({ ci: "running" })])).toMatchObject({ lane: "review", label: "CI rodando" });
    // Sem PR, build passando não muda nada.
    expect(cardStatus(idle, null, [build()]).lane).toBe("working");
  });

  it("um build novo gera aviso novo; o mesmo build não repete", () => {
    const a = ciKey(null, [build({ ci: "failed" })]);
    const b = ciKey(null, [build({ ci: "failed", id: "982" })]);
    expect(a).not.toBe(b);
    expect(ciKey(cr({ ci: "failed" }))).toBe("ci:42:abc");
    expect(ciKey(cr(), [build()])).toBeNull();
  });

  it("aviso ao Claude nomeia o build e o resumo do servidor", () => {
    const fb = feedbackFor(null, [build({ ci: "failed", statusText: "Tests failed: 2" }), build({ provider: "jenkins", config: "grpc/core", name: "grpc/core", id: "u", number: "7" })])!;
    expect(fb).toMatchObject({ kind: "ci", label: "Build falhou" });
    expect(fb.message).toContain("O build MeWeb Build (TeamCity #5120) desta branch falhou (Tests failed: 2).");
    expect(fb.message).not.toContain("grpc/core");
    expect(shouldAutoSend(idle, fb, "auto")).toBe(true);
    expect(shouldAutoSend({ ...idle, feedback: { key: fb.key, at: 1 } }, fb, "auto")).toBe(false);
  });

  it("o Claude corrigindo o build sai de Precisa de você", () => {
    const builds = [build({ ci: "failed" })];
    const key = ciKey(null, builds)!;
    expect(cardStatus({ status: "working", feedback: { key, at: 1 } }, null, builds)).toEqual({ lane: "working", label: "Corrigindo build", tone: "working" });
  });
});
