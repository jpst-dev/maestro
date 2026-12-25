import { describe, expect, it, vi } from "vitest";
import { canEdit, plainText, saveField, sortSprints, valueOf } from "./cardEdit";
import type { CardPage } from "./cardPage";

const page = (over: Partial<CardPage> = {}, card: Partial<CardPage["card"]> = {}): CardPage => ({
  card: { key: "PF-1", titulo: "Frete", descricao: "Texto", responsavelNome: "Ana", ...card } as CardPage["card"], version: 7, can: null, mentions: [],
  fields: { reporter: null, sprint: "[OM] Sprint 1", team: "OM" }, comments: null, files: null, links: null, dev: null, ...over,
});

describe("canEdit", () => {
  it("vale o que o ME.PRO diz que a pessoa pode mudar", () => {
    const can = { title: false, description: false, assignee: true, sprint: false, files: true };
    expect(canEdit(page({ can }))).toEqual(can);
  });
  it("sem saber das permissões, deixa tentar: quem responde é o ME.PRO", () => {
    expect(canEdit(page()).title).toBe(true);
  });
  it("sem a versão do card não edita, mas anexa; sem o card, nada", () => {
    expect(canEdit(page({ version: null }))).toEqual({ title: false, description: false, assignee: false, sprint: false, files: true });
    expect(Object.values(canEdit(undefined))).not.toContain(true);
  });
  it("sprint que não deu para ler não pode ser trocada às cegas", () => {
    expect(canEdit(page({ fields: null })).sprint).toBe(false);
  });
});

describe("saveField", () => {
  const title = { field: "title" as const, value: "Frete novo", from: "Frete", version: 7 };
  it("grava com a versão lida e confere lendo o card de novo", async () => {
    const send = vi.fn(async () => null);
    expect(await saveField(title, send, async () => page({ version: 8 }, { titulo: "Frete novo" }))).toEqual({ notice: null });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(7);
  });
  it("mudaram outra coisa no card: grava com a versão nova", async () => {
    const send = vi.fn(async (_: number): Promise<string | null> => null).mockRejectedValueOnce("conflict");
    const read = vi.fn(async () => page({ version: 8 }, { titulo: "Frete novo" })).mockResolvedValueOnce(page({ version: 8 }));
    expect(await saveField(title, send, read)).toEqual({ notice: null });
    expect(send.mock.calls).toEqual([[7], [8]]);
  });
  it("mudaram o mesmo campo: não grava por cima e devolve como está agora", async () => {
    const now = page({ version: 8 }, { titulo: "Outro título" });
    const send = vi.fn(async () => { throw "conflict"; });
    expect(await saveField(title, send, async () => now)).toEqual({ clash: now });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("se o card já está como a pessoa queria, não grava de novo", async () => {
    const send = vi.fn(async () => { throw "conflict"; });
    expect(await saveField(title, send, async () => page({ version: 8 }, { titulo: "Frete novo" }))).toEqual({ notice: null });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("não tenta mais de duas vezes, nem sem conseguir ler o card", async () => {
    const send = vi.fn(async () => { throw "conflict"; });
    await expect(saveField(title, send, async () => page({ version: 8 }))).rejects.toThrow(/Tente de novo/);
    expect(send).toHaveBeenCalledTimes(2);
    await expect(saveField(title, send, async () => null)).rejects.toThrow(/não consegui ler/i);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it("outro erro sobe como veio, sem repetir", async () => {
    const send = vi.fn(async () => { throw "ME.PRO: não"; });
    await expect(saveField(title, send, async () => page())).rejects.toBe("ME.PRO: não");
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("aceito pelo ME.PRO mas sem efeito é dito", async () => {
    const assignee = { field: "assignee" as const, value: "Caio", from: "Ana", version: 7 };
    expect((await saveField(assignee, async () => null, async () => page())).notice).toBe("O ME.PRO aceitou, mas o responsável continua Ana.");
    expect((await saveField(assignee, async () => null, async () => page({}, { responsavelNome: "Caio Lima" }))).notice).toBe("O ME.PRO pôs Caio Lima como responsável.");
    expect((await saveField(assignee, async () => "Um aviso.", async () => page({}, { responsavelNome: "Caio" }))).notice).toBe("Um aviso.");
    const sprint = { field: "sprint" as const, value: "[OM] Sprint 2", from: "[OM] Sprint 1", version: 7 };
    expect((await saveField(sprint, async () => null, async () => page())).notice).toBe("O ME.PRO aceitou, mas a sprint continua [OM] Sprint 1.");
    // Sem conseguir conferir, só diz que não conferiu.
    expect((await saveField(sprint, async () => null, async () => null)).notice).toMatch(/não consegui ler/i);
  });
  it("texto que o ME.PRO só arrumou conta como gravado", async () => {
    const text = { field: "description" as const, value: "Um\nDois\n", from: "Texto", version: 7 };
    expect(await saveField(text, async () => null, async () => page({}, { descricao: "Um\r\nDois" }))).toEqual({ notice: null });
  });
});

it("valueOf: o que está no card hoje", () => {
  expect([valueOf(page(), "title"), valueOf(page(), "description"), valueOf(page(), "assignee"), valueOf(page(), "sprint")]).toEqual(["Frete", "Texto", "Ana", "[OM] Sprint 1"]);
  expect(valueOf(page({ fields: null }, { responsavelNome: null }), "assignee")).toBe("");
});

it("sortSprints: as do mesmo time primeiro, da mais nova para a mais antiga", () => {
  const all = ["[Fiscal] Sprint 9", "[OM] Sprint 2", "Sprint solta", "[OM] Sprint 10"];
  expect(sortSprints(all, "[OM] Sprint 2", null)).toEqual(["[OM] Sprint 10", "[OM] Sprint 2", "[Fiscal] Sprint 9", "Sprint solta"]);
  expect(sortSprints(all, null, "Fiscal")[0]).toBe("[Fiscal] Sprint 9");
});

it("plainText: pessoas e cards citados aparecem pelo nome", () => {
  const mentions = [{ token: "[~pessoa:7]", name: "@Ana" }, { token: "[~card:PF-9]", name: "PF-9" }];
  expect(plainText("Falar com [~pessoa:7] e [~pessoa:7] sobre [~card:PF-9]", mentions)).toBe("Falar com @Ana e @Ana sobre PF-9");
});
