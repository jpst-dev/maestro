import { describe, expect, it } from "vitest";
import { cardStatus, crFooter, daysToExpire, expiryWarning, groupSubtasks, laneSessions, type ChangeRequest } from "./board";
import type { Session } from "../types";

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

const idle = { status: "finished", unseen: false } as const;
const lane = (s: Pick<Session, "status" | "unseen">, c: ChangeRequest | null) => cardStatus(s, c).lane;

describe("cardStatus", () => {
  it("sem PR fica em Trabalhando, com o estado do Claude", () => {
    expect(cardStatus({ status: "working" }, null)).toEqual({ lane: "working", label: "Trabalhando", tone: "working" });
    expect(cardStatus(idle, null)).toEqual({ lane: "working", label: "Parada", tone: "neutral" });
    expect(lane(idle, cr({ state: "closed" }))).toBe("working");
  });
  it("o que pede ação vai para Precisa de você, mesmo com PR aprovado", () => {
    expect(cardStatus({ status: "input" }, cr({ review: "approved" })).label).toBe("Precisa de você");
    expect(cardStatus({ status: "error" }, null)).toMatchObject({ lane: "action", tone: "danger" });
    expect(cardStatus(idle, cr({ ci: "failed", review: "approved" }))).toMatchObject({ lane: "action", label: "CI falhou" });
    expect(cardStatus(idle, cr({ conflict: true })).label).toBe("Conflito");
    expect(cardStatus(idle, cr({ review: "changes" })).label).toBe("Mudanças pedidas");
    expect(cardStatus(idle, cr({ blocker: "discussions" })).label).toBe("Discussões abertas");
    expect(cardStatus({ status: "finished", unseen: true }, null)).toMatchObject({ lane: "action", label: "Terminou" });
  });
  it("Claude corrigindo um PR com CI falho conta como precisa de você só pelo PR", () => {
    expect(lane({ status: "working" }, cr({ ci: "failed" }))).toBe("action");
    expect(lane({ status: "working" }, cr({ review: "approved" }))).toBe("working");
  });
  it("depois do aviso, o Claude corrigindo fica em Trabalhando", () => {
    const failed = cr({ ci: "failed" });
    expect(cardStatus({ status: "working", feedback: { key: "ci:52:abc", at: 1 } }, failed)).toEqual({ lane: "working", label: "Corrigindo CI", tone: "working" });
    // Terminou sem resolver: volta para você.
    expect(cardStatus({ status: "finished", feedback: { key: "ci:52:abc", at: 1 } }, failed).lane).toBe("action");
    // Aviso de outro commit não conta.
    expect(cardStatus({ status: "working", feedback: { key: "ci:52:old", at: 1 } }, failed).lane).toBe("action");
    expect(cardStatus({ status: "working", feedback: { key: "conflict:52:abc", at: 1 } }, cr({ conflict: true })).label).toBe("Resolvendo conflito");
  });
  it("PR aberto: revisão, pronto e mergeado", () => {
    expect(cardStatus(idle, cr())).toMatchObject({ lane: "review", label: "Esperando review" });
    expect(cardStatus(idle, cr({ draft: true })).label).toBe("Rascunho");
    expect(cardStatus(idle, cr({ ci: "running" })).label).toBe("CI rodando");
    expect(cardStatus(idle, cr({ review: "approved", ci: "passed" }))).toMatchObject({ lane: "ready", label: "Pronto" });
    expect(cardStatus(idle, cr({ review: "approved" }))).toMatchObject({ lane: "ready", label: "Aprovado" });
    expect(lane({ status: "input" }, cr({ state: "merged" }))).toBe("merged");
  });
  it("rodapé do cartão", () => {
    expect(crFooter(null)).toBe("sem PR ainda");
    expect(crFooter(cr())).toBe("PR #52 · aberto");
    expect(crFooter(cr({ provider: "gitlab", number: 42, draft: true }))).toBe("MR !42 · rascunho");
    expect(crFooter(cr({ state: "merged" }))).toBe("PR #52 · mergeado");
  });
  it("Precisa de você em ordem de chegada", () => {
    const s = (id: string, attentionAt?: number) => ({ id, status: "input", attentionAt }) as Session;
    const list = [s("b", 20), s("a", 10), s("c")];
    expect(laneSessions(list, "action", {}).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("vencimento do token", () => {
  const now = Date.parse("2026-12-06T10:00:00");
  it("conta os dias", () => {
    expect(daysToExpire("2026-12-16", now)).toBe(10);
    expect(daysToExpire(null, now)).toBeNull();
  });
  it("avisa só nos últimos 14 dias", () => {
    expect(expiryWarning("2027-06-01", now)).toBeNull();
    expect(expiryWarning("2026-12-16", now)).toBe("O token do GitLab vence em 10 dias");
    expect(expiryWarning("2026-12-07", now)).toBe("O token do GitLab vence em 1 dia");
    expect(expiryWarning("2026-12-06", now)).toBe("O token do GitLab vence hoje");
    expect(expiryWarning("2026-12-01", now)).toBe("O token do GitLab venceu");
    expect(expiryWarning("2026-12-06", now, "GitHub")).toBe("O token do GitHub vence hoje");
  });
});

describe("groupSubtasks", () => {
  const s = (id: string, over: Partial<Session> = {}): Session => ({ id, projectId: "p", title: id, status: "idle", branch: null, cwd: "c", ...over });
  it("põe as subtarefas embaixo da sessão da PI, mesmo de outro projeto", () => {
    const pi = s("pi", { card: { key: "PI-6024", url: "" } });
    const a = s("a", { parent: "PI-6024", projectId: "api" });
    const b = s("b", { parent: "PI-6024" });
    const solta = s("c", { parent: "PI-1" });
    const g = groupSubtasks([pi, a, b, solta]);
    expect(g.get("pi")?.map((x) => x.id)).toEqual(["a", "b"]);
    // Sem a sessão da PI aberta, a subtarefa fica no próprio projeto.
    expect([...g.values()].flat().some((x) => x.id === "c")).toBe(false);
  });
});
