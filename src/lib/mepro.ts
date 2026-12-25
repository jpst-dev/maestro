import type { MeproBack, MeproTrack, Session } from "../types";

/** Somente leituras de fundo. Nunca se repete uma transição em caso de erro. */
export function deferredMeproRead(error: unknown): boolean {
  return error === "MEPRO_READ_DEFERRED";
}

export function meproReadError(error: unknown) {
  const reason = String(error);
  const denied = /Sem acesso ao ME.PRO|Token do ME.PRO inválido|Conecte o ME.PRO|conexão com o ME.PRO mudou|respondeu 40[13]/i.test(reason);
  const deferred = deferredMeproRead(error);
  const text = denied ? "Sem acesso aos cards. Confira a conexão com o ME.PRO."
    : deferred ? "O ME.PRO será atualizado na próxima consulta automática."
    : /Limite|Muitas chamadas/.test(reason) ? "Limite de leituras do ME.PRO. Aguarde antes de tentar novamente."
    : "Leitura incompleta do ME.PRO.";
  return { denied, deferred, text };
}

/** Card como a API do ME.PRO devolve (campos que o app pede). */
export type MeproCard = {
  key: string;
  titulo: string | null;
  tipo: string | null;
  status: string | null;
  /** todo, in_progress ou done. */
  statusCategoria: string | null;
  responsavelNome: string | null;
  paiKey: string | null;
  /** Projeto do card (PI, PD, PF, CP…). */
  macro: string | null;
  /** Nível na hierarquia (iniciativa, subprojeto, tarefa, subtarefa…); a Ideia do PI vem sem. */
  profundidade: string | null;
  raizKey: string | null;
  /** Só na leitura de um card (`mepro_issue`). */
  descricao?: string | null;
  /** Só na leitura dos meus cards (`mepro_my_cards`). */
  sprint?: string | null;
  updatedAt?: string | null;
};

/** O que fazer com o status do card ao abrir a aba e ao mergear o MR. */
export type MeproFlow = "ask" | "auto" | "off";
export const MEPRO_FLOWS: [MeproFlow, string][] = [
  ["ask", "Perguntar antes de mover"],
  ["auto", "Mover sozinho"],
  ["off", "Não mexer no status"],
];

export const IN_DEV = "In Development";
/** Revisão nas tarefas do ME.PRO (TASK e tarefas do PI). */
export const IN_REVIEW = "Revisão de Código";
/** Revisão no PD e no PF, onde "Revisão de Código" não existe. */
export const CODE_REVIEW = "Code Review";
export const WAITING_BUILD = "Waiting for Build";
/** Pronto para o QA testar; existe nos três conjuntos de status (tarefas, PF e PD). */
export const READY_TESTING = "Ready for Testing";
const REVIEWS = [IN_REVIEW, CODE_REVIEW];
/** Status de dev de onde o MR aberto ou mergeado ainda leva o card adiante. */
const DEV = [IN_DEV, "Em Andamento"];

/**
 * Status do QA, do suporte e de fechamento: o Maestro nunca move um card que
 * está num deles (a volta do QA, por exemplo, é decisão de quem testou).
 */
const HANDS_OFF = ["Return QA", "Devolvido Solicitante", "Devolução N2", "Devolvido N2", "LIBERADO EM STG", "Preparation For Production"];

/** Nome da revisão no projeto do card: PD e PF usam Code Review. */
export const reviewStatus = (card: Pick<MeproCard, "macro" | "key">): string =>
  /^(PD|PF)$/.test(card.macro ?? card.key.split("-")[0]) ? CODE_REVIEW : IN_REVIEW;

/** Card com fluxo de dev: fora o CP (implantação) e os níveis de produto (Ideia, Iniciativa, subprojeto). */
function hasDevFlow(card: MeproCard): boolean {
  const macro = card.macro ?? card.key.split("-")[0];
  if (macro === "CP") return false;
  // Bug, Incidente e as tarefas deles: todo o PF é de dev.
  if (macro === "PF") return true;
  if (card.profundidade) return card.profundidade === "tarefa" || card.profundidade === "subtarefa";
  return macro !== "PI";
}

