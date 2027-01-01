import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { Build, BuildState, ChangeRequest, ChangeState } from "./board";
import { deliverySteps } from "./deliverySteps";
import { changeRows } from "./mrList";
import { contextOf, diffCount, lineTarget, mergeBox, splitNotes, type MrPage, type Talk } from "./mrPage";

const cr = (over: Partial<ChangeRequest> = {}): ChangeRequest => ({
  provider: "gitlab", number: 7, title: "t", state: "open", draft: false, webUrl: "u", targetBranch: "develop", headSha: "a".repeat(40),
  conflict: false, blocker: null, review: "pending", approvedBy: [], comments: 0, ci: "passed", gitlab: { role: "self" } as never, ...over,
});
const thread = { id: "t", author: "Marina", path: null, line: null, body: "x", replies: 0, lastNote: 1, webUrl: "u" };
const box = (over: Partial<ChangeRequest>) => {
  const change = cr(over);
  return mergeBox(change, undefined, deliverySteps({ session: { id: "s", status: "idle" } as Session, state: { cr: change }, qa: false }));
};
const lines = (b: ReturnType<typeof box>) => b.lines.map((l) => `${l.state} ${l.title}`);

describe("quadro do merge", () => {
  it("diz o que falta e quando libera", () => {
    const b = box({ ci: "failed", threads: [thread, { ...thread, id: "u", author: "Rafa" }], reviewers: ["Marina", "Paula"] });
    expect(lines(b)).toEqual(["fail CI falhou", "talk 2 conversas esperam você", "todo Falta aprovação"]);
    expect(b.lines.map((l) => l.said)).toEqual([undefined, "De Marina e Rafa", "Marina e Paula ainda não aprovaram"]);
    expect(b).toMatchObject({ ready: false, why: "Libera quando o CI passar, as conversas forem resolvidas e alguém aprovar." });
  });
  it("a conversa que você já respondeu aparece à parte: o número é o mesmo da aba", () => {
    const change = cr({ threads: [thread] });
    const steps = deliverySteps({ session: { id: "s", status: "idle" } as Session, state: { cr: change }, qa: false });
    expect(mergeBox(change, undefined, steps, 2).lines[1]).toMatchObject({ title: "1 conversa espera você", said: "De Marina. Mais 1 espera o revisor." });
  });
  it("pronto: tudo em dia e o merge liberado", () => {
    const b = box({ review: "approved", approvedBy: ["Marina"], threads: [] });
    expect(lines(b)).toEqual(["done CI passou", "todo Nenhuma conversa aberta", "done Aprovado"]);
    expect(b.lines[2].said).toBe("Marina");
    expect(b).toMatchObject({ ready: true, why: "" });
  });
  it("sem as conversas lidas, como no GitHub, não diz que não há nenhuma", () => {
    expect(lines(box({ provider: "github", comments: 2 }))[1]).toBe("todo 2 comentários");
    expect(lines(box({ provider: "github" }))[1]).toBe("todo Sem comentários");
  });
  it("não repete no detalhe o que o título já diz", () => {
    const change = cr({ ci: "passed" });
    const builds = { builds: [{ provider: "teamcity" as const, config: "k", name: "API", id: "1", number: "9", ci: "passed" as const, webUrl: "u", revision: change.headSha, statusText: null }], error: null };
    expect(mergeBox(change, builds, []).lines[0]).toMatchObject({ title: "CI passou", said: "TeamCity passou (API #9)" });
  });
  it("conflito, rascunho e conversa presa no revisor também seguram", () => {
    expect(lines(box({ conflict: true }))).toContain("warn Conflito com develop");
    expect(box({ conflict: true, review: "approved" }).why).toBe("Libera quando o conflito for resolvido.");
    expect(box({ draft: true, review: "approved" }).why).toBe("Libera quando ele sair de rascunho.");
    expect(box({ blocker: "ci", ci: "none", review: "approved" })).toMatchObject({ ready: false, why: "Libera quando o pipeline que o projeto exige passar." });
    expect(box({ blocker: "ci", ci: "running", review: "approved" }).why).toBe("Libera quando o CI terminar.");
    expect(box({ blocker: "approval", review: "approved" })).toMatchObject({ ready: false, why: "Libera quando mais alguém aprovar." });
    expect(box({ blocker: "approval" }).why).toBe("Libera quando alguém aprovar.");
    expect(box({ blocker: "rule", review: "approved" })).toMatchObject({ ready: false, why: "Libera quando a regra que segura o merge no GitLab for cumprida." });
    expect(box({ blocker: "discussions", threads: [], review: "approved" }).why).toBe("Libera quando o revisor fechar a conversa.");
    expect(lines(box({ review: "changes" }))[2]).toBe("talk Mudanças pedidas");
  });
});

