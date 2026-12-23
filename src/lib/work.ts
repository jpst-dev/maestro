import { invoke } from "./diagnostics";
import { displayTitle } from "./projects";
import { deferredMeproRead, meproKey, type MeproCard } from "./mepro";
import { fold } from "./search";
import type { Session } from "../types";
import { planTask, type TaskPlan } from "./source";

/**
 * Trabalho de que a sessão faz parte: um PDD (Iniciativa do PI ou subprojeto
 * do PD) ou um Bug/Incidente do PF. Agrupa a barra lateral e o quadro.
 */
export type WorkKind = "pdd" | "bug";
export type Work = { key: string; kind: WorkKind };

/** O que o card colado na Nova tarefa é, e para onde ele leva. */
export type Classified =
  /** PDD ou história: abre o maestro (`focus` = a história colada). */
  | { kind: "pdd"; work: Work; focus: string | null; card: MeproCard }
  /** Tarefa de repositório de um PDD; `parent` é a história. */
  | { kind: "repo-task"; work: Work; parent: string; card: MeproCard }
  | { kind: "bug"; work: Work; card: MeproCard }
  | { kind: "bug-task"; work: Work; parent: string; card: MeproCard }
  /** TASK-n. */
  | { kind: "standalone"; card: MeproCard }
  /** Ideia do PI sem Iniciativa: a planning ainda não aconteceu. */
  | { kind: "no-planning"; card: MeproCard }
  /** Ideia com várias Iniciativas: a pessoa escolhe o PDD. */
  | { kind: "pick-initiative"; options: MeproCard[]; card: MeproCard }
  /** CP, qualquer outro card, ou erro ao ler: o fluxo de hoje. */
  /** `error`: o ME.PRO não respondeu (o diálogo diz por quê). */
  | { kind: "plain"; card: MeproCard | null; error?: string };

export type MeproApi = { issue: (key: string) => Promise<MeproCard>; children: (key: string) => Promise<MeproCard[]> };

/** A REST do ME.PRO pelo backend (comandos `mepro_issue` e `mepro_children`). */
export const meproApi: MeproApi = {
  issue: (key) => invoke<MeproCard>("mepro_issue", { key }),
  children: (key) => invoke<MeproCard[]>("mepro_children", { key }),
};

/** Classificação das sessões restauradas. Cada etapa cede a vez às ações manuais. */
export function backgroundMeproApi(current: () => boolean): MeproApi {
  const read = async <T>(operation: string, key: string) => {
    if (!current()) throw Error("A conexão com o ME.PRO mudou.");
    return invoke<T>(operation, { key, polling: true });
  };
  return { issue: key => read<MeproCard>("mepro_issue", key), children: key => read<MeproCard[]>("mepro_children", key) };
}

const BUG_TYPES = ["Bug", "Incidente", "Bug Improcedente"];
const isInitiative = (c: MeproCard) => c.profundidade === "iniciativa" || c.tipo === "Iniciativa";
const pdd = (key: string): Work => ({ key, kind: "pdd" });

/** Raiz de uma história: no PI, o pai; no PD, o primeiro subprojeto acima (ou a raiz). */
async function storyRoot(story: MeproCard, api: MeproApi): Promise<string | null> {
  if (story.macro !== "PD") return story.paiKey;
  let up = story.paiKey;
  for (let i = 0; up && i < 4; i++) {
    const c = await api.issue(up);
    if (c.profundidade === "subprojeto") return c.key;
    up = c.paiKey;
  }
  return story.raizKey;
}

async function classify(key: string, api: MeproApi): Promise<Classified> {
  const card = await api.issue(key);
  if (/^TASK-\d+$/i.test(key)) return { kind: "standalone", card };
  const macro = card.macro ?? key.split("-")[0];

  if (macro === "PF") {
    if (BUG_TYPES.includes(card.tipo ?? "")) return card.paiKey ? { kind: "plain", card } : { kind: "bug", work: { key: card.key, kind: "bug" }, card };
    // Tarefa ou Subtarefa: sobe até o Bug ou Incidente.
    let up = card.paiKey;
    for (let i = 0; up && i < 3; i++) {
      const c = await api.issue(up);
      if (BUG_TYPES.includes(c.tipo ?? "")) return { kind: "bug-task", work: { key: c.key, kind: "bug" }, parent: card.paiKey!, card };
      up = c.paiKey;
    }
    return { kind: "plain", card };
  }

  if (macro !== "PI" && macro !== "PD") return { kind: "plain", card };
  switch (card.profundidade) {
    case "iniciativa":
    case "subprojeto":
      return { kind: "pdd", work: pdd(card.key), focus: null, card };
    case "tarefa": {
      const root = await storyRoot(card, api);
      return root ? { kind: "pdd", work: pdd(root), focus: card.key, card } : { kind: "plain", card };
    }
    case "subtarefa": {
      if (!card.paiKey) return { kind: "plain", card };
      const root = await storyRoot(await api.issue(card.paiKey), api);
      return root ? { kind: "repo-task", work: pdd(root), parent: card.paiKey, card } : { kind: "plain", card };
    }
  }
  // A Ideia do PI vem sem profundidade: o PDD é a Iniciativa filha.
  if (card.tipo === "Ideia") {
    const options = (await api.children(card.key)).filter(isInitiative);
    if (options.length === 0) return { kind: "no-planning", card };
    if (options.length === 1) return { kind: "pdd", work: pdd(options[0].key), focus: null, card: options[0] };
    return { kind: "pick-initiative", options, card };
  }
  return { kind: "plain", card };
}

