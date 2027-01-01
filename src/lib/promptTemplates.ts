import { DEFAULT_MAESTRO_TEMPLATE, MAESTRO_VARS, maestroPrompt, maestroTemplateIssues } from "./maestro";
import { defaultTemplate, fillTemplate, TEMPLATE_ORIGINS, TEMPLATE_VARS, unknownVars, type TemplateOrigin } from "./source";

/**
 * Central de prompts (Configurações › Prompts): o modelo salvo em arquivo, o
 * rascunho da tela e o que fazer quando o arquivo muda por fora. A leitura e a
 * gravação ficam no Rust (`templates.rs`); aqui, só as regras.
 */

/** Modelos editáveis: as origens de tarefa comum e, à parte, o coordenador de PDD. */
export type PromptKind = TemplateOrigin | "maestro";
export const PROMPT_KINDS: readonly PromptKind[] = [...TEMPLATE_ORIGINS, "maestro"];

/** Versão de um arquivo que não existe (igual à do Rust). */
export const ABSENT = "absent";

/** Modelo de uma origem como está no disco. `text` null: sem arquivo ou em branco, vale o padrão. */
export type TemplateState = { text: string | null; version: string; error: string | null };
export type TemplateStates = Partial<Record<PromptKind, TemplateState>>;

/** Resposta de gravar ou restaurar: feito, ou o arquivo mudou desde a leitura (nada foi alterado). */
export type TemplateOutcome = { status: "done"; version: string } | { status: "conflict"; text: string | null; version: string; error?: string | null };

export const TEMPLATE_LABELS: Record<PromptKind, string> = {
  card: "Card do ME.PRO",
  jira: "Issue do Jira",
  issue: "Issue do GitHub ou GitLab",
  link: "Link",
  maestro: "Maestro de PDD",
};

/** Padrão do app para o modelo. */
export const promptDefault = (kind: PromptKind): string => (kind === "maestro" ? DEFAULT_MAESTRO_TEMPLATE : defaultTemplate(kind));

/** Variáveis que o modelo preenche. */
export const promptVars = (kind: PromptKind): readonly string[] => (kind === "maestro" ? MAESTRO_VARS : TEMPLATE_VARS[kind]);

/** Avisos sobre o texto (nenhum impede salvar): variável desconhecida e, no maestro, o que ele deixa de dizer. */
export function promptIssues(kind: PromptKind, text: string): string[] {
  if (kind === "maestro") return maestroTemplateIssues(text);
  const unknown = unknownVars(kind, text);
  if (!unknown.length) return [];
  return [`${unknown.length === 1 ? "Variável desconhecida" : "Variáveis desconhecidas"} nesta origem: ${unknown.map((v) => `{${v}}`).join(", ")}. Vai para o pedido como texto, sem troca.`];
}

/** Dados fictícios para a prévia. */
const SAMPLE: Record<TemplateOrigin, Record<string, string>> = {
  card: { chave: "LOJA-142", titulo: "Desconto do cliente no total" },
  jira: { chave: "LOJA-876", titulo: "Login com SSO quebra no Safari" },
  issue: { numero: "12", titulo: "Exportar faturas em CSV" },
  link: { url: "https://exemplo.dev/docs/frete" },
};

/** Como o texto fica num exemplo fictício; variável que o modelo não tem continua literal. */
export const templatePreview = (kind: PromptKind, text: string): string =>
  kind === "maestro" ? (text.trim() ? maestroPrompt("LOJA-900", "LOJA-912", text) : "") : fillTemplate(text, SAMPLE[kind]);

/** Põe `{nome}` no lugar da seleção e diz onde o cursor fica. */
export function insertVar(text: string, start: number, end: number, name: string): { text: string; caret: number } {
  const token = `{${name}}`;
  return { text: text.slice(0, start) + token + text.slice(end), caret: start + token.length };
}

/** Texto em vigor para a origem: o do arquivo, ou o padrão do app. */
export const savedTemplate = (origin: PromptKind, state: TemplateState | undefined): string => state?.text ?? promptDefault(origin);

/** Por que o rascunho não pode ser salvo (null: pode). */
export const saveProblem = (draft: string): string | null =>
  draft.trim() ? null : "Um modelo vazio não pode ser salvo. Para voltar ao texto do app, use Restaurar padrão.";

