import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { Build, BuildState, ChangeRequest, ChangeState, Ci } from "./board";
import { deliveryUpdate } from "./feedbackDispatch";
import { clearHistory, collect, describeFact, diffObservation, emptyHistory, eventsOf, lastFact, markRead, mergeObservation, observe, prune, readHistory, unread, type History, type HistoryEvent, type Observation, type SessionLog } from "./sessionHistory";

const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
const tab: Session = { id: "s", projectId: "p", title: "Frete", status: "idle", branch: "LOJA-142", cwd: "C:/wt/LOJA-142" };
const pr = (over: Partial<ChangeRequest> = {}): ChangeState => ({
  cr: {
    provider: "github", number: 57, title: "Frete em dobro", state: "open", draft: false, webUrl: "https://exemplo/pull/57",
    targetBranch: "main", headSha: SHA1, conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "running", ...over,
  },
});
const build = (over: Partial<Build> = {}): Build => ({
  provider: "teamcity", config: "Loja_Build", name: "Loja Build", id: "900", number: "12", ci: "failed",
  webUrl: "https://tc/900", revision: SHA1, statusText: null, ...over,
});

/** Aplica as leituras em ordem, como a coleta faz, e devolve os fatos de cada passo. */
function feed(steps: Observation[]) {
  let seen: Observation | undefined;
  return steps.map((next, i) => {
    const facts = diffObservation(seen, next, 1000 + i);
    seen = mergeObservation(seen, next);
    return facts;
  });
}
const types = (facts: { type: string }[]) => facts.map((f) => f.type);

describe("transições observadas do PR", () => {
  it("a primeira leitura do estado remoto só estabelece a base", () => {
    const [first] = feed([observe({ session: tab, change: pr({ ci: "failed", review: "changes", conflict: true }) })]);
    expect(first).toEqual([]);
  });

  it("A → A não cria atividade", () => {
    const a = observe({ session: tab, change: pr({ ci: "failed" }) });
    expect(feed([a, a, a]).flat()).toEqual([]);
  });

  it("A → B → A registra as duas transições, com a origem e a hora observada", () => {
    const failed = observe({ session: tab, change: pr({ ci: "failed" }) });
    const passed = observe({ session: tab, change: pr({ ci: "passed" }) });
    const [, toB, toA] = feed([failed, passed, failed]);
    expect(toB).toEqual([{ type: "ci", origin: "github", at: 1001, number: 57, ci: "passed" }]);
    expect(toA).toEqual([{ type: "ci", origin: "github", at: 1002, number: 57, ci: "failed" }]);
  });

  it("uma falha de consulta não apaga a última leitura válida nem inventa transição", () => {
    const a = observe({ session: tab, change: pr({ ci: "failed" }) });
    const b = observe({ session: tab, change: pr({ ci: "passed" }) });
    for (const broken of [{ error: "timeout" }, { loading: true } as const, undefined]) {
      const lost = observe({ session: tab, change: broken });
      expect(feed([a, lost, a]).flat()).toEqual([]);
      expect(types(feed([a, lost, b]).flat())).toEqual(["ci"]);
    }
  });

  it("CI sem confirmação ou ainda sem pipeline não conta como leitura", () => {
    const a = observe({ session: tab, change: pr({ ci: "passed" }) });
    const none = observe({ session: tab, change: pr({ ci: "none" }) });
    const unconfirmed = observe({ session: tab, change: pr({ ci: "failed", ciUnconfirmed: true }) });
    expect(feed([a, none, unconfirmed, a]).flat()).toEqual([]);
  });

  it("PR sem SHA legível não vira \"sem PR\": a leitura não conta", () => {
    const a = observe({ session: tab, change: pr({ ci: "failed" }) });
    const odd = observe({ session: tab, change: pr({ headSha: "", state: "merged" }) });
    expect(odd.pr).toBeUndefined();
    expect(feed([a, odd, a]).flat()).toEqual([]);
  });

  it("revisão do PR, review, conflito e integração são fatos separados", () => {
    const facts = feed([
      observe({ session: tab, change: pr() }),
      observe({ session: tab, change: pr({ headSha: SHA2, ci: "running" }) }),
      observe({ session: tab, change: pr({ headSha: SHA2, review: "approved", conflict: true }) }),
      observe({ session: tab, change: pr({ headSha: SHA2, review: "approved", state: "merged" }) }),
    ]);
    expect(facts[1]).toEqual([
      { type: "revision", origin: "github", at: 1001, number: 57, sha: SHA2.slice(0, 12) },
      { type: "ci", origin: "github", at: 1001, number: 57, ci: "running" },
    ]);
    expect(facts[2].map((f) => [f.type, "review" in f ? f.review : "conflict" in f && f.conflict])).toEqual([["review", "approved"], ["conflict", true]]);
    expect(facts[3]).toEqual([{ type: "mr", origin: "github", at: 1003, number: 57, state: "merged" }]);
  });

  it("PR visto pela primeira vez depois da base, fechado e reaberto", () => {
    const facts = feed([
      observe({ session: tab, change: { cr: null } }),
      observe({ session: tab, change: pr({ provider: "gitlab", number: 12, ci: "failed" }) }),
      observe({ session: tab, change: pr({ provider: "gitlab", number: 12, state: "closed" }) }),
      observe({ session: tab, change: pr({ provider: "gitlab", number: 12 }) }),
    ]);
    // O PR novo entra como um fato só: o CI dele vira base, não transição.
    expect(facts[1]).toEqual([{ type: "mr", origin: "gitlab", at: 1001, number: 12, state: "open" }]);
    expect(facts[2]).toEqual([{ type: "mr", origin: "gitlab", at: 1002, number: 12, state: "closed" }]);
    expect(facts[3]).toEqual([{ type: "mr", origin: "gitlab", at: 1003, number: 12, state: "reopened" }]);
  });

  it("outro PR na mesma branch não é comparado com o anterior", () => {
    const facts = feed([
      observe({ session: tab, change: pr({ ci: "failed" }) }),
      observe({ session: tab, change: pr({ number: 58, ci: "passed", review: "approved" }) }),
    ]);
    expect(types(facts[1])).toEqual(["mr"]);
  });
});

