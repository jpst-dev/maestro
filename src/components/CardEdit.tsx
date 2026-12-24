import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Edit } from "../lib/cardEdit";
import { CheckIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

/** `now`: como outra pessoa deixou o campo enquanto este texto era escrito. */
export type TextDraft = Edit & { now?: string };

type TextProps = {
  draft: TextDraft;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
  /** Outra ação do card está em andamento. */
  busy: boolean;
  error?: string;
};

/** Título ou descrição em edição. O Esc desiste, mas não joga fora uma descrição já mexida. */
export function TextEdit({ draft, onChange, onSave, onCancel, saving, busy, error }: TextProps) {
  const title = draft.field === "title";
  const changed = draft.value !== draft.from;
  const label = title ? "Título do card" : "Descrição do card";
  const field = {
    autoFocus: true, value: draft.value, disabled: saving, "aria-label": label,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && changed && !busy) { e.preventDefault(); onSave(); }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (title || !changed) onCancel();
    },
  };
  return (
    <form className="card-edit" onSubmit={(e) => { e.preventDefault(); if (changed && !busy) onSave(); }}>
      {title ? <input {...field} /> : <textarea {...field} rows={8} aria-describedby="card-edit-note" />}
      {!title && <p id="card-edit-note" className="muted">O ME.PRO formata assim: *negrito*, _itálico_, h2. título, * item.{/\[~|![^!\s][^!\n]*!/.test(draft.value) && " Deixe como estão os trechos [~…] e !…!: são pessoas, cards e imagens."}</p>}
      {draft.now !== undefined && (
        <div className="card-clash" role="alert">
          <p>Alguém mudou {title ? "o título" : "a descrição"} enquanto você editava. Nada foi salvo. Está assim agora:</p>
          <p className="card-text">{draft.now || "Vazio."}</p>
        </div>
      )}
      {error && <p className="card-failed" role="alert">{error}</p>}
      <div className="mr-acts">
        <button type="submit" className="btn btn-small btn-primary" disabled={!changed || busy || (title && !draft.value.trim())}>{saving ? "Salvando…" : draft.now !== undefined ? "Salvar o meu mesmo assim" : "Salvar"}</button>
        <button type="button" className="btn btn-small btn-quiet" disabled={saving} onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}

type PickProps = {
  /** Nome do botão e da lista: "Trocar o responsável". */
  label: string;
  placeholder: string;
  current: string;
  /** Lê as opções; só com a lista aberta. */
  find: (term: string) => Promise<string[]>;
  /** O que dizer quando não há opção para o que foi digitado. */
  none: (term: string) => string;
  onPick: (value: string) => void;
  saving: boolean;
  disabled: boolean;
  children: ReactNode;
};

/** Um campo do card que se troca por uma escolha, com busca. */
export function FieldPick({ label, placeholder, current, find, none, onPick, saving, disabled, children }: PickProps) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef(find);
  reader.current = find;
  useEffect(() => {
    if (!open) return;
    let active = true;
    setFound(null);
    setError(null);
    // Espera a pessoa parar de digitar: cada busca é uma leitura no ME.PRO.
    const timer = window.setTimeout(() => {
      reader.current(term.trim()).then((names) => { if (active) { setFound(names); setAt(0); } }, (e) => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    }, term.trim() ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, term, attempt]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [at]);
  const close = () => { setOpen(false); setTerm(""); button.current?.focus(); };
  const pick = (name: string) => { close(); if (name !== current) onPick(name); };
  return (
    <>
      <button ref={button} type="button" className="card-pick" aria-label={`${label}${current ? `, agora ${current}` : ""}`} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => (open ? close() : setOpen(true))}>
        {saving ? <span className="muted">Salvando…</span> : children}<DropdownIcon />
      </button>
      {open && (
        <Popover anchor={button} side="below-end" onClose={close} className="menu combo-list card-picks">
          <input autoFocus role="combobox" aria-expanded aria-controls="card-picks" aria-autocomplete="list" aria-activedescendant={found?.length ? `card-pick-${at}` : undefined} autoComplete="off" value={term} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab") close();
              if (!found?.length) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length); }
              if (e.key === "Enter") { e.preventDefault(); pick(found[at]); }
            }} />
          <div ref={list} id="card-picks" className="combo-scroll" role="listbox" aria-label={label}>
            {found?.map((name, i) => (
              <button key={name} id={`card-pick-${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} title={name} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(name)}>
                <span className="menu-label">{name}</span><span className="menu-check">{name === current && <CheckIcon />}</span>
              </button>
            ))}
            {!found && !error && <p className="combo-more muted small" role="status">Buscando…</p>}
            {found && !found.length && <p className="combo-more muted small">{none(term.trim())}</p>}
            {error && <p className="combo-more card-failed" role="alert">{error} <button type="button" className="link-btn" onClick={() => setAttempt((n) => n + 1)}>Tentar de novo</button></p>}
          </div>
        </Popover>
      )}
    </>
  );
}
