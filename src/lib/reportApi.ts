import { invoke } from "./diagnostics";
import type { Brief } from "./routines";
import { EDITION } from "./edition";
import type { FixedReport, TeamSnapshot } from "./teamReport";

const messages = {
  invalid: "Confira os projetos, os tipos e os filtros escolhidos.",
  denied: "Acesso indisponível. Confira sua conexão com o ME.PRO nas Configurações.",
  limited: "Limite de leituras atingido. Aguarde a liberação do ME.PRO antes de tentar novamente.",
  timeout: "O ME.PRO demorou demais para responder. Aguarde um pouco e tente novamente.",
  incomplete: "Não foi possível conferir todas as páginas e os totais do ME.PRO.",
  cancelled: "Consulta cancelada.",
};
export class ReportError extends Error {
  constructor(readonly code: keyof typeof messages) { super(messages[code]); }
}

export type OptionQuery =
  | { kind: "myTeams" | "teams" | "myProjects" | "myTypes" }
  | { kind: "sprints" | "types"; team: string };

export type OptionGroup = { project: string | null; value: string | null; total: number };

async function read<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!EDITION.mepro) throw new ReportError("denied");
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    const code = (error as { code?: keyof typeof messages })?.code;
    throw new ReportError(code && Object.prototype.hasOwnProperty.call(messages, code) ? code : "incomplete");
  }
}

export function readReportSnapshot(request: FixedReport, id: string) {
  return read<TeamSnapshot>("read_report_snapshot", { request, id });
}

export function reportOptions(query: OptionQuery) {
  return read<OptionGroup[]>("mepro_report_options", { query });
}

export function runFixedReport(request: FixedReport) {
  const id = crypto.randomUUID();
  return {
    id,
    promise: readReportSnapshot(request, id),
    cancel: () => { if (EDITION.mepro) void invoke("cancel_report", { id }).catch(() => {}); },
  };
}

export function composeReport(consent: { revision: string; model: string; effort: string; instructions: string }) {
  const runId = crypto.randomUUID();
  return {
    promise: EDITION.mepro ? invoke<Brief>("compose_report", { runId, consent }) : Promise.reject("denied"),
    cancel: () => { if (EDITION.mepro) void invoke("cancel_review_run", { runId }).catch(() => {}); },
  };
}
