/**
 * Dados da aba Resumo: números da statusLine formatados, a branch comparada
 * com a base (`git_summary`) e o que o Claude fez por último, lido da conversa.
 */
import { describeTool, type TranscriptEntry } from "./chat";

/** Arquivo alterado na branch (linhas `null` = binário). */
export type FileStat = { path: string; added: number | null; removed: number | null };
export type BranchSummary = {
  base: string | null; ahead: number; behind: number; files: FileStat[];
  counted: boolean; branch: string | null; baseRef: string | null;
  headSha: string | null; baseSha: string | null; remoteSha: string | null;
};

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

/** Comando que o Claude deixou rodando em segundo plano (Bash com run_in_background). */
export type BgShell = {
  id: string;
  label: string;
  command: string;
  /** Arquivo onde a saída vai sendo gravada. */
  output: string | null;
  at: number | null;
  status: "running" | "completed" | "failed" | "killed";
  exitCode: number | null;
  endedAt: number | null;
};

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? null;

/**
 * Shells em segundo plano, lidos da conversa: o começo vem do tool_use do Bash
 * e do resultado ("Output is being written to: …"); o fim, do aviso
 * <task-notification> que o Claude Code grava quando o comando termina.
 */
export function backgroundShells(entries: TranscriptEntry[]): BgShell[] {
  const shells = new Map<string, BgShell>();
  for (const e of entries) {
    const at = e.timestamp ? Date.parse(e.timestamp) : NaN;
    const time = Number.isNaN(at) ? null : at;
    const content = e.message?.content;
    if (typeof content === "string") {
      if (e.type !== "user" || !content.includes("<task-notification>")) continue;
      const s = shells.get(tag(content, "tool-use-id") ?? "");
      if (!s) continue;
      const status = tag(content, "status") ?? "completed";
      const exit = /exit code (-?\d+)/.exec(tag(content, "summary") ?? "");
      s.exitCode = exit ? Number(exit[1]) : null;
      s.status = status === "killed" || status === "stopped" ? "killed" : status === "failed" || (s.exitCode ?? 0) !== 0 ? "failed" : "completed";
      s.output = tag(content, "output-file") ?? s.output;
      s.endedAt = time;
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type === "tool_use" && b.name === "Bash" && b.input.run_in_background === true) {
        const command = String(b.input.command ?? "");
        const label = typeof b.input.description === "string" && b.input.description.trim() ? b.input.description.trim() : command;
        shells.set(b.id, { id: b.id, label: clip(label, 70), command, output: null, at: time, status: "running", exitCode: null, endedAt: null });
      } else if (b.type === "tool_result" && shells.has(b.tool_use_id)) {
        const out = /Output is being written to: (.+?\.output)\b/.exec(b.content ?? "");
        // Não começou (pedido recusado, erro): não é um shell rodando.
        if (!out) shells.delete(b.tool_use_id);
        else shells.get(b.tool_use_id)!.output = out[1];
      }
    }
  }
  return [...shells.values()];
}

/** Seções do Resumo: `true` aberta, `false` recolhida. Só entra aqui o que a pessoa escolheu. */
export type Folds = Record<string, boolean>;

/** Complementares: começam recolhidas. O resto responde "como está esta tarefa?" e começa aberto. */
const CLOSED_BY_DEFAULT = ["data", "overlap", "changes", "activity", "history"];

export const isFoldOpen = (folds: Folds, id: string) => folds[id] ?? !CLOSED_BY_DEFAULT.includes(id);

export const toggleFold = (folds: Folds, id: string): Folds => ({ ...folds, [id]: !isFoldOpen(folds, id) });

/**
 * Escolhas guardadas. `legacy` é a lista antiga, só das seções recolhidas: elas
 * continuam recolhidas; o que estava aberto só por ser o padrão segue o padrão novo.
 */
export function readFolds(saved: string | null, legacy: string | null): Folds {
  const parse = (text: string | null): unknown => {
    try {
      return JSON.parse(text ?? "null");
    } catch {
      return null;
    }
  };
  const folds: Folds = {};
  const closed = parse(legacy);
  if (Array.isArray(closed)) for (const id of closed) if (typeof id === "string") folds[id] = false;
  const chosen = parse(saved);
  if (chosen && typeof chosen === "object" && !Array.isArray(chosen))
    for (const [id, open] of Object.entries(chosen)) if (typeof open === "boolean") folds[id] = open;
  return folds;
}
