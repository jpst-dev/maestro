import type { Recipe } from "./lib/recipe";
import type { Work } from "./lib/work";
import type { Grant } from "./lib/grant";
import type { Opening } from "./lib/opening";

export type Project = {
  id: string;
  name: string;
  path: string;
  color: string;
  mono: string;
  /** Preparo das worktrees deste projeto. */
  recipe?: Recipe;
  /** Builds de fora do GitHub/GitLab que o quadro acompanha pela branch. */
  builds?: ProjectBuilds;
};

/** Ids de configuração do TeamCity e caminhos de job do Jenkins, um por item. */
export type ProjectBuilds = { teamcity: string[]; jenkins: string[] };

/** Andamento do preparo da worktree. */
export type PrepState = { step: string; done: boolean; problems: string[] };

/**
 * Estado vindo dos hooks do Claude Code:
 * - idle: aberta, sem pedido em andamento
 * - working: trabalhando
 * - input: pediu aprovação ou fez uma pergunta
 * - finished: terminou de responder
 * - error: a rodada parou com erro da API (ex.: limite de uso)
 * - exited: o Claude saiu; o terminal continua aberto
 * - paused: aba reaberta com o app; o Claude volta (--resume) quando você abre a aba
 */
export type SessionStatus = "idle" | "working" | "input" | "finished" | "error" | "exited" | "paused";

export type Limit = { usedPercentage: number; resetsAt: number | null };

/** O que a statusLine do Claude Code informa. */
export type Usage = {
  model: string | null;
  /** Id do modelo (ex.: claude-opus-5-5), usado para retomar a conversa. */
  modelId?: string | null;
  effort: string | null;
  contextPercent: number | null;
  /** Tokens na janela de contexto agora e o tamanho dela. */
  contextTokens?: number | null;
  contextSize?: number | null;
  /** Custo estimado da sessão (preço de API), tempo aberta e tempo de API (ms). */
  costUsd?: number | null;
  durationMs?: number | null;
  apiDurationMs?: number | null;
  linesAdded?: number | null;
  linesRemoved?: number | null;
  fiveHour: Limit | null;
  sevenDay: Limit | null;
  /** Quando chegou (ms), para saber qual sessão tem os limites mais novos. */
  receivedAt: number;
};

/** Evento `pty://activity` enviado pelo backend. */
export type ActivityPayload = {
  id: string;
  status: SessionStatus;
  summary: string | null;
  tool: string | null;
  subagents: number;
  error: string | null;
  /** Conversa do Claude Code (dos hooks), para retomar com --resume. */
  claudeSession?: string | null;
  transcript?: string | null;
  permissionMode?: string | null;
  /** Última resposta do agente (hook Stop). */
  lastMessage?: string | null;
  turnId?: string | null;
};

