import { describe, expect, it } from "vitest";
import type { Project, Session } from "../types";
import type { Build, BuildState, ChangeRequest, ChangeState } from "./board";
import type { Step } from "./deliverySteps";
import { changeRows, crTrack, mainTab, MR_GROUPS, countOpen, requestCell, requestSteps, requestTitle, type LooseMr } from "./mrList";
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

const projects = [{ id: "p", name: "loja-web" }] as Project[];
function rows(s: Session, change: ChangeRequest | null, more: { state?: ChangeState; builds?: BuildState; loose?: LooseMr[] } = {}) {
  return changeRows({ sessions: [s], states: { [s.id]: more.state ?? { cr: change } }, builds: more.builds ? { [s.id]: more.builds } : {}, projects, loose: more.loose });
}
const row = (...args: Parameters<typeof rows>) => rows(...args)[0];

describe("lista de MRs", () => {
  it("só entra tarefa com MR; fechado sem merge fica fora", () => {
    expect(rows(session("a"), null)).toEqual([]);
    expect(rows(session("a"), cr({ state: "closed" }))).toEqual([]);
  });

  it("comentário a resolver volta para você e mostra quem falou", () => {
    expect(row(session("a"), cr({ threads: [thread], reviewers: ["Paula"] }))).toMatchObject({
      group: "back", ref: "!7", repo: "loja-web", ci: { text: "Passou" }, review: { who: "Paula", more: [], said: "Falta revisar" },
      talk: { text: "1 pendente", tone: "talk", said: "Marina: Falta um teste aqui." }, brief: { tone: "talk", text: "1 comentário" },
    });
    expect(row(session("a"), cr({ threads: [thread, { ...thread, id: "u" }] })).talk.text).toBe("2 pendentes");
  });

  it("aprovado com o merge preso no revisor espera", () => {
    expect(row(session("a"), cr({ review: "approved", approvedBy: ["Marina"], blocker: "discussions", threads: [] }))).toMatchObject({ group: "waiting", review: { who: "Marina", said: "Aprovou" }, talk: { text: "Com o revisor", tone: "calm" } });
  });

  it("build com falha diz qual e leva a ele", () => {
    expect(row(session("a"), cr(), { builds: { builds: [build({})], error: null } })).toMatchObject({
      group: "back", ci: { text: "Falhou", tone: "danger", said: "Jenkins #984" }, review: { who: "Sem revisor", said: "" }, brief: { tone: "danger", text: "Build falhou" },
    });
  });

  it("aprovado com CI em dia está pronto", () => {
    expect(row(session("a"), cr({ review: "approved", approvedBy: ["Marina", "Rafa"] }))).toMatchObject({
      group: "ready", review: { who: "Marina", more: ["Rafa"], said: "Aprovaram", tone: "success" }, talk: { text: "Nenhum" }, brief: { tone: "success", text: "Pronto para merge" },
    });
  });

  it("conflito volta para você, mesmo com a revisão esperando", () => {
    expect(row(session("a"), cr({ conflict: true }))).toMatchObject({ group: "back", brief: { text: "Conflito", tone: "attention" } });
  });

  it("o que o Claude pede na conversa não muda o MR: isso é de Precisa de você", () => {
    expect(row(session("a", { status: "input" }), cr())).toMatchObject({ group: "waiting", brief: { text: "Esperando revisão" } });
    expect(row(session("a", { status: "error" }), cr({ review: "approved" }))).toMatchObject({ group: "ready" });
  });

  it("esperando revisão, rascunho, CI rodando e correção em curso: nada a fazer agora", () => {
    expect(row(session("a"), cr({ comments: 2 }))).toMatchObject({ group: "waiting", talk: { text: "2 comentários", tone: "calm", said: "" } });
    expect(row(session("a"), cr({ draft: true }))).toMatchObject({ group: "waiting", review: { who: "Sem revisor", said: "Rascunho" }, brief: { text: "Rascunho" } });
    expect(row(session("a"), cr({ ci: "running" }))).toMatchObject({ group: "waiting", ci: { text: "Rodando", tone: "working" }, brief: { text: "CI rodando", tone: "working" } });
    expect(row(session("a", { status: "working", feedback: { key: "comments:7:1", at: 1 } }), cr({ threads: [thread] }))).toMatchObject({ group: "waiting", talk: { text: "Corrigindo" } });
  });

  it("falha nova com o agente ocupado em outra coisa continua sendo sua", () => {
    expect(row(session("a", { status: "working" }), cr({ ci: "failed" }))).toMatchObject({ group: "back", ci: { text: "Falhou" } });
  });

  it("MR de outra pessoa, visto por uma tarefa, não pede nada", () => {
    expect(row(session("a"), null, { state: { cr: cr({ review: "approved", threads: [thread] }), readOnly: true } })).toMatchObject({ group: "waiting", mine: false });
  });

  it("mergeado diz onde entrou", () => {
    expect(row(session("a"), cr({ state: "merged" }))).toMatchObject({ group: "merged", brief: { text: "Entrou em develop" } });
  });

  it("sem CI não inventa resultado", () => {
    expect(row(session("a"), cr({ ci: "none" })).ci).toMatchObject({ text: "Sem CI", tone: "calm" });
  });

  it("MR seu sem tarefa entra na lista; o que já tem tarefa não se repete", () => {
    const own = (number: number, project: string, localProjectId: string | null) => ({ localProjectId, change: cr({ number, gitlab: { role: "self", project } as never }) });
    const list = rows(session("a"), cr({ gitlab: { role: "self", project: "g/loja" } as never }), { loose: [own(7, "G/loja", "p"), own(7, "g/outro", null), own(9, "g/loja", "p")] });
    expect(list.map((r) => [r.id, r.repo, r.projectId, !!r.session])).toEqual([["a", "loja-web", "p", true], ["mr:g/outro!7", "outro", null, false], ["mr:g/loja!9", "loja-web", "p", false]]);
  });

  it("pedido de colega mostra o estado da sua revisão", () => {
    expect(requestCell(review())).toEqual({ tone: "talk", icon: "review", text: "Com você" });
    expect(requestCell(review({ stale: true }))).toMatchObject({ tone: "talk", text: "Desatualizado" });
    expect(requestCell(review({ done: true, myApproval: "present" }))).toMatchObject({ tone: "success", text: "Aprovado por você" });
  });

  it("a ordem é a dos grupos e, no grupo, o que mudou por último; a lateral deixa de fora os mergeados", () => {
    const at = (updatedAt: string, over: Partial<ChangeRequest>) => ({ cr: cr({ updatedAt, ...over }) });
    const list = changeRows({
      sessions: ["a", "b", "c", "d"].map((id) => session(id)), builds: {}, projects,
      states: { a: at("2026-01-01T10:00:00Z", { ci: "failed" }), b: at("2026-01-02T10:00:00Z", { threads: [thread] }), c: at("2026-01-03T10:00:00Z", { state: "merged" }), d: at("2026-01-01T10:00:00Z", { review: "approved" }) },
    });
    expect(list.map((r) => r.id)).toEqual(["b", "a", "d", "c"]);
    expect(list[0].changedAt).toBe(Date.parse("2026-01-02T10:00:00Z"));
    expect(countOpen(list, [review(), review({ id: "z", done: true })])).toBe(4);
    expect(MR_GROUPS.map((g) => [g.id, g.name])).toEqual([["back", "Ajustes pendentes"], ["review", "Para revisar"], ["ready", "Prontos para merge"], ["waiting", "Aguardando"], ["merged", "Mergeados"]]);
  });

  it("abre na parte que pede ação: conversa, depois conflito, depois CI", () => {
    const tab = (over: Partial<ChangeRequest>) => mainTab(row(session("a"), cr(over)));
    expect(tab({ threads: [thread] })).toBe("talk");
    expect(tab({ threads: [thread], ci: "failed", conflict: true })).toBe("talk");
    expect(tab({ ci: "failed", conflict: true })).toBe("details");
    expect(tab({ ci: "failed" })).toBe("runs");
    expect(tab({ review: "approved" })).toBe("details");
    expect(tab({ state: "merged", ci: "failed" })).toBe("details");
    expect(mainTab(row(session("a"), cr(), { builds: { builds: [build({})], error: null } }))).toBe("runs");
    // Com o agente corrigindo, a pendência continua sendo o assunto.
    expect(mainTab(row(session("a", { status: "working", feedback: { key: "comments:7:1", at: 1 } }), cr({ threads: [thread] })))).toBe("talk");
  });

  it("onde o app não lê as partes do MR, abre nos Detalhes", () => {
    expect(mainTab(row(session("a"), cr({ provider: "github", gitlab: undefined, ci: "failed" })))).toBe("details");
    expect(mainTab(row(session("a"), null, { state: { cr: cr({ threads: [thread] }), readOnly: true } }))).toBe("details");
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
    expect(track({}).map(p => p.id)).toEqual(["ci", "comments", "approval", "merge"]);
    expect(track({ state: "closed" })).toEqual([]);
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
