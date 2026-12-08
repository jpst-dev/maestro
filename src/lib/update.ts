import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * Atualização do app: procura ao abrir e a cada 6 h (em silêncio) e quando a
 * pessoa pede em Configurações. A versão nova aparece na faixa de status; o
 * app só instala quando a pessoa confirma.
 */

export type UpdateInfo = { version: string; current: string; notes: string | null; date: string | null };
export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest"; at: number }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "installing"; info: UpdateInfo; pct: number | null }
  | { kind: "error"; message: string; info?: UpdateInfo };

let state: UpdateState = { kind: "idle" };
const listeners = new Set<() => void>();
function set(next: UpdateState) {
  state = next;
  listeners.forEach((l) => l());
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}

/** Procura versão nova. `quiet`: falha não aparece (busca automática). */
export async function checkUpdate(quiet = false): Promise<void> {
  if (state.kind === "checking" || state.kind === "installing") return;
  const before = state;
  set({ kind: "checking" });
  try {
    const info = await invoke<UpdateInfo | null>("update_check");
    set(info ? { kind: "available", info } : { kind: "latest", at: Date.now() });
  } catch (e) {
    set(quiet ? (before.kind === "available" ? before : { kind: "idle" }) : { kind: "error", message: String(e) });
  }
}

/** Baixa e instala; o app reinicia sozinho quando termina. */
export async function installUpdate(info: UpdateInfo): Promise<void> {
  set({ kind: "installing", info, pct: null });
  const stop = await listen<{ downloaded: number; total: number | null }>("update://progress", ({ payload }) => {
    if (state.kind === "installing") set({ ...state, pct: downloadPct(payload.downloaded, payload.total) });
  });
  try {
    await invoke("update_install");
  } catch (e) {
    set({ kind: "error", message: String(e), info });
  } finally {
    stop();
  }
}

export function downloadPct(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((downloaded / total) * 100));
}

/** Texto curto para a faixa de status, ou null quando não há nada a mostrar. */
export function updateLabel(s: UpdateState): string | null {
  switch (s.kind) {
    case "available":
      return `Atualizar para ${s.info.version}`;
    case "installing":
      return s.pct == null ? "Baixando atualização…" : `Baixando atualização ${s.pct}%`;
    case "error":
      return s.info ? "Atualização falhou" : null;
    default:
      return null;
  }
}

/** Pergunta antes de instalar: o app reinicia e o Claude que está trabalhando para. */
export function installQuestion(info: UpdateInfo, working: number): string {
  const sessions =
    working === 0
      ? "As abas voltam como estavam."
      : working === 1
        ? "1 sessão está trabalhando e vai parar; ela volta pausada e continua a conversa quando você abrir."
        : `${working} sessões estão trabalhando e vão parar; elas voltam pausadas e continuam a conversa quando você abrir.`;
  return `O app baixa a versão ${info.version} (você está na ${info.current}) e reinicia. ${sessions}`;
}

export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
