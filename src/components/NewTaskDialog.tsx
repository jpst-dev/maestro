import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";

type Props = {
  projects: Project[];
  defaultProjectId?: string;
  onCreate: (projectId: string, title: string) => void;
  onCancel: () => void;
};

export function NewTaskDialog({ projects, defaultProjectId, onCreate, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
  const [title, setTitle] = useState("");

  useEffect(() => {
    ref.current?.showModal();
    titleRef.current?.focus();
  }, []);

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (projectId) onCreate(projectId, title.trim() || "Nova sessão");
        }}
      >
        <h2>Nova tarefa</h2>
        <label htmlFor="task-project">Projeto</label>
        <select id="task-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label htmlFor="task-title">Nome da tarefa</label>
        <input
          id="task-title"
          ref={titleRef}
          placeholder="Ex.: Corrigir login SSO"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent">
            Abrir sessão
          </button>
        </div>
      </form>
    </dialog>
  );
}
