import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { paletteItems, type PaletteInput, type PaletteItem } from "../lib/palette";
import type { Source } from "../lib/source";
import { SearchIcon } from "./Icons";

type ListProps = { items: PaletteItem[]; at: number; icon: (item: PaletteItem) => ReactNode; onHover: (index: number) => void; onPick: (item: PaletteItem) => void };

export function PaletteList({ items, at, icon, onHover, onPick }: ListProps) {
  if (!items.length) return <p className="palette-empty" role="status">Nada com esse nome. Cole um card ou um link para abrir uma tarefa.</p>;
  return (
    <div className="palette-list" id="palette-list" role="listbox" aria-label="Resultados">
      {items.map((item, i) => (
        // O foco fica no campo: as setas escolhem e o Enter abre.
        <button key={`${item.kind}:${item.id}`} type="button" role="option" id={`palette-${i}`} aria-selected={i === at} tabIndex={-1} data-kind={item.kind}
          onMouseDown={(e) => e.preventDefault()} onMouseMove={() => i !== at && onHover(i)} onClick={() => onPick(item)}>
          <span className="palette-icon">{icon(item)}</span>
          <span className="palette-label" title={item.label}>{item.label}</span>
          {item.note && <span className="palette-note">{item.note}</span>}
        </button>
      ))}
    </div>
  );
}

type Props = {
  input: Omit<PaletteInput, "query" | "source">;
  /** O que foi colado no campo, pelos endereços das Configurações. */
  sourceOf: (text: string) => Source | null;
  placeholder: string;
  icon: (item: PaletteItem) => ReactNode;
  onPick: (item: PaletteItem) => void;
  onClose: () => void;
};

/** Ctrl+K: buscar ou executar. Fecha antes de agir, para o foco voltar ao app. */
export function CommandPalette({ input, sourceOf, placeholder, icon, onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const items = useMemo(() => paletteItems({ ...input, query, source: sourceOf(query) }), [input, query]);
  const index = Math.min(at, Math.max(0, items.length - 1));
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { document.getElementById(`palette-${index}`)?.scrollIntoView({ block: "nearest" }); }, [index, query]);

  const pick = (item: PaletteItem | undefined) => {
    if (!item) return;
    dialog.current?.close();
    onPick(item);
  };
  return (
    <dialog ref={dialog} className="dialog palette" aria-label="Buscar ou executar" onClose={onClose} onMouseDown={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <div className="palette-field">
        <SearchIcon />
        <input
          autoFocus
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls="palette-list"
          aria-activedescendant={items.length ? `palette-${index}` : undefined}
          aria-autocomplete="list"
          aria-label="Buscar ou executar"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (step && items.length) setAt((index + step + items.length) % items.length);
            else if (e.key === "Enter") pick(items[index]);
            else if (e.code === "KeyK" && (e.ctrlKey || e.metaKey)) dialog.current?.close();
            else return;
            e.preventDefault();
          }}
        />
      </div>
      <PaletteList items={items} at={index} icon={icon} onHover={setAt} onPick={pick} />
    </dialog>
  );
}
