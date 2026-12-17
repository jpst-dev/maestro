/**
 * Rascunho do primeiro pedido na Nova tarefa. Três coisas ficam separadas: a
 * sugestão gerada (origem, modelo e perfil), o texto que a pessoa vê e edita, e
 * a sugestão nova que chegou depois de uma edição e espera a escolha dela.
 * Nada daqui é salvo: vale só para aquela abertura.
 */

/** Texto sugerido para uma origem. */
export type Suggestion = {
  /** De onde veio: origem e perfil (ex.: `jira:LOJA-876|investigate`). */
  origin: string;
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
};

export type DraftAction =
  /** `current` é a origem escolhida agora; sugestão de outra origem é resposta atrasada. */
  | { type: "suggest"; current: string; suggestion: Suggestion }
  | { type: "edit"; text: string }
  /** Manter meu texto. */
  | { type: "keep" }
  /** Usar nova sugestão. */
  | { type: "use" }
  /** Restaurar a sugestão mais recente. */
  | { type: "restore" };

export const emptyDraft: PromptDraft = { text: "", base: { origin: "", text: "", request: "" }, edited: false, pending: null };

const same = (a: Suggestion, b: Suggestion) => a.origin === b.origin && a.text === b.text && a.request === b.request;
const fill = (s: Suggestion): PromptDraft => ({ text: s.text, base: s, edited: false, pending: null });

/** A sugestão em vigor é só o pedido da pessoa (ou nada): o texto inteiro é dela. */
const allOwn = (d: PromptDraft) => d.base.text === d.base.request;

/**
 * Pedido da própria pessoa, para montar a próxima sugestão. Sem origem nem
 * perfil, é o texto inteiro; depois disso, o pedido que a sugestão já levou.
 */
export const ownRequest = (d: PromptDraft): string => (allOwn(d) ? d.text.trim() : d.base.request);

/** A origem ou o perfil mudou depois da edição: a pessoa escolhe antes de abrir. */
export const mustChoose = (d: PromptDraft): boolean => !!d.pending && d.pending.origin !== d.base.origin;

/** Há uma sugestão diferente do texto para voltar (o pedido livre é o próprio texto da pessoa). */
export const canRestore = (d: PromptDraft): boolean => !!d.pending || (d.edited && !allOwn(d));

/** Texto que vai para o Claude; null abre a sessão sem mensagem. */
export const finalPrompt = (d: PromptDraft): string | null => d.text.trim() || null;

export function promptDraft(d: PromptDraft, action: DraftAction): PromptDraft {
  switch (action.type) {
    case "edit":
      return { ...d, text: action.text, edited: action.text !== d.base.text };
    case "suggest": {
      const s = action.suggestion;
      if (s.origin !== action.current) return d;
      if (same(s, d.base)) return d.pending ? { ...d, pending: null } : d;
      // Texto intocado acompanha a sugestão. O pedido livre também: a sugestão nova já o leva inteiro.
      if (!d.edited) return fill(s);
      if (allOwn(d) && s.request === d.text.trim())
        // Ainda é só o pedido: fica como foi digitado (o espaço no fim não some enquanto a pessoa escreve).
        return s.text === s.request ? { text: d.text, base: s, edited: d.text !== s.text, pending: null } : fill(s);
      return d.pending && same(s, d.pending) ? d : { ...d, pending: s };
    }
    case "keep":
      return d.pending ? { ...d, base: d.pending, pending: null, edited: d.text !== d.pending.text } : d;
    case "use":
      return d.pending ? fill(d.pending) : d;
    case "restore":
      return fill(d.pending ?? d.base);
  }
}
