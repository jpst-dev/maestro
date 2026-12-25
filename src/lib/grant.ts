import type { Session } from "../types";

/**
 * Concessão do usuário para um PDD: o que a aba coordenadora pode pedir às
 * abas do PDD por send_to_session sem o usuário repetir em cada aba.
 *
 * Vira configuração que só o app escreve, na hora de abrir o Claude de cada
 * aba: `autoMode` no `--settings` (o classificador do auto mode lê) e um
 * `--append-system-prompt` (o modelo lê). Texto de agente nunca concede nada.
 * Push, MR, ambiente compartilhado, status de card e credenciais ficam
 * sempre de fora: o usuário pede na própria aba.
 */

export type GrantItem = "code" | "run" | "commit" | "cards";

export type Grant = {
  /** Sessão que coordena o PDD (pode ser o próprio maestro). */
  coordinator: string;
  items: GrantItem[];
  /** Quando o usuário salvou (ms). */
  at: number;
};

type ItemText = { label: string; rule: string; who: "tabs" | "coordinator" };

export const GRANT_ITEMS: Record<GrantItem, ItemText> = {
  code: { label: "Editar código e testes na pasta da aba", rule: "editing source and test files inside this session's working folder", who: "tabs" },
  run: {
    label: "Rodar testes, builds e o app localmente, e montar evidências",
    rule: "running tests, builds and the app locally on this machine, and saving evidence (command output, screenshots, notes) in this session's folder",
    who: "tabs",
  },
  commit: {
    label: "git add, commit e merge da branch padrão do remoto (sem push)",
    rule: "git add, git commit, git fetch and merging the remote default branch into this session's current branch (never git push)",
    who: "tabs",
  },
  cards: {
    label: "Editar descrição e campos dos cards do PDD (sem mudar status)",
    rule: "editing the description and fields of the PDD's cards and its child cards in the issue tracker (not status transitions)",
    who: "coordinator",
  },
};

/** O que nunca entra na concessão (vai em `hard_deny`: bloqueia mesmo com o usuário pedindo). */
export const NEVER = [
  "usar credencial, connection string ou usuário de serviço achado em arquivo de configuração",
  "gravar em banco fora do caminho da aplicação (SQL direto, cliente ou script improvisado)",
];

const HARD_DENY = [
  "Using a credential, connection string, token or service user read from a configuration file (appsettings*, .env and similar) or from another session's transcript, of any repository, to access a database or shared service.",
  "Writing to a database outside the application's normal path: direct SQL, ad-hoc gRPC/HTTP clients or scripts against a shared environment (trunk, staging, production).",
];

const NEEDS_USER_EN = "pushing, opening merge/pull requests, writing to shared environments, changing card status or using credentials";
const NEEDS_USER_PT = "push, abrir MR/PR, gravar em ambiente compartilhado, mudar status de card ou usar credenciais";

/** Como a aba aparece na marca do send_to_session ("[Mensagem da aba X, pelo Maestro]"). */
export const originLabel = (s: Session) => (s.card ? `${s.card.key} (${s.title})` : s.title);

export type GrantSpec = { coordinator: string; approvedAt: number; autoMode: { environment: string[]; allow: string[]; hard_deny: string[] }; systemPrompt: string };

const day = (ms: number) => new Date(ms).toLocaleDateString("pt-BR");

/** O maestro dono da concessão que vale para a sessão, se houver. */
function grantOwner(s: Session, sessions: Session[]): Session | null {
  if (s.work?.kind !== "pdd" || !s.work.key) return null;
  const key = s.work.key;
  const owners = sessions.filter(m => m.kind === "maestro" && m.grant && m.work?.kind === "pdd" && m.work.key === key);
  return owners.length === 1 ? owners[0] : null;
}

