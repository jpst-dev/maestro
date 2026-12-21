import type { AgentProfile } from "./agentProfiles";
import type { ReviewItem } from "./reviewInbox";

export type Patch = {
  oldPath: string; newPath: string; reason: string | null;
  lines: { old: number | null; new: number | null; text: string }[];
};
export type Position = { oldPath: string; newPath: string; side: "new" | "old"; line: number };
export type ReviewRun = {
  id: string; reviewId: string; revision: string; origin: "manual"; createdAt: number;
  state: "running" | "complete" | "partial" | "failed" | "interrupted" | "not_requested" | "stale";
  turn?: {question:string; answer:string} | null;
  card?: {key:string; grant:string} | null;
  omitted: string[]; inputTokens?: number | null; outputTokens?: number | null;
  findings: { impact: string; evidence: string; suggestion: string; test: string; position: Position }[];
};
export type ReviewSnapshot = {
  id: string; revision: string; receipt: string;
  runner: { installed: string | null; verified: string[] };
  recovered: boolean;
  diff: { versionId: number; files: Patch[]; omitted: string[] };
  profile: Omit<AgentProfile, "name"> | null; history: ReviewRun[] | null; blocked: string | null;
};
const messages:Record<string,string> = {
  changed: "A versão ou o perfil mudou. Consulte os pedidos novamente.",
  denied: "Não foi possível confirmar seu acesso e o pedido de revisão. Consulte a fila novamente.",
  limited: "Limite de consultas ao GitLab atingido. Aguarde antes de tentar de novo.",
  profile: "Confira o perfil Revisar nas Configurações antes de analisar.",
  question: "A pergunta está vazia ou excedeu 4.000 bytes.",
  requirement: "Descrição indisponível, vazia ou longa demais. Você pode seguir só com o diff.",
  context_key: "Não foi possível usar a chave local do contexto. Você pode seguir só com o diff.",
  context_changed: "O vínculo, o acesso ou o conteúdo mudou. Confira o card antes de incluí-lo novamente.",
  busy: "Outra análise está em andamento. Atualize a leitura quando ela terminar.",
  newer_history: "O histórico foi salvo por um Maestro mais recente. Atualize o Maestro para analisar. O arquivo foi preservado.",
  storage: "O histórico privado está indisponível. A análise requer armazenamento local.",
  question_interrupted: "Pergunta interrompida. O rascunho foi mantido.",
  interrupted: "Análise interrompida. Você pode iniciar outra quando quiser.",
  malformed: "O Claude não confirmou os arquivos ou as linhas do diff. Resultado descartado.",
  timeout: "O tempo da análise se esgotou. Nenhuma conclusão foi registrada.",
  runner: "Falha ao executar o Claude Code. Confira a instalação e o login.",
  unsupported: "Esta versão do Claude Code ainda não foi verificada para análise isolada.",
  unsafe: "Não foi possível confirmar o isolamento e o login do Claude Code. O diff continua disponível.",
  incomplete: "Não foi possível conferir o diff completo desta versão.",
};
export class ReviewError extends Error {
  constructor(readonly code:string) { super(messages[code] || messages.incomplete); }
}
type Target = Pick<ReviewItem, "id" | "revision" | "stale">;
export function analysisBlock(mr:Target, data:ReviewSnapshot) {
  if (mr.id !== data.id || !mr.revision || data.revision !== mr.revision || mr.stale) return messages.changed;
  if (data.blocked || !data.history) return messages[data.blocked ?? "storage"] || messages.unsafe;
  const { installed, verified } = data.runner;
  if (!installed || !verified.includes(installed)) {
    const local = installed ? "Claude Code instalado " + installed : "Claude Code nativo para Windows não identificado";
    return local + ". Versões verificadas pelo Maestro — " + verified.join(", ") + ". A análise está desativada.";
  }
  if (data.profile?.id !== "review") return messages.profile;
  if (!data.diff.files.some(f => f.lines.length)) return "Sem trechos verificáveis para analisar.";
  return "";
}
export function historyFor(mr:Target, history:ReviewRun[]):ReviewRun[] {
  return history.filter(r => r.reviewId === mr.id).map(r =>
    mr.stale || r.revision !== mr.revision ? { ...r, state:"stale" } : r);
}
