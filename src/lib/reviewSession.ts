import type { AgentProfile } from "./agentProfiles";
import type { ReviewItem } from "./reviewInbox";

export type Patch = {
  oldPath: string; newPath: string; reason: string | null;
  lines: { old: number | null; new: number | null; text: string }[];
};
export type Position = { oldPath: string; newPath: string; side: "new" | "old"; line: number };
export type ReviewRun = {
  id: string; reviewId: string; revision: string; origin: "manual" | "auto"; createdAt: number;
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
  investigation_metadata_unconfirmed: "Não foi possível confirmar os dados da versão no GitLab. Confira o diff novamente para continuar.",
  review_unconfirmed: "Não foi possível confirmar o acesso a esta revisão. Atualize para tentar novamente.",
  investigation_unconfirmed: "Não foi possível confirmar a origem do projeto. Confira o diff novamente para continuar.",
  changed: "A versão ou o perfil mudou. Consulte os pedidos novamente.",
  denied: "Não foi possível confirmar seu acesso e o pedido de revisão. Consulte a fila novamente.",
  limited: "Limite de consultas ao GitLab atingido. Aguarde antes de tentar de novo.",
  profile: "Confira o perfil Revisar nas Configurações antes de analisar.",
  question: "A pergunta está vazia ou excedeu 4.000 bytes.",
  requirement: "Descrição indisponível, vazia ou longa demais. Você pode seguir só com o diff.",
  context_key: "Não foi possível usar a chave local do contexto. Você pode seguir só com o diff.",
  analysis_changed: "A análise não está mais disponível. Atualize a revisão.",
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
  unsafe_control: "O Claude Code não confirmou os controles de isolamento.",
  unsafe_preparation_timeout: "O prazo para preparar os dados da revisão terminou antes da confirmação final. Atualize a revisão.",
  unsafe_control_timeout: "O Claude Code não confirmou os controles a tempo.",
  unsafe_policy_pending: "O prazo terminou enquanto o Maestro aguardava a política da organização.",
  unsafe_policy_failed: "O Claude Code não conseguiu consultar a política da organização.",
  unsafe_policy_state: "O estado da política não pôde ser confirmado.",
  unsafe_policy_changed: "O estado da política mudou antes do envio.",
  unsafe_settings_errors: "O Claude Code relatou erros ao carregar as configurações.",
  unsafe_settings_sources: "Não foi possível confirmar que a revisão usa apenas a fonte de configurações prevista.",
  unsafe_settings_effective: "As configurações em uso divergem das exigidas pela revisão.",
  unsafe_settings_provider: "O provedor em uso não foi confirmado.",
  unsafe_context_tools: "O conjunto de ferramentas da revisão não pôde ser confirmado.",
  unsafe_context_prompt: "As instruções de sistema da revisão não puderam ser confirmadas.",
  unsafe_memory: "Não foi possível descartar arquivos de memória na revisão.",
  unsafe_mcp_tools: "Não foi possível descartar ferramentas MCP na revisão.",
  unsafe_mcp_instructions: "Não foi possível descartar instruções MCP na revisão.",
  unsafe_agents: "Não foi possível descartar outros agentes na revisão.",
  unsafe_tool_search: "Não foi possível confirmar a desativação da busca de ferramentas.",
  unsafe_version: "A versão do processo não confere com a compilação verificada.",
  unsafe_permissions: "O modo de permissões da revisão não foi confirmado.",
  unsafe_login: "O login no Claude Code não foi confirmado.",
  unsafe_account_provider: "O provedor da conta não foi confirmado.",
  unsafe_commands: "Não foi possível descartar comandos extras na revisão.",
  unsafe_mcp_servers: "Não foi possível descartar servidores MCP na revisão.",
  incomplete: "Não foi possível conferir o diff completo desta versão.",
};
export class ReviewError extends Error {
  constructor(readonly code:string) {
    const isolation = code.startsWith("unsafe_");
    const reason = messages[code];
    super(isolation ? (reason ? reason + " Nada enviado ao modelo. (" + code + ")" : messages.unsafe)
      : reason || messages.incomplete);
  }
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

export type FileChange = { letter: "M" | "A" | "D" | "R"; label: string; added: number; removed: number };
/** O que aconteceu com o arquivo. O GitLab manda só as linhas: arquivo novo não tem linha antiga, removido não tem nova. */
export function fileChange(file: Patch): FileChange | null {
  if (file.reason || !file.lines.length) return null;
  const added = file.lines.filter(l => l.old === null).length;
  const removed = file.lines.filter(l => l.new === null).length;
  const [letter, label] = file.oldPath !== file.newPath ? ["R", "Renomeado"] as const
    : added === file.lines.length ? ["A", "Novo"] as const
    : removed === file.lines.length ? ["D", "Removido"] as const : ["M", "Modificado"] as const;
  return { letter, label, added, removed };
}
