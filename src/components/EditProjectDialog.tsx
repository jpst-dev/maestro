import { useEffect, useRef, useState } from "react";
import type { Project } from "../types";
import { PROJECT_COLORS } from "../lib/projects";
import { Monogram } from "./Monogram";
import { invoke } from "../lib/diagnostics";
import { EDITION } from "../lib/edition";
import { EMPTY_ORCA, orcaSummary, type OrcaConfig } from "../lib/orca";
import { EMPTY_RECIPE, MEWEB_DRAFT, recipeFromRepo, recipeToRepo, type Recipe, type RepoConfig } from "../lib/recipe";

type Props = {
  project: Project;
  /** Sessões abertas deste projeto; com alguma aberta, não dá para remover. */
  openSessions: number;
  onSave: (project: Project) => void;
  onRemove: () => void;
  onCancel: () => void;
};

/** Uma entrada por linha; `#` comenta. */
const lines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);

export function EditProjectDialog({ project, openSessions, onSave, onRemove, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(project.name);
  const [mono, setMono] = useState(project.mono);
  const [color, setColor] = useState(project.color);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [teamcity, setTeamcity] = useState((project.builds?.teamcity ?? []).join("\n"));
  const [jenkins, setJenkins] = useState((project.builds?.jenkins ?? []).join("\n"));
  const [recipe, setRecipe] = useState<Recipe>({ ...EMPTY_RECIPE, ...project.recipe });
  // Receita no repositório: null = lendo; o arquivo, se existir, manda.
  const [repoState, setRepoState] = useState<"loading" | "none" | "file" | "invalid">("loading");
  const [saveInRepo, setSaveInRepo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<RepoConfig | null>("repo_config_read", { repo: project.path })
      .then((cfg) => {
        const fromRepo = recipeFromRepo(cfg);
        if (fromRepo) {
          setRecipe(fromRepo);
          setRepoState("file");
          setSaveInRepo(true);
        } else setRepoState("none");
      })
      .catch((e) => {
        setRepoState("invalid");
        setError(String(e));
      });
  }, [project.path]);
  // orca.yaml e .worktreeinclude do repositório (formato do Orca).
  const [orca, setOrca] = useState<OrcaConfig>(EMPTY_ORCA);
  useEffect(() => {
    invoke<OrcaConfig>("orca_config_read", { repo: project.path })
      .then(setOrca)
      .catch(() => {});
  }, [project.path]);
  const orcaNote = orcaSummary(orca);
  const orcaWarnings = orca.warnings;
  const field = (k: keyof Recipe) => ({
    value: recipe[k],
    onChange: (e: { target: { value: string } }) => setRecipe((r) => ({ ...r, [k]: e.target.value })),
  });

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const preview = { ...project, name, mono: mono || "?", color };

  return (
    <dialog ref={ref} className="dialog dialog-scroll" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={async (e) => {
          e.preventDefault();
          if (saveInRepo) {
            try {
              const current = (await invoke<RepoConfig | null>("repo_config_read", { repo: project.path })) ?? {};
              await invoke("repo_config_write", { repo: project.path, config: { ...current, ...recipeToRepo(recipe) } });
            } catch (err) {
              setError(String(err));
              return;
            }
          }
          onSave({
            ...project,
            name: name.trim() || project.name,
            mono: (mono.trim() || project.mono).toUpperCase(),
            color,
            recipe,
            builds: { teamcity: lines(teamcity), jenkins: lines(jenkins) },
          });
        }}
      >
        <h2 className="dialog-title-row">
          <Monogram project={preview} size={32} /> Editar projeto
        </h2>
        <p className="muted small mono">{project.path}</p>

        <label htmlFor="proj-name">Nome</label>
        <input id="proj-name" value={name} onChange={(e) => setName(e.target.value)} />

        <label htmlFor="proj-mono">Sigla (até 3 letras)</label>
        <input id="proj-mono" value={mono} maxLength={3} onChange={(e) => setMono(e.target.value.toUpperCase())} />

        <fieldset className="choices">
          <legend>Cor</legend>
          <div className="swatches">
            {PROJECT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className="swatch"
                style={{ background: c }}
                aria-label={`Cor ${c}`}
                aria-pressed={c.toLowerCase() === color.toLowerCase()}
                onClick={() => setColor(c)}
              />
            ))}
            <label className="swatch swatch-custom" title="Outra cor">
              <span className="sr-only">Outra cor</span>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
          </div>
        </fieldset>

        <details className="recipe advanced">
          <summary>
            Avançado: preparo das worktrees
            {repoState === "file" && <span className="muted small"> · do repositório</span>}
          </summary>
          {/* O conteúdo fica numa div: o WebView2 do Windows ignora display:flex no <details>. */}
          <div className="advanced-body">
            <div className="recipe-head">
              <span />
              {EDITION.mewebRecipe && (
                <button type="button" className="link-btn" onClick={() => setRecipe(MEWEB_DRAFT)}>
                  Usar rascunho do meweb
                </button>
              )}
            </div>
            <p className="muted small hint">
              Roda em segundo plano quando uma tarefa abre numa worktree nova. Uma linha por item; <span className="mono">#</span> comenta.
            </p>
            {repoState === "file" && (
              <p className="note small">
                Esta receita vem do <span className="mono">.claude-workspace.json</span> do repositório. O que você salvar aqui vai para esse
                arquivo, e o Claude da sessão também pode editá-lo.
              </p>
            )}
            {orcaNote && (
              <p className="note small">
                Também vale o formato do Orca deste repositório (<span className="mono">orca.yaml</span>/<span className="mono">.worktreeinclude</span>
                ): {orcaNote}. Ele soma com a receita abaixo, e os comandos do repositório pedem sua aprovação na primeira vez.
                {orcaWarnings.map((w) => (
                  <span key={w} className="block warning-text">
                    {w}
                  </span>
                ))}
              </p>
            )}
            {repoState === "none" && (
              <label className="check">
                <input type="checkbox" checked={saveInRepo} onChange={(e) => setSaveInRepo(e.target.checked)} />
                <span>
                  Salvar no repositório (<span className="mono">.claude-workspace.json</span>), para o time e o Claude usarem
                </span>
              </label>
            )}

            <label htmlFor="rc-path">Pasta da worktree</label>
            <input id="rc-path" className="mono" placeholder="Padrão das Configurações" {...field("worktreePath")} />
            <p className="muted small hint">
              <span className="mono">{"{tarefa}"}</span> vira a chave do card (ou o nome da tarefa) e{" "}
              <span className="mono">{"{repo}"}</span> o nome da pasta do repositório.
            </p>

            <label htmlFor="rc-copy">Copiar do checkout principal</label>
            <textarea id="rc-copy" placeholder="Ex.: arquivos gerados que não estão no git" {...field("copy")} />
            <p className="muted small hint">
              Copia só o que falta na worktree: os arquivos do git ficam como estão na branch. Pastas bin, obj, packages e node_modules
              ficam de fora.
            </p>

            <label htmlFor="rc-link">Ligar ao checkout principal (junction)</label>
            <textarea id="rc-link" placeholder="Ex.: pastas grandes de pacotes" {...field("link")} />

            <label htmlFor="rc-env">Variáveis da sessão</label>
            <textarea id="rc-env" placeholder="NOME=valor" {...field("env")} />
            <p className="muted small hint">
              Marcadores: <span className="mono">{"{worktree}"}</span>, <span className="mono">{"{main}"}</span> (checkout principal),{" "}
              <span className="mono">{"{raiz}"}</span> (pasta da tarefa) e <span className="mono">{"{tarefa}"}</span>.
            </p>

            <label htmlFor="rc-setup">Comandos depois de preparar</label>
            <textarea id="rc-setup" placeholder="Rodam na worktree, no PowerShell (Windows) ou sh" {...field("setup")} />
          </div>
        </details>

        <details className="advanced" open={!!(project.builds?.teamcity.length || project.builds?.jenkins.length) || undefined}>
          <summary>Avançado: builds no TeamCity e Jenkins</summary>
          <div className="advanced-body">
            <p className="muted small hint">
              A página Tarefas usa o último build da branch de cada sessão e, se falhar, avisa o Claude com os testes e o fim do log. Conecte os
              servidores em Configurações › Integrações. Um por linha.
            </p>
            <label htmlFor="bd-teamcity">Configurações de build do TeamCity</label>
            <textarea id="bd-teamcity" className="mono" placeholder="Ex.: MeWeb_Build (o id em Edit configuration › General)" value={teamcity} onChange={(e) => setTeamcity(e.target.value)} />
            <label htmlFor="bd-jenkins">Jobs do Jenkins</label>
            <textarea id="bd-jenkins" className="mono" placeholder="Ex.: grpc/core-deploy, ou o endereço do job" value={jenkins} onChange={(e) => setJenkins(e.target.value)} />
            <p className="muted small hint">Multibranch: o app abre o job da branch. Job comum: procura entre os últimos 30 builds o que rodou nesta branch (pelo git ou pelo parâmetro).</p>
          </div>
        </details>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          {confirmRemove ? (
            <button type="button" className="btn btn-danger" onClick={onRemove}>
              Confirmar remoção
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={openSessions > 0}
              title={openSessions > 0 ? "Feche as sessões deste projeto antes" : "Tira o projeto da lista; a pasta não é apagada"}
              onClick={() => setConfirmRemove(true)}
            >
              Remover projeto
            </button>
          )}
          <span className="spacer" />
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
