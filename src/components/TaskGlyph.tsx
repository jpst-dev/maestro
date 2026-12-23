import type { TaskState } from "../lib/taskState";
import { CellIcon, InboxIcon } from "./Icons";
import { StatusIcon } from "./StatusBadge";

/** Estado da tarefa em um desenho: o mesmo da fila Precisa de você, na cor de quem precisa agir. */
export function TaskGlyph({ state }: { state: TaskState }) {
  return (
    <span className="task-glyph" data-tone={state.tone} data-icon={state.icon} aria-hidden="true">
      {draw(state.icon)}
    </span>
  );
}

function draw(icon: TaskState["icon"]) {
  switch (icon) {
    case "work": return <span className="meter"><i /><i /><i /></span>;
    case "ready": case "paused": case "exited": return <StatusIcon look={icon} size={14} label="" />;
    case "running": case "waiting": case "merged": return <CellIcon kind={icon} />;
    case "merge": return <CellIcon kind="merged" />;
    default: return <InboxIcon kind={icon} />;
  }
}
