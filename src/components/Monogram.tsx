import type { Project } from "../types";

export function Monogram({ project, size = 24 }: { project: Project; size?: number }) {
  return (
    <span
      className="monogram"
      aria-hidden="true"
      style={{ background: project.color, width: size, height: size, fontSize: Math.round(size * 0.45), borderRadius: size / 4 }}
    >
      {project.mono}
    </span>
  );
}
