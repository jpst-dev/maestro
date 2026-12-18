import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../types";
import { feedbackTransaction } from "./feedbackDispatch";
import { addRequest, endPermissionWait } from "./permissions";
import { noteUserInput } from "./feedbackDelivery";
import type { Feedback } from "./feedback";
import { restoreSessions, toSaved } from "./restore";

const task: Session = { id: "a", projectId: "p", cwd: "x", title: "A", status: "finished", branch: "fix" };
const ci: Feedback = { key: "ci:1:a", kind: "ci", label: "CI", action: "Pedir correção do CI e push", message: "corrigir" };

function setup() {
  let session = task;
  const events: string[] = [];
  const save = vi.fn(async () => {
    events.push(session.pendingFeedback ? "reserve" : "finish");
  });
  const send = (fb = ci, origin: "manual" | "auto" = "auto") => feedbackTransaction(
    { id: task.id, key: fb.key, origin },
    {
      current: () => session,
      update: (change) => { session = change(session); },
      save,
      mode: () => "auto",
      valid: () => true,
      prepare: async () => fb.message,
      write: async () => events.push("text"),
      enter: async () => events.push("enter"),
    },
  );
  const restart = () => {
    const [restored] = restoreSessions(toSaved([session]), ["p"]);
    session = { ...restored, status: "finished" };
  };
  return { events, save, send, restart, current: () => session };
}

describe("entrega persistente", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("aguarda o terminal quando o hook chega antes do estado de atividade", async () => {
    const { send, events } = setup();
    // O hook foi devolvido ao CLI, mas o último status observado ainda é finished.
    expect(addRequest({ id: 87, session: task.id, toolName: "FutureTool", toolInput: {}, suggestions: null })).toBe(false);
    try {
      const sending = send();
      await vi.advanceTimersByTimeAsync(150);
      expect(await sending).toBe("cancelled");
      expect(events).toEqual([]);
    } finally {
      endPermissionWait(task.id);
    }
  });

  it("duas correções e um terceiro push após reinício escrevem apenas dois pedidos", async () => {
    const { send, restart, events, current } = setup();
    for (const key of ["ci:1:a", "changes:1:b"]) {
      const sending = send({ ...ci, key });
      await vi.advanceTimersByTimeAsync(150);
      expect(await sending).toBe("sent");
      await vi.advanceTimersByTimeAsync(60_000);
    }
    restart();
    expect(await send({ ...ci, key: "conflict:1:c" })).toBe("cancelled");
    expect(current().automation?.count).toBe(2);
    expect(events.filter((e) => e === "text" || e === "enter")).toEqual(["text", "enter", "text", "enter"]);
  });

  it("grava a reserva antes do texto e registra sucesso só após o Enter", async () => {
    const { send, current, events } = setup();
    const sending = send();
    await vi.advanceTimersByTimeAsync(149);
    expect(events).toEqual(["reserve", "text"]);
    expect(current().pendingFeedback).toBe(ci.key);
    expect(current().feedback).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toBe("sent");
    expect(current().pendingFeedback).toBeUndefined();
    expect(current().automation?.count).toBe(1);
    expect(events).toEqual(["reserve", "text", "enter", "finish"]);
    expect(await send()).toBe("cancelled");
  });

  it("disco indisponível impede o texto e libera apenas nova tentativa manual", async () => {
    const { send, current, events, save } = setup();
    save.mockRejectedValueOnce(new Error());
    expect(await send()).toBe("failed");
    expect(current().deliveryIssue).toBe("failed");
    expect(current().pendingFeedback).toBeUndefined();
    expect(await send()).toBe("cancelled");
    expect(events).not.toContain("text");
  });

  it("falha após Enter mantém contador e exige revisão antes de repetir", async () => {
    const { send, current, save } = setup();
    save.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    const sending = send();
    await vi.advanceTimersByTimeAsync(150);
    expect(await sending).toBe("uncertain");
    expect(current().automation?.count).toBe(1);
    expect(current().deliveryIssue).toBe("uncertain");
    expect(await send(ci, "manual")).toBe("cancelled");
  });

  it("intervenção enquanto o disco salva não dispara nova tentativa sobre o rascunho", async () => {
    const { send, current, events, save } = setup();
    save.mockImplementationOnce(async () => noteUserInput(task.id));
    expect(await send()).toBe("cancelled");
    expect(current().pendingFeedback).toBeUndefined();
    expect(current().deliveryIssue).toBe("failed");
    expect(await send()).toBe("cancelled");
    expect(events).not.toContain("text");
  });
});
