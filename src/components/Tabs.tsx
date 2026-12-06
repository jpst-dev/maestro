import type { Project, Session } from "../types";
import { CloseIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { StatusDot } from "./StatusBadge";

type Props = {
  sessions: Session[];
  projects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
};

export function Tabs({ sessions, projects, selectedId, onSelect, onClose }: Props) {
  return (
    <div className="tabs" role="tablist" aria-label="Sessões abertas">
      {sessions.map((s) => {
        const proj = projects.find((p) => p.id === s.projectId);
        if (!proj) return null;
        const selected = s.id === selectedId;
        return (
          <div key={s.id} className="tab" data-selected={selected} style={{ borderTopColor: proj.color }}>
            <button type="button" role="tab" aria-selected={selected} className="tab-main" onClick={() => onSelect(s.id)}>
              <Monogram project={proj} size={18} />
              <span>{s.title}</span>
              <StatusDot status={s.status} />
            </button>
            <button type="button" className="icon-btn" aria-label={`Fechar ${s.title}`} onClick={() => onClose(s.id)}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
    </div>
  );
}
