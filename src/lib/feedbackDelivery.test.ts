import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import type { FeedbackMode } from "./feedback";
import { deliverDelegation, deliverFeedback, forgetDraft, noteTerminalData, noteUserInput, NotSent, typeLine, type DeliveryDeps, type DeliveryRequest, type DeliveryResult } from "./feedbackDelivery";
import { grantFor, grantStamp } from "./grant";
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
  afterEach(() => { forgetDraft("a"); vi.useRealTimers(); });

  it.each([false, true])("blocks unknown screen before paste or Enter (after paste %s)", async (after) => {
    const { bytes, deps } = terminal();
    const result = deliverDelegation("m", "a", "test", () => [{ ...start, id: "m" }, start],
      () => false, deps.write, () => after && !bytes.length ? false : null);
    await vi.runAllTimersAsync();
    expect(await result).toBe(after ? "uncertain" : "cancelled");
    expect(bytes).toHaveLength(after ? 1 : 0);
  });

  it("treats an agent refusal before paste as safe, and after paste as uncertain", async () => {
    for (const after of [false, true]) {
      const bytes: string[] = [];
      const result = deliverDelegation("m", "a", "test", () => [{ ...start, id: "m" }, start], () => false, async data => {
        if (!after || bytes.length) throw "Agente indisponível. Confira o terminal.";
        bytes.push(data);
      }, () => !!bytes.length);
      await vi.runAllTimersAsync();
      expect(await result).toBe(after ? "uncertain" : "cancelled");
    }
  });

  it("refuses MCP delivery without a screen reader", async () => {
    const { bytes, deps } = terminal();
    const result = deliverDelegation("m", "a", "test", () => [{ ...start, id: "m" }, start], () => false, deps.write);
    await vi.runAllTimersAsync();
    expect(await result).toBe("cancelled");
    expect(bytes).toHaveLength(0);
  });

  it("a key pressed during the final MCP check prevents Enter", async () => {
    const { bytes, deps } = terminal();
    const confirmation = gate();
    const check = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(() => confirmation.wait);
    const sessions = [{ ...start, id: "m" }, start];
    const result = deliverDelegation("m", "a", "texto", () => sessions, () => false, deps.write, () => !!bytes.length, check);
    await vi.advanceTimersByTimeAsync(150);
    expect(bytes).toEqual([pasted]);
    expect(check).toHaveBeenCalledTimes(2);
    noteUserInput("a");
    confirmation.release();
    expect(await result).toBe("uncertain");
    expect(bytes).toEqual([pasted]);
  });

  it.each(["revogar", "reabrir", "aprovação", "normal"])("mensagem delegada entre texto e Enter · %s", async (change) => {
    const { bytes, deps } = terminal();
    const sender: Session = { ...start, id: "m", kind: "maestro", work: { kind: "pdd", key: "T-1" },
      grant: { coordinator: "m", items: ["code"], at: 1 } };
    let sessions = [sender, { ...start, work: sender.work }];
    sessions = sessions.map(s => ({ ...s, grantApplied: grantStamp(grantFor(s, sessions)) }));
    let screen: string[] = [];
    const result = deliverDelegation("m", "a", "texto", () => sessions, () => hasTrustCue(screen), deps.write, () => !!bytes.length);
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

  it.each([["write", "cancelled", []], ["enter", "uncertain", [pasted]]] as const)("pausa que chega em %s: %s", async (step, expected, sent) => {
    const { bytes, results, deps } = terminal();
    deps[step] = async () => { throw "pausado"; };
    deps.refused = (error) => error === "pausado";
    const sending = deliverFeedback(request, deps);
    await vi.advanceTimersByTimeAsync(150);
    // Recusado antes de escrever, nada chegou ao terminal. Entre o texto e o Enter, a pessoa confere.
    expect(await sending).toBe(expected);
    expect(results).toEqual([expected]);
    expect(bytes).toEqual(sent);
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

describe("rascunho no terminal", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { forgetDraft("a"); vi.useRealTimers(); });

  const type = async (...keys: string[]) => {
    for (const key of keys) noteTerminalData("a", key);
    await vi.advanceTimersByTimeAsync(1000);
  };
  const deliver = async (screen?: boolean | null) => {
    const { bytes, results, deps } = terminal();
    const sending = deliverFeedback(request, { ...deps, screenDraft: () => screen ?? null });
    await vi.advanceTimersByTimeAsync(150);
    return { result: await sending, bytes, results };
  };

  it.each(["auto", "manual", "pdd"] as const)("aviso %s não escreve sobre texto digitado sem Enter", async (origin) => {
    await type("a", "p", "ague");
    const { bytes, deps } = terminal();
    const prepare = vi.fn(deps.prepare);
    expect(await deliverFeedback({ ...request, origin }, { ...deps, prepare })).toBe("draft");
    expect(prepare).not.toHaveBeenCalled();
    expect(bytes).toEqual([]);
  });

  it("send_to_session não escreve sobre texto digitado sem Enter", async () => {
    await type("apague a tabela ");
    const write = vi.fn(async () => {});
    expect(await deliverDelegation("m", "a", "texto", () => [{ ...start, id: "m" }, start], () => false, write)).toBe("draft");
    expect(write).not.toHaveBeenCalled();
  });

  it("um aviso recusado pelo rascunho não gasta tentativa nem marca falha", async () => {
    await type("abc");
    let session = start;
    const save = vi.fn(async () => {});
    const send = () => feedbackTransaction({ id: "a", key: "ci:1:A", origin: "auto" }, {
      current: () => session, mode: () => "auto", save, update: (fn) => { session = fn(session); }, valid: () => true,
      prepare: async () => "x", write: async () => {}, enter: async () => {},
    });
    expect(await send()).toBe("draft");
    expect(session).toBe(start);
    expect(save).not.toHaveBeenCalled();
    await type("\r");
    const again = send();
    await vi.advanceTimersByTimeAsync(150);
    expect(await again).toBe("sent");
  });

  it.each([["Enter", ["abc", "\r"]], ["Ctrl+C", ["abc", "\x03"]]])("libera depois de %s", async (_, keys) => {
    await type(...keys);
    expect((await deliver()).result).toBe("sent");
  });

  it.each([["barra e Enter", ["abc\\", "\r"]], ["Alt+Enter", ["abc", "\x1b\r"]], ["colagem com quebra", ["\x1b[200~a\rb\x1b[201~"]]])(
    "%s só quebra a linha: o rascunho continua", async (_, keys) => {
      await type(...keys);
      expect((await deliver()).result).toBe("draft");
    });

  it.each(["\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[24;80R", "\x1b[?2026;2$y", "\x1b]11;rgb:0f0f/0f0f/1212\x1b\\", "\x1b[<0;10;5M", "\x1b[I", "\x1b[O"])(
    "resposta automática do terminal %j não é rascunho", async (data) => {
      await type(data);
      expect((await deliver()).result).toBe("sent");
    });

  it("a tela decide: caixa vazia libera e texto recuperado pelo Claude bloqueia", async () => {
    await type("abc", "\x7f", "\x7f", "\x7f");
    expect((await deliver(false)).result).toBe("sent");
    forgetDraft("a");
    expect((await deliver(true)).result).toBe("draft");
  });

  it("não confia na caixa vazia logo após uma tecla, que pode não ter aparecido", async () => {
    noteTerminalData("a", "x");
    expect(await deliverFeedback(request, { ...terminal().deps, screenDraft: () => false })).toBe("draft");
  });
});

describe("typeLine", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("com o Claude encerrado não escreve nada no shell", async () => {
    const write = vi.fn(async () => {});
    await expect(typeLine("a", "dir; del x", { exited: () => true, blocked: () => false, write })).rejects.toThrow("não está rodando");
    expect(write).not.toHaveBeenCalled();
  });

  it("omite o Enter se o Claude sair ou pedir permissão durante o envio", async () => {
    for (const reason of ["exited", "blocked"]) {
      const bytes: string[] = [];
      let now = "";
      const sending = typeLine("a", "oi", { exited: () => now === "exited", blocked: () => now === "blocked", write: async (d) => bytes.push(d) });
      const failed = expect(sending).rejects.toThrow();
      now = reason;
      await vi.advanceTimersByTimeAsync(150);
      await failed;
      expect(bytes).toEqual(["oi"]);
    }
  });

  it("diz quando nada chegou ao terminal, para o texto voltar ao campo", async () => {
    const send = (over: Partial<Parameters<typeof typeLine>[2]>) => typeLine("a", "oi", { exited: () => false, blocked: () => false, write: async () => {}, ...over }).then(() => null, (e) => e);
    expect(await send({ exited: () => true })).toBeInstanceOf(NotSent);
    expect(await send({ blocked: () => true })).toBeInstanceOf(NotSent);
    const refused = await send({ write: async () => { throw "sessão não encontrada"; } });
    expect(refused).toBeInstanceOf(NotSent);
    expect(refused.message).toContain("sessão não encontrada");
    // O texto já está na linha do terminal: devolver ao campo faria mandar duas vezes.
    let n = 0;
    const late = send({ write: async () => { if (n++) throw "caiu"; } });
    await vi.advanceTimersByTimeAsync(150);
    expect(await late).not.toBeInstanceOf(NotSent);
  });

  it("com o Claude aberto manda o texto e depois o Enter", async () => {
    const bytes: string[] = [];
    const sending = typeLine("a", "oi", { exited: () => false, blocked: () => false, write: async (d) => bytes.push(d) });
    await vi.advanceTimersByTimeAsync(150);
    await sending;
    expect(bytes).toEqual(["oi", "\r"]);
  });
});
