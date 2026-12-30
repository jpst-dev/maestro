import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import { cardStatus, type Build, type BuildState, type ChangeRequest, type ChangeState } from "./board";
import type { MeproCard } from "./mepro";
import { currentStep, deliverySteps, stepDetail, type Step, type StepId } from "./deliverySteps";

const SHA = "a".repeat(40);
const session = (over: Partial<Session> = {}): Session => ({ id: "1", title: "A", projectId: "p", cwd: "x", branch: "b", status: "idle", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "github", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: SHA,
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", ...over,
});
const build = (ci: Build["ci"], over: Partial<Build> = {}): Build => ({ provider: "jenkins", config: "j", name: "j", id: "1", number: "1", ci, webUrl: "b", revision: SHA, statusText: null, ...over });
const card = (status: string, statusCategoria = "in_progress"): MeproCard => ({ key: "PI-1", titulo: "t", tipo: null, status, statusCategoria, responsavelNome: null, paiKey: null, macro: "PI", profundidade: "tarefa", raizKey: null });

type Over = { s?: Partial<Session>; cr?: ChangeRequest | null; state?: ChangeState; builds?: BuildState; card?: MeproCard; qa?: boolean };
const run = (o: Over = {}) => deliverySteps({ session: session(o.s), state: o.state ?? (o.cr === undefined ? undefined : { cr: o.cr }), builds: o.builds, card: o.card, qa: o.qa ?? true });
/** "code:done mr:now …", sem as etapas que ainda não chegaram. */
const line = (o: Over = {}) => run(o).filter((s) => s.state !== "todo").map((s) => `${s.id}:${s.state}`).join(" ");
const step = (o: Over, id: StepId) => run(o).find((s) => s.id === id)!;

