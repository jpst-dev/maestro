import { Children, isValidElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { ask } from "@tauri-apps/plugin-dialog";
import { installQuestion, installUpdate, useUpdate } from "../lib/update";
import { useNow } from "../lib/useNow";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "../types";
import { StatusBar } from "./StatusBar";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("../lib/useNow", () => ({ useNow: vi.fn() }));
vi.mock("../lib/update", async (original) => ({
  ...await original<typeof import("../lib/update")>(),
  useUpdate: vi.fn(),
  installUpdate: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useUpdate).mockReturnValue({ kind: "idle" });
});

const s = (id: string, more: Partial<Session> = {}): Session => ({
  id, projectId: "p1", title: id, status: "idle", branch: null, cwd: "/x", statusAt: 1, ...more,
});
const limit = (usedPercentage: number) => ({ usedPercentage, resetsAt: null });
const html = (sessions: Session[]) => renderToStaticMarkup(<StatusBar sessions={sessions} onSettings={() => {}} />);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("mostra o uso e conta somente as sessões trabalhando", () => {
  const usage = { receivedAt: 1, fiveHour: limit(46), sevenDay: limit(92) } as Session["usage"];
  const h = html([s("a", { status: "working", usage }), s("b", { status: "input" })]);
  expect(text(h)).toMatch(/5 h 46% Semana 92%/);
  expect(text(h)).toContain("1 trabalhando");
  expect(h).toContain('data-level="high"');
  expect(h.match(/aria-label="Configurações"/g)).toHaveLength(1);
});

it("mantém Configurações e a contagem zerada sem sessões ou limites", () => {
  const h = html([]);
  expect(h).toContain('aria-label="Configurações"');
  expect(text(h)).toContain("0 trabalhando");
  expect(h).not.toContain("statusbar-usage");
});

it("conta várias sessões e omite o limite sem leitura", () => {
  const usage = { receivedAt: 1, fiveHour: null, sevenDay: limit(73) } as Session["usage"];
  const h = html([s("a", { status: "working" }), s("b", { status: "working" }), s("c", { usage })]);
  expect(text(h)).toContain("2 trabalhando");
  expect(text(h)).not.toContain("5 h");
  expect(text(h)).toContain("Semana 73%");
  expect(h).toContain('aria-label="Limite semanal: 73% usado');
  expect(h).toContain('data-level="warn"');
});

it("acompanha o relógio para renovar os limites sem nova leitura", () => {
  html([s("a", { usage: { receivedAt: 1, fiveHour: limit(94), sevenDay: null } as Session["usage"] })]);
  expect(useNow).toHaveBeenCalled();
});

const info = { current: "0.1.0", version: "0.2.0", notes: "Notas da versão", date: null };

// Com os hooks simulados, exercita o clique real sem abrir um diálogo nativo.
function clickUpdate() {
  const bar = StatusBar({ sessions: [s("a", { status: "working" })], onSettings: () => {} });
  for (const child of Children.toArray(bar.props.children)) {
    if (isValidElement<{ "data-state"?: string; onClick: () => void }>(child) && child.type === "button" && child.props["data-state"]) {
      return child.props.onClick();
    }
  }
  throw new Error("Botão de atualização ausente");
}

it.each([false, true])("só instala a versão disponível após confirmação (%s)", async (confirmed) => {
  vi.mocked(useUpdate).mockReturnValue({ kind: "available", info });
  vi.mocked(ask).mockResolvedValueOnce(confirmed);
  expect(html([])).toContain("Atualizar para 0.2.0");
  await clickUpdate();
  expect(ask).toHaveBeenCalledWith(installQuestion(info, 1), expect.objectContaining({ okLabel: "Atualizar e reiniciar" }));
  expect(installUpdate).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  if (confirmed) expect(installUpdate).toHaveBeenCalledWith(info);
});

it("desabilita a atualização enquanto baixa a versão", () => {
  vi.mocked(useUpdate).mockReturnValue({ kind: "installing", info, pct: 46 });
  const h = html([]);
  expect(h).toMatch(/<button[^>]+data-state="installing"[^>]+disabled/);
  expect(text(h)).toContain("Baixando atualização 46%");
});

it("permite tentar de novo após erro somente com versão e confirmação", async () => {
  vi.mocked(useUpdate).mockReturnValue({ kind: "error", message: "Falha" });
  expect(html([])).not.toContain("statusbar-update");
  vi.mocked(useUpdate).mockReturnValue({ kind: "error", message: "Falha", info });
  expect(text(html([]))).toContain("Atualização falhou");
  vi.mocked(ask).mockResolvedValueOnce(true);
  await clickUpdate();
  expect(ask).toHaveBeenCalledOnce();
  expect(installUpdate).toHaveBeenCalledWith(info);
});
