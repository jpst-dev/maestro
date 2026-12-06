import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Project, TaskTarget, Worktree } from "../types";
import { slugify } from "../lib/projects";

type Props = {
  projects: Project[];
  defaultProjectId?: string;
  /** Rejeita com uma mensagem de erro para mostrar no diálogo. */
  onCreate: (projectId: string, title: string, target: TaskTarget) => Promise<void>;
  onCancel: () => void;
};

export function NewTaskDialog({ projects, defaultProjectId, onCreate, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
  const [title, setTitle] = useState("");
  // null = ainda carregando; [] = não é repositório git.
  const [worktrees, setWorktrees] = useState<Worktree[] | null>(null);
  const [target, setTarget] = useState<string>("new-worktree");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    setWorktrees(null);
    invoke<Worktree[]>("worktree_list", { repo: project.path })
      .then((list) => {
        setWorktrees(list);
        setTarget("new-worktree");
      })
      .catch(() => {
        setWorktrees([]);
        setTarget("main");
      });
  }, [projectId, projects]);

  const isGit = (worktrees?.length ?? 0) > 0;
  const existing = (worktrees ?? []).filter((w) => !w.main);
  const slug = slugify(title);

  const submit = async () => {
    if (!projectId || busy) return;
    let t: TaskTarget;
    if (target === "new-worktree") t = { kind: "new-worktree" };
    else if (target === "main") t = { kind: "main" };
    else {
      const wt = existing.find((w) => w.path === target);
      if (!wt) return;
      t = { kind: "existing", path: wt.path, branch: wt.branch };
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(projectId, title.trim() || "Nova sessão", t);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>Nova tarefa</h2>
        <label htmlFor="task-title">Nome da tarefa</label>
        <input
          id="task-title"
          ref={titleRef}
          placeholder="Ex.: Corrigir login SSO"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <label htmlFor="task-project">Projeto</label>
        <select id="task-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <fieldset className="choices">
          <legend>Onde trabalhar</legend>
          {worktrees === null && <p className="muted small">Lendo o repositório…</p>}
          {isGit && (
            <label className="choice">
              <input type="radio" name="target" checked={target === "new-worktree"} onChange={() => setTarget("new-worktree")} />
              <span>
                Nova worktree
                <span className="muted small block">
                  Branch <span className="mono">{slug}</span>, numa pasta separada. Ideal para várias tarefas no mesmo repo.
                </span>
              </span>
            </label>
          )}
          {worktrees !== null && (
            <label className="choice">
              <input type="radio" name="target" checked={target === "main"} onChange={() => setTarget("main")} />
              <span>
                Pasta principal do projeto
                {!isGit && <span className="muted small block">Esta pasta não é um repositório git.</span>}
              </span>
            </label>
          )}
          {existing.map((w) => (
            <label key={w.path} className="choice">
              <input type="radio" name="target" checked={target === w.path} onChange={() => setTarget(w.path)} />
              <span>
                Worktree existente <span className="mono">{w.branch ?? "(sem branch)"}</span>
                <span className="muted small block mono">{w.path}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent" disabled={busy || worktrees === null}>
            {busy ? "Abrindo…" : "Abrir sessão"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
