import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Project, TaskTarget, Worktree } from "../types";
import { parseSource, planTask, SOURCE_HINT, type IssueDetails, type TaskPlan } from "../lib/source";
import type { Settings } from "../lib/storage";
import type { MeproCard } from "../lib/mepro";

type Props = {
  projects: Project[];
  defaultProjectId?: string;
  settings: Settings;
  /** Jira conectado: dá para ler a issue antes de abrir. */
  jiraConnected: boolean;
  /** ME.PRO conectado: sugere os cards abertos da pessoa. */
  meproConnected: boolean;
  /** Rejeita com uma mensagem de erro para mostrar no diálogo. */
  onCreate: (projectId: string, plan: TaskPlan, target: TaskTarget) => Promise<void>;
  onCancel: () => void;
};

/** O que foi lido da origem: nada a ler, lendo, lido ou erro. */
type Details = { key: string } & ({ loading: true } | { issue: IssueDetails | null } | { error: string });

export function NewTaskDialog({ projects, defaultProjectId, settings, jiraConnected, meproConnected, onCreate, onCancel }: Props) {
  const meproUrl = settings.meproUrl;
  const ref = useRef<HTMLDialogElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
  const [from, setFrom] = useState("");
  const [title, setTitle] = useState("");
  // Worktrees existentes: só lidas quando a pessoa pede (a leitura é lenta em
  // repositórios grandes). "loading" enquanto lê.
  const [worktrees, setWorktrees] = useState<Worktree[] | "loading" | null>(null);
  // false quando a pasta não é git (sabido pelas branches, que é rápido).
  const [isGit, setIsGit] = useState(true);
  const [branches, setBranches] = useState<string[]>([]);
  const [target, setTarget] = useState<string>("new-worktree");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [myCards, setMyCards] = useState<MeproCard[]>([]);
  useEffect(() => {
    if (meproConnected) invoke<MeproCard[]>("mepro_my_cards").then(setMyCards).catch(() => {});
  }, [meproConnected]);

  useEffect(() => {
    ref.current?.showModal();
    sourceRef.current?.focus();
  }, []);

  useEffect(() => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    let alive = true;
    setWorktrees(null);
    setBranches([]);
    setIsGit(true);
    setTarget("new-worktree");
    invoke<string[]>("git_branches", { repo: project.path })
      .then((b) => alive && setBranches(b))
      .catch(() => {
        if (!alive) return;
        setIsGit(false);
        setTarget("main");
      });
    return () => {
      alive = false;
    };
  }, [projectId, projects]);

  const findWorktrees = () => {
    const repo = projects.find((p) => p.id === projectId)?.path;
    if (!repo) return;
    setWorktrees("loading");
    invoke<Worktree[]>("worktree_list", { repo })
      .then((list) => setWorktrees((cur) => (cur === "loading" ? list : cur)))
      .catch(() => setWorktrees((cur) => (cur === "loading" ? [] : cur)));
  };
  const existing = Array.isArray(worktrees) ? worktrees.filter((w) => !w.main) : [];
  const source = useMemo(
    () => parseSource(from, branches, { meproUrl, jiraUrl: settings.jiraUrl, keys: settings.keySource }),
    [from, branches, meproUrl, settings.jiraUrl, settings.keySource],
  );
  const project = projects.find((p) => p.id === projectId);

  // Lê a issue (Jira ou do repositório) para trazer título e descrição.
  const detailsKey = source?.kind === "jira" ? `jira:${source.key}` : source?.kind === "issue" ? `${projectId}#${source.number}` : null;
  const [details, setDetails] = useState<Details | null>(null);
  useEffect(() => {
    if (!detailsKey || !source || !project) return setDetails(null);
    if (source.kind === "jira" && !jiraConnected) return setDetails(null);
    let alive = true;
    const timer = window.setTimeout(() => {
      setDetails({ key: detailsKey, loading: true });
      const req =
        source.kind === "jira"
          ? invoke<IssueDetails>("jira_issue", { baseUrl: settings.jiraUrl, key: source.key })
          : invoke<IssueDetails | null>("repo_issue", {
              githubUrl: settings.githubUrl,
              gitlabUrl: settings.gitlabUrl,
              path: project.path,
              number: source.kind === "issue" ? source.number : 0,
            });
      req
        .then((issue) => alive && setDetails({ key: detailsKey, issue }))
        .catch((e) => alive && setDetails({ key: detailsKey, error: String(e) }));
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsKey, jiraConnected, settings.jiraUrl, settings.githubUrl, settings.gitlabUrl]);
  const current = details && details.key === detailsKey ? details : null;
  const issue = current && "issue" in current ? current.issue : null;
  const reading = !!current && "loading" in current;
  const plan = planTask(title, source, meproUrl, issue);
  const fromBranch = source?.kind === "branch";

  const submit = async () => {
    if (!projectId || busy) return;
    let t: TaskTarget;
    if (target === "new-worktree") t = { kind: "new-worktree", dirName: plan.dirName, branch: plan.branch, existing: plan.existingBranch };
    else if (target === "main") t = { kind: "main" };
    else {
      const wt = existing.find((w) => w.path === target);
      if (!wt) return;
      t = { kind: "existing", path: wt.path, branch: wt.branch };
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(projectId, plan, t);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="dialog" onClose={onCancel}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>Nova tarefa</h2>

        <label htmlFor="task-project">Projeto</label>
        <select id="task-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <label htmlFor="task-from">
          Criar a partir de <span className="optional">[Opcional]</span>
        </label>
        <input
          id="task-from"
          ref={sourceRef}
          list="task-branches"
          autoComplete="off"
          spellCheck={false}
          placeholder={sourcePlaceholder(meproUrl, settings.jiraUrl)}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <datalist id="task-branches">
          {myCards.map((c) => (
            <option key={c.key} value={c.key} label={[c.titulo, c.status].filter(Boolean).join(" · ")} />
          ))}
          {branches.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
        {source && source.kind !== "name" && (
          <p className="muted small hint source-hint">
            <span className="source-kind">{SOURCE_HINT[source.kind]}</span>{" "}
            {source.kind === "card" && <>· o Claude abre lendo o card {source.key} e espera você confirmar o plano.</>}
            {source.kind === "branch" && <>· a worktree abre na branch <span className="mono">{source.branch}</span>.</>}
            {source.kind === "jira" && !issue && <>· o Claude abre lendo a issue {source.key}{jiraConnected ? "" : " (conecte o Jira nas Configurações para trazer o texto)"}.</>}
            {source.kind === "issue" && !issue && <>· o Claude abre lendo a issue #{source.number}.</>}
            {issue && (
              <>
                · <span className="source-title">{issue.title}</span>
                {(issue.kind || issue.status) && <span className="muted"> ({[issue.kind, issue.status].filter(Boolean).join(" · ")})</span>}. O Claude abre com o texto dela.
              </>
            )}
            {reading && <> · lendo…</>}
            {current && "error" in current && <span className="source-error"> · {current.error}</span>}
            {source.kind === "link" && <>· o Claude abre lendo o link.</>}
          </p>
        )}

        <label htmlFor="task-title">Nome da tarefa{source && source.kind !== "name" ? " [Opcional]" : ""}</label>
        <input
          id="task-title"
          placeholder={source?.kind === "name" ? source.text : issue?.title || "Ex.: Corrigir login SSO"}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />

        <fieldset className="choices">
          <legend>Onde trabalhar</legend>
          {isGit && (
            <label className="choice">
              <input type="radio" name="target" checked={target === "new-worktree"} onChange={() => setTarget("new-worktree")} />
              <span>
                Nova worktree
                <span className="muted small block">
                  {fromBranch ? "Branch existente " : "Branch nova "}
                  <span className="mono">{plan.branch}</span>, numa pasta separada. Ideal para várias tarefas no mesmo repo.
                </span>
              </span>
            </label>
          )}
          <label className="choice">
            <input type="radio" name="target" checked={target === "main"} onChange={() => setTarget("main")} />
            <span>
              Pasta principal do projeto
              {!isGit && <span className="muted small block">Esta pasta não é um repositório git.</span>}
              {isGit && fromBranch && <span className="muted small block">Fica na branch atual da pasta principal.</span>}
            </span>
          </label>
          {existing.map((w) => (
            <label key={w.path} className="choice">
              <input type="radio" name="target" checked={target === w.path} onChange={() => setTarget(w.path)} />
              <span>
                Worktree existente <span className="mono">{w.branch ?? "(sem branch)"}</span>
                <span className="muted small block mono">{w.path}</span>
              </span>
            </label>
          ))}
          {isGit && worktrees === null && (
            <button type="button" className="link-btn" onClick={findWorktrees}>
              Procurar worktrees existentes
            </button>
          )}
          {worktrees === "loading" && <p className="muted small">Procurando worktrees…</p>}
          {Array.isArray(worktrees) && existing.length === 0 && <p className="muted small">Nenhuma outra worktree neste repositório.</p>}
        </fieldset>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent" disabled={busy}>
            {busy ? "Abrindo…" : "Abrir sessão"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Exemplos do campo "Criar a partir de", só com os trackers configurados. */
function sourcePlaceholder(meproUrl: string, jiraUrl: string): string {
  if (meproUrl && jiraUrl) return "Card do ME.PRO, issue do Jira, branch, #issue ou link";
  if (meproUrl) return "Card do ME.PRO (PF-123 ou link), branch, #issue ou link";
  if (jiraUrl) return "Issue do Jira (ABC-123 ou link), branch, #issue ou link";
  return "Branch, #issue ou link";
}
