import { baseName, CHANGE_LABEL, dirName } from "../../lib/code";
import { totals, type Counts, type FileStat, type LocalNote, type Reading } from "../../lib/changes";
import { CheckIcon, ChevronIcon, CommentIcon, SourceFileIcon } from "../Icons";

export function Delta({ value }: { value?: Counts | null }) {
  if (!value || value.added === null || value.removed === null) return null;
  return <span className="change-delta">
    {value.added > 0 && <span>+{value.added}</span>}
    {value.removed > 0 && <i>−{value.removed}</i>}
  </span>;
}

type Props = {
  local: FileStat[];
  committed: FileStat[];
  base?: string;
  expanded: boolean;
  selected: Reading | null;
  off: Set<string>;
  notes: LocalNote[];
  dirty: string[];
  localNotice?: string | null;
  branchNotice?: string;
  onSelect: (reading: Reading) => void;
  onExpand: () => void;
  onInclude: (checked: boolean, path?: string) => void;
};

export function ChangesList({ local, committed, base, expanded, selected, off, notes, dirty, localNotice, branchNotice, onSelect, onExpand, onInclude }: Props) {
  const count = local.filter(f => !off.has(f.path)).length;
  function row(file: FileStat, source: Reading["source"]) {
    const { path, status } = file;
    const here = source === "local";
    const active = selected?.source === source && selected.path === path;
    const comments = here && notes.filter(n => n.path === path).length;
    const label = status === "T" ? "tipo alterado" : CHANGE_LABEL[status];
    return <div className="change-row" key={path} data-source={source} data-selected={active || undefined}>
      {here && <input type="checkbox" checked={!off.has(path)} aria-label={`Incluir ${path} no commit`}
        onChange={e => onInclude(e.target.checked, path)} />}
      <button type="button" aria-pressed={active} title={`${path} · ${label}`}
        aria-label={`${path}, ${label}, ${here ? "local" : "na branch"}`}
        onClick={() => onSelect({ path, source })}>
        <SourceFileIcon />
        <span className="change-name">{baseName(path)}<small>{dirName(path)}</small></span>
        {here && dirty.includes(path) && <span className="tab-dirty" role="img" aria-label="Alterações não salvas" />}
        {!!comments && <span className="change-count"><CommentIcon />{comments}</span>}
        {(status !== "M" || file.added === null) && <small data-change={status}>{status === "?" ? "A" : status}</small>}
        <Delta value={file} />
      </button>
    </div>;
  }
  return <div className="code-list changes-list" onKeyDown={event => {
    if (!["ArrowUp","ArrowDown"].includes(event.key) || !(event.target instanceof HTMLButtonElement)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    event.preventDefault();
    buttons[buttons.indexOf(event.target) + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
  }}>
    <div className="local-title">
      {local.length > 0 && <input type="checkbox" aria-label="Incluir todos os arquivos locais"
        ref={el => { if (el) el.indeterminate = count > 0 && count < local.length; }}
        checked={count === local.length} onChange={e => onInclude(e.target.checked)} />}
      <strong>Locais</strong><Delta value={totals(local)} />
    </div>
    {(localNotice || !local.length) && <div role="status" className="code-note">{!localNotice && <CheckIcon />}{localNotice || "Nenhuma alteração local"}</div>}
    {local.map(file => row(file, "local"))}
    <button type="button" className="branch-group" aria-expanded={expanded} onClick={onExpand}>
      <ChevronIcon open={expanded} /> Na branch {!branchNotice && <span>{committed.length}</span>}
      {base && <small title={base}>vs. {base}</small>}
    </button>
    {branchNotice && <div className="code-note" role="status">{branchNotice}</div>}
    {expanded && !branchNotice && (committed.length
      ? committed.map(file => row(file, "committed"))
      : <div className="code-note">Nenhuma diferença commitada.</div>)}
  </div>;
}