describe("builds de fora", () => {
  const builds = (...list: Build[]): BuildState => ({ builds: list, error: null });

  it("só o build da revisão atual do PR aberto vira fato", () => {
    const facts = feed([
      observe({ session: tab, change: pr(), build: builds(build({ ci: "running" })) }),
      observe({ session: tab, change: pr(), build: builds(build({ ci: "failed" })) }),
      observe({ session: tab, change: pr(), build: builds(build({ ci: "passed", revision: SHA2 })) }),
      observe({ session: tab, change: pr(), build: { builds: [build({ ci: "passed" })], error: "Jenkins fora do ar" } }),
      observe({ session: tab, change: pr({ state: "merged" }), build: builds(build({ ci: "passed" })) }),
    ]);
    expect(facts[1]).toEqual([{ type: "build", origin: "teamcity", at: 1001, ci: "failed" }]);
    expect(facts[2]).toEqual([]);
    expect(facts[3]).toEqual([]);
    expect(types(facts[4])).toEqual(["mr"]);
  });

  it("a mesma falha em outra revisão é um fato novo", () => {
    const facts = feed([
      observe({ session: tab, change: pr(), build: builds(build()) }),
      observe({ session: tab, change: pr({ headSha: SHA2 }), build: builds(build({ revision: SHA2 })) }),
    ]);
    expect(types(facts[1])).toEqual(["revision", "ci", "build"]);
  });
});