/**
 * Chave do ME.PRO da sessão: a do card de onde nasceu ou, se abriu por uma
 * branch (`feature/PI-6037`), a que está no nome dela. Issues do Jira ficam de
 * fora, e a aba maestro também: ela nunca move o status do PDD.
 */
export function meproKey(s: Pick<Session, "card" | "branch" | "kind">): string | null {
  if (s.kind === "maestro") return null;
  if (s.card) return s.card.tracker === "jira" ? null : s.card.key;
  return s.branch?.match(/(?:^|\/)([A-Z][A-Z0-9]*-\d+)(?![\w])/)?.[1] ?? null;
}

/** Card da tarefa em qualquer tela: o de onde ela nasceu (também do Jira) ou o que está no nome da branch. */
export const taskKey = (s: Pick<Session, "card" | "branch" | "kind">): string | null => s.card?.key ?? meproKey(s);

/** O que aconteceu: aba aberta, MR aberto para revisão, MR mergeado ou deploy no trunk. */
export type MeproEvent = "open" | "review" | "merged" | "deployed";

/** Evento do MR (rascunho ainda não é revisão). */
export function mrEvent(cr: { state: string; draft: boolean } | null | undefined): MeproEvent | null {
  if (cr?.state === "merged") return "merged";
  return cr?.state === "open" && !cr.draft ? "review" : null;
}

/**
 * Para onde o card deve ir neste momento, ou null para não mexer. Nunca volta
 * um card e nunca tira um card das mãos do QA ou do suporte. O ponto de partida
 * é qualquer status "a fazer" (To Do, Tarefas pendentes, Ready for Development…).
 */
export function nextStatus(card: MeproCard | undefined, event: MeproEvent): string | null {
  if (!card || !hasDevFlow(card)) return null;
  const status = card.status ?? "";
  if (HANDS_OFF.includes(status)) return null;
  const todo = card.statusCategoria === "todo";
  if (event === "open") return todo ? IN_DEV : null;
  if (event === "review") return todo || DEV.includes(status) ? reviewStatus(card) : null;
  const built = todo || DEV.includes(status) || REVIEWS.includes(status);
  if (event === "merged") return built ? WAITING_BUILD : null;
  return status === WAITING_BUILD && (card.profundidade === "tarefa" || card.profundidade === "subtarefa") ? READY_TESTING : null;
}

/** O que o ME.PRO mostra sobre a chegada do MR ao trunk. `reported` é um deploy depois do merge, sem dizer o commit. */
export type Deployment = { state: "reported"; title: string; at: string } | { state: "waiting" } | { state: "unknown" };

export const deploySaid = ({ title, at }: { title: string; at: string }) =>
  `O ME.PRO mostra ${title ? `o deploy "${title}"` : "um deploy no trunk"} em ${new Date(at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}, depois do merge.`;

/**
 * O deploy que o ME.PRO mostra não prova que levou este código: a pessoa
 * confirma sempre, mesmo no "Mover sozinho". A consulta de destinos já
 * existente confere o status no servidor após o aceite.
 */
export async function runDeployment(card: MeproCard, flow: MeproFlow, proof: Deployment, deps: {
  valid: () => boolean;
  approve: () => Promise<boolean>;
  allowed: () => Promise<string[] | null>;
  move: () => Promise<void>;
}) {
  if (flow === "off" || proof.state !== "reported" || !nextStatus(card, "deployed") || !deps.valid()) return;
  if (!await deps.approve() || !deps.valid()) return;
  const targets = await deps.allowed();
  if (targets?.includes(READY_TESTING) && deps.valid()) await deps.move();
}

/** Etapa de um card, para nunca levar o pai para trás. */
function stage(c: Pick<MeproCard, "status" | "statusCategoria">): number {
  const status = c.status ?? "";
  if (c.statusCategoria === "done") return 9;
  if (c.statusCategoria === "todo") return 0;
  if (DEV.includes(status)) return 1;
  if (REVIEWS.includes(status)) return 2;
  if (status === WAITING_BUILD) return 3;
  if (status === READY_TESTING || status === "Preparação para QA") return 4;
  return 5;
}

/**
 * O pai (Bug do PF, tarefa do PD, história) acompanha as tarefas: quando todas
 * as filhas que não foram canceladas chegaram a `to` (ou passaram), devolve o
 * status para o pai. Nunca volta o pai nem mexe nele com o QA ou o suporte.
 */
