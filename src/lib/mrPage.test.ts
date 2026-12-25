import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest } from "./board";
import { deliverySteps } from "./deliverySteps";
import { diffCount, mergeBox, snippet, type MrPage, type Talk } from "./mrPage";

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
    expect(lines(b)).toEqual(["fail CI falhou", "talk 2 conversas abertas", "todo Falta aprovação"]);
    expect(b.lines.map((l) => l.said)).toEqual([undefined, "Marina e Rafa esperam você", "Marina e Paula ainda não aprovaram"]);
    expect(b).toMatchObject({ ready: false, why: "Libera quando o CI passar, as conversas forem resolvidas e alguém aprovar." });
  });
  it("conta também a conversa que você já respondeu e o revisor não fechou", () => {
    const change = cr({ threads: [thread] });
    const steps = deliverySteps({ session: { id: "s", status: "idle" } as Session, state: { cr: change }, qa: false });
    expect(mergeBox(change, undefined, steps, 2).lines[1]).toMatchObject({ title: "2 conversas abertas", said: "Marina espera você" });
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
const talk = (over: Partial<Talk>): Talk => ({ id: "t", path: "a.cs", line: 4, side: "new", resolvable: true, resolved: false, notes: [], webUrl: "u", ...over });

describe("trecho comentado", () => {
  it("mostra a linha e as três de antes, do lado certo do diff", () => {
    expect(snippet(diff, talk({}))?.lines.map((l) => l.text)).toEqual(["dois", "três", "velho", "novo"]);
    expect(snippet(diff, talk({ side: "old" }))?.lines.map((l) => l.text)).toEqual(["um", "dois", "três", "velho"]);
  });
  it("sem a linha nesta versão, não mostra um trecho parecido", () => {
    expect(snippet(diff, talk({ line: 99 }))).toBeNull();
    expect(snippet(diff, talk({ path: null }))).toBeNull();
    expect(snippet(null, talk({}))).toBeNull();
  });
  it("conta as linhas só com o diff inteiro", () => {
    expect(diffCount(diff)).toEqual({ added: 1, removed: 1 });
    expect(diffCount({ ...diff!, omitted: ["b.cs"] })).toBeNull();
    expect(diffCount(null)).toBeNull();
  });
});