describe("atividade local", () => {
  const at = (status: Session["status"]) => observe({ session: { ...tab, status } });

  it("espera, término, erro e saída do Claude viram fatos; pausa e trabalho, não", () => {
    const facts = feed([at("paused"), at("idle"), at("working"), at("input"), at("working"), at("finished"), at("working"), at("finished"), at("error"), at("exited")]);
    expect(facts.flat().map((f) => "state" in f && f.state)).toEqual(["input", "finished", "finished", "error", "exited"]);
    expect(facts.flat().every((f) => f.type === "claude" && f.origin === "claude")).toBe(true);
  });

  it("um turno rápido, que a tela nem chegou a mostrar trabalhando, ainda conta", () => {
    const done = (statusAt?: number) => observe({ session: { ...tab, status: "finished", statusAt } });
    expect(feed([done(10), done(10), done(20)]).flat()).toEqual([{ type: "claude", origin: "claude", at: 1002, state: "finished" }]);
    // Sem hora anterior (aba antiga), a primeira hora não é um término novo.
    expect(feed([done(), done(30)]).flat()).toEqual([]);
  });

  it("aba reaberta já terminada não repete o término", () => {
    expect(feed([at("finished"), at("paused"), at("idle")]).flat()).toEqual([]);
  });

  it("HEAD local só entra com SHA observado e não se confunde com a revisão do PR", () => {
    const facts = feed([
      observe({ session: tab, change: pr(), head: SHA1 }),
      observe({ session: tab, change: pr() }),
      observe({ session: tab, change: pr(), head: "abc" }),
      observe({ session: tab, change: pr(), head: SHA2 }),
    ]);
    expect(facts.flat()).toEqual([{ type: "head", origin: "git", at: 1003, sha: SHA2.slice(0, 12) }]);
  });
});

describe("retorno do QA", () => {
  const card = (returns: number, back: "qa" | "reopened" | null) =>
    observe({ session: { ...tab, mepro: { key: "LOJA-142", status: back ? "Return QA" : "Ready for Testing", category: "in_progress", returns, back } }, cardRead: true });

  it("cada volta é um fato; sem leitura do card nesta execução, não há base nem fato", () => {
    const stale = observe({ session: { ...tab, mepro: { key: "LOJA-142", status: "Return QA", category: "in_progress", returns: 1, back: "qa" } } });
    expect(stale.qa).toBeUndefined();
    const facts = feed([card(0, null), card(1, "qa"), card(1, "qa"), card(1, null), card(2, "reopened")]);
    expect(facts.flat()).toEqual([
      { type: "qa", origin: "mepro", at: 1001, back: "qa" },
      { type: "qa", origin: "mepro", at: 1004, back: "reopened" },
    ]);
  });
});

describe("entrega ao terminal", () => {
  const req = { id: "s", key: "ci:57:" + SHA1, origin: "auto" as const };
  const finished: Session = { ...tab, status: "finished", pendingFeedback: req.key };

  it("aviso entregue registra o tipo, nunca a chave", () => {
    const sent = deliveryUpdate(finished, req, "sent", 5000);
    const facts = feed([observe({ session: finished }), observe({ session: sent })]);
    expect(facts[1]).toEqual([{ type: "delivery", origin: "app", at: 1001, result: "sent", kind: "ci" }]);
  });

  it("uma entrega incerta nunca aparece como sucesso", () => {
    for (const result of ["uncertain", "failed"] as const) {
      const after = deliveryUpdate(finished, req, result, 5000);
      const facts = feed([observe({ session: finished }), observe({ session: after }), observe({ session: after })]);
      expect(facts.flat()).toEqual([{ type: "delivery", origin: "app", at: 1001, result }]);
    }
  });

  it("envio antigo, de antes da primeira leitura, não vira fato", () => {
    const old = { ...tab, feedback: { key: "mepro:LOJA-142:1", at: 10 }, deliveryIssue: "uncertain" as const };
    expect(feed([observe({ session: old }), observe({ session: old })]).flat()).toEqual([]);
  });
});

