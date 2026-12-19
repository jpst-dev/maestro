/**
 * Quando gravar as abas: meio segundo depois da última mudança, mas nunca mais
 * que `max` depois da primeira mudança ainda não gravada (com o Claude
 * trabalhando, os hooks mudam as sessões sem parar).
 */
export function saveDelay(now: number, pendingSince: number, wait = 500, max = 2000): number {
  return Math.max(0, Math.min(wait, pendingSince + max - now));
}

/** Partes do workspace.json lidas ao abrir; uma falha não pode virar "vazio" sem aviso. */
export type LoadPart = "projetos" | "configurações" | "abas";

/** Aviso de leitura que falhou: o que não abriu, por quê, e onde ficou a cópia. */
export function loadProblemMessage(problems: { part: LoadPart; error: string }[], kept: string | null): string {
  const parts = problems.map((p) => p.part).join(", ");
  const why = problems.map((p) => `${p.part}: ${p.error.replace(/^Error: /, "")}`).join("; ");
  const copy = kept ? ` Uma cópia do arquivo anterior ficou em ${kept}.` : " Não deu para guardar uma cópia do arquivo anterior.";
  return `Não deu para ler ${parts} da última vez (${why}). O Maestro abriu sem isso.${copy}`;
}
