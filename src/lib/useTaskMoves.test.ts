import { beforeEach, describe, expect, it, vi } from "vitest";
import { ask } from "@tauri-apps/plugin-dialog";
import { invoke } from "./diagnostics";
import { IN_DEV, WAITING_BUILD, type MeproCard } from "./mepro";
import { moveParent, pickStatus } from "./useTaskMoves";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), message: vi.fn(async () => {}) }));
vi.mock("./diagnostics", () => ({ invoke: vi.fn() }));

const parent: MeproCard = {
  key: "PF-1", status: IN_DEV, statusCategoria: "in_progress", macro: "PF", titulo: "Pai", tipo: "Bug",
  profundidade: "tarefa", responsavelNome: null, paiKey: null, raizKey: null,
};
const task = { ...parent, key: "PF-2", paiKey: parent.key, status: WAITING_BUILD };
const sibling = { ...task, key: "PF-3" };
const run = (cached = true) => moveParent(parent.key, task.key, WAITING_BUILD, 7, async () => true, () => true,
  cached ? { [parent.key]: parent } : {});
const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === cmd);

describe("parent transition", () => {
  let children: MeproCard[];
  beforeEach(() => {
    vi.clearAllMocks();
    children = [task, sibling];
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      expect(args).toMatchObject({ key: parent.key, connection: 7 });
      if (cmd === "mepro_issue") return parent;
      if (cmd === "mepro_children") return children;
      if (cmd === "mepro_transitions") return [WAITING_BUILD];
      if (cmd === "mepro_transition") return WAITING_BUILD;
      throw Error(cmd);
    });
  });

  it.each([true, false])("checks siblings after approval with cached parent = %s", async cached => {
    vi.mocked(ask).mockImplementationOnce(async () => {
      children = [task, { ...sibling, status: IN_DEV }];
      return true;
    });
    await run(cached);
    expect(ask).toHaveBeenCalledOnce();
    expect(calls("mepro_transition")).toHaveLength(0);
  });

  it.each([true, false])("defers only the initial read before asking, cached = %s", async cached => {
    const retry = () => moveParent(parent.key, task.key, WAITING_BUILD, 7, async () => true, () => true,
      cached ? { [parent.key]: parent } : {}, true);
    vi.mocked(invoke).mockRejectedValueOnce("MEPRO_READ_DEFERRED");
    expect(await retry()).toBe("deferred");
    expect(ask).not.toHaveBeenCalled();
    expect(calls("mepro_transition")).toHaveLength(0);
    expect(await retry()).toBeUndefined();
    expect(ask).toHaveBeenCalledOnce();
    expect(calls("mepro_transition")).toHaveLength(1);
  });

  it("does not retry after asking even if a subsequent read is throttled", async () => {
    vi.mocked(ask).mockImplementationOnce(async () => {
      vi.mocked(invoke).mockRejectedValueOnce("Limite de leituras do ME.PRO. Tente em 15 s.");
      return true;
    });
    expect(await moveParent(parent.key, task.key, WAITING_BUILD, 7, async () => true, () => true, {}, true)).toBeUndefined();
    expect(ask).toHaveBeenCalledOnce();
    expect(calls("mepro_transition")).toHaveLength(0);
  });

  it("blocks when a sibling is returned from QA while confirming", async () => {
    vi.mocked(ask).mockImplementationOnce(async () => {
      children = [task, { ...sibling, status: "Return QA" }];
      return true;
    });
    await run();
    expect(calls("mepro_transition")).toHaveLength(0);
  });

  it.each([true, false])("moves once with at most three reads, cached parent = %s", async cached => {
    await run(cached);
    expect(calls("mepro_transition")).toHaveLength(1);
    expect(vi.mocked(invoke).mock.calls.length).toBeLessThanOrEqual(4);
    const { calls: requests, invocationCallOrder } = vi.mocked(invoke).mock;
    expect(requests.slice(-2).map(([name]) => name)).toEqual(["mepro_children", "mepro_transition"]);
    expect(invocationCallOrder[requests.length - 2]).toBeGreaterThan(vi.mocked(ask).mock.invocationCallOrder[0]);
  });

  it("does not offer an advance when a visible sibling is still in development", async () => {
    children = [task, { ...sibling, status: IN_DEV }];
    expect(await run()).toBe("ineligible");
    expect(ask).not.toHaveBeenCalled();
    expect(calls("mepro_transition")).toHaveLength(0);
  });
});

describe("status escolhido pela pessoa", () => {
  const pick = (current = () => true) => pickStatus(task, IN_DEV, 7, current);
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "mepro_transitions" ? [IN_DEV, WAITING_BUILD] : IN_DEV));
  });

  it("confere no servidor o status de partida e move uma vez, sem perguntar de novo", async () => {
    expect(await pick()).toBe(IN_DEV);
    expect(calls("mepro_transitions")).toEqual([["mepro_transitions", { key: task.key, connection: 7, expectedStatus: WAITING_BUILD, polling: false }]]);
    expect(calls("mepro_transition")).toEqual([["mepro_transition", { key: task.key, status: IN_DEV, connection: 7 }]]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("não move se o destino deixou de valer, se a leitura falhou ou se o card mudou no meio", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([WAITING_BUILD]);
    await expect(pick()).rejects.toThrow("não aceita");
    vi.mocked(invoke).mockRejectedValueOnce("ME.PRO respondeu 504");
    await expect(pick()).rejects.toThrow("confirmar");
    await expect(pick(() => false)).rejects.toThrow("mudou");
    expect(calls("mepro_transition")).toHaveLength(0);
  });
});
