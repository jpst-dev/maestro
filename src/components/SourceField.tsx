import { useEffect, useRef, useState, type RefObject } from "react";
import type { MeproCard } from "../lib/mepro";
import { BranchIcon, CardIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

type Props = {
  id: string;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  /** Cards do ME.PRO da pessoa (vêm primeiro). */
  cards: MeproCard[];
  branches: string[];
};

type Option = { value: string; kind: "card" | "branch"; note?: string };

/** Quantas opções a lista mostra; o resto aparece digitando. */
const LIMIT = 80;

/**
 * Campo "Criar a partir de": texto livre com uma lista de sugestões (cards do
 * ME.PRO e branches) no mesmo estilo dos menus do app, no lugar do <datalist>
 * do navegador, que tinha outra cara em cada sistema.
 */
export function SourceField({ id, inputRef, value, placeholder, onChange, cards, branches }: Props) {
  const anchor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // null = fechada; "" = tudo (aberta pela seta); texto = filtra pelo que foi digitado.
  const [filter, setFilter] = useState<string | null>(null);
  const [index, setIndex] = useState(0);

  const all: Option[] = [
    ...cards.map((c) => ({ value: c.key, kind: "card" as const, note: [c.titulo, c.status].filter(Boolean).join(" · ") || undefined })),
    ...branches.map((b) => ({ value: b, kind: "branch" as const })),
  ];
  const q = (filter ?? "").trim().toLowerCase();
  const matches = q ? all.filter((o) => o.value.toLowerCase().includes(q) || o.note?.toLowerCase().includes(q)) : all;
  const shown = matches.slice(0, LIMIT);
  const open = filter !== null && shown.length > 0;

  useEffect(() => setIndex(0), [filter]);
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index, open]);

  const choose = (o: Option) => {
    onChange(o.value);
    setFilter(null);
    inputRef.current?.focus();
  };

  return (
    <div className="combo" ref={anchor}>
      <input
        id={id}
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${id}-opt-${index}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setFilter(e.target.value);
        }}
        onBlur={() => setFilter(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return setFilter("");
            const step = e.key === "ArrowDown" ? 1 : -1;
            setIndex((i) => (i + step + shown.length) % shown.length);
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            choose(shown[index]);
          } else if (e.key === "Escape" && open) {
            // Fecha só a lista, não o diálogo.
            e.preventDefault();
            e.stopPropagation();
            setFilter(null);
          }
        }}
      />
      {all.length > 0 && (
        <button
          type="button"
          className="combo-toggle"
          tabIndex={-1}
          aria-label={open ? "Fechar sugestões" : "Mostrar cards e branches"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setFilter(open ? null : "");
            inputRef.current?.focus();
          }}
        >
          <DropdownIcon />
        </button>
      )}
      {open && (
        <Popover
          anchor={anchor}
          side="below-start"
          onClose={() => setFilter(null)}
          className="menu combo-list"
          role="listbox"
          id={`${id}-list`}
          aria-label="Sugestões"
          style={{ width: anchor.current?.offsetWidth }}
        >
          <div ref={list} className="combo-scroll">
            {shown.map((o, i) => (
              <div key={`${o.kind}:${o.value}`}>
                {(i === 0 || shown[i - 1].kind !== o.kind) && <div className="menu-heading">{o.kind === "card" ? "Meus cards no ME.PRO" : "Branches"}</div>}
                <button
                  type="button"
                  role="option"
                  id={`${id}-opt-${i}`}
                  data-index={i}
                  aria-selected={i === index}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== index && setIndex(i)}
                  onClick={() => choose(o)}
                >
                  {o.kind === "card" ? <CardIcon /> : <BranchIcon />}
                  <span className="mono combo-value">{o.value}</span>
                  {o.note && <span className="combo-note">{o.note}</span>}
                </button>
              </div>
            ))}
            {matches.length > LIMIT && <p className="menu-note combo-more">Mais {matches.length - LIMIT}: digite para filtrar.</p>}
          </div>
        </Popover>
      )}
    </div>
  );
}