/** Rascunho de uma origem: o texto na tela, o arquivo em que ele se baseia e o conflito pendente. */
export type TemplateEdit = {
  origin: PromptKind;
  draft: string;
  base: TemplateState;
  conflict: TemplateState | null;
  // A pessoa voltou a editar depois de confirmar a restauração desta origem.
  resetDraft?: "pending" | "conflict";
};

export const openTemplate = (origin: PromptKind, state: TemplateState): TemplateEdit => ({ origin, draft: savedTemplate(origin, state), base: state, conflict: null });

export function editDirty(e: TemplateEdit): boolean {
  if (e.resetDraft === "pending") return true;
  const saved = e.resetDraft === "conflict" && e.conflict ? e.conflict : e.base;
  return e.draft !== savedTemplate(e.origin, saved);
}

/** Termina a espera de uma restauração sem apagar a edição feita depois do pedido. */
export function finishResetDraft(e: TemplateEdit, conflict = e.conflict): TemplateEdit {
  if (conflict) {
    if (!conflict.error && e.draft === savedTemplate(e.origin, conflict)) return openTemplate(e.origin, conflict);
    return { ...e, conflict, resetDraft: "conflict" };
  }
  return { ...openTemplate(e.origin, e.base), draft: e.draft };
}

/**
 * O arquivo foi lido de novo (a janela voltou a ter foco, ou a gravação achou
 * outra versão). Sem rascunho, a tela acompanha o arquivo. Com rascunho, ele
 * fica intacto e o conflito espera a decisão da pessoa.
 */
export function refreshTemplate(e: TemplateEdit, fresh: TemplateState): TemplateEdit {
  if (e.resetDraft === "conflict") {
    if (fresh.version === e.base.version && fresh.error === e.base.error) return finishResetDraft(e, null);
    if (editDirty(e)) return finishResetDraft(e, fresh);
  }
  if (fresh.version === e.base.version && fresh.error === e.base.error) {
    return e.conflict ? { ...e, conflict: null } : e;
  }
  if (!editDirty(e)) return openTemplate(e.origin, fresh);
  return { ...e, conflict: fresh };
}

/** Modelos que a tela mostra: os do ME.PRO (card e maestro de PDD) só com o ME.PRO em uso. */
export const visibleKinds = (mepro: boolean): PromptKind[] => PROMPT_KINDS.filter((k) => mepro || (k !== "card" && k !== "maestro"));

const absentState: TemplateState = { text: null, version: ABSENT, error: null };

/**
 * Resultado de gravar o texto `saved`. Feito: o arquivo passa a ser ele (o
 * rascunho segue o que estiver na tela, que pode ter mudado enquanto gravava).
 * Conflito: nada foi gravado, o rascunho fica e o arquivo atual espera a decisão.
 */
export function afterSave(e: TemplateEdit, saved: string, out: TemplateOutcome): { edit: TemplateEdit; state: TemplateState; ok: boolean } {
  if (out.status === "done") {
    const state = { text: saved, version: out.version, error: null };
    return { edit: { ...openTemplate(e.origin, state), draft: e.draft }, state, ok: true };
  }
  const state = { text: out.text, version: out.version, error: out.error ?? null };
  return { edit: refreshTemplate(e, state), state, ok: false };
}

/**
 * A confirmação de restauração só descarta o texto visto naquele instante.
 * Digitar ou inserir uma variável depois preserva a nova edição, mesmo se
 * ela coincidir com o texto anterior.
 */
export function afterReset(e: TemplateEdit, out: TemplateOutcome, fresh?: TemplateState): { edit: TemplateEdit; state: TemplateState; ok: boolean } {
  const keepDraft = e.resetDraft === "pending";
  if (out.status === "done") {
    if (fresh && (fresh.version !== ABSENT || fresh.error)) {
      const edit = keepDraft ? finishResetDraft(e, fresh) : openTemplate(e.origin, fresh);
      return { edit, state: fresh, ok: true };
    }
    const edit = openTemplate(e.origin, absentState);
    return { edit: keepDraft ? { ...edit, draft: e.draft } : edit, state: absentState, ok: true };
  }
  const state = { text: out.text, version: out.version, error: out.error ?? null };
  return { edit: keepDraft ? finishResetDraft(e, state) : refreshTemplate(e, state), state, ok: false };
}

/** Recarregar o arquivo: descarta o rascunho e mostra o que está no disco. */
export const reloadTemplate = (e: TemplateEdit): TemplateEdit => (e.conflict ? openTemplate(e.origin, e.conflict) : e);
