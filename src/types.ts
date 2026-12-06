export type Project = {
  id: string;
  name: string;
  path: string;
  color: string;
  mono: string;
};

export type SessionStatus = "working" | "waiting" | "done";

export type Session = {
  id: string;
  projectId: string;
  title: string;
  status: SessionStatus;
  branch: string | null;
  /** Pasta onde o Claude Code roda: a do projeto ou a de uma worktree. */
  cwd: string;
  /** Preenchido quando a sessão roda numa worktree separada. */
  worktreePath?: string;
};

export type Worktree = { path: string; branch: string | null; main: boolean };

/** Onde a nova tarefa vai rodar. */
export type TaskTarget =
  | { kind: "new-worktree" }
  | { kind: "main" }
  | { kind: "existing"; path: string; branch: string | null };