const lineOf = (old: number | null, now: number | null, text: string) => ({ old, new: now, text });
const diff: MrPage["diff"] = { omitted: [], files: [{ oldPath: "a.cs", newPath: "a.cs", reason: null, lines: [lineOf(1, 1, "um"), lineOf(2, 2, "dois"), lineOf(3, 3, "três"), lineOf(4, null, "velho"), lineOf(null, 4, "novo"), lineOf(5, 5, "fim")] }] };
const talk = (over: Partial<Talk>): Talk => ({ id: "t", path: "a.cs", line: 4, side: "new", resolvable: true, resolved: false, lastNoteVersion: null, notes: [], webUrl: "u", ...over });

describe("linha comentada", () => {
  it("aponta a linha, do lado certo do diff", () => {
    expect(lineTarget(diff, talk({}))).toEqual({ oldPath: "a.cs", newPath: "a.cs", side: "new", line: 4 });
    expect(lineTarget(diff, talk({ side: "old" }))).toEqual({ oldPath: "a.cs", newPath: "a.cs", side: "old", line: 4 });
  });
  it("sem a linha nesta versão, não aponta outra", () => {
    expect(lineTarget(diff, talk({ line: 99 }))).toBeNull();
    expect(lineTarget(diff, talk({ line: null }))).toBeNull();
    expect(lineTarget(diff, talk({ path: null }))).toBeNull();
    expect(lineTarget(null, talk({}))).toBeNull();
  });
  it("conta as linhas só com o diff inteiro", () => {
    expect(diffCount(diff)).toEqual({ added: 1, removed: 1 });
    expect(diffCount({ ...diff!, omitted: ["b.cs"] })).toBeNull();
    expect(diffCount(null)).toBeNull();
  });
});

describe("linha de contexto", () => {
  const seen = (over: Partial<ChangeRequest>, { session = {}, builds, state }: { session?: Partial<Session>; builds?: BuildState; state?: Partial<ChangeState> } = {}) => {
    const s = { id: "s", title: "s", projectId: "p", cwd: "x", status: "idle", ...session } as Session;
    const [row] = changeRows({ sessions: [s], states: { s: { cr: cr(over), ...state } as ChangeState }, builds: builds ? { s: builds } : {}, projects: [] });
    return contextOf(row, builds);
  };
  const build = (over: Partial<Build>): BuildState => ({ error: null, builds: [{ provider: "teamcity", config: "j", name: "Core", id: "1", number: "981", ci: "failed", webUrl: "b", revision: "a".repeat(40), statusText: "2 testes falharam", ...over }] });

  it("o CI diz o que o build disse e leva aos Pipelines", () => {
    expect(seen({}, { builds: build({}) })[0]).toEqual({ id: "ci", tone: "danger", text: "2 testes falharam", tab: "runs" });
    expect(seen({}, { builds: build({ statusText: null }) })[0].text).toBe("CI falhou");
    expect(seen({ ci: "failed" })[0].text).toBe("CI falhou");
    expect(seen({ ci: "running" })[0]).toEqual({ id: "ci", tone: "working", text: "CI rodando", tab: "runs" });
  });
  it("conflito, correção em curso e aprovação", () => {
    expect(seen({ conflict: true }).map((x) => x.text)).toEqual(["Conflito com develop", "Falta aprovação"]);
    const fixing = { status: "working" as const, feedback: { key: "comments:7:1", at: 1 } };
    expect(seen({ threads: [thread] }, { session: fixing }).map((x) => x.text)).toEqual(["Claude corrigindo", "Falta aprovação"]);
    expect(seen({ threads: [thread] }, { session: { ...fixing, agent: "codex" } })[0].text).toBe("Codex corrigindo");
    expect(seen({ review: "changes" })[0]).toEqual({ id: "approval", tone: "talk", text: "Mudanças pedidas", tab: "details" });
  });
  it("pronto ou mergeado não tem o que avisar", () => {
    expect(seen({ review: "approved" })).toEqual([]);
    expect(seen({ state: "merged", ci: "failed" })).toEqual([]);
  });
  it("sem as partes do MR para abrir, só informa", () => {
    expect(seen({ provider: "github", gitlab: undefined, ci: "failed" }).every((x) => !x.tab)).toBe(true);
  });
});

it("recolhe só as falas até a última resposta da pessoa", () => {
  const split = (who: string) => {
    const { earlier, recent } = splitNotes({ notes: [...who].map((x, i) => ({ id: i + 1, author: x, mine: x === "m", body: "", at: "" })) });
    return [earlier, recent].map((all) => all.map((n) => n.id));
  };
  expect(split("a")).toEqual([[], []]);
  expect(split("ab")).toEqual([[], [2]]);
  expect(split("am")).toEqual([[2], []]);
  expect(split("amab")).toEqual([[2], [3, 4]]);
  expect(split("abmam")).toEqual([[2, 3, 4, 5], []]);
  expect(split("ma")).toEqual([[], [2]]);
});
