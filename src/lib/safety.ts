/** Resultado de `worktree_safety`: o que se perde ao remover a worktree. */
export type Safety = {
  changeCount: number;
  changes: { status: string; path: string }[];
  /** `null` quando o repositório não tem remoto. */
  unpushed: { count: number; upstream: string | null; commits: string[] } | null;
  orphanCommits: number;
  localFiles: string[];
  localFilesComplete: boolean;
  errors: string[];
};

export type SafetyLine = { level: "loss" | "warn" | "ok"; text: string; items?: string[] };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `true` se remover apaga algo que não existe em outro lugar. */
export function isLossy(s: Safety): boolean {
  return s.changeCount > 0 || s.orphanCommits > 0 || s.localFiles.length > 0;
}

/** Linhas do diálogo de remoção, da mais grave para a mais leve. */
export function safetyLines(s: Safety): SafetyLine[] {
  const lines: SafetyLine[] = [];
  if (s.changeCount > 0) {
    const more = s.changeCount - s.changes.length;
    lines.push({
      level: "loss",
      text: `${plural(s.changeCount, "alteração sem commit vai", "alterações sem commit vão")} se perder`,
      items: [...s.changes.map((c) => `${c.status.trim() || "?"}  ${c.path}`), ...(more > 0 ? [`… e mais ${more}`] : [])],
    });
  }
  if (s.orphanCommits > 0) {
    lines.push({
      level: "loss",
      text: `${plural(s.orphanCommits, "commit fora de qualquer branch vai", "commits fora de qualquer branch vão")} se perder (HEAD destacado)`,
    });
  }
  if (s.localFiles.length > 0) {
    const partial = s.localFilesComplete ? "" : " (conferência parcial, pode haver mais)";
    lines.push({
      level: "loss",
      text: `${plural(s.localFiles.length, "arquivo local só existe", "arquivos locais só existem")} nesta worktree e ${s.localFiles.length === 1 ? "vai" : "vão"} se perder${partial}`,
      items: s.localFiles,
    });
  }
  if (s.unpushed && s.unpushed.count > 0) {
    const where = s.unpushed.upstream ? `sem push para ${s.unpushed.upstream}` : "a branch nunca foi enviada ao servidor";
    lines.push({
      level: "warn",
      text: `${plural(s.unpushed.count, "commit", "commits")} só no seu computador (${where}). ${s.unpushed.count === 1 ? "Ele continua" : "Eles continuam"} na branch local.`,
      items: s.unpushed.commits,
    });
  }
  for (const e of s.errors) lines.push({ level: "warn", text: `Não deu para conferir tudo: ${e}` });
  if (!s.localFilesComplete && s.localFiles.length === 0 && s.errors.length === 0) {
    lines.push({ level: "warn", text: "Os arquivos locais não foram conferidos por inteiro (pasta grande demais)." });
  }
  if (lines.length === 0) {
    lines.push({
      level: "ok",
      text: s.unpushed
        ? "Nada se perde: sem alterações pendentes, tudo enviado ao servidor e nenhum arquivo local só daqui."
        : "Nada se perde: sem alterações pendentes e nenhum arquivo local só daqui (o repositório não tem remoto).",
    });
  }
  return lines;
}

/** Começo do erro quando a worktree mudou depois da conferência (o diálogo confere de novo). */
export const RISK_CHANGED = "A worktree mudou desde a conferência";

/**
 * O que apareceu de arriscado entre a conferência que a pessoa viu
 * (`confirmed`; `null` = nada foi aceito) e a conferência feita logo antes
 * de remover (`now`). Lista vazia = pode remover.
 */
export function newRisks(confirmed: Safety | null, now: Safety): string[] {
  const risks: string[] = [];
  for (const e of now.errors) risks.push(`não deu para conferir de novo: ${e}`);
  const seen = new Set(confirmed?.changes.map((c) => c.path) ?? []);
  const added = now.changes.filter((c) => !seen.has(c.path)).map((c) => c.path);
  const accepted = confirmed?.changeCount ?? 0;
  if (added.length) risks.push(`${plural(added.length, "alteração nova", "alterações novas")}: ${added.slice(0, 5).join(", ")}${added.length > 5 ? "…" : ""}`);
  else if (now.changeCount > accepted) risks.push(`${plural(now.changeCount - accepted, "alteração nova", "alterações novas")} sem commit`);
  const known = new Set(confirmed?.localFiles ?? []);
  const local = now.localFiles.filter((f) => !known.has(f));
  if (local.length) risks.push(`${plural(local.length, "arquivo local novo", "arquivos locais novos")}: ${local.slice(0, 5).join(", ")}${local.length > 5 ? "…" : ""}`);
  if (now.orphanCommits > (confirmed?.orphanCommits ?? 0)) risks.push("commits novos fora de qualquer branch");
  if (!now.localFilesComplete && (confirmed?.localFilesComplete ?? true)) risks.push("os arquivos locais não puderam ser conferidos por inteiro");
  return risks;
}