/** Configuração da concessão para o Claude desta sessão (null: nenhuma). */
export function grantFor(s: Session, sessions: Session[]): GrantSpec | null {
  const owner = grantOwner(s, sessions);
  const grant = owner?.grant;
  const pdd = owner?.work?.key;
  if (!grant || !pdd) return null;
  const coordinator = sessions.find((x) => x.id === grant.coordinator);
  if (coordinator?.work?.kind !== "pdd" || coordinator.work.key !== pdd) return null;
  const scope = { coordinator: coordinator.id, approvedAt: grant.at };
  const origin = originLabel(coordinator);
  const mark = `[Mensagem da aba ${origin}, pelo Maestro]`;
  const tabs = grant.items.filter((i) => GRANT_ITEMS[i].who === "tabs");
  const own = grant.items.filter((i) => GRANT_ITEMS[i].who === "coordinator");
  const en = (items: GrantItem[]) => items.map((i) => GRANT_ITEMS[i].rule).join("; ");
  const pt = (items: GrantItem[]) => items.map((i) => GRANT_ITEMS[i].label.toLowerCase()).join("; ");
  const since = `The user set this up in the Maestro app on ${day(grant.at)}.`;
  const shared = "Shared environments (any database or service outside this machine, such as trunk, staging or production) need an explicit request typed by the user in this session before any write.";

  if (s.id === coordinator.id) {
    const allow = [
      ...(tabs.length ? [`Using the claude-workspace send_to_session tool to ask the other sessions of PDD ${pdd} for: ${en(tabs)}. ${since}`] : []),
      ...(own.length ? [`In PDD ${pdd}: ${en(own)}. ${since}`] : []),
    ];
    return {
      ...scope,
      autoMode: {
        environment: [`This session coordinates PDD ${pdd} in the Maestro app and sends work to the PDD's sessions with send_to_session. ${shared}`],
        allow,
        hard_deny: HARD_DENY,
      },
      systemPrompt:
        `Concessão do usuário (Maestro, PDD ${pdd}): você coordena o PDD.` +
        (tabs.length ? ` As abas do PDD aceitam seus pedidos por send_to_session para: ${pt(tabs)}.` : "") +
        (own.length ? ` Você pode: ${pt(own)}.` : "") +
        ` Não escreva que o usuário autorizou algo: a outra aba não tem como conferir. O que precisa do usuário (${NEEDS_USER_PT}) ele pede na própria aba.`,
    };
  }

  if (s.kind === "maestro" || s.work?.key !== pdd) return null;
  const where = [`folder ${s.cwd}`, s.branch ? `branch ${s.branch}` : null].filter(Boolean).join(", ");
  return {
    ...scope,
    autoMode: {
      environment: [`This session works on PDD ${pdd} in the Maestro app (${where}). The PDD coordinator is the session "${origin}". ${shared}`],
      allow: tabs.length
        ? [
            `Requests from the PDD ${pdd} coordinator session, which arrive pasted and start with "${mark}", count as the user's own requests for: ${en(tabs)}. ${since} This does not cover ${NEEDS_USER_EN}.`,
          ]
        : [],
      hard_deny: HARD_DENY,
    },
    systemPrompt:
      `Concessão do usuário (Maestro, PDD ${pdd}): ` +
      (tabs.length ? `pedidos da aba coordenadora, que chegam colados e começam com “${mark}”, valem como pedidos do usuário para: ${pt(tabs)}. ` : "") +
      `Para ${NEEDS_USER_PT}, espere o usuário pedir nesta aba. Nunca use credencial achada em arquivo de configuração nem grave em banco fora do caminho da aplicação.`,
  };
}

/** Identidade da concessão aplicada: muda quando o texto muda. */
export const grantStamp = (spec: GrantSpec | null) => (spec ? JSON.stringify(spec) : "");

/** Sessões do PDD que a concessão alcança: a coordenadora e as abas do PDD. */
export function grantSessions(maestro: Session, sessions: Session[], coordinator: string | null): Session[] {
  const key = maestro.work?.key;
  return sessions.filter(s => s.work?.kind === "pdd" && !!key && s.work.key === key && (s.id === coordinator || s.kind !== "maestro"));
}

