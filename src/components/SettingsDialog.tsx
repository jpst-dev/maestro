import { useEffect, useRef, useState } from "react";
import type { Settings } from "../lib/storage";
import { shortcutLabel } from "../lib/shortcuts";
import { DEFAULT_MEPRO_URL } from "../lib/source";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";

type Props = {
  settings: Settings;
  onSave: (settings: Settings) => void;
  onCancel: () => void;
};

const SHORTCUTS: [string, string][] = [
  ["T", "Nova tarefa"],
  ["W", "Fechar sessão atual"],
  ["1…9", "Ir para a aba 1 a 9"],
  ["U", "Ir para a próxima sessão que precisa de você"],
  ["E", "Mostrar só o que precisa de você"],
];

export function SettingsDialog({ settings, onSave, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [claudeArgs, setClaudeArgs] = useState(settings.claudeArgs);
  const [meproUrl, setMeproUrl] = useState(settings.meproUrl);
  const [worktreeTemplate, setWorktreeTemplate] = useState(settings.worktreeTemplate);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            ...settings,
            claudeArgs: claudeArgs.trim(),
            meproUrl: meproUrl.trim() || DEFAULT_MEPRO_URL,
            worktreeTemplate: worktreeTemplate.trim() || DEFAULT_WORKTREE_TEMPLATE,
          });
        }}
      >
        <h2>Configurações</h2>

        <label htmlFor="claude-args">Argumentos extras do Claude Code</label>
        <input
          id="claude-args"
          className="mono"
          placeholder="Ex.: --model opus"
          value={claudeArgs}
          onChange={(e) => setClaudeArgs(e.target.value)}
        />
        <p className="muted small hint">Usados em toda sessão nova. As sessões abertas não mudam.</p>

        <label htmlFor="wt-template">Pasta das worktrees novas</label>
        <input
          id="wt-template"
          className="mono"
          placeholder={DEFAULT_WORKTREE_TEMPLATE}
          value={worktreeTemplate}
          onChange={(e) => setWorktreeTemplate(e.target.value)}
        />
        <p className="muted small hint">
          <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome da tarefa) e <span className="mono">{"{repo}"}</span> o nome do
          repositório. Cada projeto pode ter a sua no lápis ao lado do nome.
        </p>

        <label htmlFor="mepro-url">Endereço do ME.PRO</label>
        <input
          id="mepro-url"
          className="mono"
          placeholder={DEFAULT_MEPRO_URL}
          value={meproUrl}
          onChange={(e) => setMeproUrl(e.target.value)}
        />
        <p className="muted small hint">Para reconhecer links de card em "Criar a partir de" e abrir o card pelo cabeçalho da sessão.</p>

        <h3 className="section-title">Atalhos</h3>
        <dl className="shortcuts">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt className="mono">{shortcutLabel(key)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent">
            Salvar
          </button>
        </div>
      </form>
    </dialog>
  );
}