describe("linha do tempo da entrega", () => {
  it("marks the opinion without hiding an existing blocker", () => {
    const input = { session: session({ status: "working" }), state: undefined, qa: false, opinion: true };
    expect(currentStep(deliverySteps(input))).toMatchObject({ state: "you", tone: "attention", hint: "Pede opinião" });
    const blocked = deliverySteps({ ...input, state: { cr: cr({ ci: "failed", blocker: "discussions" }) } });
    expect(currentStep(blocked)?.id).toBe("ci");
    expect(blocked.filter(s => s.state === "you").map(s => s.id)).toEqual(["ci", "review"]);
  });
  it("tem as seis etapas em ordem, e QA só para quem tem card do ME.PRO", () => {
    expect(run().map((s) => s.label)).toEqual(["Código", "MR", "CI", "Revisão", "Merge", "QA"]);
    expect(run({ qa: false }).map((s) => s.id)).toEqual(["code", "mr", "ci", "review", "merge"]);
  });

  it("chama de PR no GitHub e de MR no GitLab, com o número quando existe", () => {
    expect(step({ cr: cr() }, "mr").label).toBe("PR #7");
    expect(step({ cr: cr({ provider: "gitlab", number: 418, gitlab: { role: "self" } as never }) }, "mr").label).toBe("MR !418");
    expect(deliverySteps({ session: session(), state: undefined, qa: false, request: "PR" })[1].label).toBe("PR");
  });

  it("sem MR, a etapa é o código e segue o agente", () => {
    expect(line()).toBe("code:now");
    expect(line({ s: { status: "working" } })).toBe("code:run");
    expect(line({ s: { status: "input" } })).toBe("code:you");
    expect(step({ s: { status: "error", error: "Limite" } }, "code")).toMatchObject({ state: "you", tone: "danger", hint: "Limite" });
    // Terminou é novidade, não pedido.
    expect(line({ s: { status: "finished", unseen: true } })).toBe("code:now");
  });

  it("um MR fechado sem merge volta para o código", () => {
    expect(line({ cr: cr({ state: "closed" }) })).toBe("code:now");
  });

  it("com o MR aberto, espera o CI antes da revisão", () => {
    expect(line({ cr: cr({ ci: "running" }) })).toBe("code:done mr:done ci:run");
    expect(line({ cr: cr() })).toBe("code:done mr:done ci:done review:now");
    expect(line({ cr: cr({ ci: "none" }) })).toBe("code:done mr:done review:now");
    expect(line({ cr: cr({ draft: true }) })).toBe("code:done mr:now ci:done");
  });

  it("junta os builds do commit atual ao CI do MR", () => {
    expect(line({ cr: cr({ ci: "none" }), builds: { builds: [build("running")], error: null } })).toBe("code:done mr:done ci:run");
    expect(step({ cr: cr(), builds: { builds: [build("failed")], error: null } }, "ci")).toMatchObject({ state: "you", tone: "danger", hint: "Build falhou" });
    expect(step({ cr: cr(), builds: { builds: [build("passed", { revision: "b".repeat(40) })], error: null } }, "ci")).toMatchObject({ state: "now", hint: "Aguardando build atual" });
  });

  it("aprovado, mas preso por uma regra do GitLab, diz o que falta em vez de pronto", () => {
    const held = (blocker: string, over: Partial<ChangeRequest> = {}) => currentStep(run({ cr: cr({ review: "approved", approvedBy: ["Marina"], blocker, ...over }) }));
    expect(held("ci", { ci: "none" })).toMatchObject({ id: "ci", state: "now", hint: "Falta o pipeline" });
    expect(held("approval")).toMatchObject({ id: "review", state: "now", hint: "Falta outra aprovação" });
    expect(held("rule")).toMatchObject({ id: "merge", state: "now", hint: "O GitLab segura o merge" });
    // Enquanto falta a revisão, é ela que se espera.
    expect(currentStep(run({ cr: cr({ ci: "none", blocker: "ci" }) }))).toMatchObject({ id: "review", hint: "Esperando revisão" });
  });

  it("aprovado, mas com o merge preso no revisor, ainda não está pronto", () => {
    const held = { cr: cr({ review: "approved", approvedBy: ["Marina"], blocker: "discussions", threads: [] }) };
    expect(step(held, "review")).toMatchObject({ state: "now", hint: "Revisor precisa resolver" });
    expect(step(held, "merge").state).toBe("todo");
    expect(cardStatus(session(), held.cr).label).toBe("Revisor precisa resolver");
    expect(step({ cr: cr({ ...held.cr, blocker: null }) }, "merge")).toMatchObject({ state: "now", hint: "Pronto para merge" });
  });

  it("CI, comentários e conflito pedem a pessoa, cada um na sua etapa", () => {
    expect(step({ cr: cr({ ci: "failed" }) }, "ci")).toMatchObject({ state: "you", tone: "danger", hint: "CI falhou" });
    expect(step({ cr: cr({ review: "changes" }) }, "review")).toMatchObject({ state: "you", tone: "talk", hint: "Mudanças pedidas" });
    const threads = [{ id: "a", author: "Ana", path: null, line: null, body: "", replies: 0, lastNote: 3, webUrl: "" }];
    expect(step({ cr: cr({ threads }) }, "review")).toMatchObject({ state: "you", tone: "talk", hint: "1 comentário a resolver" });
    expect(step({ cr: cr({ conflict: true, review: "approved" }) }, "merge")).toMatchObject({ state: "you", tone: "attention", hint: "Conflito" });
    expect(step({ cr: cr({ blocker: "rebase" }) }, "merge")).toMatchObject({ state: "you", hint: "Precisa de rebase" });
  });

  it("com o agente já corrigindo, a etapa anda em vez de pedir a pessoa", () => {
    expect(step({ cr: cr({ ci: "failed" }), s: { status: "working", feedback: { key: `ci:7:${SHA}`, at: 1 } } }, "ci")).toMatchObject({ state: "run", hint: "Corrigindo CI" });
    expect(step({ cr: cr({ review: "changes" }), s: { status: "working", feedback: { key: `changes:7:${SHA}`, at: 1 } } }, "review").state).toBe("run");
  });

  it("um pedido do agente com o MR aberto aparece na etapa em que a tarefa está", () => {
    const steps = run({ cr: cr(), s: { status: "input" } });
    expect(currentStep(steps)).toMatchObject({ id: "review", state: "you", tone: "attention", hint: "Precisa de você" });
  });

  it("aprovado espera o merge; mergeado passa ao QA ou termina", () => {
    expect(line({ cr: cr({ review: "approved" }) })).toBe("code:done mr:done ci:done review:done merge:now");
    expect(line({ cr: cr({ review: "approved", ci: "running" }) })).toBe("code:done mr:done ci:run review:done");
    expect(line({ cr: cr({ state: "merged" }), qa: false })).toBe("code:done mr:done ci:done review:done merge:done");
    expect(step({ cr: cr({ state: "merged" }), card: card("Ready for Testing") }, "qa")).toMatchObject({ state: "now", hint: "Ready for Testing" });
    expect(step({ cr: cr({ state: "merged" }), card: card("Concluído", "done") }, "qa").state).toBe("done");
  });

  it("card concluído sem merge não pinta o QA", () => {
    expect(line({ card: card("Concluído", "done") })).toBe("code:now");
  });

  it("volta do QA pede a pessoa na etapa do QA, até o agente tratar", () => {
    const mepro = { key: "PI-1", status: "Return QA", category: null, returns: 1, back: "qa" as const };
    expect(step({ cr: cr({ state: "merged" }), s: { mepro } }, "qa")).toMatchObject({ state: "you", tone: "danger", hint: "Voltou do QA" });
    expect(step({ cr: cr({ state: "merged" }), s: { mepro, status: "working", feedback: { key: "mepro:PI-1:1", at: 1 } } }, "qa")).toMatchObject({ state: "run", hint: "Tratando o retorno" });
  });

  it("MR de outra pessoa mostra o andamento sem pedir nada", () => {
    const other = cr({ provider: "gitlab", review: "changes", ci: "failed", conflict: true, gitlab: { role: "other" } as never });
    expect(run({ cr: other }).some((s) => s.state === "you")).toBe(false);
    expect(run({ state: { cr: cr({ ci: "failed" }), readOnly: true } }).some((s) => s.state === "you")).toBe(false);
  });

  it("a etapa atual é a que pede a pessoa, senão a última que anda", () => {
    expect(currentStep(run({ cr: cr({ ci: "failed", review: "approved" }) }))?.id).toBe("ci");
    expect(currentStep(run({ cr: cr() }))?.id).toBe("review");
    expect(currentStep(run({ cr: cr({ state: "merged" }), qa: false }))).toBeNull();
  });
});

it("o detalhe da etapa cabe em poucas palavras", () => {
  const step = (over: Partial<Step>) => ({ id: "ci", label: "CI", state: "todo", ...over }) as Step;
  expect(stepDetail(step({}))).toBe("–");
  expect(stepDetail(step({ id: "mr", label: "MR" }))).toBe("Ainda não");
  expect(stepDetail(step({ state: "done" }))).toBe("Passou");
  expect(stepDetail(step({ id: "review", state: "done", hint: "Aprovado por Ana, Bia" }))).toBe("Aprovado");
  expect(stepDetail(step({ state: "you", hint: "CI falhou" }))).toBe("CI falhou");
  expect(stepDetail(step({ id: "code", state: "you", hint: "Precisa de você" }), { added: 13, removed: 3 })).toBe("+13 −3");
  expect(stepDetail(step({ id: "code", state: "run" }))).toBe("Trabalhando");
});
