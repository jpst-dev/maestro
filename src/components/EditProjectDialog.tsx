import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import { PROJECT_COLORS } from "../lib/projects";
import { Monogram } from "./Monogram";
import { EMPTY_RECIPE, MEWEB_DRAFT, type Recipe } from "../lib/recipe";

type Props = {
  project: Project;
  /** Sessões abertas deste projeto; com alguma aberta, não dá para remover. */
  openSessions: number;
  onSave: (project: Project) => void;
  onRemove: () => void;
  onCancel: () => void;
};

export function EditProjectDialog({ project, openSessions, onSave, onRemove, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(project.name);
  const [mono, setMono] = useState(project.mono);
  const [color, setColor] = useState(project.color);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [recipe, setRecipe] = useState<Recipe>({ ...EMPTY_RECIPE, ...project.recipe });
  const field = (k: keyof Recipe) => ({
    value: recipe[k],
    onChange: (e: { target: { value: string } }) => setRecipe((r) => ({ ...r, [k]: e.target.value })),
  });

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const preview = { ...project, name, mono: mono || "?", color };

  return (
    <dialog ref={ref} className="dialog dialog-scroll" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            ...project,
            name: name.trim() || project.name,
            mono: (mono.trim() || project.mono).toUpperCase(),
            color,
            recipe,
          });
        }}
      >
        <h2 className="dialog-title-row">
          <Monogram project={preview} size={32} /> Editar projeto
        </h2>
        <p className="muted small mono">{project.path}</p>

        <label htmlFor="proj-name">Nome</label>
        <input id="proj-name" value={name} onChange={(e) => setName(e.target.value)} />

        <label htmlFor="proj-mono">Sigla (até 3 letras)</label>
        <input id="proj-mono" value={mono} maxLength={3} onChange={(e) => setMono(e.target.value.toUpperCase())} />

        <fieldset className="choices">
          <legend>Cor</legend>
          <div className="swatches">
            {PROJECT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className="swatch"
                style={{ background: c }}
                aria-label={`Cor ${c}`}
                aria-pressed={c.toLowerCase() === color.toLowerCase()}
                onClick={() => setColor(c)}
              />
            ))}
            <label className="swatch swatch-custom" title="Outra cor">
              <span className="sr-only">Outra cor</span>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
          </div>
        </fieldset>

        <div className="recipe">
          <div className="recipe-head">
            <h3 className="section-title">Preparo das worktrees</h3>
            <button type="button" className="link-btn" onClick={() => setRecipe(MEWEB_DRAFT)}>
              Usar rascunho do meweb
            </button>
          </div>
          <p className="muted small hint">
            Roda em segundo plano quando uma tarefa abre numa worktree nova. Uma linha por item; <span className="mono">#</span> comenta.
          </p>

          <label htmlFor="rc-path">Pasta da worktree</label>
          <input id="rc-path" className="mono" placeholder="Padrão das Configurações" {...field("worktreePath")} />
          <p className="muted small hint">
            <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome da tarefa) e{" "}
            <span className="mono">{"{repo}"}</span> o nome da pasta do repositório.
          </p>

          <label htmlFor="rc-copy">Copiar do checkout principal</label>
          <textarea id="rc-copy" placeholder="Ex.: arquivos gerados que não estão no git" {...field("copy")} />

          <label htmlFor="rc-link">Ligar ao checkout principal (junction)</label>
          <textarea id="rc-link" placeholder="Ex.: pastas grandes de pacotes" {...field("link")} />

          <label htmlFor="rc-env">Variáveis da sessão</label>
          <textarea id="rc-env" placeholder="NOME=valor" {...field("env")} />
          <p className="muted small hint">
            Marcadores: <span className="mono">{"{worktree}"}</span>, <span className="mono">{"{main}"}</span> (checkout principal),{" "}
            <span className="mono">{"{raiz}"}</span> (pasta da tarefa) e <span className="mono">{"{tarefa}"}</span>.
          </p>

          <label htmlFor="rc-setup">Comandos depois de preparar</label>
          <textarea id="rc-setup" placeholder="Rodam na worktree, no PowerShell (Windows) ou sh" {...field("setup")} />
        </div>

        <div className="dialog-actions">
          {confirmRemove ? (
            <button type="button" className="btn btn-danger" onClick={onRemove}>
              Confirmar remoção
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={openSessions > 0}
              title={openSessions > 0 ? "Feche as sessões deste projeto antes" : "Tira o projeto da lista; a pasta não é apagada"}
              onClick={() => setConfirmRemove(true)}
            >
              Remover projeto
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent">
            Salvar
          </button>
        </div>
      </form>
    </dialog>
  );
}
