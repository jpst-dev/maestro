import { useRef, useState } from "react";
import type { PrepState } from "../types";
import { Popover } from "./Popover";

/** Andamento do preparo da worktree no cabeçalho da sessão. */
export function PrepInfo({ prep }: { prep?: PrepState }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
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
    <>
      <button type="button" ref={ref} className="prep prep-problems" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        Preparo com {prep.problems.length} {prep.problems.length === 1 ? "aviso" : "avisos"}
      </button>
      {open && (
        <Popover anchor={ref} onClose={() => setOpen(false)}>
          <ul className="prep-list">
            {prep.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Popover>
      )}
    </>
  );
}
