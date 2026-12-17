import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "../lib/diagnostics";
import type { MaestroExtra } from "../lib/maestro";
import { CloseIcon, FileIcon, PlusIcon } from "./Icons";
import { SourceField } from "./SourceField";
import type { Project, TaskTarget, Worktree } from "../types";
import { resolveProfile, savedLaunch } from "../lib/agentProfiles";
import { withRequest, parseSource, planTask, SOURCE_HINT, withTemplate, type IssueDetails, type TaskPlan, type TemplateOrigin } from "../lib/source";
import { EFFORTS, LAUNCH_MODES, MODELS } from "../lib/model";
import { MODE_LABEL } from "../lib/chat";
import type { Settings } from "../lib/storage";
import type { MeproCard } from "../lib/mepro";
import { displayTitle } from "../lib/projects";
import { classifiedLabel, classifyCard, dialogAction, findBugTask, meproApi, type Classified } from "../lib/work";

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
  /** PDD ou história: abre (ou foca) a aba maestro do PDD. Rejeita com a mensagem de erro. */
  onOpenMaestro: (key: string, focus: string | null, extra?: MaestroExtra) => Promise<void>;
  /** PDDs que já têm a aba maestro aberta: o botão leva até ela. */
  maestroKeys: string[];
  onCancel: () => void;
};

/** Card do ME.PRO lido e classificado; `bugChildren` só para Bug. */
type Classification = { key: string; c: Classified; bugChildren: MeproCard[] };


/** O que foi lido da origem: nada a ler, lendo, lido ou erro. */
type Details = { key: string } & ({ loading: true } | { issue: IssueDetails | null } | { error: string });

