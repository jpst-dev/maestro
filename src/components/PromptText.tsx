import { useState, type ReactNode, type Ref } from "react";
import { PROMPT_SOFT_LIMIT } from "../lib/promptDraft";

type Props = {
  id: string;
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  /** Dica de mouse do campo (ex.: atalhos que valem nele). */
  tip?: string;
  /** Ctrl+Enter no texto. */
  onSubmit?: () => void;
  /** Ações ao lado do contador (ex.: Restaurar sugestão). */
  tools?: ReactNode;
  textRef?: Ref<HTMLTextAreaElement>;
};

/**
 * Área de texto dos prompts (Nova tarefa e Configurações › Prompts): rótulo,
 * contador (só quando o texto passa da metade do limite) e Expandir. O mesmo campo muda de altura, então foco, seleção e
 * rolagem ficam onde estavam.
 */
export function PromptText({ id, label, value, onChange, placeholder, tip, onSubmit, tools, textRef }: Props) {
  const [expanded, setExpanded] = useState(false);
  const count = value.length;
  return (
    <>
      <div className="prompt-editor-head">
        <label htmlFor={id}>{label}</label>
        <span className="prompt-editor-tools">
          {count > PROMPT_SOFT_LIMIT / 2 && <span className="muted">{count} caracteres</span>}
          {tools}
          {/* O clique não tira o foco nem a seleção do texto. */}
          <button type="button" className="link-btn" aria-expanded={expanded} aria-controls={id} onMouseDown={(e) => e.preventDefault()} onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Recolher" : "Expandir"}
          </button>
        </span>
      </div>
      <textarea
        ref={textRef}
        id={id}
        className="task-request prompt-editor-text"
        data-expanded={expanded || undefined}
        rows={5}
        value={value}
        placeholder={placeholder}
        title={tip}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (onSubmit && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
    </>
  );
}
