import { describe, expect, it } from "vitest";
import { cardStatus, crFooter, daysToExpire, expiryWarning, laneSessions, type Build, type ChangeRequest } from "./board";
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
  it("sem PR: Trabalhando só com o Claude trabalhando; parado vai para Parada", () => {
    expect(cardStatus({ status: "working" }, null)).toEqual({ lane: "working", label: "Trabalhando", tone: "working" });
    expect(cardStatus(idle, null)).toEqual({ lane: "idle", label: "Parada", tone: "neutral" });
    expect(cardStatus({ status: "paused" }, null)).toEqual({ lane: "idle", label: "Pausada", tone: "neutral" });
    expect(cardStatus({ status: "exited" }, null).lane).toBe("idle");
    expect(lane(idle, cr({ state: "closed" }))).toBe("idle");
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

describe("prontidão do PR com builds externos", () => {
  const headSha = "b".repeat(40);
  const approved = cr({ headSha, review: "approved", ci: "passed" });
  const build: Build = {
    provider: "teamcity", config: "test", name: "Test", id: "1", number: "1",
    ci: "passed", webUrl: "u", revision: headSha, statusText: null,
  };
  const expected = { teamcity: ["test"], jenkins: ["test"] };
  const second: Build = { ...build, provider: "jenkins", id: "2" };
  const waiting = { lane: "review", label: "Aguardando build atual" };
  const unknown = { lane: "review", label: "Revisão não confirmada" };

  it.each(["passed", "failed", "running"] as const)("aguarda o build de B quando o de A está %s", (ci) => {
    expect(cardStatus(idle, approved, [{ ...build, ci, revision: "a".repeat(40) }])).toMatchObject(waiting);
  });

  it("não confirma a revisão ausente ou abreviada, mesmo com CI nativo verde", () => {
    expect(cardStatus(idle, approved, [{ ...build, revision: null }])).toMatchObject(unknown);
    expect(cardStatus(idle, { ...approved, headSha: "bbbbbbb" }, [build])).toMatchObject(unknown);
  });

  it("a aprovação com builds verdes também precisa de CI nativo confirmado", () => {
    expect(cardStatus(idle, { ...approved, ci: "none", ciUnconfirmed: true }, [build])).toMatchObject(unknown);
  });

  it("exige o resultado atual dos dois jobs, mesmo se tiverem o mesmo nome", () => {
    const partial = { expected, builds: [build], error: null };
    expect(cardStatus(idle, approved, partial)).toMatchObject(waiting);
    expect(cardStatus(idle, approved, { ...partial, builds: [build, { ...second, revision: "a".repeat(40) }] })).toMatchObject(waiting);
    expect(cardStatus(idle, approved, { ...partial, builds: [build, { ...second, ci: "none" }] })).toMatchObject(waiting);
    expect(cardStatus(idle, approved, { ...partial, builds: [build, second] }).lane).toBe("ready");
  });

  it("diferencia erro, consulta pendente e projeto sem jobs", () => {
    expect(cardStatus(idle, approved, { expected, builds: [build], error: "Jenkins" })).toMatchObject(unknown);
    expect(cardStatus(idle, approved, { loading: true })).toMatchObject(waiting);
    expect(cardStatus(idle, approved, { expected: { teamcity: [], jenkins: [] }, builds: [], error: null }).lane).toBe("ready");
  });

  it("mantém a falha confirmada acionável mesmo com consulta parcial", () => {
    const partial = { expected, builds: [build], error: "Jenkins" };
    expect(cardStatus(idle, { ...approved, ci: "failed" }, partial)).toMatchObject({ lane: "action", label: "CI falhou" });
    expect(cardStatus(idle, approved, { ...partial, builds: [{ ...build, ci: "failed" }] })).toMatchObject({ lane: "action", label: "Build falhou" });
  });

  it("a raia preserva o job configurado sem resultado", () => {
    const tab = { ...idle, id: "tab", projectId: "p", cwd: "x", title: "A", branch: "fix" };
    const state = { tab: { expected, builds: [build], error: null } };
    expect(laneSessions([tab], "review", { tab: { cr: approved } }, state)).toEqual([tab]);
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
