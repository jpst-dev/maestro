import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MeproCard } from "../lib/mepro";
import { EFFORTS, MODELS } from "../lib/model";
import type { Suggestion } from "../lib/newTask";
import { CheckIcon, DropdownIcon } from "./Icons";
import { Popover } from "./Popover";

export function CardReadNotice({ error, retry, deferred }: { error: string; retry: () => void; deferred?: boolean }) {
  return <div className="mepro-read-error" data-deferred={deferred || undefined} role="status">
    <span>{error}</span>
    <button type="button" className="btn btn-small btn-ghost" onClick={retry}>
      {deferred ? "Atualizar agora" : "Tentar novamente"}
    </button>
  </div>;
}

type FoundProps = { code?: string; title?: string | null; /** Tipo e status. */ note?: string; /** Começo do texto do card ou da issue. */ text?: string | null; children?: ReactNode };

/** O que o campo da Nova tarefa reconheceu no que a pessoa colou. */
export function FoundBox({ code, title, note, text, children }: FoundProps) {
  return (
    <div className="found">
      <div className="found-head" role="status">
        {code && <span className="mono found-code">{code}</span>}
        {title && <b className="found-title" title={title}>{title}</b>}
        {note && <span className="found-note">{note}</span>}
      </div>
      {text?.trim() && <p className="found-text">{text.trim()}</p>}
      {children}
    </div>
  );
}

/** Histórias do PDD: a pessoa tira as que ficam para depois. */
export function StoryChoice({ stories, off, onToggle }: { stories: MeproCard[]; off: ReadonlySet<string>; onToggle: (key: string) => void }) {
  const open = stories.filter((s) => s.statusCategoria !== "done");
  const done = stories.length - open.length;
  const last = open.filter((s) => !off.has(s.key)).length === 1;
  return (
    <fieldset className="found-stories">
      <legend className="sr-only">Histórias para começar agora</legend>
      {open.map((s) => (
        <label key={s.key} className="check">
          <input type="checkbox" checked={!off.has(s.key)} disabled={last && !off.has(s.key)} onChange={() => onToggle(s.key)} />
          <span className="mono found-code">{s.key}</span>
          <span className="found-story" title={s.titulo ?? undefined}>{s.titulo}</span>
          <span className="found-note">{s.status}</span>
        </label>
      ))}
      {done > 0 && <p className="found-text">{done === 1 ? "1 história já concluída" : `${done} histórias já concluídas`}</p>}
    </fieldset>
  );
}

type ListProps = { items: Suggestion[]; /** -1: nenhuma. */ at: number; heading: string; icon: (item: Suggestion) => ReactNode; onHover: (index: number) => void; onPick: (item: Suggestion) => void };

/** Cards e branches abaixo do campo. O foco fica no campo: as setas escolhem e o Enter usa. */
export function SuggestionList({ items, at, heading, icon, onHover, onPick }: ListProps) {
  return (
    <div className="new-task-list">
      <p className="menu-heading" id="new-task-list-label">{heading}</p>
      <div role="listbox" id="new-task-list" aria-labelledby="new-task-list-label">
        {items.map((item, i) => (
          <button key={`${item.kind}:${item.value}`} type="button" role="option" id={`new-task-opt-${i}`} aria-selected={i === at} tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()} onMouseMove={() => i !== at && onHover(i)} onClick={() => onPick(item)}>
            <span className="palette-icon">{icon(item)}</span>
            {item.kind !== "branch" && <span className="mono found-code">{item.value}</span>}
            <span className="palette-label" title={item.title}>{item.title}</span>
            {item.note && <span className="palette-note">{item.note}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

type ChipProps = { /** Nome acessível do botão e do painel. */ label: string; warn?: boolean; /** O que o botão mostra. */ face: ReactNode; className?: string; children: (close: () => void) => ReactNode };

/** Escolha que não cabe numa lista (onde trabalhar, modelo e esforço): o botão abre um painel. */
export function ChipPop({ label, warn, face, className, children }: ChipProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useEffect(() => {
    if (open) (panel.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? panel.current?.querySelector<HTMLElement>("input, button"))?.focus();
  }, [open]);
  return (
    <>
      <button ref={button} type="button" className="btn btn-quiet btn-small pick" aria-haspopup="dialog" aria-expanded={open} data-warn={warn || undefined} data-tip={open ? undefined : label} onClick={() => setOpen(!open)}>
        <span className="sr-only">{label}: </span>{face}<DropdownIcon />
      </button>
      {open && (
        <Popover anchor={button} side="below-start" onClose={close} className={`menu ${className ?? ""}`} role="dialog" aria-label={label}>
          <div ref={panel}>{children(close)}</div>
        </Popover>
      )}
    </>
  );
}

type ModelProps = { model: string; effort: string; modelDefault: string; effortDefault: string; onModel: (alias: string) => void; onEffort: (level: string) => void };

/** Modelo e esforço com que a tarefa abre; vazio usa o padrão. */
export function ModelChoice({ model, effort, modelDefault, effortDefault, onModel, onEffort }: ModelProps) {
  return (
    <>
      <div role="radiogroup" aria-label="Modelo">
        {[{ alias: "", label: modelDefault, description: "" }, ...MODELS].map((m) => (
          <button key={m.alias} type="button" role="radio" aria-checked={model === m.alias} onClick={() => onModel(m.alias)}>
            <span className="menu-label">
              <span className="model-name">{m.label}</span>
              {m.description && <span className="menu-note">{m.description}</span>}
            </span>
            <span className="spacer" />
            <span className="menu-check">{model === m.alias && <CheckIcon />}</span>
          </button>
        ))}
      </div>
      <hr />
      <EffortChoice levels={EFFORTS} value={effort} fallback={effortDefault} onPick={onEffort} />
    </>
  );
}

export function EffortChoice({ levels, value, fallback, onPick }: { levels: readonly { level: string; label: string }[]; value: string; fallback: string; onPick: (level: string) => void }) {
  return (
    <>
      <p className="menu-heading">Esforço</p>
      <div className="effort-row" role="radiogroup" aria-label="Esforço">
        {[{ level: "", label: fallback }, ...levels].map((e) => (
          <button key={e.level} type="button" role="radio" aria-checked={value === e.level} onClick={() => onPick(e.level)}>{e.label}</button>
        ))}
      </div>
    </>
  );
}
