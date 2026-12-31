import { useEffect, useRef, useState } from "react";
import { SHELL_NAME_MAX } from "../lib/centerTabs";

type Props = { name: string; onRename: (name: string) => void; onClose: () => void };

/** Nome de um terminal comum. Enter confirma, Esc cancela. O foco volta a quem abriu. */
export function RenameTerminalDialog({ name, onRename, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  useEffect(() => {
    ref.current?.showModal();
    field.current?.select();
  }, []);
  return (
    <dialog ref={ref} className="dialog rename-terminal" aria-label="Renomear terminal" onClose={onClose}
      // A mesma pressão de Enter não abre e confirma.
      onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }}>
      <form onSubmit={e => {
        e.preventDefault();
        if (!value.trim()) return;
        onRename(value);
        ref.current?.close();
      }}>
        <label htmlFor="rename-terminal-name">Nome do terminal</label>
        <input ref={field} id="rename-terminal-name" value={value} maxLength={SHELL_NAME_MAX} autoComplete="off" spellCheck={false}
          onChange={e => setValue(e.target.value)} />
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" onClick={() => ref.current?.close()}>Cancelar</button>
          <button type="submit" className="btn btn-accent" disabled={!value.trim()}>Renomear</button>
        </div>
      </form>
    </dialog>
  );
}