describe("coleta", () => {
  const input = (session: Session, change?: ChangeState) => ({ session, change });
  const other: Session = { ...tab, id: "t", cwd: "C:/wt/LOJA-142-b" };

  it("sessão nova abre o histórico; a que já existia só ganha a base", () => {
    const history = collect(emptyHistory(), [input(tab), input(other)], 100, new Set(["t"]));
    expect(eventsOf(history)).toEqual([{ seq: 1, sessionId: "s", projectId: "p", at: 100, type: "opened", origin: "app" }]);
    expect(history.sessions.t).toMatchObject({ projectId: "p", since: 100, events: [] });
  });

  it("a sequência cresce entre sessões e ordena fatos do mesmo milissegundo", () => {
    let history = collect(emptyHistory(), [input(tab, pr()), input(other, pr({ number: 58 }))], 100, new Set(["s", "t"]));
    history = collect(history, [input({ ...tab, status: "finished" }, pr({ ci: "failed" })), input(other, pr({ number: 58, ci: "passed" }))], 200, new Set());
    const events = eventsOf(history);
    expect(events.map((e) => [e.seq, e.sessionId, e.type, e.at])).toEqual([[1, "s", "ci", 200], [2, "s", "claude", 200], [3, "t", "ci", 200]]);
    expect(eventsOf(history, "t").map((e) => e.seq)).toEqual([3]);
  });

  it("duas sessões do mesmo card continuam separadas", () => {
    const card = { key: "LOJA-142", url: "https://exemplo/LOJA-142" };
    let history = collect(emptyHistory(), [input({ ...tab, card }, pr()), input({ ...other, card }, pr())], 100, new Set(["s", "t"]));
    history = collect(history, [input({ ...tab, card }, pr({ ci: "failed" })), input({ ...other, card }, pr())], 200, new Set());
    expect(eventsOf(history, "s")).toHaveLength(1);
    expect(eventsOf(history, "t")).toHaveLength(0);
  });

  it("releitura igual devolve o mesmo objeto, para não gravar nem redesenhar", () => {
    const history = collect(emptyHistory(), [input(tab, pr())], 100, new Set());
    expect(collect(history, [input({ ...tab, summary: "outro texto", usage: undefined }, pr())], 200, new Set())).toBe(history);
  });

  it("sessão fechada ganha um fato e o histórico continua consultável", () => {
    let history = collect(emptyHistory(), [input(tab)], 100, new Set());
    history = collect(history, [], 200, new Set());
    expect(eventsOf(history, "s").map((e) => e.type)).toEqual(["opened", "closed"]);
    expect(collect(history, [], 300, new Set())).toBe(history);
  });

  it("nada além dos campos permitidos chega ao histórico", () => {
    const secret = "SEGREDO";
    const noisy: Session = {
      ...tab, title: secret, cwd: `C:/${secret}`, worktreePath: `C:/${secret}`, branch: secret, summary: secret, error: secret, tool: secret,
      prompt: secret, context: secret, card: { key: secret, url: `https://${secret}` }, transcript: secret, claudeSession: secret,
      mepro: { key: secret, status: secret, category: secret, returns: 0, back: null }, env: { TOKEN: secret },
    };
    const change = (ci: Ci): ChangeState => pr({ title: secret, webUrl: `https://${secret}`, targetBranch: secret, approvedBy: [secret], blocker: secret, ci });
    const builds = (ci: Ci): BuildState => ({ builds: [build({ ci, name: secret, config: secret, id: secret, webUrl: secret, statusText: secret })], error: null });
    let history = collect(emptyHistory(), [{ session: noisy, change: change("running"), build: builds("running"), cardRead: true, head: SHA1 }], 100, new Set());
    const later: Session = { ...noisy, status: "error", feedback: { key: `mepro:${secret}:1`, at: 150 }, deliveryIssue: "uncertain", mepro: { ...noisy.mepro!, returns: 1, back: "qa" } };
    history = collect(history, [{ session: later, change: change("failed"), build: builds("failed"), cardRead: true, head: SHA2 }], 200, new Set());
    expect(eventsOf(history).map((e) => e.type)).toEqual(["opened", "ci", "build", "head", "qa", "claude", "delivery", "delivery"]);
    expect(JSON.stringify(history)).not.toContain(secret);
  });
});

