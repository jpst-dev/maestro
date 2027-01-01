import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "./diagnostics";
import { keepReads, keptStore, needsRead, writeCard } from "./kept";

vi.mock("./diagnostics", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.mocked(invoke).mockReset());

describe("o que a página deixou aberto", () => {
  it("vale para quem abrir a página depois, inclusive a leitura que terminou com ela fechada", () => {
    const store = keptStore();
    expect(store.first("aberto", () => null)).toBeNull();
    const before = vi.fn();
    const leave = store.subscribe(before);
    store.set("aberto", "PF-1");
    leave();
    // A página saiu da tela e a leitura terminou.
    store.set<string>("aberto", (was) => `${was}!`);
    expect(before).toHaveBeenCalledTimes(1);
    expect(store.first("aberto", () => null)).toBe("PF-1!");
  });
});

describe("leituras guardadas", () => {
  it("abrir de novo não lê; vencido, lê", async () => {
    let now = 0, n = 0;
    const kept = keepReads<number>(100, () => now);
    const read = async () => ++n;
    expect([await kept.get("a", read), await kept.get("a", read), await kept.get("b", read)]).toEqual([1, 1, 2]);
    now = 100;
    expect(await kept.get("a", read)).toBe(3);
  });

  it("falha e resposta sem valor não ficam", async () => {
    const kept = keepReads<string[] | null>(100, () => 0);
    await expect(kept.get("a", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await kept.get("a", async () => null)).toBeNull();
    expect(await kept.get("a", async () => ["Code Review"])).toEqual(["Code Review"]);
  });

  it("depois de limpar, a leitura antiga que falha não apaga a nova", async () => {
    const kept = keepReads<string>(100, () => 0);
    let fail = (_: Error) => {};
    const old = kept.get("a", () => new Promise((_, no) => { fail = no; }));
    kept.clear();
    await kept.get("a", async () => "novo");
    fail(new Error("x"));
    await expect(old).rejects.toThrow("x");
    expect(await kept.get("a", async () => "outra")).toBe("novo");
  });
});

describe("card aberto de novo", () => {
  it("lido há menos de um minuto não é lido outra vez", () => {
    expect(needsRead("PF-1", undefined, 0)).toBe(true);
    expect(needsRead("PF-1", { at: 1000, whole: true }, 60_999)).toBe(false);
    expect(needsRead("PF-1", { at: 1000, whole: true }, 61_000)).toBe(true);
    // Faltou uma parte: tenta de novo.
    expect(needsRead("PF-1", { at: 1000, whole: false }, 1001)).toBe(true);
  });

  it("a resposta de outra conta não invalida o mesmo card da conexão nova", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("ok");
    const at = Date.now() - 1;
    await writeCard("mepro_edit_card", { key: "PF-8" }, () => false);
    expect(needsRead("PF-8", { at, whole: true }, at + 2)).toBe(false);
  });

  it("depois de gravar, lê, mesmo sem resposta do ME.PRO", async () => {
    vi.useFakeTimers({ now: 5000 });
    vi.mocked(invoke).mockResolvedValueOnce("ok").mockRejectedValueOnce(new Error("504"));
    expect(await writeCard("mepro_link", { key: "PF-2", other: "PF-3" })).toBe("ok");
    await expect(writeCard("mepro_comment", { key: "PF-4" })).rejects.toThrow("504");
    vi.useRealTimers();
    for (const key of ["PF-2", "PF-3", "PF-4"]) expect(needsRead(key, { at: 4999, whole: true }, 5001)).toBe(true);
    // A leitura que começou depois já traz a mudança.
    expect(needsRead("PF-2", { at: 5000, whole: true }, 5001)).toBe(false);
    expect(needsRead("PF-9", { at: 4999, whole: true }, 5001)).toBe(false);
  });
});
