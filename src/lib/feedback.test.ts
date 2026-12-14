import { describe, expect, it } from "vitest";
import { feedbackFor, shouldAutoSend } from "./feedback";
import { cardStatus, type ChangeRequest } from "./board";

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github",
  number: 52,
  title: "t",
  state: "open",
  draft: false,
  webUrl: "u",
  targetBranch: "main",
  headSha: "abc",
  conflict: false,
  blocker: null,
  review: "pending",
  approvedBy: [],
  comments: 0,
  ci: "none",
  ...over,
});

describe("feedbackFor", () => {
  it("nada a pedir sem PR aberto ou com PR em dia", () => {
    expect(feedbackFor(null)).toBeNull();
    expect(feedbackFor(cr())).toBeNull();
    expect(feedbackFor(cr({ state: "merged", ci: "failed" }))).toBeNull();
  });
  it("CI falhou vem antes de mudanças e conflito", () => {
    const fb = feedbackFor(cr({ ci: "failed", review: "changes", conflict: true }))!;
    expect(fb.kind).toBe("ci");
    expect(fb.key).toBe("ci:52:abc");
    expect(fb.message).toContain("PR #52");
    expect(fb.message).toContain("gh run view --log-failed");
    expect(fb.message).not.toContain("\n");
  });
  it("mudanças pedidas e conflito, com comandos do GitLab", () => {
    expect(feedbackFor(cr({ provider: "gitlab", review: "changes" }))!.message).toContain("glab mr view --comments");
    const c = feedbackFor(cr({ conflict: true, targetBranch: "develop" }))!;
    expect(c.kind).toBe("conflict");
    expect(c.message).toContain("origin/develop");
  });
  it("push novo gera aviso novo", () => {
    expect(feedbackFor(cr({ ci: "failed", headSha: "def" }))!.key).not.toBe(feedbackFor(cr({ ci: "failed" }))!.key);
  });
});

describe("shouldAutoSend", () => {
  const fb = feedbackFor(cr({ ci: "failed" }));
  it("só no automático, com o Claude parado e uma vez por aviso", () => {
    expect(shouldAutoSend({ status: "finished" }, fb, "auto")).toBe(true);
    expect(shouldAutoSend({ status: "idle" }, fb, "auto")).toBe(false);
    expect(shouldAutoSend({ status: "working" }, fb, "auto")).toBe(false);
    expect(shouldAutoSend({ status: "input" }, fb, "auto")).toBe(false);
    expect(shouldAutoSend({ status: "exited" }, fb, "auto")).toBe(false);
    expect(shouldAutoSend({ status: "finished" }, fb, "button")).toBe(false);
    expect(shouldAutoSend({ status: "finished", feedback: { key: "ci:52:abc", at: 1 } }, fb, "auto")).toBe(false);
    expect(shouldAutoSend({ status: "finished" }, null, "auto")).toBe(false);
  });
});

describe("volta do card do ME.PRO", () => {
  const back = { key: "PF-1", status: "Return QA", category: "in_progress", returns: 2, back: "qa" as const };

  it("vem antes do MR mergeado e pede o plano antes de mexer", () => {
    const fb = feedbackFor(cr({ state: "merged" }), [], back)!;
    expect(fb).toMatchObject({ kind: "mepro", key: "mepro:PF-1:2", label: "Voltou do QA" });
    expect(fb.message).toContain("O card PF-1 voltou do QA (Return QA)");
    expect(fb.message).toContain("Não mude o status do card");
    expect(feedbackFor(null, [], { ...back, back: "reopened", status: "Tarefas pendentes" })!.message).toContain("foi reaberto (agora em Tarefas pendentes)");
    expect(feedbackFor(null, [], { ...back, back: null })).toBeNull();
  });

  it("no quadro, vai para Precisa de você e, com o aviso mandado, para Trabalhando", () => {
    expect(cardStatus({ status: "finished", mepro: back }, cr({ state: "merged" }))).toEqual({ lane: "action", label: "Voltou do QA", tone: "attention" });
    expect(cardStatus({ status: "working", mepro: back, feedback: { key: "mepro:PF-1:2", at: 1 } }, null)).toEqual({ lane: "working", label: "Tratando o retorno", tone: "working" });
    expect(cardStatus({ status: "finished", mepro: { ...back, back: null } }, cr({ state: "merged" })).lane).toBe("merged");
  });
});
