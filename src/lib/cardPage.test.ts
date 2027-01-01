import { describe, expect, it } from "vitest";
import type { ChangeRequest } from "./board";
import { cardKeyIn, cardTabs, changeLines, devLines, initials, returnOf, sprintName, type Change, type Dev } from "./cardPage";

const dev = (kind: string, over: Partial<Dev> = {}): Dev => ({ kind, project: "g/loja-web", state: "", title: "", url: "https://git/" + kind, at: "", iid: null, place: null, ...over });
const part = (list: Dev[], more = false) => ({ list, more });
const said = (...args: Parameters<typeof devLines>) => devLines(...args).map((l) => `${l.label}: ${l.text}`);

describe("devLines", () => {
  it("branch, MR e trunk, cada um com o nome", () => {
    expect(said(part([dev("branch", { title: "feature/PF-1" }), dev("mr", { iid: 7, state: "merged" }), dev("deploy", { state: "successful", place: "trunk" })]), null, null))
      .toEqual(["Branch: feature/PF-1", "MR: !7 Mergeado", "Trunk: Chegou"]);
  });
  it("sem deploy no trunk, só diz que falta quando leu tudo e o MR já entrou", () => {
    const merged = dev("mr", { iid: 7, state: "merged" });
    expect(said(part([merged, dev("deploy", { state: "successful", place: "qa" })]), null, null)).toContain("Trunk: Ainda não chegou");
    expect(said(part([merged], true), null, null)).toEqual(["MR: !7 Mergeado"]);
    expect(said(part([dev("mr", { iid: 7, state: "opened" })]), null, null)).toEqual(["MR: !7 Aberto"]);
  });
  it("o MR da tarefa daqui aparece à parte e não se repete", () => {
    const own = { webUrl: "https://git/mr" } as ChangeRequest;
    expect(said(part([dev("mr", { iid: 7, state: "opened" }), dev("mr", { iid: 9, state: "closed", url: "https://git/9", project: "g/api" })]), own, "feature/PF-1")).toEqual(["Branch: feature/PF-1", "Outro MR: !9 Fechado"]);
    expect(devLines(part([dev("mr", { iid: 9, project: "g/api", url: "https://git/9" })]), own, null)[0].where).toBe("api");
  });
  it("sem leitura, só a branch da tarefa", () => {
    expect(said(null, null, "feature/PF-1")).toEqual(["Branch: feature/PF-1"]);
    expect(said(null, null, null)).toEqual([]);
  });
});

describe("changeLines", () => {
  const change = (field: string, over: Partial<Change> = {}): Change => ({ field, action: "update", from: "", to: "", author: "Ana", at: "2026-12-24T10:00:00Z", ...over });
  it("diz cada mudança em uma frase", () => {
    expect(changeLines([
      change("status", { from: "To Do", to: "In Development" }), change("assignee", { to: "Rafa" }), change("assignee", { from: "Rafa" }), change("sprint", { to: "Sprint 2" }),
      change("issue"), change("story_points", { to: "3" }), change("campo_novo"),
    ]).map((l) => l.text)).toEqual(["moveu de To Do para In Development", "passou para Rafa", "tirou o responsável", "pôs na sprint Sprint 2", "criou o card", "mudou os pontos para 3", "mudou campo novo"]);
  });
  it("junta as edições seguidas da descrição da mesma pessoa", () => {
    const list = [change("description"), change("description"), change("description", { author: "Rafa" }), change("description")];
    expect(changeLines(list).map((l) => `${l.author} ${l.text}`)).toEqual(["Ana editou a descrição 2 vezes", "Rafa editou a descrição", "Ana editou a descrição"]);
  });
});

it("a sprint sem o time, que tem linha própria", () => {
  expect([sprintName("[Compras] Sprint 2 - Q4/2026"), sprintName("Sprint 24"), sprintName("[Compras]")]).toEqual(["Sprint 2 - Q4/2026", "Sprint 24", "[Compras]"]);
});

it("acha a chave no texto ou no endereço colado", () => {
  expect(cardKeyIn(" pf-12 ")).toBe("PF-12");
  expect(cardKeyIn("https://exemplo/pi-6034?x=1")).toBe("PI-6034");
  expect(cardKeyIn("qualquer coisa")).toBeNull();
});

it("iniciais da primeira e da última palavra", () => {
  expect([initials("Paula Nunes da Costa"), initials("ana"), initials("")]).toEqual(["PC", "A", "?"]);
});

it("a issue do Jira só tem o que o app lê dela", () => {
  expect(cardTabs(true)).toEqual(["summary", "talk", "history", "details"]);
  expect(cardTabs(false)).toEqual(["summary", "details"]);
});

it("o retorno é o comentário mais recente de outra pessoa", () => {
  const said = (author: string, body: string) => ({ author, body, at: "2026-12-30T10:00:00Z" });
  expect(returnOf([said("Ana", "vou ver"), said("Paula", "falhou")], "Ana")?.body).toBe("falhou");
  expect(returnOf([said("Ana", "vou ver")], "Ana")).toBeNull();
  expect(returnOf([said("Paula", "falhou")], null)).toBeNull();
});
