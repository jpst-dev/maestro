import type { CenterTab } from "../components/SessionTabs";

/** Abas do centro de uma sessão: terminais abertos pelo "+" e a aba escolhida. */
export type Center = { shells: number[]; nextShell: number; active: CenterTab };

export const NEW_CENTER: Center = { shells: [], nextShell: 1, active: "claude" };

/** Ordem da barra: Claude, terminais, arquivos. */
export function tabOrder(center: Center, files: { path: string }[]): CenterTab[] {
  return ["claude", ...center.shells.map((n) => `sh:${n}` as const), ...files.map((f) => `file:${f.path}` as const)];
}

/** Id do pty de um terminal comum da sessão. */
export const shellId = (sessionId: string, n: number) => `${sessionId}-sh${n}`;

export function parseShellId(id: string): { sessionId: string; n: number } | null {
  const m = /^(.+)-sh(\d+)$/.exec(id);
  return m ? { sessionId: m[1], n: Number(m[2]) } : null;
}
