import { describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { createReviewPoll, planReviews, visibleReviews, type ReviewResult, type ReviewRow } from "./reviewPoll";

const session = (id: string): Session => ({ id, title: id, projectId: "p", cwd: "dir/" + id, branch: "main", status: "working" });
const a = session("a"), b = session("b");
const jobs = { teamcity: ["ci"], jenkins: [] };
const projects = [{ id: "p", builds: jobs }];
const source = { connected: true, githubUrl: "", gitlabUrl: "", teamcity: true, jenkins: false, teamcityUrl: "ci", jenkinsUrl: "" };
const empty = (): ReviewResult => ({ change: { cr: null }, build: { builds: [], expected: jobs, error: null } });

function harness() {
  const branch = vi.fn(async (_cwd: string): Promise<string | null> => "main");
  const read = vi.fn(async (_id: string): Promise<ReviewResult> => empty());
  const publish = vi.fn();
  const poll = createReviewPoll(branch, (row) => read(row.id), publish);
  const sync = (sessions: Session[], connection = source, selected: string | null = null) =>
    poll.sync(planReviews(sessions, projects, connection), sessions, selected);
  const rows = (): Map<string, ReviewRow> => publish.mock.lastCall?.[0] ?? new Map();
  return { branch, read, publish, poll, sync, rows };
}

describe("consultas independentes por sessão", () => {
  it("retries a base lookup only in the requested session", async () => {
    const { sync, read, poll } = harness();
    await sync([a,b]);
    read.mockClear();
    await poll.refresh("b");
    await poll.refresh("removed");
    expect(read.mock.calls.flat()).toEqual(["b"]);
  });
  it("does not inspect the main checkout while a task is opening or failed to open", async () => {
    const { sync, branch, rows } = harness();
    await sync([{ ...a, branch: null, opening: { steps: [], error: "failed" } }]);
    expect(branch).not.toHaveBeenCalled();
    expect(rows().size).toBe(0);
    await sync([a]);
    expect(rows().size).toBe(1);
  });

  it("remove 25 sessões sem reler as demais e preserva revisão, CI e horário", async () => {
    const { sync, rows, branch, read } = harness();
    const all = Array.from({length: 25}, (_, i) => session(String(i)));
    await sync(all);
    const first = rows().get("0");
    expect(first?.at).toBeGreaterThan(0);
    for (let n = 24; n >= 0; n--) {
      const keep = all.slice(0, n);
      await sync(keep);
      expect(rows().size).toBe(n);
      if (n) expect(rows().get("0")).toBe(first);
    }
    expect(branch).toHaveBeenCalledTimes(25);
    expect(read).toHaveBeenCalledTimes(25);
  });

  it("mantém leituras em curso de abas válidas e ignora respostas da aba fechada", async () => {
    const { sync, read, rows } = harness();
    let finish!: (value: ReviewResult) => void;
    const delayed = new Promise<ReviewResult>(resolve => { finish = resolve; });
    read.mockReturnValueOnce(delayed);
    const run = sync([a, b]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await sync([b]);
    // O provedor de A ainda não respondeu. Isso não deve prender o resultado de B.
    await vi.waitFor(() => expect(rows().has("b")).toBe(true), { timeout: 200 });
    finish(empty());
    await run;
    expect([...rows().keys()]).toEqual(["b"]);
    expect(read.mock.calls.filter(([id]) => id === "b")).toHaveLength(1);
  });

  it("invalida só a linha alterada, inclusive antes do efeito do React", async () => {
    const { sync, read, rows } = harness();
    await sync([a, b]);
    const initial = rows();
    const next = [{ ...a, cwd: "another" }, b];
    const view = visibleReviews(planReviews(next, projects, source), initial);
    expect(view.mrs.a).toBeUndefined();
    expect(view.builds.a).toEqual({ loading: true });
    expect(view.mrs.b).toBe(initial.get("b")?.change);
    expect(view.builds.b).toBe(initial.get("b")?.build);
    await sync(next);
    expect(read.mock.calls.flat()).toEqual(["a", "b", "a"]);
    await sync(next, { ...source });
    expect(read.mock.calls.flat()).toEqual(["a", "b", "a", "a", "b"]);
  });

  it("descarta a resposta de uma conta anterior, mesmo com as mesmas URLs", async () => {
    const { sync, read, rows } = harness();
    let finish!: (value: ReviewResult) => void;
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = sync([a]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await sync([a], { ...source });
    const latest = rows().get(a.id);
    expect(latest?.change).toEqual({ cr: null });
    finish({ change: { error: "conta antiga" }, build: null });
    await first;
    expect(rows().get(a.id)).toBe(latest);
  });

  it("invalida o cache ao reiniciar, trocar projeto ou alterar a branch de uma sessão", async () => {
    const { sync, read, branch } = harness();
    await sync([a, b]);
    await sync([{ ...a, restarts: 1 }, b]);
    await sync([{ ...a, restarts: 1, projectId: "other" }, b]);
    branch.mockResolvedValueOnce("new");
    await sync([{ ...a, restarts: 1, projectId: "other", branch: "new" }, b]);
    expect(read.mock.calls.flat()).toEqual(["a", "b", "a", "a", "a"]);
  });

  it("ignora o timer sobreposto, prioriza atualização manual e impede resposta antiga após desconexão", async () => {
    const { sync, read, poll, rows } = harness();
    let finish!: (value: ReviewResult) => void;
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = sync([a]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(1);
    await poll.refresh();
    const latest = rows().get("a");
    expect(latest?.change).toEqual({ cr: null });
    finish({ change: { error: "antiga" }, build: null });
    await first;
    expect(rows().get("a")).toBe(latest);
    const pending = poll.refresh();
    await sync([a], { ...source, connected: false, teamcity: false });
    await pending;
    expect(rows().size).toBe(0);
  });

  it("uma consulta cancelada não libera o relógio da consulta seguinte", async () => {
    const { sync, read, poll, rows } = harness();
    let finish!: (value: ReviewResult) => void;
    const old = sync([a]);
    poll.cancel();
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const next = sync([a]);
    await old;
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(1);
    expect(rows().size).toBe(0);
    finish(empty());
    await next;
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reconhece a branch lida no disco sem entrar em ciclo e retira dados se ela sumir", async () => {
    const { sync, branch, read, poll, rows } = harness();
    branch.mockResolvedValueOnce("feature");
    await sync([a]);
    expect(rows().get("a")?.branch).toBe("feature");
    await sync([{ ...a, branch: "feature" }]);
    expect(read).toHaveBeenCalledTimes(1);
    branch.mockResolvedValueOnce("HEAD");
    await poll.tick();
    expect(rows().get("a")?.change).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("frequência de sessões ociosas", () => {
  const idle = { ...a, status: "idle" } as const;

  it("distribui as 15 ociosas em 3 ciclos e preserva horário e resultado quando pula", async () => {
    const { sync, read, poll, rows, branch } = harness();
    const sessions = Array.from({ length: 25 }, (_, i) => ({ ...session(String(i)), status: i < 10 ? "working" as const : "idle" as const }));
    await sync(sessions);
    const original = rows();
    read.mockClear();
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(15);
    expect([...rows()].filter(([id, row]) => row === original.get(id))).toHaveLength(10);
    await poll.tick();
    await poll.tick();
    for (let i = 0; i < sessions.length; i++) {
      expect(read.mock.calls.filter(([id]) => id === String(i))).toHaveLength(i < 10 ? 3 : 1);
    }
    expect(branch).toHaveBeenCalledTimes(100);
    await poll.refresh();
    expect(read).toHaveBeenCalledTimes(70);
  });

  it("recupera a leitura adiada ao selecionar ou retomar, sem duplicar", async () => {
    for (const status of ["idle", "working", "finished"] as const) {
      const { sync, poll, read } = harness();
      await sync([idle, b], source, b.id);
      await poll.tick();
      expect(read.mock.calls.flat()).toEqual(["a", "b", "b"]);
      const next = [{ ...idle, status }, b];
      const selected = status === "idle" ? idle.id : b.id;
      await sync(next, source, selected);
      await sync(next, source, selected);
      expect(read.mock.calls.flat()).toEqual(["a", "b", "b", "a"]);
    }
  });

  it("não converte seleção automática de fechamento em uma nova varredura", async () => {
    const { sync, poll, read } = harness();
    await sync([idle, b], source, b.id);
    await poll.tick();
    read.mockClear();
    await sync([idle], source, idle.id);
    expect(read).not.toHaveBeenCalled();
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("não perde a reativação enquanto a leitura local de uma sessão adiada está em curso", async () => {
    const { sync, branch, read, rows, poll } = harness();
    await sync([idle]);
    let finish!: (value: string) => void;
    branch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const tick = poll.tick();
    await sync([{ ...idle, status: "finished" }]);
    finish("antiga");
    await tick;
    expect(read).toHaveBeenCalledTimes(2);
    expect(rows().get(a.id)?.branch).toBe("main");
  });

  it("confere a branch antes de adiar e atualiza imediatamente se mudou no disco", async () => {
    const { sync, branch, read, rows, poll } = harness();
    await sync([idle]);
    branch.mockResolvedValueOnce("other");
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(rows().get("a")?.branch).toBe("other");
  });

  it("protege automações, PDD, ME.PRO, sessão selecionada, erros e CI em andamento", async () => {
    for (const overrides of [
      { status: "finished" }, { work: { kind: "pdd", key: "PI-1" } },
      { kind: "maestro" }, { pendingFeedback: "pending" }, { deliveryIssue: "failed" },
      { mepro: { key: "PI-1", status: "Dev", category: null, returns: 0 } },
    ] satisfies Partial<Session>[]) {
      const { sync, read, poll } = harness();
      await sync([{ ...idle, ...overrides }]);
      await poll.tick();
      expect(read).toHaveBeenCalledTimes(2);
    }
    const { sync, read, poll } = harness();
    await sync([idle], source, idle.id);
    await poll.tick();
    expect(read).toHaveBeenCalledTimes(2);
    for (const result of [
      { ...empty(), change: { error: "offline" } },
      { ...empty(), build: { builds: [], error: "partial" } },
      { ...empty(), build: { builds: [{ ci: "running" }], error: null } },
      { ...empty(), change: { cr: { state: "open" } } },
    ] as ReviewResult[]) {
      const test = harness();
      test.read.mockResolvedValueOnce(result);
      await test.sync([idle]);
      await test.poll.tick();
      expect(test.read).toHaveBeenCalledTimes(2);
    }
  });
});
