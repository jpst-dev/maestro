import type { Launch } from "../types";
import { attachmentRef, withAttachments } from "./chat";
import type { TaskPlan } from "./source";

/**
 * Rascunho do primeiro pedido na Nova tarefa. Três coisas ficam separadas: a
 * sugestão gerada (origem, modelo e perfil), o texto que a pessoa vê e edita, e
 * a sugestão nova que chegou depois de uma edição e espera a escolha dela.
 * Nada daqui é salvo: vale só para aquela abertura.
 *
 * O pedido da pessoa vem do campo principal e entra na sugestão. Intocado, o
 * texto acompanha a sugestão; editado, só muda quando a pessoa manda.
 */

/** Texto sugerido para uma origem e um perfil. */
export type Suggestion = {
  /** De onde veio: card, issue, link, PDD… (ex.: `jira:LOJA-876`). */
  origin: string;
  /** Perfil de agente que entrou no texto ("" sem perfil). */
  profile: string;
  text: string;
  /** Pedido da própria pessoa que a sugestão levou junto ("" se nenhum). */
  request: string;
};

export type PromptDraft = {
  /** O que está no editor e vai para o Claude. */
  text: string;
  /** Sugestão em vigor: a que preencheu o texto, ou a que a pessoa preferiu não usar. */
  base: Suggestion;
  /** A pessoa mexeu no texto. Vale também para o texto apagado de propósito. */
  edited: boolean;
  /** Sugestão mais nova que o texto editado, esperando a escolha. */
  pending: Suggestion | null;
  /** A pessoa já escolheu manter o texto para esta origem e este perfil: novas versões da sugestão não avisam de novo. */
  kept: boolean;
};

export type DraftAction =
  /** `origin` e `profile` são os escolhidos agora; sugestão de outros é resposta atrasada. */
  | { type: "suggest"; origin: string; profile: string; suggestion: Suggestion }
  | { type: "edit"; text: string }
  /** Manter meu texto. */
  | { type: "keep" }
  /** Usar nova sugestão. */
  | { type: "use" }
  /** Restaurar a sugestão mais recente. */
  | { type: "restore" };

export const emptyDraft: PromptDraft = { text: "", base: { origin: "", profile: "", text: "", request: "" }, edited: false, pending: null, kept: false };

const same = (a: Suggestion, b: Suggestion) => a.origin === b.origin && a.profile === b.profile && a.text === b.text && a.request === b.request;
const sameSource = (a: Suggestion, b: { origin: string; profile: string }) => a.origin === b.origin && a.profile === b.profile;
/** Só o texto gerado mudou (issue lida, modelo carregado): nada que a pessoa escolheu ou escreveu. */
const sameChoice = (a: Suggestion, b: Suggestion) => sameSource(a, b) && a.request === b.request;
const fill = (s: Suggestion): PromptDraft => ({ text: s.text, base: s, edited: false, pending: null, kept: false });

/** A origem, o perfil ou o pedido mudou depois da edição: a pessoa escolhe antes de abrir. */
export const mustChoose = (d: PromptDraft): boolean => !!d.pending && !sameChoice(d.pending, d.base);

/** Há uma sugestão diferente do texto para voltar. */
export const canRestore = (d: PromptDraft): boolean => !!d.pending || d.edited;

/** Texto do editor; null se está vazio. */
export const finalPrompt = (d: PromptDraft): string | null => d.text.trim() || null;

/**
 * O que vai para o Claude; null abre a sessão sem mensagem. Só as instruções
 * do perfil, sem origem e sem pedido da pessoa, não são enviadas sozinhas.
 */
export function promptToSend(d: PromptDraft, originPrompt: boolean): string | null {
  if (!d.edited && !originPrompt && !d.base.request) return null;
  return finalPrompt(d);
}

/**
 * Plano da tarefa com o texto do editor no lugar de modelo, perfil e pedido.
 * Os anexos entram no fim pelo caminho inteiro: a pasta da tarefa ainda não
 * existe, e um arquivo do projeto pode não estar na worktree nova.
 */
export function draftPlan(plan: TaskPlan, d: PromptDraft, launch: Launch, files: string[] = []): TaskPlan {
  const text = files.length ? finalPrompt(d) : promptToSend(d, !!plan.prompt);
  return { ...plan, launch, firstPrompt: files.length ? withAttachments(text ?? "", files.map((f) => attachmentRef(f, f))) : text };
}

/** Acima disto o pedido chega perto do limite da linha de comando do Windows (~32 mil caracteres com o resto do comando). */
export const PROMPT_SOFT_LIMIT = 24_000;
export const tooLong = (text: string): boolean => text.length > PROMPT_SOFT_LIMIT;

export function promptDraft(d: PromptDraft, action: DraftAction): PromptDraft {
  switch (action.type) {
    case "edit":
      return { ...d, text: action.text, edited: action.text !== d.base.text };
    case "suggest": {
      const s = action.suggestion;
      if (!sameSource(s, action)) return d;
      if (same(s, d.base)) return d.pending ? { ...d, pending: null } : d;
      if (!d.edited) return fill(s);
      // Aqui não há escolha: o texto já é o da sugestão nova, ou só o texto gerado mudou e a pessoa já disse que fica com o dela.
      if (d.text === s.text) return fill(s);
      if (d.kept && sameChoice(s, d.base)) return { ...d, base: s, pending: null };
      return d.pending && same(s, d.pending) ? d : { ...d, pending: s };
    }
    case "keep":
      return d.pending ? { ...d, base: d.pending, pending: null, edited: d.text !== d.pending.text, kept: true } : d;
    case "use":
      return d.pending ? fill(d.pending) : d;
    case "restore":
      return fill(d.pending ?? d.base);
  }
}