/** Uma falha na leitura das filhas não é evidência de que falta criar uma tarefa. */
export async function readTaskCard(key: string, api: MeproApi) {
  const c = await classify(key, api);
  const bugChildren = c.kind === "bug" ? await api.children(c.work.key) : [];
  return { key, c, bugChildren };
}

/** Tipo do card pela hierarquia do ME.PRO, sem LLM. Erro de leitura vira card comum. */
export async function classifyCard(key: string, api: MeproApi): Promise<Classified> {
  try {
    return await classify(key, api);
  } catch (e) {
    return { kind: "plain", card: null, error: String(e) };
  }
}

export async function restoreWork(key: string, api: MeproApi, attempts: Map<string, number>, cycle: number) {
  if ((attempts.get(key) ?? 0) > cycle) return null;
  attempts.set(key, Infinity);
  const result = await classifyCard(key, api);
  if (result.kind === "plain" && deferredMeproRead(result.error)) attempts.set(key, cycle + 1);
  return workOf(result);
}

/** Linha que a Nova tarefa mostra sobre o card colado. */
export function classifiedLabel(c: Classified): string {
  switch (c.kind) {
    case "pdd":
      return c.focus ? `História ${c.focus} · PDD ${c.work.key}` : `PDD ${c.work.key}${c.card.titulo ? ` · ${c.card.titulo}` : ""}`;
    case "repo-task":
      return `Tarefa de ${c.parent} · PDD ${c.work.key}`;
    case "bug":
      return `Bug ${c.work.key}${c.card.titulo ? ` · ${c.card.titulo}` : ""}`;
    case "bug-task":
      return `Tarefa do Bug ${c.work.key}`;
    case "standalone":
      return "Tarefa avulsa";
    case "no-planning":
      return "Ideia sem Iniciativa: a planning ainda não criou o PDD";
    case "pick-initiative":
      return "Ideia com várias Iniciativas: escolha o PDD";
    case "plain":
      return c.error ? `Não consegui ler o card no ME.PRO (${c.error}): abre como card comum` : "";
  }
}

/**
 * Status em que o dev da tarefa já terminou. O ME.PRO não informa a ordem
 * dos status, então a lista é fixa (spec do chat maestro, seção 5).
 */
export const DEV_DONE: readonly string[] = [
  "Waiting for Build",
  "Preparação para QA",
  "Ready For Testing QA",
  "Tests QA",
  "Ready for Testing",
  "QA",
  "EM TESTES",
  "Testes Integrados/Hml (STG)",
  "Preparação para STG",
  "LIBERADO EM STG",
  "Deployment",
  "Preparation For Production",
];

export function devDone(c: Pick<MeproCard, "status" | "statusCategoria">): boolean {
  return c.statusCategoria === "done" || DEV_DONE.includes(c.status ?? "");
}

/** O que o botão da Nova tarefa faz: abrir o maestro, criar a tarefa do Bug ou abrir a aba. */
export function dialogAction(c: Classified | null): "maestro" | "bug" | "task" {
  if (c?.kind === "pdd" || c?.kind === "pick-initiative") return "maestro";
  return c?.kind === "bug" ? "bug" : "task";
}


/** Tarefa do projeto que o Bug já tem (título começando com `[projeto]`), como o app reusa ao criar. */
export function findBugTask(children: MeproCard[], project: string): MeproCard | null {
  const prefix = fold(`[${project}]`);
  return children.find((c) => fold(c.titulo ?? "").startsWith(prefix)) ?? null;
}

