import { useEffect, useRef, useState } from "react";
import { matchOffsets } from "../lib/chat";
import { BackIcon, CloseIcon, ForwardIcon } from "./Icons";

type Props = {
  /** Onde buscar (a coluna da conversa). */
  root: HTMLElement | null;
  /** Muda quando a conversa muda: a busca é refeita. */
  version: unknown;
  queue?: React.RefObject<HTMLDivElement | null>;
  queued?: unknown;
  onClose: () => void;
};

/**
 * Busca na conversa (Ctrl+F na visão chat), no lugar da busca do WebView.
 * Destaca com a CSS Custom Highlight API, sem mexer no DOM das mensagens.
 * ponytail: busca dentro de cada trecho de texto; uma palavra partida por
 * formatação (ex.: metade em negrito) não é achada.
 */
export function ChatFind({ root, version, queue, queued, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  // Só rola até o resultado quando a pessoa busca ou navega, não quando chega mensagem nova.
  const previousQuery = useRef("");

  const reveal = (match: Range) => {
    // Center the actual hit, from the innermost scroller out. The first or
    // last line can stay at an edge of a pre after its scrollTop is clamped.
    const center = (el: Element) => {
      const hit = match.getBoundingClientRect();
      const area = el.getBoundingClientRect();
      el.scrollTop += hit.top - area.top + (hit.height - area.height) / 2;
    };
    const list = queue?.current;
    if (list?.contains(match.startContainer)) return center(list);
    const pre = match.startContainer.parentElement?.closest(".chat-pre");
    if (pre) center(pre);
    const chat = root?.closest(".chat-scroll");
    if (chat) center(chat);
  };

  useEffect(() => {
    const found: Range[] = [];
    for (const region of [root, queue?.current]) {
      if (!region || !query.trim()) continue;
      const walk = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const [a, b] of matchOffsets(n.nodeValue ?? "", query)) {
          const r = document.createRange();
          r.setStart(n, a);
          r.setEnd(n, b);
          found.push(r);
        }
      }
    }
    if (query !== previousQuery.current && found.length) reveal(found[0]);
    previousQuery.current = query;
    setRanges(found);
    setIndex((i) => Math.min(i, Math.max(0, found.length - 1)));
  }, [root, query, version, queue, queued]);

  useEffect(() => {
    const hl = CSS.highlights;
    if (!hl) return;
    hl.set("chat-find", new Highlight(...ranges));
    const cur = ranges[index];
    if (cur) hl.set("chat-find-current", new Highlight(cur));
    else hl.delete("chat-find-current");
    return () => {
      hl.delete("chat-find");
      hl.delete("chat-find-current");
    };
  }, [ranges, index]);

  const go = (d: 1 | -1) => {
    if (!ranges.length) return;
    const next = (index + d + ranges.length) % ranges.length;
    reveal(ranges[next]);
    setIndex(next);
  };

  return (
    <div className="chat-find" role="search">
      <input
        autoFocus
        value={query}
        placeholder="Buscar na conversa"
        aria-label="Buscar na conversa"
        onChange={(e) => {
          setIndex(0);
          setQuery(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="chat-find-count muted small" aria-live="polite">
        {query.trim() ? (ranges.length ? `${index + 1} de ${ranges.length}` : "Nada encontrado") : ""}
      </span>
      <button type="button" className="icon-btn" onClick={() => go(-1)} disabled={!ranges.length} aria-label="Anterior" data-tip="Anterior (Shift+Enter)">
        <BackIcon />
      </button>
      <button type="button" className="icon-btn" onClick={() => go(1)} disabled={!ranges.length} aria-label="Próximo" data-tip="Próximo (Enter)">
        <ForwardIcon />
      </button>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar a busca" data-tip="Fechar (Esc)">
        <CloseIcon />
      </button>
    </div>
  );
}