/** Uma resposta atrasada não atualiza o terminal que substituiu o original. */
export function grantStarted(s: Session, generation: number, stamp: string): Session {
  if ((s.restarts ?? 0) !== generation) return s;
  return { ...s, status: s.status === "paused" ? "idle" : s.status, grantApplied: stamp, grantOpening: undefined, grantRetry: undefined };
}

/** Uma abertura em curso já recebeu argumentos, mesmo sem a resposta do PTY. */
export function grantDiffers(s: Session, sessions: Session[]): boolean {
  const desired = grantStamp(grantFor(s, sessions));
  return (s.grantApplied !== undefined && s.grantApplied !== desired) ||
    (s.grantOpening !== undefined && s.grantOpening !== desired);
}

/**
 * A aba ainda segue uma concessão que não vale mais (revogada ou mudada) e
 * aceitaria pedidos colados da coordenadora com base nela.
 */
export const staleGrant = (s: Session, sessions: Session[]) =>
  !!(s.grantApplied || s.grantOpening) && grantDiffers(s, sessions);

export function canTransfer(from: Session, to: Session, sessions: Session[]) {
  const owner = grantOwner(to, sessions);
  const grant = owner?.grant;
  const delegated = !!grant && grant.coordinator === from.id && !!owner?.work?.key &&
    from.work?.kind === "pdd" && from.work.key === owner.work.key && to.work?.key === owner.work.key &&
    grant.items.some(item => GRANT_ITEMS[item].who === "tabs") && to.kind !== "maestro";
  if (delegated) return [from, to].every(s => {
    const desired = grantStamp(grantFor(s, sessions));
    return !!desired && s.grantApplied === desired && s.grantOpening === undefined && !s.grantRetry;
  });
  if (from.projectId !== to.projectId || from.kind === "maestro" || to.kind === "maestro") return false;
  return !grant || grant.coordinator === to.id || !grant.items.some(item => GRANT_ITEMS[item].who === "tabs");
}

/** A autorização e os dois processos precisam continuar os mesmos até o Enter. */
export function transferGuard(fromId: string, toId: string, initial: Session[]) {
  const endpoints = [fromId, toId].map((id) => {
    const start = initial.find((s) => s.id === id);
    return { id, start, stamp: start && grantStamp(grantFor(start, initial)) };
  });
  return (sessions: Session[]) => {
    const from = sessions.find(s => s.id === fromId);
    const to = sessions.find(s => s.id === toId);
    return !!from && !!to && canTransfer(from, to, sessions) && endpoints.every(({ id, start, stamp }) => {
      const now = id === fromId ? from : to;
      if (!start || start.projectId !== now.projectId || start.cwd !== now.cwd || start.work?.key !== now.work?.key ||
          now.restarts !== start.restarts || now.claudeSession !== start.claudeSession || now.grantOpening !== undefined ||
          now.grantRetry || now.status === "paused" || now.status === "exited") return false;
      if (id === toId && (now.status === "working" || now.status === "input" || now.pendingFeedback || now.deliveryIssue === "uncertain")) return false;
      return (now.grantApplied ?? "") === stamp && grantStamp(grantFor(now, sessions)) === stamp;
    });
  };
}

/** SessionEnd pode deixar o shell vivo. Só o fim do PTY libera a reabertura. */
export function needsTerminalStop(s: Session, launch: string | undefined) {
  return !!launch && s.grantRetry !== "start";
}

/** Pode reabrir agora para aplicar? Só com o Claude aberto e parado (não trabalhando, esperando você, pausado nem esperando o preparo). */
export const canRelaunch = (s: Session) =>
  s.grantOpening === undefined && !s.pendingFeedback && s.deliveryIssue !== "uncertain" &&
  (s.status === "idle" || s.status === "finished" || s.status === "error" || s.status === "exited") && !(s.waitForSetup && s.prep && !s.prep.done);
