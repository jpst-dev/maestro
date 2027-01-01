import type { ReactNode } from "react";

/** Grupo de configurações: título opcional e uma linha por configuração. */
export function Group(p: { title?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-group">
      {p.title && <h3 className="set-group-title">{p.title}</h3>}
      <div className="set-rows">{p.children}</div>
    </section>
  );
}

type RowProps = {
  label: ReactNode;
  icon?: ReactNode;
  /** À vista, só o que muda a escolha; o resto vai em `tip`. */
  hint?: ReactNode;
  /** Dica de mouse do nome. */
  tip?: string;
  htmlFor?: string;
  labelId?: string;
  /** O controle ocupa a linha de baixo inteira. */
  stack?: boolean;
  children: ReactNode;
  /** Formulário que a linha abre, logo embaixo dela. */
  body?: ReactNode;
};

/** Uma configuração: nome à esquerda, o controle à direita (ou embaixo, com `stack`). */
export function Row(p: RowProps) {
  const tip = p.tip ? { "data-tip": p.tip, "data-tip-side": "below-start" } : {};
  return (
    <div className="set-item">
      <div className={`set-row${p.stack ? " stack" : ""}`}>
        {p.icon}
        <div className="set-text">
          {p.htmlFor ? (
            <label className="set-label" htmlFor={p.htmlFor} {...tip}>
              {p.label}
            </label>
          ) : (
            <span className="set-label" id={p.labelId} {...tip}>
              {p.label}
            </span>
          )}
          {p.hint && <p className="set-hint">{p.hint}</p>}
        </div>
        <div className="set-control">{p.children}</div>
      </div>
      {p.body && <div className="set-body">{p.body}</div>}
    </div>
  );
}
