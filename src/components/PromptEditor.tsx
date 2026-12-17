import { useEffect, useRef, useState } from "react";
import { PromptText } from "./PromptText";
import { canRestore, mustChoose, tooLong, type DraftAction, type PromptDraft } from "../lib/promptDraft";

type Props = {
  id: string;
  draft: PromptDraft;
  onAction: (action: DraftAction) => void;
  /** Ctrl+Enter no texto. */
  onSubmit: () => void;
  placeholder: string;
  /** O que acontece na abertura além do texto (arquivo da origem, tarefa do Bug…). */
  notes: string[];
  /** Dica de mouse do campo: atalhos que valem nele. */
  hint?: string;
  /** Muda a cada tentativa de abrir sem escolher: o foco vai para a escolha. */
  attention: number;
};

/**
 * Primeiro pedido da Nova tarefa: um campo só, preenchido pela origem e pelo
 * perfil, que a pessoa edita em qualquer ponto. O que está aqui é o que vai.
 */
export function PromptEditor({ id, draft, onAction, onSubmit, placeholder, notes, attention, hint = "@arquivo funciona como no terminal. Ctrl+Enter abre a sessão." }: Props) {
  const [peek, setPeek] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const pending = draft.pending;
  const blocking = mustChoose(draft);
  useEffect(() => {
    if (!pending) setPeek(false);
  }, [pending]);
  // Só quando a pessoa tenta abrir sem escolher; montar o editor de novo não puxa o foco.
  const seen = useRef(attention);
  useEffect(() => {
    if (attention === seen.current) return;
    seen.current = attention;
    keepRef.current?.focus();
  }, [attention]);

  return (
    <div className="prompt-editor">
      <PromptText
        id={id}
        label="Primeiro pedido"
        value={draft.text}
        onChange={(text) => onAction({ type: "edit", text })}
        onSubmit={onSubmit}
        placeholder={placeholder}
        tip={hint}
        tools={
          canRestore(draft) && (
            <button type="button" className="link-btn" onClick={() => onAction({ type: "restore" })}>
              Restaurar sugestão
            </button>
          )
        }
      />
      {pending && (
        <div className="prompt-choice" role={blocking ? "alert" : "status"} data-blocking={blocking || undefined}>
          <p>
            {blocking
              ? "A origem ou o perfil mudou depois da sua edição. O texto acima ainda é o seu, escrito para a escolha anterior. Decida qual usar antes de abrir."
              : "A sugestão foi atualizada depois da sua edição. O seu texto foi mantido."}
          </p>
          <div className="prompt-choice-actions">
            <button ref={keepRef} type="button" className="btn btn-ghost btn-small" onClick={() => onAction({ type: "keep" })}>
              Manter meu texto
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => onAction({ type: "use" })}>
              Usar nova sugestão
            </button>
            <button type="button" className="link-btn" aria-expanded={peek} onClick={() => setPeek((v) => !v)}>
              {peek ? "Esconder a nova sugestão" : "Conferir a nova sugestão"}
            </button>
          </div>
          {peek && (
            <div className="profile-prompt" tabIndex={0} role="region" aria-label="Nova sugestão">
              {pending.text || "Sem texto: com ela, a sessão abriria sem enviar mensagem."}
            </div>
          )}
        </div>
      )}
      {tooLong(draft.text) && (
        <p className="small hint warning-text" role="status">
          Pedido muito longo: perto de 30 mil caracteres o Windows não consegue abrir a sessão. Encurte o texto ou ponha o conteúdo num arquivo e cite com @arquivo.
        </p>
      )}
      {notes.length > 0 && <p className="muted small hint">{notes.join(" ")}</p>}
    </div>
  );
}
