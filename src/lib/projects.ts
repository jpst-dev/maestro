import type { Project, SessionStatus } from "../types";

/** Cores dos projetos: claras o bastante para ler texto escuro por cima. */
export const PROJECT_COLORS = [
  "#8FA8FF",
  "#F29B6B",
  "#5FD3A0",
  "#C9A2FF",
  "#F5D76E",
  "#6FD0E0",
  "#F28FB8",
  "#B5D96B",
];

/** Sigla de 2 letras a partir do nome da pasta: "api-pagamentos" -> "AP". */
export function monogram(name: string): string {
  const parts = name.split(/[-_.\s]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const word = parts[0] ?? "?";
  return word.slice(0, 2).toUpperCase();
}

/** Primeira cor da paleta ainda não usada; se todas foram usadas, recomeça. */
export function nextColor(projects: Pick<Project, "color">[]): string {
  const used = new Set(projects.map((p) => p.color));
  return PROJECT_COLORS.find((c) => !used.has(c)) ?? PROJECT_COLORS[projects.length % PROJECT_COLORS.length];
}

/** Último segmento de um caminho, aceitando / e \. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Converte o estado gravado pelos hooks do Claude Code ("working"/"waiting").
 * Qualquer outro valor é ignorado.
 */
export function parseHookStatus(raw: string): SessionStatus | null {
  return raw === "working" || raw === "waiting" ? raw : null;
}

export const STATUS_LABEL: Record<SessionStatus, string> = {
  working: "Trabalhando",
  waiting: "Esperando você",
  done: "Concluída",
};
