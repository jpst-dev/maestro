import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { Build, BuildState, ChangeRequest, ChangeState } from "./board";
import { deliverySteps, type Step } from "./deliverySteps";
import { changeRows, crTrack, MR_GROUPS, countOpen, requestCell, requestSteps, requestTitle } from "./mrList";
import type { ReviewItem } from "./reviewInbox";

const SHA = "a".repeat(40);
const session = (id: string, over: Partial<Session> = {}): Session => ({ id, title: id, projectId: "p", cwd: "x", branch: "feature/" + id, status: "idle", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: SHA,
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
const thread = { id: "t", author: "Marina", path: "a/B.cs", line: 3, body: "Falta um\nteste aqui.", replies: 0, lastNote: 1, webUrl: "u" };
const build = (over: Partial<Build>): Build => ({ provider: "jenkins", config: "j", name: "Core", id: "1", number: "984", ci: "failed", webUrl: "b", revision: SHA, statusText: "2 testes", ...over });
const review = (over: Partial<ReviewItem> = {}) => ({ id: "r", iid: 42, title: "ME.PRO PI-1 - Cobrança", author: "ana", projectName: "loja", localProjectIds: ["p"], url: "u", revision: "v", done: false, cardMatch: { state: "none", keys: [] }, works: [], ...over }) as ReviewItem;

function rows(s: Session, change: ChangeRequest | null, more: { state?: ChangeState; builds?: BuildState } = {}) {
  const state = more.state ?? { cr: change };
  return changeRows({
    sessions: [s], states: { [s.id]: state }, builds: more.builds ? { [s.id]: more.builds } : {},
    stepsOf: (x) => deliverySteps({ session: x, state, builds: more.builds, qa: false }),
  });
}
const row = (...args: Parameters<typeof rows>) => rows(...args)[0];

describe("lista de MRs", () => {
  it("só entra tarefa com MR; fechado sem merge fica fora", () => {
    expect(rows(session("a"), null)).toEqual([]);
    expect(rows(session("a"), cr({ state: "closed" }))).toEqual([]);
  });

  it("comentário a resolver precisa de você e mostra quem falou", () => {
    expect(row(session("a"), cr({ threads: [thread] }))).toMatchObject({
      group: "you", ref: "!7", build: { text: "Passou" }, review: { text: "1 comentário", tone: "talk" }, said: "Marina: Falta um teste aqui.", action: { id: "review", label: "Ver comentários" },
    });
  });

  it("aprovado com o merge preso no revisor espera os outros, sem botão de merge", () => {
    expect(row(session("a"), cr({ review: "approved", approvedBy: ["Marina"], blocker: "discussions", threads: [] }))).toMatchObject({ group: "others", action: null, review: { text: "Com o revisor", tone: "calm" } });
  });

  it("build com falha diz qual e o que falhou", () => {
    const r = row(session("a"), cr(), { builds: { builds: [build({})], error: null } });
    expect(r).toMatchObject({ group: "you", build: { text: "Falhou", tone: "danger" }, review: { text: "Esperando" }, said: "Core #984: 2 testes", action: { label: "Ver o erro" } });
  });

  it("aprovado com CI em dia: o merge é no GitLab, com um clique seu", () => {
    expect(row(session("a"), cr({ review: "approved", approvedBy: ["marina"] }))).toMatchObject({
      group: "you", review: { text: "Aprovado", tone: "success" }, said: "Aprovado por marina", action: { id: "merge", label: "Fazer merge no GitLab" },
    });
  });

  it("conflito aparece na frase, mesmo com a revisão esperando", () => {
    expect(row(session("a"), cr({ conflict: true }))).toMatchObject({ group: "you", said: "Conflito com develop", action: { label: "Ver conflito" } });
  });

  it("pedido do agente também precisa de você", () => {
    expect(row(session("a", { status: "input" }), cr())).toMatchObject({ group: "you", action: { id: "agent", label: "Responder" } });
  });

  it("esperando revisão, rascunho, CI rodando e correção em curso são dos outros", () => {
    expect(row(session("a"), cr())).toMatchObject({ group: "others", review: { text: "Esperando" }, action: null, said: "" });
    expect(row(session("a"), cr({ draft: true }))).toMatchObject({ group: "others", review: { text: "Rascunho" } });
    expect(row(session("a"), cr({ ci: "running" }))).toMatchObject({ group: "others", build: { text: "Rodando", tone: "working" } });
    expect(row(session("a", { status: "working", feedback: { key: "comments:7:1", at: 1 } }), cr({ threads: [thread] }))).toMatchObject({ group: "others", review: { text: "Ajustando" }, action: null });
  });

  it("falha nova com o agente ocupado em outra coisa continua sendo sua", () => {
    expect(row(session("a", { status: "working" }), cr({ ci: "failed" }))).toMatchObject({ group: "you", action: { label: "Ver o erro" } });
  });

  it("MR de outra pessoa, visto por uma tarefa, não pede nada", () => {
    expect(row(session("a"), null, { state: { cr: cr({ review: "approved", threads: [thread] }), readOnly: true } })).toMatchObject({ group: "others", action: null });
  });

  it("mergeado não tem ação", () => {
    expect(row(session("a"), cr({ state: "merged" }))).toMatchObject({ group: "merged", build: { text: "Passou" }, review: { text: "Mergeado" }, action: null });
  });

  it("sem CI não inventa resultado", () => {
    expect(row(session("a"), cr({ ci: "none" })).build).toMatchObject({ text: "Sem CI", tone: "calm" });
  });

  it("pedido de colega mostra o estado da sua revisão", () => {
    expect(requestCell(review())).toEqual({ tone: "talk", icon: "review", text: "Com você" });
    expect(requestCell(review({ stale: true }))).toMatchObject({ tone: "talk", text: "Desatualizado" });
    expect(requestCell(review({ done: true, myApproval: "present" }))).toMatchObject({ tone: "success", text: "Aprovado por você" });
  });

  it("precisa de você segue a ordem da fila; a contagem da lateral deixa de fora os mergeados", () => {
    const list = changeRows({
      sessions: [session("a"), session("b"), session("c")], builds: {},
      states: { a: { cr: cr({ ci: "failed" }) }, b: { cr: cr({ threads: [thread] }) }, c: { cr: cr({ state: "merged" }) } },
      stepsOf: (s) => deliverySteps({ session: s, state: { a: { cr: cr({ ci: "failed" }) }, b: { cr: cr({ threads: [thread] }) }, c: { cr: cr({ state: "merged" }) } }[s.id as "a"], qa: false }),
      decisions: [{ sessionId: "b", since: 5 }, { sessionId: "a", since: 9 }] as never,
    });
    expect(list.map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(list[0].since).toBe(5);
    expect(countOpen(list, [review(), review({ id: "z", done: true })])).toBe(3);
    expect(MR_GROUPS.map(([id]) => id)).toEqual(["you", "review", "others", "merged"]);
  });

  it("tira do título o prefixo do ME.PRO, que já está na coluna do card", () => {
    expect(requestTitle("ME.PRO PI-6034 - Validar o nível")).toBe("Validar o nível");
    expect(requestTitle("Validar o nível")).toBe("Validar o nível");
  });
});

describe("requestSteps", () => {
  const of = (over: object, qa = true) => requestSteps({ iid: 42, done: false, stale: false, revision: "v1", myApproval: "absent", ...over } as unknown as ReviewItem, qa);
  const states = (steps: ReturnType<typeof of>) => steps.map((s) => `${s.label} ${s.state}`);

  it("para em Revisão enquanto o pedido está com a pessoa, sem inventar o CI que o app não lê", () => {
    const steps = of({});
    expect(states(steps)).toEqual(["Código done", "MR !42 done", "Revisão you", "Merge todo", "QA todo"]);
    expect(steps[2]).toMatchObject({ tone: "talk", hint: "Com você" });
  });
  it("sem card do ME.PRO não tem QA", () => expect(states(of({}, false))).not.toContain("QA todo"));
  it("passa para o merge quando a aprovação consta no GitLab ou a revisão foi concluída aqui", () => {
    expect(states(of({ myApproval: "present" }))).toEqual(["Código done", "MR !42 done", "Revisão done", "Merge now", "QA todo"]);
    expect(of({ done: true })[2]).toMatchObject({ state: "done", hint: "Concluído aqui" });
  });
  it("pedido desatualizado não diz que é a vez da pessoa", () => expect(of({ stale: true })[2]).toMatchObject({ state: "now", hint: "Desatualizado" }));
});

describe("crTrack", () => {
  const track = (more: Partial<ChangeRequest>, builds?: BuildState, merge?: Partial<Step>) => crTrack(cr(more), builds, merge && ({ id: "merge", label: "Merge", state: "todo", ...merge } as Step));
  const seen = (...args: Parameters<typeof track>) => track(...args).map((x) => `${x.label}:${x.state}${x.count ? `:${x.count}` : ""}`);

  it("CI, Comentários, Aprovação e Merge, sempre os quatro e nessa ordem", () => {
    expect(seen({})).toEqual(["CI:done", "Comentários:todo", "Aprovação:todo", "Merge:todo"]);
    expect(seen({ ci: "running", comments: 3 })).toEqual(["CI:run", "Comentários:seen:3", "Aprovação:todo", "Merge:todo"]);
    expect(seen({ ci: "failed", threads: [thread, thread], comments: 5, review: "changes" })).toEqual(["CI:fail", "Comentários:talk:2", "Aprovação:talk", "Merge:todo"]);
    expect(seen({ review: "approved", approvedBy: ["marina"] }, undefined, { state: "now", hint: "Pronto para merge" })).toEqual(["CI:done", "Comentários:todo", "Aprovação:done", "Merge:now"]);
    expect(seen({ conflict: true }, undefined, { state: "you", tone: "attention", hint: "Conflito" })[3]).toBe("Merge:warn");
  });

  it("a dica diz por extenso o que o ponto resume", () => {
    const tips = (more: Partial<ChangeRequest>) => track(more).map((x) => x.tip);
    expect(tips({ approvedBy: ["marina", "rafa"], review: "approved", comments: 1 })).toEqual(["CI passou", "1 comentário", "Aprovado por marina, rafa", "Ainda não"]);
    expect(tips({ ci: "none", draft: true, threads: [thread], comments: 4 })).toEqual(["Sem CI neste MR", "1 comentário a resolver, 4 no total", "Rascunho, ainda sem aprovação", "Ainda não"]);
  });

  it("os builds de fora entram no CI: vale o pior, e o ponto abre o build dele", () => {
    const [ci] = track({ ci: "passed" }, { builds: [build({ provider: "teamcity", name: "API", webUrl: "tc" }), build({ config: "k", ci: "passed", webUrl: "jk" })], error: null });
    expect(ci).toMatchObject({ state: "fail", url: "tc", tip: "CI passou. TeamCity falhou (API #984: 2 testes). Jenkins passou (Core #984: 2 testes)" });
    // O resultado de outro commit não vale para este.
    expect(track({ ci: "passed" }, { builds: [build({ revision: "b".repeat(40) })], error: null })[0]).toMatchObject({ state: "todo", tip: expect.stringContaining("Jenkins aguardando") });
  });

  it("depois do merge não há mais o que acompanhar", () => expect(seen({ state: "merged" })).toEqual([]));
});
