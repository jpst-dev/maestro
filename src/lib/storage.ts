import { readProfiles, type AgentProfile } from "./agentProfiles";
import type { MeproFlow } from "./mepro";
import { readArchived, type ArchivedSession } from "./archive";
import { load } from "@tauri-apps/plugin-store";
import type { Project, Session, SessionView } from "../types";
import { restoreSessions, toSaved, type ResumeMode } from "./restore";
import { DEFAULT_MEPRO_URL } from "./source";
import { DEFAULT_WORKTREE_TEMPLATE } from "./recipe";
import { DEFAULT_GITHUB_URL, DEFAULT_GITLAB_URL } from "./board";
import { EDITION } from "./edition";
import type { UpdateChannel } from "./update";
import { readModes, sameModes, type FeedbackModes } from "./feedback";
import { readTheme, type Theme } from "./theme";
import { readHistory, type History } from "./sessionHistory";

const FILE = "workspace.json";

export type Settings = {
  /** Cores do app (Configurações › Geral). */
  theme: Theme;
  agentProfiles: AgentProfile[];
  /** Argumentos extras passados ao `claude` em toda sessão nova (ex.: --model opus). */
  claudeArgs: string;
  /** Modelo das sessões novas (apelido do `--model`; vazio = o da conta). */
  model: string;
  /** Esforço das sessões novas (`--effort`; vazio = o padrão do modelo). */
  effort: string;
  /** Modelo da aba maestro de um PDD (vazio = o das sessões). */
  maestroModel: string;
  /** Esforço da aba maestro de um PDD (vazio = o das sessões). */
  maestroEffort: string;
  /** Endereço do ME.PRO, para reconhecer links de card e abrir o card. */
  meproUrl: string;
  /** Sigla do time no começo dos commits de card (ex.: APIA); vazio = sem sigla. */
  teamTag: string;
  /** Status do card no ME.PRO ao abrir a aba (In Development) e ao mergear (Waiting for Build). */
  meproFlow: MeproFlow;
  /** Modelo da pasta das worktrees novas ({tarefa}, {repo}). */
  worktreeTemplate: string;
  /** Endereço do GitLab do quadro. O token fica no cofre do sistema. */
  gitlabUrl: string;
  reviewProjects?: string[];
  /** Endereço do GitHub (github.com ou Enterprise). O token fica no cofre do sistema. */
  githubUrl: string;
  /** Endereço do Jira (vazio = sem Jira). A credencial fica no cofre do sistema. */
  jiraUrl: string;
  /** Endereço do TeamCity (vazio = sem TeamCity). O token fica no cofre do sistema. */
  teamcityUrl: string;
  /** Endereço do Jenkins (vazio = sem Jenkins). Usuário e API token ficam no cofre do sistema. */
  jenkinsUrl: string;
  /** Chave solta (ABC-123) no "Criar a partir de" é card do ME.PRO ou issue do Jira. */
  keySource: "mepro" | "jira";
  /** Avisar o Claude quando o PR ou o card pede algo, com um modo por assunto. */
  feedbackModes: FeedbackModes;
  /** MCP oficial de cada serviço dado ao Claude das sessões. */
  mcp: { github: boolean; gitlab: boolean; jira: boolean };
  /** Abas ao reabrir o app: retomar ao abrir a aba, todas na hora, ou nenhuma. */
  resumeMode: ResumeMode;
  /** Notificação do sistema quando uma sessão fora da tela termina ou precisa de você. */
  notify: boolean;
  /** Modo de permissão das sessões novas ("default" = pedir aprovação). A Nova tarefa troca por sessão. */
  permissionMode: string;
  /** Visão das sessões novas: terminal ou chat (dá para trocar em cada aba). */
  defaultView: SessionView;
  /** Argumentos extras do `codex` em toda aba nova do Codex. */
  codexArgs: string;
  /** Modelo das abas novas do Codex (`-m`; vazio = o do config.toml). */
  codexModel: string;
  /** Esforço das abas novas do Codex (`model_reasoning_effort`; vazio = o do config.toml). */
  codexEffort: string;
  /** Roda os hooks de status sem a confiança do /hooks (`--dangerously-bypass-hook-trust`). */
  codexHookTrust: boolean;
  /** Configuração inicial concluída ou pulada (a tela só volta pelas Configurações). */
  onboarded: boolean;
  /** Canal de atualização. Sem valor: Beta se a versão instalada for beta, senão Estável. */
  updateChannel?: UpdateChannel;
};

