import { beforeEach, describe, expect, it, vi } from "vitest";
import { sameModes } from "./feedback";
import type { Session } from "../types";
import { emptyHistory } from "./sessionHistory";
import { loadHistory, loadProjects, loadSessions, loadSettings, saveSettings, saveHistory, saveSessions } from "./storage";

const disk = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
const historyDisk = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-store", () => ({ load: async (file: string) => (file === "history.json" ? historyDisk : disk) }));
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

it("keeps both global automation modes on the existing settings record", async () => {
  disk.get.mockResolvedValueOnce({ model: "saved" });
  const before = await loadSettings();
  expect([before.feedbackModes, before.meproFlow]).toEqual([sameModes("button"), "ask"]);
  const feedbackModes = { ...before.feedbackModes, ci: "auto" as const };
  await saveSettings({ ...before, feedbackModes, meproFlow: "off" });
  expect(disk.set).toHaveBeenCalledTimes(1);
  disk.get.mockResolvedValueOnce(disk.set.mock.calls[0][1]);
  expect(await loadSettings()).toMatchObject({ feedbackModes, meproFlow: "off", model: "saved" });
});

describe("modo de retorno", () => {
  it("começa por clique nas duas edições", async () => {
    expect((await loadSettings()).feedbackModes).toEqual(sameModes("button"));
  });
  it.each(["button", "auto", "off"] as const)("ao atualizar, cada assunto começa com a escolha antiga %s", async (feedbackMode) => {
    disk.get.mockResolvedValue({ feedbackMode });
    const settings = await loadSettings();
    expect(settings.feedbackModes).toEqual(sameModes(feedbackMode));
    // Uma versão antiga que abrir este arquivo volta a pedir o clique, em vez de reviver a escolha velha.
    expect(settings).not.toHaveProperty("feedbackMode");
  });
  it("a escolha por assunto vence a antiga, e um valor estranho pede o clique", async () => {
    disk.get.mockResolvedValue({ feedbackMode: "auto", feedbackModes: { ci: "off", conflict: "sempre", qa: "button" } });
    expect((await loadSettings()).feedbackModes).toEqual({ comments: "auto", ci: "off", conflict: "button", qa: "button" });
    disk.get.mockResolvedValue({ feedbackMode: "sempre", feedbackModes: null });
    expect((await loadSettings()).feedbackModes).toEqual(sameModes("button"));
  });
});

describe("histórico observado", () => {
  const at = (seq: number) => ({ ...emptyHistory(), seq });

  it("fica num arquivo próprio, fora do workspace.json", async () => {
    historyDisk.get.mockResolvedValue({ version: 1, seq: 4, sessions: {} });
    expect(await loadHistory()).toEqual(at(4));
    expect(historyDisk.get).toHaveBeenCalledWith("history");
    await saveHistory(at(5));
    expect(historyDisk.set).toHaveBeenCalledWith("history", at(5));
    expect(disk.get).not.toHaveBeenCalled();
    expect(disk.set).not.toHaveBeenCalled();
  });

  it("sem a chave começa vazio; ilegível ou de versão mais nova avisa quem chamou", async () => {
    expect(await loadHistory()).toEqual(emptyHistory());
    historyDisk.get.mockResolvedValueOnce({ version: 2 });
    await expect(loadHistory()).rejects.toThrow("versão");
    historyDisk.get.mockRejectedValueOnce(new Error("disco"));
    await expect(loadHistory()).rejects.toThrow("disco");
  });

  it("grava em fila: a gravação lenta nunca passa por cima da mais nova", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const writes: number[] = [];
    historyDisk.set.mockImplementation(async (_key, history) => {
      if (history.seq === 1) await wait;
      writes.push(history.seq);
    });
    const earlier = saveHistory(at(1));
    const later = saveHistory(at(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await Promise.all([earlier, later]);
    expect(writes).toEqual([1, 2]);
  });

  it("disco indisponível informa o erro, não trava a fila e não encosta nas sessões", async () => {
    historyDisk.set.mockRejectedValueOnce(new Error("disco"));
    await expect(saveHistory(at(1))).rejects.toThrow("disco");
    await expect(saveHistory(at(2))).resolves.toBeUndefined();
    await expect(saveSessions([tab], true)).resolves.toBeUndefined();
    expect(disk.set).toHaveBeenCalledWith("sessions", expect.anything());
  });
});

describe("leitura ao abrir", () => {
  it("primeiro uso (nada gravado) abre vazio", async () => {
    disk.get.mockResolvedValue(undefined);
    await expect(loadSessions(["p"])).resolves.toEqual([]);
    await expect(loadProjects()).resolves.toEqual([]);
  });

  it("formato inesperado é erro, não lista vazia (gravar por cima apagaria o original)", async () => {
    disk.get.mockResolvedValue({ s: tab });
    await expect(loadSessions(["p"])).rejects.toThrow('"sessions" está num formato inesperado');
    await expect(loadProjects()).rejects.toThrow('"projects" está num formato inesperado');
    disk.get.mockResolvedValue([1]);
    await expect(loadSettings()).rejects.toThrow('"settings" está num formato inesperado');
  });

  it("falha de leitura chega ao chamador", async () => {
    disk.get.mockRejectedValue(new Error("negado"));
    await expect(loadSessions(["p"])).rejects.toThrow("negado");
  });
});

describe("tema", () => {
  it("instalação antiga abre em Grafite e a escolha volta igual", async () => {
    disk.get.mockResolvedValueOnce({ model: "saved" }).mockResolvedValueOnce({ theme: "cafe" }).mockResolvedValueOnce({ theme: "de-outra-versão" });
    expect((await loadSettings()).theme).toBe("grafite");
    expect((await loadSettings()).theme).toBe("cafe");
    expect((await loadSettings()).theme).toBe("grafite");
  });
});
