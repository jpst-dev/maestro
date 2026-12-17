import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { loadSettings, saveSessions } from "./storage";

const disk = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: async () => disk }));
const tab: Session = { id: "s", projectId: "p", status: "finished", title: "s", branch: "topic", cwd: "x" };

beforeEach(() => vi.resetAllMocks());

describe("gravações das sessões", () => {
  it("a gravação lenta nunca sobrescreve uma reserva mais recente", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const writes: string[] = [];
    disk.set.mockImplementation(async (_key, [s]) => {
      if (s.title === "anterior") await wait;
      writes.push(s.title);
    });
    const earlier = saveSessions([{ ...tab, title: "anterior" }]);
    const later = saveSessions([{ ...tab, title: "reserva" }], true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([earlier, later]);
    expect(writes).toEqual(["anterior", "reserva"]);
    expect(disk.save).toHaveBeenCalledOnce();
  });

  it("informa erro de gravação sem inutilizar a fila", async () => {
    disk.save.mockRejectedValueOnce(new Error("disco"));
    await expect(saveSessions([tab], true)).rejects.toThrow("disco");
    await expect(saveSessions([tab], true)).resolves.toBeUndefined();
    expect(disk.save).toHaveBeenCalledTimes(2);
  });
});

it("migra configurações anteriores aos perfis e respeita exclusões", async () => {
  disk.get.mockResolvedValueOnce({}).mockResolvedValueOnce({ agentProfiles: [] });
  expect((await loadSettings()).agentProfiles).toHaveLength(4);
  expect((await loadSettings()).agentProfiles).toEqual([]);
});

describe("modo de retorno", () => {
  it("começa por clique nas duas edições", async () => {
    expect((await loadSettings()).feedbackMode).toBe("button");
  });
  it.each(["button", "auto", "off"])("preserva a escolha %s ao atualizar", async (feedbackMode) => {
    disk.get.mockResolvedValue({ feedbackMode });
    expect((await loadSettings()).feedbackMode).toBe(feedbackMode);
  });
});