export function NewTaskDialog({ projects, defaultProjectId, settings, jiraConnected, meproConnected, onCreate, onOpenMaestro, maestroKeys, onCancel }: Props) {
  const meproUrl = settings.meproUrl;
  const ref = useRef<HTMLDialogElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
  const [from, setFrom] = useState("");
  const [title, setTitle] = useState("");
  // O que o Claude deve fazer, e como abrir (vazio = padrão das Configurações).
  const [request, setRequest] = useState("");
  const [profileId, setProfileId] = useState("");
  const [manualMode, setMode] = useState("");
  const mode = manualMode || settings.permissionMode;
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  // Arquivos para a aba maestro (copiados para a pasta do PDD ao abrir).
  const [files, setFiles] = useState<string[]>([]);
  // Worktrees existentes: só lidas quando a pessoa pede (a leitura é lenta em
  // repositórios grandes). "loading" enquanto lê.
  const [worktrees, setWorktrees] = useState<Worktree[] | "loading" | null>(null);
  // false quando a pasta não é git (sabido pelas branches, que é rápido).
  const [isGit, setIsGit] = useState(true);
  const [branches, setBranches] = useState<string[]>([]);
  const [target, setTarget] = useState<string>("new-worktree");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Modelos do primeiro pedido que a pessoa personalizou (Configurações › Tarefas).
  const [templates, setTemplates] = useState<Partial<Record<TemplateOrigin, string>>>({});
  useEffect(() => void invoke<Partial<Record<TemplateOrigin, string>>>("templates_read").then(setTemplates, () => {}), []);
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
  // Card do ME.PRO: descobre o tipo (PDD, Bug…) para escolher o caminho.
  const cardKey = source?.kind === "card" && meproConnected ? source.key : null;
  const [classification, setClassification] = useState<Classification | null>(null);
  useEffect(() => {
    if (!cardKey) return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      const c = await classifyCard(cardKey, meproApi);
      const bugChildren = c.kind === "bug" ? await meproApi.children(c.work.key).catch(() => []) : [];
      if (alive) setClassification({ key: cardKey, c, bugChildren });
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [cardKey]);
  const classified = classification && classification.key === cardKey ? classification.c : null;
  const classifying = !!cardKey && !classified;
  const action = dialogAction(classified);
  const [pick, setPick] = useState<string | null>(null);
  const initiative = classified?.kind === "pick-initiative" ? (classified.options.find((o) => o.key === pick) ?? classified.options[0]) : null;
  const bugTask = classified?.kind === "bug" && project ? findBugTask(classification!.bugChildren, project.name) : null;

  const current = details && details.key === detailsKey ? details : null;
  const issue = current && "issue" in current ? current.issue : null;
  const reading = !!current && "loading" in current;
  // Sem nome digitado, a tarefa do ME.PRO leva o título do card (a chave fica na segunda linha da lateral).
  const cardTitle = classified && "card" in classified ? classified.card?.titulo?.trim() || null : null;
  const named = title.trim() || cardTitle || "";
  const plan = withTemplate(planTask(named, source, meproUrl, issue), named, source, templates, issue);
  const fromBranch = source?.kind === "branch";
  const maestroKey = action !== "maestro" ? null : classified?.kind === "pdd" ? classified.work.key : (initiative?.key ?? null);
  const maestroOpen = !!maestroKey && maestroKeys.includes(maestroKey);
  const modelOpts = MODELS.map((m) => ({ value: m.alias, label: m.label }));
  const effortOpts = EFFORTS.map((x) => ({ value: x.level, label: x.label }));
  // Resumo na linha do "Avançado" fechado: o que vai ser usado, sem abrir.
  const profile = settings.agentProfiles.find(p => p.id === profileId);
  const resolved = resolveProfile({ settings, profile, manual: { model, effort, mode: manualMode } });
  const { launch, instructions, warnings, origins } = resolved;
  const preview = withRequest(plan.prompt, request, instructions);
  const originLabels = { settings: "Padrão", manual: "Manual", profile: "Perfil", cli: "Argumentos extras" };
  const effective = [
    { value: MODE_LABEL[launch.mode] ?? launch.mode, from: origins.mode },
    { value: modelOpts.find(m => m.value === launch.model)?.label ?? launch.model ?? "Modelo da conta", from: origins.model },
    { value: effortOpts.find(e => e.value === launch.effort)?.label ?? launch.effort ?? "Esforço padrão", from: origins.effort },
  ];
  const launchSummary = effective.map(item => item.value).join(" · ");
  const maestroSummary = [pickLabel(model, settings.maestroModel || settings.model, modelOpts), pickLabel(effort, settings.maestroEffort || settings.effort, effortOpts, "esforço")].join(" · ");
  const pickFiles = async () => {
    const picked = await open({ multiple: true }).catch(() => null);
    const list = picked ? (Array.isArray(picked) ? picked : [picked]) : [];
    setFiles((cur) => [...cur, ...list.filter((p) => !cur.includes(p))]);
  };

  const submit = async () => {
    if (busy || classifying) return;
    if (action === "maestro" && classified) {
      setBusy(true);
      setError(null);
      try {
        const extra: MaestroExtra = { request: request.trim(), files, model, effort };
        if (classified.kind === "pdd") await onOpenMaestro(classified.work.key, classified.focus, extra);
        else if (initiative) await onOpenMaestro(initiative.key, null, extra);
      } catch (e) {
        setError(String(e));
        setBusy(false);
      }
      return;
    }
    if (!projectId) return;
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
    // Tarefa de PDD ou de Bug entra no grupo dele; Bug cria (ou reusa) a tarefa do projeto.
    const asked: TaskPlan = { ...plan, request: request.trim() || null, launch: savedLaunch(resolved), profileInstructions: instructions };
    const full: TaskPlan =
      classified?.kind === "repo-task" || classified?.kind === "bug-task"
        ? { ...asked, parent: classified.parent, work: classified.work }
        : classified?.kind === "bug"
          ? { ...asked, bug: { key: classified.work.key, title: classified.card.titulo ?? classified.work.key } }
          : asked;
    try {
      await onCreate(projectId, full, t);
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

        {action !== "maestro" && (
          <>
            <label htmlFor="task-project">Projeto</label>
            <select id="task-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </>
        )}

        <label htmlFor="task-from">
          Criar a partir de <span className="optional">[Opcional]</span>
        </label>
        <SourceField
          id="task-from"
          inputRef={sourceRef}
          placeholder={sourcePlaceholder(meproUrl, settings.jiraUrl)}
          value={from}
          onChange={setFrom}
          cards={myCards}
          branches={branches}
        />
        {source && source.kind !== "name" && (
          <p className="muted small hint source-hint">
            <span className="source-kind">{SOURCE_HINT[source.kind]}</span>{" "}
            {source.kind === "card" && classified && classifiedLabel(classified) ? (
              <>
                · <span className="source-title">{classifiedLabel(classified)}</span>
                {action === "maestro" &&
                  (maestroOpen ? (
                    <>. A aba maestro deste PDD já está aberta: o botão leva até ela.</>
                  ) : (
                    <>. A aba maestro lê o PDD e propõe a divisão; nada é criado sem o seu ok.</>
                  ))}
                {classified.kind === "no-planning" && <>. Abre como card comum.</>}
                {(classified.kind === "repo-task" || classified.kind === "bug-task") && <>. A aba entra no grupo de {classified.work.key}.</>}
              </>
            ) : (
              source.kind === "card" && !classifying && <>· o Claude abre lendo o card {source.key} e espera você confirmar o plano.</>
            )}
            {classifying && <> · lendo o card no ME.PRO…</>}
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

        {classified?.kind === "pick-initiative" && (
          <>
            <label htmlFor="task-initiative">PDD</label>
            <select id="task-initiative" value={initiative?.key ?? ""} onChange={(e) => setPick(e.target.value)}>
              {classified.options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.key}
                  {o.titulo ? ` · ${o.titulo}` : ""}
                </option>
              ))}
            </select>
          </>
        )}
        {classified?.kind === "bug" && project && (
          <p className="muted small hint">
            {bugTask ? (
              <>
                Vou usar a tarefa <span className="mono">{bugTask.key}</span>, que o Bug já tem para {project.name}, e abrir em {project.name}.
              </>
            ) : (
              <>
                Vou criar a tarefa <span className="mono">[{project.name}] {displayTitle(classified.card.titulo ?? classified.work.key, null, project.name)}</span> sob {classified.work.key} e abrir em {project.name}.
              </>
            )}
          </p>
        )}

        {action === "maestro" && maestroKey && !maestroOpen && (
          <>
            <label htmlFor="task-maestro-context">
              Contexto para o maestro <span className="optional">[Opcional]</span>
            </label>
            <textarea
              id="task-maestro-context"
              className="task-request"
              rows={4}
              value={request}
              placeholder="Ex.: o front é só o meweb; a regra de negócio está no PDF da reunião; comece pela história de cadastro"
              onChange={(e) => setRequest(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="task-files">
              {files.map((f) => (
                <span key={f} className="chat-attachment" title={f}>
                  <FileIcon />
                  <span className="chat-attachment-name">{fileName(f)}</span>
                  <button type="button" aria-label={`Tirar ${fileName(f)}`} onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}>
                    <CloseIcon />
                  </button>
                </span>
              ))}
              <button type="button" className="btn btn-ghost btn-small" onClick={pickFiles}>
                <PlusIcon /> Anexar arquivos
              </button>
            </div>
            <p className="muted small hint">Vai junto com o primeiro pedido do maestro. Os arquivos (PDF, imagem, texto, código) são copiados para a pasta do PDD. Ctrl+Enter abre o maestro.</p>
            <details className="advanced launch-advanced">
              <summary>
                Avançado <span className="advanced-sum">{maestroSummary}</span>
              </summary>
              <div className="advanced-body">
                <div className="task-launch task-launch-2">
                  <label>
                    <span className="muted small">Modelo</span>
                    <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Modelo do maestro">
                      <option value="">{defaultLabel(settings.maestroModel || settings.model, MODELS.map((m) => ({ value: m.alias, label: m.label })))}</option>
                      {MODELS.map((m) => (
                        <option key={m.alias} value={m.alias}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className="muted small">Esforço</span>
                    <select value={effort} onChange={(e) => setEffort(e.target.value)} aria-label="Esforço do maestro">
                      <option value="">{defaultLabel(settings.maestroEffort || settings.effort, EFFORTS.map((x) => ({ value: x.level, label: x.label })))}</option>
                      {EFFORTS.map((x) => (
                        <option key={x.level} value={x.level}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            </details>
          </>
        )}

        {action !== "maestro" && (
          <>
            <label htmlFor="task-title">Nome da tarefa{source && source.kind !== "name" ? " [Opcional]" : ""}</label>
            <input
              id="task-title"
              placeholder={source?.kind === "name" ? source.text : issue?.title || cardTitle || "Ex.: Corrigir login SSO"}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />

            <label htmlFor="task-request">
              O que o Claude deve fazer <span className="optional">[Opcional]</span>
            </label>
            <textarea
              id="task-request"
              className="task-request"
              rows={3}
              value={request}
              placeholder={source && source.kind !== "name" ? "Ex.: foque só no backend e rode os testes antes de commitar" : "Ex.: corrige o login SSO que falha com conta convidada e roda os testes"}
              onChange={(e) => setRequest(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <p className="muted small hint">
              {source && source.kind !== "name" ? "Vai junto com o pedido de ler a origem. " : ""}@arquivo funciona como no terminal. Ctrl+Enter abre a sessão.
            </p>
            <label htmlFor="task-profile">Perfil de agente <span className="optional">[Opcional]</span></label>
            <select id="task-profile" value={profileId} onChange={e => setProfileId(e.target.value)}>
              <option value="">Sem perfil</option>
              {settings.agentProfiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <details className="profile-preview">
              <summary>Prévia do primeiro pedido</summary>
              {classified?.kind === "bug" && <p className="muted small">A abertura acrescentará os dados da tarefa do projeto vinculada ao Bug.</p>}
              <div className="profile-prompt">{preview || "A sessão abre sem enviar mensagem. As instruções só acompanham um pedido."}</div>
            </details>
            {warnings.map(w => <p key={w} className="small hint warning-text">{w}</p>)}
            <details className="advanced launch-advanced">
              <summary>
                Avançado <span className="advanced-sum" data-warn={warnings.length > 0 || undefined}>{launchSummary}</span>
              </summary>
              <div className="advanced-body">
                <div className="task-launch">
                  <label>
                    <span className="muted small">Modo</span>
                    <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Modo de permissão">
                      {LAUNCH_MODES.map((m) => (
                        <option key={m} value={m}>
                          {MODE_LABEL[m]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className="muted small">Modelo</span>
                    <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Modelo">
                      <option value="">{profile?.model ? "Perfil (" + modelOpts.find(m => m.value === profile.model)?.label + ")" : defaultLabel(settings.model, modelOpts)}</option>
                      {MODELS.map((m) => (
                        <option key={m.alias} value={m.alias}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className="muted small">Esforço</span>
                    <select value={effort} onChange={(e) => setEffort(e.target.value)} aria-label="Esforço">
                      <option value="">{profile?.effort ? "Perfil (" + effortOpts.find(e => e.value === profile.effort)?.label + ")" : defaultLabel(settings.effort, effortOpts)}</option>
                      {EFFORTS.map((x) => (
                        <option key={x.level} value={x.level}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="profile-origins">
                  {effective.map(({ value, from }, i) => (
                    <span key={i} data-origin={from}>{value} · {originLabels[from]}</span>
                  ))}
                </div>
              </div>
            </details>

            <fieldset className="choices">
              <legend>Onde trabalhar</legend>
              {isGit && (
                <label className="choice">
                  <input type="radio" name="target" checked={target === "new-worktree"} onChange={() => setTarget("new-worktree")} />
                  <span>
                    Nova worktree
                    <span className="muted small block">
                      {fromBranch ? "Branch existente " : action === "bug" ? "Branch " : "Branch nova "}
                      {/* Bug: a aba abre na branch da tarefa do projeto, não na do Bug. */}
                      <span className="mono">{action === "bug" ? `feature/${bugTask?.key ?? "<tarefa criada>"}` : plan.branch}</span>, numa pasta separada. Ideal para várias tarefas no mesmo repo.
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
          </>
        )}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent" disabled={busy || classifying}>
            {busy ? "Abrindo…" : action === "maestro" ? (maestroOpen ? "Ir para o maestro" : "Abrir maestro") : action === "bug" ? "Criar tarefa e abrir" : "Abrir sessão"}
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

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** "Padrão (Opus)" quando as Configurações escolhem um valor; "Padrão" quando não. */
function defaultLabel(value: string, options: { value: string; label: string }[]): string {
  const label = options.find((o) => o.value === value)?.label;
  return label ? `Padrão (${label})` : "Padrão";
}

/** Nome curto da escolha para o resumo: a escolhida, senão o padrão das Configurações. */
function pickLabel(value: string, fallback: string, options: { value: string; label: string }[], what = "modelo"): string {
  const label = options.find((o) => o.value === (value || fallback))?.label;
  if (value && label) return label;
  return label ? `${label} (padrão)` : `${what} padrão`;
}