/** Grupo de trabalho que a classificação dá a uma sessão (PDD ou Bug), ou nenhum. */
export function workOf(c: Classified): Work | null {
  return c.kind === "pdd" || c.kind === "repo-task" || c.kind === "bug" || c.kind === "bug-task" ? c.work : null;
}

/** `done`/`total`: tarefas da história (no ME.PRO) com o dev concluído, para o progresso do PDD. */
export type StoryGroup = { key: string; title: string | null; sessions: Session[]; done: number; total: number };
/** Um PDD ou Bug na barra lateral: o maestro, as abas diretas e as histórias com as abas delas. */
export type WorkGroup = { work: Work; title: string | null; maestro: Session | null; direct: Session[]; stories: StoryGroup[]; done: number; total: number };
export type WorkGroups = { pdds: WorkGroup[]; bugs: WorkGroup[]; loose: Session[] };

const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key, undefined, { numeric: true });

/** Linhas do cartão Tarefa do Resumo: nada que a própria aba ou a faixa já digam. */
export function taskLines(
  s: Session,
  projectName: string | undefined,
  card: MeproCard | undefined,
  where: ReturnType<typeof whereOf>,
): { title: string; status: string | null; place: string | null } {
  const own = s.card?.key;
  const title = displayTitle(s.title, own, projectName);
  const status = card?.status ?? null;
  if (s.kind === "maestro") return { title, status, place: "Pasta do PDD (PDD.md e contrato.md)" };
  if (!where || where.work.key === own) return { title, status, place: null };
  const label = `${where.work.kind === "bug" ? "Bug" : "PDD"} ${where.work.key}`;
  const clean = (t: string) => displayTitle(t, null, projectName);
  if (where.story && where.story.key !== own) return { title, status, place: `História: ${clean(where.story.title ?? where.story.key)} · ${label}` };
  return { title, status, place: where.workTitle ? `${label} · ${clean(where.workTitle)}` : label };
}

/** História do card: sobe pela árvore do PDD (até 5 níveis) até o filho direto dele. */
export function storyKeyIn(tree: MeproCard[], workKey: string, key: string | null): string | null {
  for (let i = 0; key && i < 5; i++) {
    const c = tree.find((x) => x.key === key);
    if (!c) return null;
    if (c.paiKey === workKey) return c.key;
    key = c.paiKey;
  }
  return null;
}

/** Onde a aba está: o PDD/Bug e a história dele. Nada para aba solta ou maestro. */
export function whereOf(
  s: Session,
  cards: Record<string, MeproCard>,
  trees: Record<string, MeproCard[]>,
): { work: Work; workTitle: string | null; story: { key: string; title: string | null } | null } | null {
  if (!s.work || s.kind === "maestro") return null;
  const tree = trees[s.work.key] ?? [];
  const key = storyKeyIn(tree, s.work.key, meproKey(s)) ?? (s.parent && s.parent !== s.work.key ? s.parent : null);
  const title = (k: string) => tree.find((c) => c.key === k)?.titulo ?? cards[k]?.titulo ?? null;
  return { work: s.work, workTitle: cards[s.work.key]?.titulo ?? null, story: key ? { key, title: title(key) } : null };
}

/**
 * Sessões agrupadas por trabalho. Num PDD, as histórias vêm da árvore do
 * ME.PRO (as sem aba ficam "a abrir") e o progresso conta as tarefas com o dev
 * concluído. `narrowed` (filtro ou busca): só o que tem sessão visível.
 */