export const DEFAULT_SETTINGS: Settings = { theme: "grafite", agentProfiles: readProfiles(undefined), claudeArgs: "", model: "", effort: "", maestroModel: "fable", maestroEffort: "", meproUrl: DEFAULT_MEPRO_URL, teamTag: EDITION.defaults.teamTag, meproFlow: "ask", worktreeTemplate: DEFAULT_WORKTREE_TEMPLATE, gitlabUrl: DEFAULT_GITLAB_URL, githubUrl: DEFAULT_GITHUB_URL, jiraUrl: "", teamcityUrl: "", jenkinsUrl: "", keySource: "mepro", feedbackModes: sameModes("button"), mcp: { github: false, gitlab: false, jira: false }, notify: true, resumeMode: "lazy", permissionMode: "default", defaultView: "terminal", codexArgs: "", codexModel: "", codexEffort: "", codexHookTrust: true, onboarded: false };

const store = () => load(FILE, { autoSave: true, defaults: {} });

/** Valor gravado num formato que esta versão não entende: ler como vazio apagaria o original. */
function unexpected(key: string): never {
  throw new Error(`"${key}" está num formato inesperado`);
}

export async function loadProjects(): Promise<Project[]> {
  const saved = await (await store()).get<unknown>("projects");
  if (saved == null) return [];
  return Array.isArray(saved) ? (saved as Project[]) : unexpected("projects");
}

export async function saveProjects(projects: Project[]) {
  await (await store()).set("projects", projects);
}

/** Abas da última vez, pausadas (o Claude volta com --resume). */
export async function loadSessions(projectIds: string[]): Promise<Session[]> {
  const saved = await (await store()).get<unknown>("sessions");
  if (saved != null && !Array.isArray(saved)) unexpected("sessions");
  return restoreSessions(saved, projectIds);
}

// O autosave da tela e as reservas do PTY compartilham a chave "sessions".
// O erro chega ao chamador, mas não impede a gravação seguinte.
let sessionWrites = Promise.resolve();
export function saveSessions(sessions: Session[], durable = false) {
  const snapshot = toSaved(sessions);
  const write = sessionWrites.then(async () => {
    const workspace = await store();
    await workspace.set("sessions", snapshot);
    if (durable) await workspace.save();
  });
  sessionWrites = write.catch(() => {});
  return write;
}

export async function loadSettings(): Promise<Settings> {
  const raw = await (await store()).get<unknown>("settings");
  if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) unexpected("settings");
  // O modo único antigo não é regravado: uma versão antiga que abrir este arquivo volta a pedir o clique.
  const { feedbackMode, ...saved } = (raw ?? {}) as Partial<Settings> & { feedbackMode?: unknown };
  return { ...DEFAULT_SETTINGS, ...saved, theme: readTheme(saved.theme), agentProfiles: readProfiles(saved.agentProfiles), feedbackModes: readModes(saved.feedbackModes, feedbackMode), mcp: { ...DEFAULT_SETTINGS.mcp, ...saved.mcp } };
}

export async function saveSettings(settings: Settings) {
  await (await store()).set("settings", { ...settings, agentProfiles: readProfiles(settings.agentProfiles) });
}

/** Sessões arquivadas depois do merge (as mais novas primeiro). */
export async function loadArchived(): Promise<ArchivedSession[]> {
  return readArchived(await (await store()).get("archived"));
}

export async function saveArchived(list: ArchivedSession[]) {
  await (await store()).set("archived", list);
}

// O histórico fica num arquivo só dele: o workspace.json é regravado a cada
// mudança das abas, e uma falha aqui não pode encostar nas reservas de envio.
const historyStore = () => load("history.json", { autoSave: true, defaults: {} });

/** Rejeita se o disco falhar ou se o arquivo for de uma versão mais nova (não gravar por cima). */
export async function loadHistory(): Promise<History> {
  const history = readHistory(await (await historyStore()).get("history"));
  if (!history) throw new Error("Histórico gravado por uma versão mais nova do Maestro");
  return history;
}

let historyWrites = Promise.resolve();
export function saveHistory(history: History) {
  const write = historyWrites.then(async () => (await historyStore()).set("history", history));
  historyWrites = write.catch(() => {});
  return write;
}
