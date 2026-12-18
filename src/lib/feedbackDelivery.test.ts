import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import type { FeedbackMode } from "./feedback";
import { deliverDelegation, deliverFeedback, noteTerminalData, noteUserInput, type DeliveryDeps, type DeliveryRequest, type DeliveryResult } from "./feedbackDelivery";
import { hasTrustCue } from "./chat";
import samples from "../../dev/fixtures/claude-code.json";
import { canDispatch, deliveryUpdate, feedbackTransaction } from "./feedbackDispatch";

import { restoreSessions, toSaved } from "./restore";

const request: DeliveryRequest = { id: "a", key: "ci:52:abc", origin: "manual" };
const pasted = "\x1b[200~texto\x1b[201~";
const start: Session = { id: "a", projectId: "p", cwd: "x", branch: "fix", title: "A", status: "finished" };

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

function terminal() {
  const bytes: string[] = [];
  const results: DeliveryResult[] = [];
  const deps: DeliveryDeps = {
    prepare: async () => "texto",
    valid: () => true,
    write: async (text) => bytes.push(text),
    enter: async () => bytes.push("\r"),
    finish: async (result) => { results.push(result); },
  };
  return { bytes, results, deps };
}

describe("deliverFeedback", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(["revogar", "reabrir", "aprovação", "normal"])("mensagem delegada entre texto e Enter · %s", async (change) => {
    const { bytes, deps } = terminal();
    const sender: Session = { ...start, id: "m", kind: "maestro", work: { kind: "pdd", key: "T-1" },
      grant: { coordinator: "m", items: ["code"], at: 1 } };
    let sessions = [sender, { ...start, work: sender.work }];
    let screen: string[] = [];
    const result = deliverDelegation("m", "a", "texto", () => sessions, () => hasTrustCue(screen), deps.write);
    await vi.advanceTimersByTimeAsync(1);
    expect(bytes).toEqual([pasted]);
    if (change === "revogar") sessions = [{ ...sender, grant: null }, sessions[1]];
    if (change === "reabrir") sessions = [sender, { ...sessions[1], restarts: 1 }];
    if (change === "aprovação") screen = samples.trust;
    await vi.runAllTimersAsync();
    expect(await result).toBe(change === "normal" ? "sent" : "uncertain");
    expect(bytes).toEqual(change === "normal" ? [pasted, "\r"] : [pasted]);
  });

  it("deduplica A, limita B/C após reinício e aceita clique em C", async () => {
    let session = start;
    const bytes: string[] = [];
    async function send(key: string, origin: "manual" | "auto" = "auto") {
      const result = feedbackTransaction({ id: start.id, key, origin }, {
        current: () => session, mode: () => "auto", save: async () => {},
        update: (fn) => { session = fn(session); }, valid: () => true,
        prepare: async () => key, write: async (data) => bytes.push(data), enter: async () => bytes.push("\r"),
      });
      await vi.advanceTimersByTimeAsync(150);
      return result;
    }
    expect(await send("ci:1:A")).toBe("sent");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await send("ci:1:A")).toBe("cancelled");
    expect(await send("changes:1:B")).toBe("sent");
    session = { ...restoreSessions(toSaved([session]), ["p"])[0], status: "finished" };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await send("conflict:1:C")).toBe("cancelled");
    expect(await send("conflict:1:C", "manual")).toBe("sent");
    expect(session.automation?.count).toBe(2);
    expect(bytes.filter((value) => value === "\r")).toHaveLength(3);
  });

  it.each([
    ["manual", "manual"],
    ["manual", "auto"],
    ["auto", "manual"],
    ["manual", "pdd"],
    ["pdd", "auto"],
  ] as const)("reserva a sessão antes de preparar (%s seguido de %s)", async (first, second) => {
    const { deps, bytes, results } = terminal();
    const details = gate();
    const sending = deliverFeedback({ ...request, origin: first }, {
      ...deps,
      prepare: async () => { await details.wait; return "detalhes"; },
    });
    const key = second === "pdd" ? "pdd:1" : request.key;
    const unexpected = vi.fn();
    const competing = await deliverFeedback({ ...request, key, origin: second }, {
      valid: unexpected, prepare: unexpected, reserve: unexpected, write: unexpected, enter: unexpected, finish: unexpected,
    });
    expect(competing).toBe("busy");
    expect(unexpected).not.toHaveBeenCalled();
    details.release();
    await vi.advanceTimersByTimeAsync(150);
    expect(await sending).toBe("sent");
    expect(bytes).toEqual(["\x1b[200~detalhes\x1b[201~", "\r"]);
    expect(results).toEqual(["sent"]);
  });

  it("mantém o destino original ao mudar de aba e libera a outra sessão para enviar", async () => {
    const a = terminal();
    const b = terminal();
    const details = gate();
    const sending = deliverFeedback(request, {
      ...a.deps,
      prepare: async () => { await details.wait; return "para A"; },
    });
    noteUserInput("b");
    const other = deliverFeedback({ ...request, id: "b" }, b.deps);
    await vi.advanceTimersByTimeAsync(150);
    expect(await other).toBe("sent");
    expect(b.bytes).toEqual([pasted, "\r"]);
    expect(a.bytes).toEqual([]);
    details.release();
    await vi.advanceTimersByTimeAsync(150);
    expect(await sending).toBe("sent");
    expect(a.bytes).toEqual(["\x1b[200~para A\x1b[201~", "\r"]);
  });

  it.each([
    ["outro destino", { id: "b" }],
    ["sessão encerrada", { status: "exited" }],
    ["novo prompt", { status: "working" }],
    ["modo manual", { mode: "button" }],
    ["novo commit", { key: "ci:52:def" }],
  ] as const)("revalida após buscar os detalhes e cancela antes de reservar se houver %s", async (_, change) => {
    const auto = { ...request, origin: "auto" as const };
    const current: Session & { mode: FeedbackMode; key: string } = { ...start, mode: "auto", key: request.key };
    const { deps, bytes, results } = terminal();
    const details = gate();
    const reserve = vi.fn(async () => {});
    const sending = deliverFeedback(auto, {
      ...deps,
      valid: () => canDispatch(auto, start, current, current.key, current.mode),
      prepare: async () => { await details.wait; return "detalhes"; },
      reserve,
    });
    Object.assign(current, change);
    details.release();
    expect(await sending).toBe("cancelled");
    expect(reserve).not.toHaveBeenCalled();
    expect(bytes).toEqual([]);
    expect(results).toEqual(["cancelled"]);
  });

  it("digitação durante o preparo cancela somente a tentativa em curso", async () => {
    const { deps, bytes } = terminal();
    const sending = deliverFeedback(request, deps);
    noteUserInput(request.id);
    expect(await sending).toBe("cancelled");
    expect(bytes).toEqual([]);
    const retry = deliverFeedback(request, deps);
    await vi.advanceTimersByTimeAsync(150);
    expect(await retry).toBe("sent");
  });

  it("aguarda a persistência da reserva e revalida antes do texto", async () => {
    const { deps, bytes, results } = terminal();
    const pending = gate();
    let allowed = true;
    const sending = deliverFeedback(request, { ...deps, valid: () => allowed, reserve: () => pending.wait });
    await vi.advanceTimersByTimeAsync(0);
    expect(bytes).toEqual([]);
    allowed = false;
    pending.release();
    expect(await sending).toBe("cancelled");
    expect(results).toEqual(["cancelled"]);
    expect(bytes).toEqual([]);
  });

  it.each(["prepare", "reserve"] as const)("falha em %s não escreve e permite nova tentativa", async (step) => {
    const { deps, bytes, results } = terminal();
    const failure = async () => { throw new Error(); };
    expect(await deliverFeedback(request, { ...deps, [step]: failure })).toBe("failed");
    expect(bytes).toEqual([]);
    expect(results).toEqual(["failed"]);
    const retry = deliverFeedback(request, deps);
    await vi.advanceTimersByTimeAsync(150);
    expect(await retry).toBe("sent");
    expect(bytes).toEqual([pasted, "\r"]);
  });

  it("conta os 150 ms após a escrita e só confirma após a resposta ao Enter", async () => {
    const { deps, bytes, results } = terminal();
    const text = gate();
    const enter = gate();
    const sending = deliverFeedback(request, {
      ...deps,
      write: async (data) => { bytes.push(data); await text.wait; },
      enter: async () => { bytes.push("\r"); await enter.wait; },
    });
    await vi.advanceTimersByTimeAsync(200);
    text.release();
    await vi.advanceTimersByTimeAsync(149);
    expect(bytes).toEqual([pasted]);
    await vi.advanceTimersByTimeAsync(1);
    expect(bytes).toEqual([pasted, "\r"]);
    expect(results).toEqual([]);
    enter.release();
    expect(await sending).toBe("sent");
    expect(results).toEqual(["sent"]);
  });

  it.each(["auto", "manual", "pdd"] as const)("envia %s com CRLF como uma única colagem antes do Enter", async (origin) => {
    const { deps, bytes } = terminal();
    const sending = deliverFeedback({ ...request, origin }, {
      ...deps,
      prepare: async () => "CI falhou\r\nlinha 2\r\x1b[201~fim",
    });
    await vi.advanceTimersByTimeAsync(149);
    expect(bytes).toEqual(["\x1b[200~CI falhou\nlinha 2\n[201~fim\x1b[201~"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toBe("sent");
    expect(bytes[1]).toBe("\r");
  });

  it("ignora notificações de foco e perda de foco isoladas durante a espera", async () => {
    const { deps, bytes } = terminal();
    const sending = deliverFeedback(request, deps);
    await vi.advanceTimersByTimeAsync(149);
    noteTerminalData(request.id, "\x1b[O");
    noteTerminalData(request.id, "\x1b[I");
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toBe("sent");
    expect(bytes).toEqual([pasted, "\r"]);
  });

  it.each(["a", "\x1b[Ia", "\x1b[D"])("trata %j como entrada no terminal", async (data) => {
    const { deps, bytes } = terminal();
    const sending = deliverFeedback(request, deps);
    await vi.advanceTimersByTimeAsync(149);
    noteTerminalData(request.id, data);
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toBe("uncertain");
    expect(bytes).toEqual([pasted]);
  });

  it.each(["digitação", "perda de permissão"])("omite o Enter após %s durante a espera", async (reason) => {
    const { deps, bytes, results } = terminal();
    let allowed = true;
    const sending = deliverFeedback(request, { ...deps, valid: () => allowed });
    await vi.advanceTimersByTimeAsync(149);
    if (reason === "digitação") noteUserInput(request.id);
    else allowed = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toBe("uncertain");
    expect(bytes).toEqual([pasted]);
    expect(results).toEqual(["uncertain"]);
  });

  it.each(["write", "enter"] as const)("falha em %s exige revisão antes de repetir", async (step) => {
    const { deps, bytes } = terminal();
    let session = start;
    const failure = async () => { throw new Error(); };
    const sending = deliverFeedback(request, {
      ...deps,
      [step]: failure,
      finish: async (result) => { session = deliveryUpdate(session, request, result, 1); },
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(await sending).toBe("uncertain");
    expect(bytes).toEqual(step === "write" ? [] : [pasted]);
    expect(session.feedback).toBeUndefined();
    const prepare = vi.fn(deps.prepare);
    const auto = { ...request, origin: "auto" as const };
    const retry = deliverFeedback(auto, {
      ...deps, prepare, valid: () => canDispatch(auto, session, session, auto.key, "auto"),
    });
    expect(await retry).toBe("cancelled");
    expect(prepare).not.toHaveBeenCalled();
  });

  it("mantém a sessão ocupada até persistir o resultado, mesmo se a persistência falhar", async () => {
    const { deps, bytes } = terminal();
    const persistence = gate();
    const sending = deliverFeedback(request, {
      ...deps,
      finish: async () => { await persistence.wait; throw new Error(); },
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(bytes).toEqual([pasted, "\r"]);
    expect(await deliverFeedback(request, deps)).toBe("busy");
    persistence.release();
    expect(await sending).toBe("uncertain");
    expect(await deliverFeedback(request, { ...deps, valid: () => false })).toBe("cancelled");
  });
});