export function groupByWork(sessions: Session[], cards: Record<string, MeproCard>, trees: Record<string, MeproCard[]>, narrowed: boolean): WorkGroups {
  const groups = new Map<string, WorkGroup>();
  const loose: Session[] = [];
  const storyOf = (g: WorkGroup, key: string) => {
    let h = g.stories.find((x) => x.key === key);
    if (!h) g.stories.push((h = { key, title: cards[key]?.titulo ?? null, sessions: [], done: 0, total: 0 }));
    return h;
  };
  for (const s of sessions) {
    if (!s.work) {
      loose.push(s);
      continue;
    }
    let g = groups.get(s.work.key);
    if (!g) groups.set(s.work.key, (g = { work: s.work, title: cards[s.work.key]?.titulo ?? null, maestro: null, direct: [], stories: [], done: 0, total: 0 }));
    if (s.kind === "maestro") g.maestro = s;
    else if (s.parent && s.parent !== s.work.key) storyOf(g, s.parent).sessions.push(s);
    else g.direct.push(s);
  }
  for (const g of groups.values()) {
    const tree = trees[g.work.key] ?? [];
    const storyKey = (k: string | null) => storyKeyIn(tree, g.work.key, k);
    // Aba da história, ou com a mãe no próprio PDD (o create_task antigo fazia
    // assim): vai para o grupo da história do card dela.
    g.direct = g.direct.filter((s) => {
      const k = meproKey(s);
      const h = storyKey(k);
      if (!h) return true;
      // A aba da própria história vem primeiro, como a mãe do grupo.
      if (h === k) storyOf(g, h).sessions.unshift(s);
      else storyOf(g, h).sessions.push(s);
      return false;
    });
    const stories = tree.filter((c) => c.paiKey === g.work.key);
    for (const c of stories) storyOf(g, c.key).title = c.titulo;
    const tasks = tree.filter((c) => stories.some((h) => h.key === c.paiKey));
    g.total = tasks.length;
    g.done = tasks.filter(devDone).length;
    for (const h of g.stories) {
      const own = tasks.filter((c) => c.paiKey === h.key);
      h.total = own.length;
      h.done = own.filter(devDone).length;
    }
    if (narrowed) g.stories = g.stories.filter((h) => h.sessions.length > 0);
    g.stories.sort(byKey);
  }
  const all = [...groups.values()].sort((a, b) => byKey(a.work, b.work));
  return { pdds: all.filter((g) => g.work.kind === "pdd"), bugs: all.filter((g) => g.work.kind === "bug"), loose };
}

/** Botões de filtro do quadro: um por PDD ou Bug, com o progresso do dev no PDD. Sem contar abas maestro. */
export type WorkChip = {
  key: string;
  kind: Work["kind"];
  /** Título do PDD/Bug no ME.PRO (null sem token ou ainda sem resposta). */
  title: string | null;
  label: string;
  count: number;
  tip: string;
  /** Estado de cada história do PDD, na ordem: a barrinha do filtro. */
  segs: ReturnType<typeof storyState>[];
};

