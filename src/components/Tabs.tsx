import { useEffect, useRef, useState } from "react";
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

  // Sombra nas bordas quando há abas escondidas para os lados.
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    // Roda do mouse rola as abas na horizontal.
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", wheel);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    listRef.current?.dispatchEvent(new Event("scroll"));
  }, [sessions.length]);

  return (
    <div className="tabs-wrap" data-more-left={more.left || undefined} data-more-right={more.right || undefined}>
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
    </div>
  );
}
