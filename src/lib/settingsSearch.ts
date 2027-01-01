import type { Section } from "../components/SettingsDialog";
import type { Edition } from "./edition";
import { MODELS } from "./model";
import { TEMPLATE_LABELS, visibleKinds, type PromptKind } from "./promptTemplates";
import { fold } from "./search";
import { THEMES } from "./theme";

type Service = "github" | "gitlab" | "jira" | "mepro" | "teamcity" | "jenkins";
type Named = { id: string; name: string };
type IndexOptions = {
  edition: Edition;
  hasMeproUrl: boolean;
  jiraConnected: boolean;
  projects: readonly Named[];
  profiles: readonly Named[];
  shortcuts: readonly { id: string; title: string; keys: string }[];
};

export type SettingTarget = {
  section: Section;
  id: string;
  title: string;
  terms: string;
  item?: "profile" | "project";
  origin?: PromptKind;
  service?: Service;
};

const sections: Record<Section, string> = {
  general: "Geral", agents: "Agentes e perfis", prompts: "Prompts", projects: "Projetos e worktrees",
  connections: "Conexões integrações", shortcuts: "Atalhos teclado", support: "Suporte",
};

/** Só rótulos e nomes locais. O destino não leva o formulário, a conta nem a pasta. */
export function settingsIndex({ edition, hasMeproUrl, jiraConnected, projects, profiles, shortcuts }: IndexOptions): SettingTarget[] {
  const mepro = edition.mepro || hasMeproUrl;
  const entries: SettingTarget[] = [];
  const add = (section: Section, id: string, title: string, terms = "", target: Pick<SettingTarget, "item" | "origin" | "service"> = {}) =>
    entries.push({ section, id, title, terms, ...target });

  add("general", "theme", "Aparência", "tema cores " + THEMES.map(t => t.label).join(" "));
  add("general", "resume-mode", "Abas ao abrir o app", "retomar sessões anteriores início");
  add("general", "default-view", "Abrir novas tarefas em", "conversa chat terminal padrão");
  add("general", "notify", "Notificações", "avisos segundo plano");

  const models = MODELS.map(m => m.label).join(" ");
  add("agents", "default-model", "Modelo do Claude", models);
  add("agents", "default-effort", "Esforço do Claude");
  add("agents", "default-mode", "Permissões do Claude", "aprovação acesso total planejar");
  if (mepro) {
    add("agents", "maestro-model", "Modelo do Maestro de PDD", "coordenador " + models);
    add("agents", "maestro-effort", "Esforço do Maestro de PDD", "coordenador");
  }
  if (edition.codex) {
    add("agents", "codex-model", "Modelo do Codex");
    add("agents", "codex-effort", "Esforço do Codex");
    add("agents", "codex-hooks", "Status pelos hooks do Codex", "confiança");
    add("agents", "codex-args", "Argumentos extras do Codex", "avançado");
  }
  for (const p of profiles) add("agents", p.id, "Perfil de " + p.name, "instruções", { item: "profile" });
  add("agents", "new-profile", "Novo perfil");
  add("agents", "automations", "Correção automática", "automações comentários CI conflitos" + (edition.mepro ? " QA" : ""));
  add("agents", "claude-args", "Argumentos extras do Claude Code", "avançado");
  for (const origin of visibleKinds(mepro)) add("prompts", origin, "Prompt de " + TEMPLATE_LABELS[origin], "texto pedido inicial modelo", { origin });

  for (const p of projects) add("projects", p.id, p.name, "pasta repositório", { item: "project" });
  add("projects", "add-project", "Adicionar projetos", "importar");
  add("projects", "wt-template", "Pasta das worktrees", "caminho padrão tarefa repo");

  const service = (id: Service, name: string, terms: string) =>
    add("connections", id, name, "conta token credenciais endereço " + terms, { service: id });
  if (mepro) {
    service("mepro", "ME.PRO", "cards status commits");
    add("connections", "team-tag", "Sigla do time nos commits", "ME.PRO prefixo tempo", { service: "mepro" });
    if (edition.mepro) add("connections", "privacy", "Privacidade nas revisões", "ME.PRO descrição card GitLab revogar autorizações", { service: "mepro" });
  }
  service("gitlab", "GitLab", "MRs pipelines revisões MCP");
  service("github", "GitHub", "pull requests checks revisões MCP");
  service("jira", "Jira", "issues MCP");
  add("connections", "key-source", "Origem da chave da tarefa", mepro ? "ME.PRO Jira" : "Jira", { service: mepro && !jiraConnected ? "mepro" : "jira" });
  service("teamcity", "TeamCity", "builds branch");
  service("jenkins", "Jenkins", "builds branch");

  for (const s of shortcuts) add("shortcuts", s.id, s.title, s.keys);
  add("support", "version", "Versão do " + edition.name, "procurar atualização");
  add("support", "update-channel", "Canal de atualização", "beta estável");
  add("support", "cli", "Versão do Claude Code", "CLI");
  add("support", "bug", "Relatar um problema", "erro");
  add("support", "suggestion", "Sugerir uma melhoria");
  add("support", "diagnostics", "Gerar um diagnóstico");
  add("support", "logs", "Registros do app", "logs");
  add("support", "onboarding", "Configuração inicial", "ambiente");
  return entries;
}

export function findSettings(entries: readonly SettingTarget[], query: string): SettingTarget[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries.filter(({ section, title, terms }) => {
    const text = fold([sections[section], title, terms].join(" "));
    return words.every(word => text.includes(word));
  });
}