describe("rótulos", () => {
  const label = (fact: object) => describeFact({ seq: 1, sessionId: "s", projectId: "p", at: 1, ...fact } as HistoryEvent);

  it("o fim do Claude não se confunde com o PR mergeado, e cada fato diz a fonte", () => {
    expect(label({ type: "claude", origin: "claude", state: "finished" })).toEqual({ text: "Claude terminou", source: "Claude Code" });
    expect(label({ type: "mr", origin: "github", number: 57, state: "merged" })).toEqual({ text: "PR #57 mergeado", source: "GitHub" });
    expect(label({ type: "mr", origin: "gitlab", number: 12, state: "reopened" })).toEqual({ text: "MR !12 reaberto", source: "GitLab" });
    expect(label({ type: "ci", origin: "gitlab", number: 12, ci: "failed" })).toEqual({ text: "CI do MR !12 falhou", source: "GitLab" });
    expect(label({ type: "build", origin: "jenkins", ci: "passed" })).toEqual({ text: "Build passou", source: "Jenkins" });
    expect(label({ type: "qa", origin: "mepro", back: "qa" })).toEqual({ text: "Voltou do QA", source: "ME.PRO" });
    expect(label({ type: "delivery", origin: "app", result: "uncertain" }).text).toBe("Envio ao Claude incerto");
    expect(label({ type: "delivery", origin: "app", result: "sent", kind: "ci" }).text).toBe("Aviso de CI entregue ao Claude");
  });

  it("o último fato para a Central ignora a atividade do próprio Claude", () => {
    let history = collect(emptyHistory(), [{ session: tab, change: pr() }], 100, new Set());
    expect(lastFact(history, "s")).toBeUndefined();
    history = collect(history, [{ session: tab, change: pr({ ci: "passed" }) }], 200, new Set());
    history = collect(history, [{ session: { ...tab, status: "finished" }, change: pr({ ci: "passed" }) }], 300, new Set());
    expect(lastFact(history, "s")).toMatchObject({ type: "ci", at: 200 });
  });
});

describe("leitura do disco e reinício", () => {
  const restart = (history: unknown) => readHistory(JSON.parse(JSON.stringify(history)));
  const paused: Session = { ...tab, status: "paused" };

  it("chave ausente ou conteúdo estragado começam vazios; versão mais nova não é tocada", () => {
    for (const saved of [undefined, null, "x", [], { version: 1, seq: "a", sessions: 3 }]) expect(readHistory(saved)).toEqual(emptyHistory());
    expect(readHistory({ version: 2, seq: 9, sessions: {} })).toBeNull();
  });

  it("reabrir com o mesmo estado não reproduz eventos antigos", () => {
    let history = collect(emptyHistory(), [{ session: { ...tab, status: "finished" }, change: pr({ ci: "failed" }) }], 100, new Set(["s"]));
    history = restart(history)!;
    const again = collect(history, [{ session: paused }], 200, new Set(["s"]));
    expect(eventsOf(again)).toEqual([]);
    expect(eventsOf(collect(again, [{ session: { ...tab, status: "idle" }, change: pr({ ci: "failed" }) }], 300, new Set(["s"])))).toEqual([]);
  });

  it("o que mudou com o app fechado entra marcado; o que muda depois, não", () => {
    let history = collect(emptyHistory(), [{ session: tab, change: pr({ ci: "running" }) }], 100, new Set(["s"]));
    history = collect(restart(history)!, [{ session: paused, change: pr({ state: "merged" }) }], 200, new Set(["s"]));
    expect(eventsOf(history)).toEqual([{ seq: 1, sessionId: "s", projectId: "p", at: 200, type: "mr", origin: "github", number: 57, state: "merged", gap: true }]);
    history = collect(history, [{ session: paused, change: pr({ state: "closed" }) }], 300, new Set(["s"]));
    expect(eventsOf(history)[1]).toEqual({ seq: 2, sessionId: "s", projectId: "p", at: 300, type: "mr", origin: "github", number: 57, state: "closed" });
  });

  it("a marca vale por fonte: o card lido depois ainda é do período fechado", () => {
    const card = (returns: number) => ({ ...paused, mepro: { key: "LOJA-142", status: "x", category: null, returns, back: returns ? ("qa" as const) : null } });
    let history = collect(emptyHistory(), [{ session: card(0), change: pr(), cardRead: true }], 100, new Set(["s"]));
    history = collect(restart(history)!, [{ session: card(1), change: pr() }], 200, new Set(["s"]));
    history = collect(history, [{ session: card(1), change: pr(), cardRead: true }], 300, new Set(["s"]));
    expect(eventsOf(history)).toMatchObject([{ type: "qa", at: 300, gap: true }]);
  });

  it("só o que tem a forma certa volta do disco", () => {
    const saved = {
      version: 1, seq: 2, extra: "SEGREDO",
      sessions: {
        s: {
          projectId: "p", since: 50, title: "SEGREDO", cut: 3,
          seen: { claude: "finished", note: "SEGREDO", pr: { provider: "github", number: 57, state: "open", review: "pending", conflict: false, sha: "abc1234", ci: "passed", title: "SEGREDO" }, qa: { returns: "SEGREDO" } },
          events: [
            { seq: 7, at: 60, type: "ci", origin: "github", number: 57, ci: "passed", title: "SEGREDO", gap: true },
            { seq: 8, at: 61, type: "ci", origin: "github", number: 57, ci: "SEGREDO" },
            { seq: 9, at: 62, type: "nota", origin: "app", text: "SEGREDO" },
            { seq: 10, at: 63, type: "delivery", origin: "app", result: "sent", kind: "SEGREDO" },
            "SEGREDO",
          ],
        },
        t: { projectId: 3, events: [] },
        u: "SEGREDO",
      },
    };
    const history = readHistory(saved)!;
    expect(JSON.stringify(history)).not.toContain("SEGREDO");
    expect(Object.keys(history.sessions)).toEqual(["s"]);
    expect(history.sessions.s.events).toEqual([
      { seq: 7, at: 60, type: "ci", origin: "github", number: 57, ci: "passed", gap: true },
      { seq: 10, at: 63, type: "delivery", origin: "app", result: "sent" },
    ]);
    expect(history.sessions.s).toMatchObject({ projectId: "p", since: 50, cut: 3, seen: { claude: "finished", pr: { number: 57, ci: "passed" } } });
    // A sequência nunca volta atrás, mesmo com o contador salvo menor que os eventos.
    expect(history.seq).toBe(10);
  });
});