export function workChips(sessions: Session[], trees: Record<string, MeproCard[]>, cards: Record<string, MeproCard> = {}): WorkChip[] {
  const g = groupByWork(sessions, cards, trees, false);
  return [...g.pdds, ...g.bugs]
    .map((w) => {
      const count = sessions.filter((s) => s.kind !== "maestro" && s.work?.key === w.work.key).length;
      const progress = w.work.kind === "pdd" && w.total > 0;
      const tabs = `${count} aba${count === 1 ? "" : "s"}`;
      return {
        key: w.work.key,
        kind: w.work.kind,
        title: w.title,
        label: progress ? `${w.work.key} · ${w.done}/${w.total}` : w.work.key,
        count,
        // A dica diz o que cada número é: progresso do dev e quantas abas o filtro mostra.
        tip: [w.work.kind === "pdd" ? `PDD ${w.work.key}` : `Bug ${w.work.key}`, w.title, progress && `${w.done} de ${w.total} tarefas com o dev concluído`, tabs].filter(Boolean).join(" · "),
        segs: w.work.kind === "pdd" ? w.stories.map(storyState) : [],
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

/** Aba já aberta para o card (o maestro não conta): a Nova tarefa foca ela em vez de abrir outra na mesma pasta. */
export function findCardTab(sessions: Session[], key: string): Session | null {
  return sessions.find((s) => s.kind !== "maestro" && s.card?.key === key) ?? null;
}

/** Na Nova tarefa, lugar da chave da tarefa do projeto que só é criada na abertura do Bug. */
export const BUG_TASK_TOKEN = "{tarefa}";

/** Plano da aba que abre na tarefa do projeto sob o Bug: o primeiro pedido manda ler o Bug, onde está o problema. */
export function bugPlan(task: Pick<MeproCard, "key" | "titulo">, bug: { key: string; title: string }, meproUrl: string): TaskPlan {
  const own = planTask(task.titulo ?? "", { kind: "card", key: task.key }, meproUrl);
  const prompt = `Esta tarefa é do Bug ${bug.key} (${bug.title}): leia o Bug pelo MCP do ME.PRO (getIssue ${bug.key}) para entender o problema. ${own.prompt ?? ""}`;
  return { ...own, prompt, parent: bug.key, work: { key: bug.key, kind: "bug" } };
}

/**
 * Plano da tarefa filha criada na abertura do Bug, com as escolhas da Nova
 * tarefa. O texto do editor fica como a pessoa deixou, só com a chave da
 * filha no lugar de `{tarefa}`; apagado, continua sem mensagem. Sem texto do
 * editor (outros caminhos), o pedido é o da filha, com perfil e pedido.
 */
export function bugTaskPlan(task: MeproCard, asked: TaskPlan, meproUrl: string): TaskPlan {
  const child = bugPlan(task, asked.bug!, meproUrl);
  // O contexto que veio com o pedido (instruções de quem abriu a tarefa pela ferramenta) segue para a filha.
  const kept: TaskPlan = { ...child, context: child.context ?? asked.context, request: asked.request, launch: asked.launch, profileInstructions: asked.profileInstructions };
  if (asked.firstPrompt === undefined) return kept;
  return { ...kept, firstPrompt: asked.firstPrompt?.split(BUG_TASK_TOKEN).join(task.key) ?? null };
}

/**
 * Primeiro pedido da aba que investiga um Bug quando a pessoa ainda não sabe o
 * repositório: só leitura, e a tarefa do projeto só nasce depois do ok dela.
 * `likely` é o projeto escolhido na Nova tarefa, em cuja pasta a aba abre.
 */
export function investigationPrompt(bug: { key: string; title: string }, likely: string): string {
  return [
    `Vamos investigar o Bug ${bug.key} do ME.PRO (${bug.title}) antes de abrir a tarefa: ainda não sei em qual repositório está a correção.`,
    "",
    `1. Leia o Bug pelo MCP do ME.PRO (getIssue ${bug.key}; comentários, vínculos e filhos se ajudarem).`,
    `2. Veja os repositórios cadastrados com list_projects do MCP do Maestro (claude-workspace) e procure neles, só lendo, onde está o código envolvido. Comece por ${likely}, que é a pasta desta sessão.`,
    "3. Me diga qual é o repositório (ou quais), com os arquivos e o motivo, e o que ainda ficou em dúvida.",
    "",
    "Não altere código, não crie branch nem card e não mude o status do Bug.",
    `Quando eu confirmar o repositório, abra a tarefa com create_task do MCP do Maestro: project = o repositório confirmado, bug = ${bug.key} e instructions com o que você descobriu (causa provável, arquivos e como reproduzir). Isso cria a tarefa do projeto sob o Bug e abre a aba nela.`,
  ].join("\n");
}

/** Plano da aba de investigação: fica no grupo do Bug, sem card próprio e sem criar a tarefa do projeto. */
export function investigationPlan(bug: { key: string; title: string }, likely: string): TaskPlan {
  const name = `Investigar ${bug.key}`;
  return {
    ...planTask(name, null),
    title: name,
    prompt: investigationPrompt(bug, likely),
    parent: bug.key,
    work: { key: bug.key, kind: "bug" },
    investigation: true,
  };
}

/** A aba que já investiga este Bug, se existe: a Nova tarefa leva até ela em vez de abrir outra na mesma pasta. */
export function findInvestigation(sessions: Session[], bugKey: string): Session | null {
  return sessions.find((s) => s.kind === "investigation" && s.work?.key === bugKey) ?? null;
}

export type LooseRow = { session: Session; depth: 0 | 1 };

/**
 * Abas sem PDD nem Bug, por projeto, para a seção Projetos. A subtarefa fica
 * logo abaixo da aba mãe (a do card `parent`), mesmo que seja de outro projeto;
 * sem a mãe entre as dadas, fica no próprio projeto.
 */
export function looseByProject(loose: Session[]): Map<string, LooseRow[]> {
  const motherOf = new Map(loose.map((s) => [s.id, s.parent ? loose.find((x) => x.id !== s.id && !x.parent && x.card?.key === s.parent) : undefined]));
  const out = new Map<string, LooseRow[]>();
  for (const s of loose) {
    if (motherOf.get(s.id)) continue;
    const children = loose.filter((c) => motherOf.get(c.id) === s).map((c) => ({ session: c, depth: 1 as const }));
    out.set(s.projectId, [...(out.get(s.projectId) ?? []), { session: s, depth: 0 }, ...children]);
  }
  return out;
}

/** Árvores novas dos PDDs com aba; a que falhou agora fica com a anterior, para o progresso não sumir até a próxima leitura. */
export function mergeTrees(prev: Record<string, MeproCard[]>, next: Record<string, MeproCard[]>, keys: string[]): Record<string, MeproCard[]> {
  return Object.fromEntries(keys.flatMap((k) => (next[k] ?? prev[k] ? [[k, next[k] ?? prev[k]]] : [])));
}

/** Estado de uma história na barra de progresso do PDD: dev concluído, em andamento ou ainda a abrir. */
export function storyState(h: StoryGroup): "done" | "active" | "open" {
  if (h.total > 0 && h.done === h.total) return "done";
  return h.sessions.length > 0 || h.done > 0 ? "active" : "open";
}
