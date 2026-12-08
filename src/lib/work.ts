import { invoke } from "@tauri-apps/api/core";
import type { MeproCard } from "./mepro";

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
  | { kind: "plain"; card: MeproCard | null };

export type MeproApi = { issue: (key: string) => Promise<MeproCard>; children: (key: string) => Promise<MeproCard[]> };

/** A REST do ME.PRO pelo backend (comandos `mepro_issue` e `mepro_children`). */
export const meproApi: MeproApi = {
  issue: (key) => invoke<MeproCard>("mepro_issue", { key }),
  children: (key) => invoke<MeproCard[]>("mepro_children", { key }),
};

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

/** Tipo do card pela hierarquia do ME.PRO, sem LLM. Erro de leitura vira card comum. */
export async function classifyCard(key: string, api: MeproApi): Promise<Classified> {
  try {
    return await classify(key, api);
  } catch {
    return { kind: "plain", card: null };
  }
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
      return "";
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

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Tarefa do projeto que o Bug já tem (título começando com `[projeto]`), como o app reusa ao criar. */
export function findBugTask(children: MeproCard[], project: string): MeproCard | null {
  const prefix = fold(`[${project}]`);
  return children.find((c) => fold(c.titulo ?? "").startsWith(prefix)) ?? null;
}

/** Grupo de trabalho que a classificação dá a uma sessão (PDD ou Bug), ou nenhum. */
export function workOf(c: Classified): Work | null {
  return c.kind === "pdd" || c.kind === "repo-task" || c.kind === "bug" || c.kind === "bug-task" ? c.work : null;
}
