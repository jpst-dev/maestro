import { useEffect, useRef, useState } from "react";
import type { Settings } from "../lib/storage";
import { shortcutLabel } from "../lib/shortcuts";
import { DEFAULT_MEPRO_URL } from "../lib/source";
import { DEFAULT_WORKTREE_TEMPLATE } from "../lib/recipe";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_GITLAB_URL, expiryWarning, type TokenInfo } from "../lib/board";

type Props = {
  settings: Settings;
  /** Token do GitLab guardado (null = não conectado). */
  gitlab: TokenInfo | null;
  onGitlab: (info: TokenInfo | null, url: string) => void;
  onSave: (settings: Settings) => void;
  onCancel: () => void;
};

const SHORTCUTS: [string, string][] = [
  ["T", "Nova tarefa"],
  ["W", "Fechar sessão atual"],
  ["1…9", "Ir para a aba 1 a 9"],
  ["U", "Ir para a próxima sessão que precisa de você"],
  ["E", "Mostrar só o que precisa de você"],
  ["B", "Alternar entre sessões e quadro"],
  ["O", "Mostrar ou esconder o código da sessão"],
  ["P", "Buscar arquivo da sessão pelo nome"],
];

type Section = "general" | "integrations" | "shortcuts";
const SECTIONS: [Section, string][] = [
  ["general", "Geral"],
  ["integrations", "Integrações"],
  ["shortcuts", "Atalhos"],
];

export function SettingsDialog({ settings, gitlab, onGitlab, onSave, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<Section>("general");
  const [claudeArgs, setClaudeArgs] = useState(settings.claudeArgs);
  const [meproUrl, setMeproUrl] = useState(settings.meproUrl);
  const [worktreeTemplate, setWorktreeTemplate] = useState(settings.worktreeTemplate);
  const [gitlabUrl, setGitlabUrl] = useState(settings.gitlabUrl);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [gitlabError, setGitlabError] = useState<string | null>(null);
  const baseUrl = gitlabUrl.trim().replace(/\/+$/, "") || DEFAULT_GITLAB_URL;

  const connect = async () => {
    setBusy(true);
    setGitlabError(null);
    try {
      const info = await invoke<TokenInfo>("gitlab_connect", { baseUrl, token });
      setToken("");
      onGitlab(info, baseUrl);
    } catch (e) {
      setGitlabError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    await invoke("gitlab_disconnect", { baseUrl: settings.gitlabUrl }).catch(() => {});
    onGitlab(null, baseUrl);
  };

  const warning = gitlab ? expiryWarning(gitlab.expiresAt) : null;
  const extraScopes = gitlab ? gitlab.scopes.filter((s) => s !== "read_api") : [];

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="dialog dialog-settings" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            ...settings,
            claudeArgs: claudeArgs.trim(),
            meproUrl: meproUrl.trim() || DEFAULT_MEPRO_URL,
            worktreeTemplate: worktreeTemplate.trim() || DEFAULT_WORKTREE_TEMPLATE,
            gitlabUrl: baseUrl,
          });
        }}
      >
        <h2>Configurações</h2>
        <div className="segmented dialog-sections" role="tablist" aria-label="Seções">
          {SECTIONS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={section === id} aria-pressed={section === id} onClick={() => setSection(id)}>
              {label}
            </button>
          ))}
        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "general"}>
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
          repositório. Cada projeto pode ter a sua em "…" › Configurações do projeto.
        </p>

        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "integrations"}>
        <h3 className="section-title">ME.PRO</h3>
        <label htmlFor="mepro-url">Endereço</label>
        <input
          id="mepro-url"
          className="mono"
          placeholder={DEFAULT_MEPRO_URL}
          value={meproUrl}
          onChange={(e) => setMeproUrl(e.target.value)}
        />
        <p className="muted small hint">Para reconhecer links de card em "Criar a partir de" e abrir o card pelo cabeçalho da sessão.</p>

        <h3 className="section-title">GitLab (quadro)</h3>
        <label htmlFor="gitlab-url">Endereço</label>
        <input
          id="gitlab-url"
          className="mono"
          placeholder={DEFAULT_GITLAB_URL}
          value={gitlabUrl}
          onChange={(e) => setGitlabUrl(e.target.value)}
          disabled={gitlab !== null}
        />
        {gitlab ? (
          <>
            <div className="gitlab-status">
              <span className="ok">Conectado{gitlab.username ? ` como @${gitlab.username}` : ""}</span>
              <span className="muted">
                {gitlab.scopes.length > 0 && gitlab.scopes.join(", ")}
                {gitlab.expiresAt && ` · vence em ${new Date(`${gitlab.expiresAt}T12:00:00`).toLocaleDateString("pt-BR")}`}
              </span>
              <span className="spacer" />
              <button type="button" className="link-btn" onClick={disconnect}>
                Desconectar
              </button>
            </div>
            {warning && <p className="warning hint">{warning}. Crie outro e conecte de novo.</p>}
            {extraScopes.length > 0 && (
              <p className="warning hint">
                Este token tem mais permissões que o necessário ({extraScopes.join(", ")}). O quadro só precisa de read_api.
              </p>
            )}
          </>
        ) : (
          <>
            <label htmlFor="gitlab-token">Token pessoal</label>
            <div className="row">
              <input
                id="gitlab-token"
                type="password"
                className="mono grow"
                placeholder="glpat-…"
                value={token}
                autoComplete="off"
                onChange={(e) => setToken(e.target.value)}
              />
              <button type="button" className="btn btn-primary" disabled={!token.trim() || busy} onClick={connect}>
                {busy ? "Conferindo…" : "Conectar"}
              </button>
            </div>
            <p className="muted small hint">
              Crie em{" "}
              <button
                type="button"
                className="link-btn"
                onClick={() => openUrl(`${baseUrl}/-/user_settings/personal_access_tokens?name=claude-workspace&scopes=read_api`)}
              >
                Preferências › Tokens de acesso
              </button>{" "}
              marcando só <span className="mono">read_api</span>. Ele fica guardado no cofre do sistema, não em arquivo.
            </p>
            {gitlabError && <p className="error hint">{gitlabError}</p>}
          </>
        )}

        </div>

        <div className="dialog-section" role="tabpanel" hidden={section !== "shortcuts"}>
        <dl className="shortcuts">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key}>
              <dt className="mono">{shortcutLabel(key)}</dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        </div>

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
