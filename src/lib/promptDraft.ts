import type { Launch } from "../types";
import type { TaskPlan } from "./source";

/**
 * Rascunho do primeiro pedido na Nova tarefa. Três coisas ficam separadas: a
 * sugestão gerada (origem, modelo e perfil), o texto que a pessoa vê e edita, e
 * a sugestão nova que chegou depois de uma edição e espera a escolha dela.
 * Nada daqui é salvo: vale só para aquela abertura.
 *
 * O texto nunca é reescrito enquanto a pessoa digita. Ele só muda sozinho
 * quando está intocado, ou quando a origem ou o perfil mudam e a sugestão nova
 * leva junto tudo o que ela escreveu (ver `requestFor`).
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
  /** O texto é só o pedido livre da pessoa (digitado sem origem nem perfil). */
  own: boolean;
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

export const emptyDraft: PromptDraft = { text: "", base: { origin: "", profile: "", text: "", request: "" }, edited: false, own: true, pending: null, kept: false };

const same = (a: Suggestion, b: Suggestion) => a.origin === b.origin && a.profile === b.profile && a.text === b.text && a.request === b.request;
const sameSource = (a: Suggestion, b: { origin: string; profile: string }) => a.origin === b.origin && a.profile === b.profile;
const fill = (s: Suggestion): PromptDraft => ({ text: s.text, base: s, edited: false, own: s.text === s.request, pending: null, kept: false });

/**
 * O que a pessoa escreveu por conta própria e dá para levar a outra sugestão
 * sem perder nada: o pedido livre inteiro, ou o que ela acrescentou no fim da
 * sugestão. Edição no meio do texto não dá para separar: `null`.
 */
function carried(d: PromptDraft): string | null {
  if (d.own) return d.text.trim();
  if (d.base.text && d.text.startsWith(d.base.text)) return (d.base.request + d.text.slice(d.base.text.length)).trim();
  return null;
}

/**
 * Pedido da pessoa para montar a sugestão de `origin` e `profile`. Com os
 * mesmos do texto atual, o pedido que a sugestão já levou (assim nada muda
 * enquanto ela digita). Trocando o perfil, o que ela escreveu vai junto;
 * trocando a origem, só o pedido livre (um acréscimo ao pedido do card A foi
 * escrito para A e não segue sozinho para B).
 */
export function requestFor(d: PromptDraft, origin: string, profile: string): string {
  if (sameSource(d.base, { origin, profile })) return d.base.request;
  if (d.own) return d.text.trim();
  if (origin === d.base.origin) return carried(d) ?? d.base.request;
  return d.base.request;
}

/** A origem ou o perfil mudou depois da edição: a pessoa escolhe antes de abrir. */
export const mustChoose = (d: PromptDraft): boolean => !!d.pending && !sameSource(d.pending, d.base);

/** Há uma sugestão diferente do texto para voltar (o pedido livre é o próprio texto da pessoa). */
export const canRestore = (d: PromptDraft): boolean => !!d.pending || (d.edited && !d.own);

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

/** Plano da tarefa com o texto do editor no lugar de modelo, perfil e pedido. */
export const draftPlan = (plan: TaskPlan, d: PromptDraft, launch: Launch): TaskPlan => ({ ...plan, launch, firstPrompt: promptToSend(d, !!plan.prompt) });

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
      if (sameSource(s, d.base)) {
        // Mesma origem e mesmo perfil (nome digitado, issue lida, modelo carregado): o texto fica.
        if (d.kept) return { ...d, base: s, edited: d.text !== s.text, pending: null };
      } else {
        // A sugestão nova já leva tudo o que a pessoa escreveu: nada se perde, não há o que escolher.
        const own = carried(d);
        if (own !== null && s.request === own && (d.own || s.origin === d.base.origin)) return fill(s);
      }
      return d.pending && same(s, d.pending) ? d : { ...d, pending: s };
    }
    case "keep":
      // O texto mantido é uma edição da sugestão antiga, não um pedido livre.
      return d.pending ? { ...d, base: d.pending, pending: null, edited: d.text !== d.pending.text, own: false, kept: true } : d;
    case "use":
      return d.pending ? fill(d.pending) : d;
    case "restore":
      return fill(d.pending ?? d.base);
  }
}
