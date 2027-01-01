import { agentPaste } from "./chat";
import type { Session } from "../types";
import { transferGuard } from "./grant";
import { PAUSED } from "./automationPause";

export const refusedBeforeWrite = (error: unknown) => error === PAUSED || error === "Agente indisponível. Confira o terminal.";

export type DeliveryRequest = {
  id: string;
  key: string;
  origin: "auto" | "manual" | "pdd";
};

export type DeliveryResult = "sent" | "busy" | "cancelled" | "failed" | "uncertain" | "draft";

export type DeliveryDeps = {
  prepare: () => Promise<string>;
  valid: () => boolean;
  /** A checagem assíncrona vem antes da última conferência local de interrupções. */
  authorize?: () => Promise<void>;
  write: (data: string) => Promise<unknown>;
  enter: () => Promise<unknown>;
  /** O terminal recusou antes de escrever (automações pausadas). */
  refused?: (error: unknown) => boolean;
  reserve?: () => Promise<void>;
  finish?: (result: DeliveryResult) => Promise<void>;
  /** O que a tela mostra na caixa do Claude (`terminalDraft`). `null` = não deu para ler. */
  screenDraft?: () => boolean | null;
  /** Confere a caixa depois da escrita, no lugar de só ver se há texto nela. `valid` diz se ainda vale esperar. */
  written?: (valid: () => boolean) => Promise<boolean>;
};

// Clique, automático e PDD disputam o mesmo terminal, mesmo com chaves diferentes.
type LineInput = { escaped: boolean; manual?: { confirmed: boolean } };
type Delivery = { interrupted: boolean; line?: boolean; input?: LineInput };
const active = new Map<string, Delivery>();

export function noteUserInput(id: string, activityOnly = false) {
  const delivery = active.get(id);
  // Um novo sinal de trabalho interrompe a automação, mas o Chat aceita uma fila.
  if (delivery && !(activityOnly && delivery.line)) delivery.interrupted = true;
}

// Só a confirmação de uma ação manual posterior pode liberar uma escrita incerta.
// O objeto identifica a ocorrência e impede que uma confirmação antiga libere outra.
const pending = new Map<string, LineInput>();

/** Última tecla de cada terminal que pode ter deixado texto sem enviar. */
const typing = new Map<string, { at: number; tail: string }>();

// Foco, mouse e respostas do xterm às consultas do programa: ninguém digitou.
const REPLY = /^(?:\x1b\[(?:[IO]|[?>=]?[\d;]*[cnR]|\?[\d;]*\$y|<[\d;]*[Mm]|M[\s\S]{3})|\x1b[\]P][\s\S]*?(?:\x07|\x1b\\))+$/;

export function noteTerminalData(id: string, data: string) {
  // O xterm também emite dados quando a aba ganha ou perde o foco.
  const reply = REPLY.test(data);
  if (data !== "\x1b[I" && data !== "\x1b[O") noteUserInput(id, reply);
  if (reply) return;
  // Enter envia e Ctrl+C limpa a caixa. "\" seguido de Enter só quebra a linha.
  // A mesma entrada acompanha a espera de 150 ms e uma eventual pendência.
  const token = pending.get(id) ?? active.get(id)?.input;
  if (token) token.manual = undefined; // Uma nova tecla invalida a confirmação anterior.
  const last = typing.get(id);
  const escaped = last ? last.tail === "\\" : token?.escaped;
  if (data === "\x03" || (data === "\r" && !escaped)) {
    typing.delete(id);
    if (token) {
      const manual = { confirmed: false };
      token.manual = manual;
      return () => {
        if (token.manual !== manual) return;
        manual.confirmed = true;
        if (pending.get(id) === token) pending.delete(id);
      };
    }
  } else typing.set(id, { at: Date.now(), tail: data.slice(-1) });
}

/** A execução acabou. Uma confirmação atrasada não afeta o terminal seguinte. */
export function forgetDraft(id: string) {
  const delivery = active.get(id);
  if (delivery?.line) {
    delivery.interrupted = true;
    active.delete(id);
  }
  pending.delete(id);
  typing.delete(id);
}

/**
 * Há rascunho na linha do Claude? Colar um aviso ali enviaria os dois juntos.
 * A tela decide quando dá para ler, menos logo após uma tecla, que pode não ter
 * aparecido ainda. Sem leitura da tela, vale o que foi digitado.
 */
function hasDraft(id: string, screen: boolean | null): boolean {
  if (pending.has(id)) return true;
  const last = typing.get(id);
  if (last && Date.now() - last.at < 1000) return true;
  return screen ?? !!last;
}

export const DRAFT_MESSAGE = "Há um texto digitado e não enviado no terminal desta sessão. Envie ou apague esse texto e tente de novo.";

type LineDeps = { exited: () => boolean; blocked: () => boolean; write: DeliveryDeps["write"]; screenDraft?: DeliveryDeps["screenDraft"] };

/** Nada chegou ao terminal: dá para mandar de novo sem repetir o pedido. */
export class NotSent extends Error {}