export type Session = {
  id: string;
  projectId: string;
  title: string;
  status: SessionStatus;
  branch: string | null;
  /** Resolved starting branch of a new worktree, before it has an MR. */
  taskBase?: { branch: string; target: string };
  /** Pasta onde o Claude Code roda: a do projeto ou a de uma worktree. */
  cwd: string;
  /** Preenchido quando a sessão roda numa worktree separada. */
  worktreePath?: string;
  /** Resumo de uma linha do último pedido. */
  summary?: string | null;
  tool?: string | null;
  subagents?: number;
  error?: string | null;
  /** Terminou/errou/pediu algo e você ainda não abriu a sessão. */
  unseen?: boolean;
  /** Quando passou a precisar de você (ms), para ordenar a fila. */
  attentionAt?: number;
  /** Quando o estado mudou pela última vez (ms), para o "há 5 min". */
  statusAt?: number;
  /** Progresso da lista de tarefas do Claude (TodoWrite) na conversa. */
  todos?: { done: number; total: number } | null;
  usage?: Usage;
  /** Card do ME.PRO de onde a tarefa nasceu. */
  /** Card do ME.PRO ou issue do Jira de onde a tarefa nasceu. */
  card?: { key: string; url: string; tracker?: "jira" } | null;
  /** Tempo trabalhado pelo Claude desde o último commit (ms), para o "Tempo" do commit. */
  workedMs?: number;
  /** Desde quando está trabalhando agora (ms); só com o app aberto. */
  workingSince?: number;
  /** Chave do card da tarefa mãe (ex.: a PI), quando a sessão é uma subtarefa. */
  parent?: string | null;
  /** Último status visto do card no ME.PRO e se ele voltou (QA reprovou ou reabriram). */
  mepro?: MeproTrack;
  /** Só no maestro: avisos das abas do PDD já mandados (ou já vistos ao abrir). */
  news?: string[];
  /** Último aviso do PR ou do ME.PRO enviado ao terminal. */
  feedback?: { key: string; at: number };
  /** Todos os avisos enviados nesta sessão, mas só as correções automáticas contam para o limite. */
  automation?: { count: number; keys: string[]; lastAt?: number; paused?: boolean };
  /**
   * Aba pausada que vai retomar já com um pedido do MR (`claude --resume`
   * com o texto). Some quando o terminal abre; só vale com o app aberto.
   */
  followup?: { key: string; text: string };
  /** Chave reservada antes de escrever no terminal, até a confirmação do Enter. */
  pendingFeedback?: string;
  /** Não repetir automaticamente se o preparo ou a entrega ao terminal falhou. */
  deliveryIssue?: "failed" | "uncertain";
  /** Texto da issue de origem, entregue ao Claude num arquivo ao abrir. */
  context?: string | null;
  /** Primeiro pedido enviado ao Claude ao abrir a sessão. */
  prompt?: string | null;
  /** Modelo, esforço e modo escolhidos na Nova tarefa (valem mais que os das Configurações). */
  launch?: Launch | null;
  /** Variáveis da receita do projeto para o terminal da sessão. */
  env?: Record<string, string>;
  /** Links da receita, desfeitos antes de remover a worktree. */
  links?: string[];
  /** Pasta da tarefa ({raiz}), apagada se ficar vazia. */
  root?: string;
  prep?: PrepState;
  /** `setupAgentStartupPolicy: wait-for-setup`: o Claude só abre depois do preparo. */
  waitForSetup?: boolean;
  /** Conversa do Claude Code nesta aba, para retomar ao reabrir o app. */
  claudeSession?: string | null;
  /** Arquivo .jsonl da conversa (existe depois do primeiro pedido). */
  transcript?: string | null;
  permissionMode?: string | null;
  /** O app fechou com o Claude trabalhando ou esperando você nesta aba. */
  interrupted?: boolean;
  /** Visão da aba: o terminal do Claude ou a conversa em formato de chat. */
  view?: SessionView;
  /** CLI da aba: o Codex no lugar do Claude Code (só no terminal). Vazio = Claude. */
  agent?: Agent;
  turnId?: string | null;
  /** Última resposta do agente (hook Stop), para outra aba ler pelo read_session. */
  lastMessage?: string | null;
  /** Aba maestro: coordena um PDD inteiro, na pasta do PDD. */
  kind?: "maestro" | "investigation";
  /** PDD ou Bug de que a sessão faz parte (agrupa a barra lateral e o quadro). */
  work?: Work | null;
  /** Aba maestro: o que a coordenadora pode pedir às abas do PDD (ver lib/grant). */
  grant?: Grant | null;
  /** Concessão com que o Claude desta aba foi aberto (`grantStamp`). */
  grantApplied?: string;
  /** Configuração enviada ao PTY enquanto a abertura ainda não respondeu. */
  grantOpening?: string;
  /** Reaplicar após falha exige ação da pessoa. Só vale nesta execução. */
  grantRetry?: "stop" | "start";
  /** Vezes que o app reabriu o Claude da aba nesta execução (remonta o terminal). */
  restarts?: number;
  /** Aba pedida na Nova tarefa que ainda está abrindo (sem terminal; não vai para o disco). */
  opening?: Opening;
};

export type SessionView = "terminal" | "chat";

/** Como abrir o Claude de uma tarefa nova; vazio = o padrão das Configurações. */
export type Launch = { profileName?: string; model?: string | null; effort?: string | null; mode?: string | null; agent?: Agent };

/** CLI que roda na aba. Sem valor = Claude Code. */
export type Agent = "claude" | "codex";

export type Worktree = { path: string; branch: string | null; main: boolean; root?: string; warning?: string; base?: string };

/** Onde a nova tarefa vai rodar. */
export type TaskTarget =
  /** `base`: branch de onde a branch nova nasce (padrão: a branch padrão do remoto). */
  | { kind: "new-worktree"; dirName: string; branch: string; existing: boolean; base?: string }
  | { kind: "main" }
  | { kind: "existing"; path: string; branch: string | null };

/** O card voltou para o dev: reprovado pelo QA (Return QA) ou reaberto depois de concluído. */
export type MeproBack = "qa" | "reopened";

/** Acompanhamento do card da sessão no ME.PRO. `returns` conta as voltas, para cada uma virar um aviso. */
export type MeproTrack = { key: string; status: string; category: string | null; returns: number; back?: MeproBack | null };