describe("retenção e limpeza", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const log = (seqs: number[], at: (seq: number) => number, seen = true): SessionLog => ({
    projectId: "p", since: 0, ...(seen && { seen: { claude: "idle" as const } }),
    events: seqs.map((seq) => ({ seq, at: at(seq), type: "claude" as const, origin: "claude" as const, state: "finished" as const })),
  });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const seqs = (history: History, id: string) => history.sessions[id]?.events.map((e) => e.seq);

  it("dentro dos limites, nada muda", () => {
    const history: History = { version: 1, seq: 5, sessions: { s: log([1, 2, 3], () => 10 * DAY) } };
    expect(prune(history, 20 * DAY)).toBe(history);
  });

  it("sai o que passou de 14 dias, e a sessão fechada sem fatos some", () => {
    const history: History = { version: 1, seq: 9, sessions: { s: log([1, 2, 3], (n) => n * DAY), old: log([4], () => DAY, false), idle: log([], () => 0) } };
    const next = prune(history, 16 * DAY);
    expect(seqs(next, "s")).toEqual([2, 3]);
    expect(next.sessions.s.cut).toBe(1);
    expect(Object.keys(next.sessions).sort()).toEqual(["idle", "s"]);
    expect(next.seq).toBe(9);
  });

  it("300 por sessão e 3.000 no total, sempre os mais novos", () => {
    const many: History = { version: 1, seq: 400, sessions: { s: log(range(1, 400), () => 0) } };
    const cut = prune(many, DAY);
    expect(seqs(cut, "s")).toEqual(range(101, 400));
    expect(cut.sessions.s.cut).toBe(100);

    const sessions: Record<string, SessionLog> = {};
    for (let i = 0; i < 11; i++) sessions["s" + i] = log(range(i * 300 + 1, i * 300 + 300), () => 0);
    const total = prune({ version: 1, seq: 3300, sessions }, DAY);
    expect(eventsOf(total)).toHaveLength(3000);
    expect(seqs(total, "s0")).toEqual([]);
    expect(total.sessions.s0.cut).toBe(300);
    expect(seqs(total, "s1")).toEqual(range(301, 600));
  });

  it("a sequência continua de onde estava depois de podar e de limpar", () => {
    let history = collect(emptyHistory(), [{ session: tab }], 100, new Set());
    history = collect(history, [{ session: { ...tab, status: "finished" } }], 200, new Set());
    const cleared = clearHistory(history);
    expect(cleared).toEqual({ version: 1, seq: 2, sessions: {} });
    // Depois de limpar, as abas abertas só ganham a base de novo.
    const based = collect(cleared, [{ session: { ...tab, status: "finished" } }], 300, new Set(["s"]));
    expect(eventsOf(based)).toEqual([]);
    expect(eventsOf(collect(based, [{ session: { ...tab, status: "input" } }], 400, new Set(["s"]))).map((e) => e.seq)).toEqual([3]);
  });
});

