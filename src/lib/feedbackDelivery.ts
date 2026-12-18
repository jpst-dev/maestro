import { agentPaste } from "./chat";
import type { Session } from "../types";
import { transferGuard } from "./grant";

export type DeliveryRequest = {
  id: string;
  key: string;
  origin: "auto" | "manual" | "pdd";
};

export type DeliveryResult = "sent" | "busy" | "cancelled" | "failed" | "uncertain";

export type DeliveryDeps = {
  prepare: () => Promise<string>;
  valid: () => boolean;
  write: (data: string) => Promise<unknown>;
  enter: () => Promise<unknown>;
  reserve?: () => Promise<void>;
  finish?: (result: DeliveryResult) => Promise<void>;
};

// Clique, automático e PDD disputam o mesmo terminal, mesmo com chaves diferentes.
const active = new Map<string, { interrupted: boolean }>();

export function noteUserInput(id: string) {
  const delivery = active.get(id);
  if (delivery) delivery.interrupted = true;
}

export function noteTerminalData(id: string, data: string) {
  // O xterm também emite dados quando a aba ganha ou perde o foco.
  if (data !== "\x1b[I" && data !== "\x1b[O") noteUserInput(id);
}

async function attempt(deps: DeliveryDeps, valid: () => boolean): Promise<DeliveryResult> {
  let writing = false;
  try {
    if (!valid()) return "cancelled";
    const data = await deps.prepare();
    if (!valid()) return "cancelled";
    if (deps.reserve) {
      await deps.reserve();
      if (!valid()) return "cancelled";
    }

    // Uma rejeição do PTY pode ocorrer depois de aceitar parte do texto.
    writing = true;
    await deps.write(agentPaste(data));
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    if (!valid()) return "uncertain";
    await deps.enter();
    return "sent";
  } catch {
    return writing ? "uncertain" : "failed";
  }
}

/** A mensagem MCP disputa o mesmo terminal com os avisos. Não consome o limite de correções. */
export function deliverDelegation(fromId: string, id: string, text: string, current: () => Session[], blocked: () => boolean, write: DeliveryDeps["write"]) {
  const valid = transferGuard(fromId, id, current());
  return deliverFeedback({ id, origin: "mcp" }, {
    prepare: async () => text,
    valid: () => !blocked() && valid(current()),
    write,
    enter: () => write("\r"),
  });
}

export async function deliverFeedback({ id }: DeliveryRequest | { id: string; origin: "mcp" }, deps: DeliveryDeps): Promise<DeliveryResult> {
  if (active.has(id)) return "busy";
  const delivery = { interrupted: false };
  active.set(id, delivery);
  try {
    const result = await attempt(deps, () => !delivery.interrupted && deps.valid());
    try {
      await deps.finish?.(result);
      return result;
    } catch {
      return result === "sent" || result === "uncertain" ? "uncertain" : "failed";
    }
  } finally {
    active.delete(id);
  }
}
