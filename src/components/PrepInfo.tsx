import type { PrepState } from "../types";

/** Andamento do preparo da worktree no cabeçalho da sessão. */
export function PrepInfo({ prep }: { prep?: PrepState }) {
  if (!prep) return null;
  if (!prep.done) {
    return (
      <span className="prep prep-running" role="status">
        <span className="prep-spinner" aria-hidden="true" /> {prep.step}…
      </span>
    );
  }
  if (prep.problems.length === 0) return null;
  return (
    <details className="prep prep-problems">
      <summary>
        Preparo com {prep.problems.length} {prep.problems.length === 1 ? "aviso" : "avisos"}
      </summary>
      <ul>
        {prep.problems.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </details>
  );
}