describe("marca de leitura", () => {
  const known = new Set(["s", "t"]);
  const other: Session = { ...tab, id: "t" };
  const read = (history: History, id = "s") => history.sessions[id].read;
  const step = (history: History, session: Session, change: ChangeState, at: number, watching?: string) =>
    collect(history, [{ session, change }, { session: other, change: pr() }], at, known, watching);

  it("a primeira visita com a aba na tela define a base; em segundo plano, não", () => {
    let history = step(emptyHistory(), tab, pr(), 100);
    history = step(history, tab, pr({ ci: "failed" }), 200);
    expect(read(history)).toBeUndefined();
    history = step(history, tab, pr({ ci: "failed" }), 300, "s");
    expect(read(history)).toBe(1);
    expect(read(history, "t")).toBeUndefined();
    expect(step(history, tab, pr({ ci: "failed" }), 400, "s")).toBe(history);
  });

  it("o que o Claude faz na sua frente já conta como visto; o que vem de fora espera o botão", () => {
    let history = step(emptyHistory(), tab, pr(), 100, "s");
    history = step(history, { ...tab, status: "finished" }, pr(), 200, "s");
    expect(read(history)).toBe(1);
    history = step(history, { ...tab, status: "finished" }, pr({ ci: "failed" }), 300, "s");
    expect(read(history)).toBe(1);
    // Com novidade pendente, o término seguinte também espera.
    history = step(history, { ...tab, status: "input" }, pr({ ci: "failed" }), 400, "s");
    expect(eventsOf(history, "s").map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(read(history)).toBe(1);
  });

  it("fora da tela, o término do Claude fica como novidade", () => {
    let history = step(emptyHistory(), tab, pr(), 100, "s");
    history = step(history, { ...tab, status: "finished" }, pr(), 200, "t");
    expect(eventsOf(history, "s")).toHaveLength(1);
    expect(read(history)).toBe(0);
  });

  it("marcar como visto vai só até a sequência apresentada e nunca volta", () => {
    let history = step(emptyHistory(), tab, pr(), 100, "s");
    history = step(history, tab, pr({ ci: "failed" }), 200);
    history = step(history, tab, pr({ ci: "passed" }), 300);
    const marked = markRead(history, "s", 1);
    expect(read(marked)).toBe(1);
    expect(marked.sessions.s.events).toBe(history.sessions.s.events);
    expect(marked.sessions.s.seen).toBe(history.sessions.s.seen);
    expect(read(markRead(marked, "s", 0))).toBe(1);
    expect(markRead(marked, "s", 1)).toBe(marked);
    expect(read(markRead(marked, "s", 99))).toBe(2);
    expect(markRead(marked, "nenhuma", 2)).toBe(marked);
  });

  it("conta o que chegou depois da marca; sem visita ainda, nada é novo", () => {
    let history = step(emptyHistory(), tab, pr(), 100);
    history = step(history, tab, pr({ ci: "failed" }), 200);
    expect(unread(history.sessions.s)).toBe(0);
    expect(unread(undefined)).toBe(0);
    history = step(history, tab, pr({ ci: "failed" }), 300, "s");
    history = step(history, { ...tab, status: "finished" }, pr({ ci: "passed" }), 400);
    expect(unread(history.sessions.s)).toBe(2);
    const shown = history.sessions.s.events[history.sessions.s.events.length - 1].seq;
    // Um fato que chega durante a leitura continua novo depois de marcar.
    history = step(history, tab, pr({ ci: "failed" }), 500);
    expect(unread(markRead(history, "s", shown).sessions.s)).toBe(1);
  });

  it("a marca volta do disco e some ao limpar o histórico", () => {
    const history = markRead(step(step(emptyHistory(), tab, pr(), 100, "s"), tab, pr({ ci: "failed" }), 200), "s", 1);
    expect(readHistory(JSON.parse(JSON.stringify(history)))!.sessions.s.read).toBe(1);
    expect(readHistory({ version: 1, seq: 1, sessions: { s: { projectId: "p", since: 1, read: "SEGREDO", events: [] } } })!.sessions.s.read).toBeUndefined();
    expect(clearHistory(history).sessions).toEqual({});
  });
});