export function parentStatus(parent: MeproCard | undefined, children: Pick<MeproCard, "status" | "statusCategoria">[], to: string): string | null {
  if (!parent || !hasDevFlow(parent) || HANDS_OFF.includes(parent.status ?? "")) return null;
  const target = stage({ status: to, statusCategoria: "in_progress" });
  const live = children.filter((c) => c.status !== "Cancelado");
  if (!live.length || live.some((c) => c.status === RETURN_QA || stage(c) < target)) return null;
  return stage(parent) < target ? to : null;
}

/**
 * Confere o destino com os status que o card aceita (`/transitions`). Sem a
 * lista, vale o destino; se a revisão tem o outro nome no projeto, usa ele.
 */
export function acceptedStatus(to: string, destinos: string[] | null): string | null {
  if (!destinos?.length || destinos.includes(to)) return to;
  if (REVIEWS.includes(to)) return REVIEWS.find((r) => destinos.includes(r)) ?? null;
  return null;
}

/** "In Development · Ana Souza" */
export const cardLine = (c: MeproCard) => [c.status, c.responsavelNome].filter(Boolean).join(" · ");

export const RETURN_QA = "Return QA";
export const BACK_LABEL: Record<MeproBack, string> = { qa: "Voltou do QA", reopened: "Card reaberto" };

/**
 * Atualiza o acompanhamento do card com o status lido agora. Uma volta é
 * entrar em Return QA ou sair de um status concluído para um não concluído;
 * ela fica marcada até o card mudar de novo. Card já em Return QA na primeira
 * leitura também conta, para o aviso não se perder com o app fechado.
 */
export function trackCard(prev: MeproTrack | undefined, card: Pick<MeproCard, "key" | "status" | "statusCategoria">): MeproTrack {
  const status = card.status ?? "";
  const category = card.statusCategoria;
  // Outro card (a sessão trocou de branch): começa do zero.
  if (prev?.key !== card.key) prev = undefined;
  if (prev && prev.status === status) return prev;
  const back: MeproBack | null =
    status === RETURN_QA ? "qa" : prev?.category === "done" && category !== null && category !== "done" ? "reopened" : null;
  return { key: card.key, status, category, returns: (prev?.returns ?? 0) + (back ? 1 : 0), back };
}

/** O histórico restaurado da sessão, sozinho, não confirma o retorno nesta conta. */
export function currentReturn(s: Pick<Session, "mepro" | "card" | "branch" | "kind">, cards: Record<string, MeproCard>) {
  const track = s.mepro;
  return !!track?.back && meproKey(s) === track.key && cards[track.key]?.status === track.status;
}

/** Chave do aviso de uma volta: card + número da volta (a próxima reprovação gera outra). */
export const backKey = (t: MeproTrack) => `mepro:${t.key}:${t.returns}`;

/**
 * Pedido ao Claude da aba para montar o comentário de evidência para o QA, no
 * formato que o time já usa nos cards, e enviar pela ferramenta mepro_comment
 * depois do ok do usuário.
 */
export function evidencePrompt(key: string, repo: string): string {
  return [
    `Monte o comentário de evidência de teste do card ${key} para o QA, em wiki do Jira, neste formato:`,
    `*Evidência de teste – ${key} (${repo})*`,
    "*Ambiente:* (Trunk, QA ou STG) · *Data:* · *MR:* (número) · *Build:* (se houver)",
    "h3. Análise e solução (só para Bug): causa e correção, em poucas linhas",
    "h3. Cenário de teste: dados do teste (usuário, WF, pré-pedido, cotação…) e os passos, numerados",
    "h3. Resultado: o que foi validado e o resultado de cada passo",
    "Use o que sabe desta sessão (diff, testes rodados, MR). Não invente dado de teste: o que não souber, deixe [preencher] e me pergunte. Os prints eu anexo na tela do ME.PRO.",
    "Mostre o texto e, quando eu aprovar, envie com a ferramenta mepro_comment do claude-workspace, uma vez só (o ME.PRO não deixa editar nem apagar comentário).",
  ].join("\n");
}
