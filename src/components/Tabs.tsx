import { useEffect, useRef } from "react";
import type { Project, Session } from "../types";
import { LOOK_LABEL, lookOf, needsYou } from "../lib/attention";
import { CloseIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { StatusIcon } from "./StatusBadge";

type Props = {
  sessions: Session[];
  projects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
};

export function Tabs({ sessions, projects, selectedId, onSelect, onClose }: Props) {
  // A aba escolhida (pela barra lateral, atalho ou "Próxima") sempre fica à vista.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedId]);

  return (
    <div className="tabs" role="tablist" aria-label="Sessões abertas" ref={listRef}>
      {sessions.map((s) => {
        const proj = projects.find((p) => p.id === s.projectId);
        if (!proj) return null;
        const selected = s.id === selectedId;
        const look = lookOf(s);
        return (
          <div
            key={s.id}
            className="tab"
            data-selected={selected}
            data-attention={needsYou(s)}
            style={{ borderTopColor: proj.color }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              className="tab-main"
              title={[`${proj.name} · ${s.title}`, s.summary].filter(Boolean).join("\n")}
              onClick={() => onSelect(s.id)}
            >
              <Monogram project={proj} size={18} />
              <span className="tab-text">
                <span className="tab-title">{s.title}</span>
                {s.summary && <span className="tab-summary">{s.summary}</span>}
              </span>
              <StatusIcon look={look} label={LOOK_LABEL[look]} />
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
