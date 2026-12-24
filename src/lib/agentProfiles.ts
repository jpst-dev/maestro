import type { Launch } from "../types";
import { modeOf, type FeedbackModes } from "./feedback";
import { EFFORTS, MODELS, launchOverrides } from "./model";

export type AgentProfile = { id: string; name: string; model: string; effort: string; instructions: string };

const suggestions: AgentProfile[] = [
  { id: "investigate", name: "Investigar", model: "", effort: "high",
    instructions: "Reproduza o problema. Separe o que observou das hipóteses. Indique causa provável, evidências, dúvidas e o menor teste que confirmaria a causa. Aguarde minha decisão antes de editar." },
  { id: "implement", name: "Implementar", model: "", effort: "medium",
    instructions: "Confira os critérios de aceite. Para lógica, escreva primeiro um teste que reproduza a necessidade. Faça a menor alteração suficiente, rode os testes e relate riscos. Peça autorização antes de commit ou push." },
  { id: "review", name: "Revisar", model: "", effort: "high",
    instructions: "Compare a mudança com a base. Priorize regressões e testes ausentes. Para cada achado, indique impacto, arquivo, linha e como reproduzir. Quando não houver achados, explique o que ficou sem cobertura. Não altere arquivos nem publique comentários." },
  { id: "qa", name: "Preparar QA", model: "", effort: "medium",
    instructions: "Liste pré-condições, passos, resultado esperado, evidência disponível e casos não verificados. Separe o que foi testado do que ainda precisa ser executado. Deixe o texto para revisão, sem postar no card." },
];

export function readProfiles(value: unknown): AgentProfile[] {
  if (value === undefined) return suggestions.map(p => ({ ...p }));
  if (!Array.isArray(value)) return [];
  const profiles: AgentProfile[] = [];
  const ids = new Set<string>();
  for (const row of value) {
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    const name = typeof row?.name === "string" ? row.name.trim() : "";
    if (!id || !name || ids.has(id)) continue;
    ids.add(id);
    profiles.push({
      id, name,
      model: MODELS.some(m => m.alias === row.model) ? row.model : "",
      effort: EFFORTS.some(e => e.level === row.effort) ? row.effort : "",
      instructions: typeof row.instructions === "string" ? row.instructions.trim() : "",
    });
  }
  return profiles;
}

type ProfileInput = {
  settings: { model: string; effort: string; permissionMode: string; claudeArgs: string; feedbackModes: FeedbackModes };
  profile?: AgentProfile;
  manual?: Launch;
};
type Origin = "cli" | "manual" | "profile" | "settings";
type ResolvedLaunch = {
  launch: Required<Pick<Launch, "model" | "effort">> & { mode: string; profileName?: string };
  origins: Record<"model" | "effort" | "mode", Origin>;
  warnings: string[];
  instructions: string;
};

export function resolveProfile({ settings, profile, manual }: ProfileInput): ResolvedLaunch {
  const cli = launchOverrides(settings.claudeArgs);
  const warnings: string[] = [];
  const origin = (key: "model" | "effort" | "mode"): Origin => {
    if (cli[key]) return "cli";
    if (manual?.[key]) return "manual";
    return key !== "mode" && profile?.[key] ? "profile" : "settings";
  };
  const mode = cli.mode || manual?.mode || settings.permissionMode;
  if (cli.flags.length) warnings.push("Argumentos extras têm prioridade (" + cli.flags.join(", ") + ").");
  if (mode !== "default" && mode !== "plan")
    warnings.push("O modo de permissão pode autorizar ações sem aprovação individual. As instruções não limitam o acesso.");
  if (modeOf(settings.feedbackModes, null) === "auto") warnings.push("O retorno automático pode corrigir código e fazer push.");
  return {
    launch: {
      model: cli.model || manual?.model || profile?.model || settings.model || null,
      effort: cli.effort || manual?.effort || profile?.effort || settings.effort || null,
      mode, ...(profile && { profileName: profile.name }),
    },
    instructions: profile?.instructions ?? "",
    origins: { model: origin("model"), effort: origin("effort"), mode: origin("mode") },
    warnings,
  };
}

/** O que a sessão guarda: modelo e esforço só quando vieram do perfil ou da
 *  escolha manual. Os demais seguem as Configurações ao abrir e ao retomar. */
export function savedLaunch({ launch, origins }: Pick<ResolvedLaunch, "launch" | "origins">): Launch {
  const own = (key: "model" | "effort") => origins[key] === "profile" || origins[key] === "manual" ? launch[key] : null;
  return { ...launch, model: own("model"), effort: own("effort") };
}
