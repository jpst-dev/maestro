import type { Session } from "../types";
import { isCodex } from "./codex";

/** Abas da tarefa, na ordem da barra. */
export type CenterTab = "chat" | "score" | "changes" | "terminal" | "browser" | "opinion";

/**
 * O que está no centro. "agent" é o Claude (ou Codex): a aba dele é Conversa
 * ou Terminal conforme `session.view`, que fica salvo com a sessão.
 */
export type Place = "agent" | "score" | "changes" | "browser" | "opinion" | `sh:${number}`;

/** `shell`: terminal extra que a aba Terminal mostra ao voltar (null = o do agente). */
export type Center = { shells: number[]; nextShell: number; active: Place; shell: number | null };

export const NEW_CENTER: Center = { shells: [], nextShell: 1, active: "agent", shell: null };

type Agent = Pick<Session, "agent" | "view" | "kind">;

/** O Codex só roda no terminal: sem a Conversa. O PDD tem o Andamento e nenhum site para mostrar. */
export function centerTabs(s: Agent, opinion = false): CenterTab[] {
  const tabs: CenterTab[] = s.kind === "maestro" ? ["chat", "score", "changes", "terminal"]
    : isCodex(s) ? ["changes", "terminal", "browser"] : ["chat", "changes", "terminal", "browser"];
  if (opinion) tabs.push("opinion");
  return tabs;
}

export function tabOf(center: Center, s: Agent): CenterTab {
  if (center.active === "changes" || center.active === "browser" || center.active === "score" || center.active === "opinion") return center.active;
  return center.active === "agent" && s.view === "chat" && !isCodex(s) ? "chat" : "terminal";
}

/** A aba escolhida. Em "chat" e "terminal" do agente, quem chama acerta `session.view`. */
export function selectTab(center: Center, tab: CenterTab): Center {
  const active: Place = tab === "chat" ? "agent" : tab === "terminal" ? (center.shell == null ? "agent" : `sh:${center.shell}`) : tab;
  return { ...center, active };
}

export const addShell = (c: Center): Center => ({ shells: [...c.shells, c.nextShell], nextShell: c.nextShell + 1, active: `sh:${c.nextShell}`, shell: c.nextShell });

export function dropShell(c: Center, n: number): Center {
  const i = c.shells.indexOf(n);
  const shells = c.shells.filter((x) => x !== n);
  const near = shells[Math.max(0, i - 1)] ?? null;
  return { ...c, shells, shell: c.shell === n ? near : c.shell, active: c.active === `sh:${n}` ? (near == null ? "agent" : `sh:${near}`) : c.active };
}

/** Próxima (ou anterior) aba na ordem da barra. */
export function cycleTab(tabs: CenterTab[], active: CenterTab, step: 1 | -1): CenterTab {
  const i = Math.max(0, tabs.indexOf(active));
  return tabs[(i + step + tabs.length) % tabs.length];
}

/** Id do pty de um terminal comum da sessão. */
export const shellId = (sessionId: string, n: number) => `${sessionId}-sh${n}`;

export function parseShellId(id: string): { sessionId: string; n: number } | null {
  const m = /^(.+)-sh(\d+)$/.exec(id);
  return m ? { sessionId: m[1], n: Number(m[2]) } : null;
}
