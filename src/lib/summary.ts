/**
 * Dados da aba Resumo: números da statusLine formatados, a branch comparada
 * com a base (`git_summary`) e o que o Claude fez por último, lido da conversa.
 */
import { describeTool, type TranscriptEntry } from "./chat";

/** Arquivo alterado na branch (linhas `null` = binário). */
export type FileStat = { path: string; added: number | null; removed: number | null };
export type BranchSummary = { base: string | null; ahead: number; behind: number; files: FileStat[] };

/** Faixas do contexto: o Claude compacta sozinho em 100%. */
export const contextLevel = (pct: number): "ok" | "warn" | "high" => (pct >= 85 ? "high" : pct >= 65 ? "warn" : "ok");

/** 86000 → "86 mil"; 1200000 → "1,2 mi"; 950 → "950". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
  if (n >= 1000) return `${Math.round(n / 1000)} mil`;
  return String(n);
}

/** 45 s → "menos de 1 min"; 38 min → "38 min"; 72 min → "1 h 12 min". */
export function formatDuration(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "menos de 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** 1.8432 → "US$ 1,84"; abaixo de 1 centavo → "< US$ 0,01". */
export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return "< US$ 0,01";
  return `US$ ${usd.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function diffTotals(files: FileStat[]): { added: number; removed: number } {
  return files.reduce((t, f) => ({ added: t.added + (f.added ?? 0), removed: t.removed + (f.removed ?? 0) }), { added: 0, removed: 0 });
}

export type ActivityEvent = { key: string; at: number | null; text: string };

const clip = (s: string, max = 80) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const fileName = (p: string) => p.replace(/\\/g, "/").split("/").pop() ?? p;

/** Texto de usuário que é pedido de verdade (não comando, saída ou lembrete). */
function promptText(content: string): string | null {
  if (/<(command-name|bash-input|local-command-stdout|bash-stdout|bash-stderr|task-notification)>/.test(content)) return null;
  if (/^\[Request interrupted by user/.test(content.trim())) return null;
  const clean = content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  return clean || null;
}

/**
 * Últimos passos da conversa, do mais novo para o mais velho: seus pedidos e
 * as ferramentas do Claude. Leituras e buscas seguidas viram uma linha só
 * ("Leu 3 arquivos"); a lista de tarefas fica de fora (já tem o número).
 */
export function recentActivity(entries: TranscriptEntry[], root: string, limit = 5): ActivityEvent[] {
  const events: (ActivityEvent & { group?: string; count?: number })[] = [];
  for (const e of entries) {
    const at = e.timestamp ? Date.parse(e.timestamp) : NaN;
    const time = Number.isNaN(at) ? null : at;
    const content = e.message?.content;
    if (e.type === "user" && !e.isMeta && !e.isCompactSummary) {
      const text = typeof content === "string" ? promptText(content) : null;
      if (text) events.push({ key: e.uuid ?? `u${events.length}`, at: time, text: `Você pediu: “${clip(text, 60)}”` });
      continue;
    }
    if (e.type !== "assistant" || !Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type !== "tool_use" || b.name === "TodoWrite") continue;
      const v = describeTool({ id: b.id, name: b.name, input: b.input }, root);
      const last = events[events.length - 1];
      const group = v.icon === "read" || v.icon === "search" ? v.icon : undefined;
      if (group && last?.group === group) {
        last.count = (last.count ?? 1) + 1;
        last.text = group === "read" ? `Leu ${last.count} arquivos` : `Fez ${last.count} buscas`;
        last.at = time ?? last.at;
        continue;
      }
      const target = typeof b.input.file_path === "string" || typeof b.input.notebook_path === "string" ? fileName(v.target) : v.target;
      events.push({ key: b.id, at: time, text: clip(target ? `${v.verb} ${target}` : v.verb), group });
    }
  }
  return events
    .slice(-limit)
    .reverse()
    .map(({ key, at, text }) => ({ key, at, text }));
}
