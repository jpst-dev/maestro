import type { DiffTab } from "./changes";
/** Centro e ferramenta direita de uma única sessão. session.view guarda o modo do agente. */
export type Place = "agent" | "score" | "opinion" | `sh:${number}` | `file:${string}` | DiffTab;
export type Tool = "summary" | "changes" | "browser";
export type Center = { diffs?: DiffTab[]; shells: number[]; /** Nomes dados aos terminais. Valem enquanto eles existem. */ names?: Record<number, string>; nextShell: number; active: Place; tool: Tool; wide: boolean; selection: number; inspecting: boolean };

export const NEW_CENTER: Center = { shells: [], nextShell: 1, active: "agent", tool: "summary", wide: false, selection: 0, inspecting: false };

export function centerTabs(c: Center, pdd: boolean, paths: string[], opinion: boolean, diffs: DiffTab[] = c.diffs ?? []): Place[] {
  const tabs: Place[] = ["agent"];
  if (pdd) tabs.push("score");
  for (const n of c.shells) tabs.push(`sh:${n}`);
  for (const path of paths) tabs.push(`file:${path}`);
  tabs.push(...diffs);
  if (opinion) tabs.push("opinion");
  return tabs;
}

export const toolsFor = (pdd: boolean): Tool[] => pdd ? ["summary", "changes"] : ["summary", "changes", "browser"];

/** Revelar a aba ao fechar um arquivo ou um shell não pede retomada. */
export const selectTab = (c: Center, active: Place, resume = false): Center => ({
  ...c, active, wide: false, selection: c.selection + 1, inspecting: c.inspecting && !(active === "agent" && resume),
});

/** A aba que sobra após fechar um arquivo não é uma nova escolha de destino. */
export const revealEditor = (c: Center, path: string | null): Center => ({
  ...c, active: path ? `file:${path}` : "agent", wide: false,
});

export const selectTool = (c: Center, tool: Tool, paused = false): Center => ({
  ...c, tool, inspecting: c.inspecting || paused,
  wide: c.wide || (paused && c.active === "agent" && !c.inspecting),
});

export const addShell = (c: Center): Center => ({
  ...selectTab(c, `sh:${c.nextShell}`), shells: [...c.shells, c.nextShell], nextShell: c.nextShell + 1,
});

export function dropShell(c: Center, n: number): Center {
  const i = c.shells.indexOf(n);
  const shells = c.shells.filter((x) => x !== n);
  const near = shells[Math.max(0, i - 1)];
  const { [n]: _, ...names } = c.names ?? {};
  return { ...c, shells, names, active: c.active !== `sh:${n}` ? c.active : near == null ? "agent" : `sh:${near}` };
}

export const SHELL_NAME_MAX = 30;

export const shellName = (c: Center, n: number) => c.names?.[n] ?? `Terminal ${n}`;

export function renameShell(c: Center, n: number, name: string): Center {
  const clean = name.trim().slice(0, SHELL_NAME_MAX).trim();
  return clean && c.shells.includes(n) ? { ...c, names: { ...c.names, [n]: clean } } : c;
}

export function cycleTab<T extends string>(tabs: T[], active: T, step: 1 | -1): T {
  const i = Math.max(0, tabs.indexOf(active));
  return tabs[(i + step + tabs.length) % tabs.length];
}

/** Id do pty de um terminal comum da sessão. */
export const shellId = (sessionId: string, n: number) => `${sessionId}-sh${n}`;

export function parseShellId(id: string): { sessionId: string; n: number } | null {
  const m = /^(.+)-sh(\d+)$/.exec(id);
  return m ? { sessionId: m[1], n: Number(m[2]) } : null;
}