/** Texto que a pessoa mandou pelo app. O Enter vai separado para a TUI não tratá-lo
 * como parte da colagem. Um pedido que chega nesse intervalo não pode receber esse Enter. */
export async function typeLine(id: string, data: string, { exited, blocked, write, screenDraft }: LineDeps) {
  // Sem o Claude, o terminal da sessão é um shell: o texto rodaria como comando.
  if (exited()) throw new NotSent("O Claude não está rodando nesta sessão. Nada foi enviado.");
  if (blocked()) throw new NotSent("Responda ao pedido do Claude antes de enviar uma mensagem.");
  if (active.has(id)) throw new NotSent("Já há um envio em andamento nesta sessão. Aguarde e tente de novo.");
  if (pending.has(id)) throw new NotSent("Confira no terminal se ainda há uma entrada pendente antes de continuar.");
  if (hasDraft(id, screenDraft?.() ?? null)) throw new NotSent(DRAFT_MESSAGE);
  const delivery: Delivery = { interrupted: false, line: true };
  const escaped = data.replace(/\x1b\[201~$/, "").endsWith("\\");
  active.set(id, delivery);
  try {
    try {
      await write(data);
    } catch (error) {
      // O Rust só devolve esta recusa antes de write_all. Falha do transporte,
      // escrita parcial e falha em flush não provam que a entrada está vazia.
      if (error === "sessão não encontrada" || refusedBeforeWrite(error)) {
        throw new NotSent(`Não deu para enviar ao terminal: ${error}`);
      }
      throw new Error("A escrita não foi confirmada. Confira a entrada no terminal antes de tentar de novo.");
    }
    // Antes do reconhecimento da colagem, a ordem das escritas é incerta.
    delivery.input = { escaped };
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    if (exited()) throw new Error("O Claude saiu durante o envio. Confira o terminal: o texto pode ter ficado na linha de comando.");
    if (blocked()) throw new Error("O texto chegou ao terminal. Confira o pedido antes de continuar.");
    if (delivery.interrupted) throw new Error("O texto chegou ao terminal. Confira a entrada antes de continuar.");
    delivery.input = undefined;
    try {
      await write("\r");
    } catch {
      throw new Error("O Enter não foi confirmado. Confira o terminal antes de tentar de novo.");
    }
  } catch (error) {
    if (!(error instanceof NotSent) && active.get(id) === delivery && !delivery.input?.manual?.confirmed) {
      pending.set(id, delivery.input ?? { escaped });
    }
    throw error;
  } finally {
    if (active.get(id) === delivery) active.delete(id);
  }
}

async function attempt(deps: DeliveryDeps, valid: () => boolean, automatic: boolean): Promise<DeliveryResult> {
  let writing = false;
  try {
    if (!valid()) return "cancelled";
    const data = await deps.prepare();
    if (deps.authorize) await deps.authorize();
    if (!valid()) return "cancelled";
    if (deps.reserve) {
      await deps.reserve();
      if (!valid()) return "cancelled";
    }

    if (automatic && deps.screenDraft && deps.screenDraft() !== false) return "cancelled";
    // Uma rejeição do PTY pode ocorrer depois de aceitar parte do texto.
    writing = true;
    try {
      await deps.write(agentPaste(data));
    } catch (error) {
      return deps.refused?.(error) ? "cancelled" : "uncertain";
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    if (deps.authorize) await deps.authorize();
    if (!valid()) return "uncertain";
    if (deps.written ? !await deps.written(valid) : automatic && deps.screenDraft && deps.screenDraft() !== true) return "uncertain";
    await deps.enter();
    return "sent";
  } catch {
    return writing ? "uncertain" : "failed";
  }
}

/** A mensagem MCP disputa o mesmo terminal com os avisos. Não consome o limite de correções. */
export function deliverDelegation(fromId: string, id: string, text: string, current: () => Session[], blocked: () => boolean, write: DeliveryDeps["write"], screenDraft?: DeliveryDeps["screenDraft"], check?: () => Promise<void>) {
  const valid = transferGuard(fromId, id, current());
  return deliverFeedback({ id, origin: "mcp" }, {
    prepare: async () => text,
    authorize: check,
    refused: refusedBeforeWrite,
    valid: () => !blocked() && valid(current()),
    write,
    enter: () => write("\r"),
    screenDraft: screenDraft ?? (() => null),
  });
}

export async function deliverFeedback({ id, origin }: DeliveryRequest | { id: string; origin: "mcp" }, deps: DeliveryDeps): Promise<DeliveryResult> {
  if (active.has(id)) return "busy";
  // Nada foi reservado: o aviso continua pendente e sai depois que a caixa esvaziar.
  if (hasDraft(id, deps.screenDraft?.() ?? null)) return "draft";
  const delivery = { interrupted: false };
  active.set(id, delivery);
  try {
    const result = await attempt(deps, () => !delivery.interrupted && deps.valid(), origin !== "manual");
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
