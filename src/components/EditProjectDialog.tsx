import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import { PROJECT_COLORS } from "../lib/projects";
import { Monogram } from "./Monogram";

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

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const preview = { ...project, name, mono: mono || "?", color };

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ ...project, name: name.trim() || project.name, mono: (mono.trim() || project.mono).toUpperCase(), color });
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
