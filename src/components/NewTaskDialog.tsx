import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "../lib/diagnostics";
import { maestroPrompt, withMaestroContext, type MaestroExtra } from "../lib/maestro";
import { CloseIcon, FileIcon, PlusIcon } from "./Icons";
import { SourceField } from "./SourceField";
import { PromptEditor } from "./PromptEditor";
import type { Project, TaskTarget, Worktree } from "../types";
import { resolveProfile, savedLaunch } from "../lib/agentProfiles";
import { draftPlan, emptyDraft, finalPrompt, mustChoose, promptDraft, promptToSend, requestFor } from "../lib/promptDraft";
import { withRequest, parseSource, planTask, SOURCE_HINT, withTemplate, type IssueDetails, type Source, type TaskPlan, type TemplateOrigin } from "../lib/source";
import { EFFORTS, LAUNCH_MODES, MODELS } from "../lib/model";
import { MODE_LABEL } from "../lib/chat";
import { EDITION } from "../lib/edition";
import { CODEX_EFFORTS, codexEffortLabel, validCodexModel } from "../lib/codex";
import type { Agent, Launch } from "../types";
import type { Settings } from "../lib/storage";
import { meproReadError, type MeproCard } from "../lib/mepro";
import { displayTitle } from "../lib/projects";
import { BUG_TASK_TOKEN, bugPlan, classifiedLabel, readTaskCard, dialogAction, findBugTask, investigationPlan, investigationPrompt, meproApi, type Classified } from "../lib/work";

type Props = {
  projects: Project[];
  defaultProjectId?: string;
  /** Card ou issue já escolhido (link ou chave). */
  defaultSource?: string;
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
  /** Cards que já têm aba aberta: a Nova tarefa só leva até ela, sem enviar outro pedido. */
  cardKeys: string[];
  /** Bugs que já têm uma aba de investigação aberta. */
  investigations: string[];
  onCancel: () => void;
};

/** Card do ME.PRO lido e classificado; `bugChildren` só para Bug. */
type Classification = { key: string; c: Classified; bugChildren: MeproCard[] };


/** O que foi lido da origem: nada a ler, lendo, lido ou erro. */
type Details = { key: string } & ({ loading: true } | { issue: IssueDetails | null } | { error: string });

export function CardReadNotice({ error, retry, deferred }: { error: string; retry: () => void; deferred?: boolean }) {
  return <div className="mepro-read-error" data-deferred={deferred || undefined} role="status">
    <span>{error}</span>
    <button type="button" className="btn btn-small btn-ghost" onClick={retry}>
      {deferred ? "Atualizar agora" : "Tentar novamente"}
    </button>
  </div>;
}

export function NewTaskDialog({ projects, defaultProjectId, defaultSource, settings, jiraConnected, meproConnected, onCreate, onOpenMaestro, maestroKeys, cardKeys, investigations, onCancel }: Props) {
  const meproUrl = settings.meproUrl;
  const ref = useRef<HTMLDialogElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? "");
  const [from, setFrom] = useState(defaultSource ?? "");
  const [title, setTitle] = useState("");
  // Primeiro pedido: sugestão da origem e do perfil (ou do modelo do maestro, num PDD), editável (ver promptDraft).
  const [draft, editDraft] = useReducer(promptDraft, emptyDraft);
  const [choiceAsked, setChoiceAsked] = useState(0);
  // Esc ou Cancelar com o pedido editado: confirma antes de descartar.
  const [confirmClose, setConfirmClose] = useState(false);
  // Bug sem repositório certo: investigar primeiro, sem criar a tarefa do projeto.
  const [unsure, setUnsure] = useState(false);
  const [profileId, setProfileId] = useState("");
  const [manualMode, setMode] = useState("");
  const mode = manualMode || settings.permissionMode;
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  // Agente da aba (só na edição pessoal): o Codex tem modelo e esforço próprios.
  const [agent, setAgent] = useState<Agent>("claude");
  const [codexModel, setCodexModel] = useState("");
  const [codexEffort, setCodexEffort] = useState("");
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
  // Modelos que a pessoa personalizou (Configurações › Prompts): os das origens e o do maestro.
  const [templates, setTemplates] = useState<Partial<Record<TemplateOrigin | "maestro", string>>>({});
  useEffect(() => void invoke<Partial<Record<TemplateOrigin | "maestro", string>>>("templates_read").then(setTemplates, () => {}), []);
  const [myCards, setMyCards] = useState<MeproCard[]>([]);
  const [myError, setMyError] = useState("");
  const [myAttempt, setMyAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    if (!meproConnected) { setMyCards([]); setMyError(""); return; }
    invoke<MeproCard[]>("mepro_my_cards").then(value => {
      if (active) { setMyCards(value); setMyError(""); }
    }).catch(error => {
      if (!active) return;
      const issue = meproReadError(error);
      if (issue.denied) setMyCards([]);
      setMyError(issue.text);
    });
    return () => { active = false; };
  }, [meproConnected, myAttempt]);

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
  const [cardError, setCardError] = useState("");
  const [cardAttempt, setCardAttempt] = useState(0);
  useEffect(() => {
    setCardError("");
    setClassification(null);
    if (!cardKey) return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await readTaskCard(cardKey, meproApi);
        if (alive) setClassification(result);
      } catch (error) {
        if (alive) setCardError(meproReadError(error).text);
      }
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [cardKey, cardAttempt]);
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
  // Sugestão do primeiro pedido: modelo da origem, instruções do perfil e o pedido livre da pessoa.
  // Num PDD, o modelo do coordenador (os perfis não entram) com o que a pessoa já tinha escrito como contexto.
  const maestroFocus = classified?.kind === "pdd" ? classified.focus : null;
  // Origem e perfil da sugestão: trocar um deles depois de editar pede uma escolha (o maestro não usa perfil).
  const investigate = classified?.kind === "bug" && unsure;
  const origin = maestroKey ? `maestro:${maestroKey}|${maestroFocus ?? ""}` : investigate ? `investigar:${classified.work.key}` : (detailsKey ?? sourceId(source));
  const suggestProfile = maestroKey ? "" : profileId;
  const mine = requestFor(draft, origin, suggestProfile);
  const isBug = classified?.kind === "bug";
  // Bug: o pedido é o da tarefa do projeto sob ele. Sem a tarefa ainda, a chave fica como {tarefa} e entra na abertura.
  // Investigar primeiro: o pedido é só de leitura, e a tarefa nasce depois, pela ferramenta do Maestro.
  const bugPrompt =
    investigate && project
      ? investigationPrompt({ key: classified.work.key, title: classified.card.titulo ?? classified.work.key }, project.name)
      : isBug && project
      ? bugPlan(
          { key: bugTask?.key ?? BUG_TASK_TOKEN, titulo: bugTask?.titulo ?? `[${project.name}] ${displayTitle(classified.card.titulo ?? classified.work.key, null, project.name)}` },
          { key: classified.work.key, title: classified.card.titulo ?? classified.work.key },
          meproUrl,
        ).prompt
      : null;
  const suggested = maestroKey
    ? (withMaestroContext(maestroPrompt(maestroKey, maestroFocus, templates.maestro), mine, []) ?? "")
    : // Perfil sem origem nem pedido: as instruções aparecem para a pessoa escrever junto delas.
      (withRequest(bugPrompt ?? plan.prompt, mine, instructions) ?? instructions.trim());
  useEffect(
    () => editDraft({ type: "suggest", origin, profile: suggestProfile, suggestion: { origin, profile: suggestProfile, text: suggested, request: mine } }),
    [origin, suggestProfile, suggested, mine],
  );
  // Card (ou tarefa do Bug) que já tem aba: o botão só leva até ela.
  const tabKey =
    action === "maestro"
      ? null
      : investigate
        ? investigations.includes(classified.work.key)
          ? classified.work.key
          : null
        : isBug
          ? bugTask && cardKeys.includes(bugTask.key)
            ? bugTask.key
            : null
          : plan.card && cardKeys.includes(plan.card.key)
            ? plan.card.key
            : null;
  const sending = maestroKey ? finalPrompt(draft) : promptToSend(draft, !!plan.prompt);
  const onlyProfile = !maestroKey && !sending && !!finalPrompt(draft);
  const promptNotes = [
    isBug && !investigate && draft.text.includes(BUG_TASK_TOKEN) && `${BUG_TASK_TOKEN} vira a chave da tarefa do projeto, criada na abertura.`,
    onlyProfile && "Só as instruções do perfil não são enviadas: escreva o seu pedido junto delas. Sem ele, a sessão abre sem mensagem.",
    // "Sem texto, a sessão abre sem enviar mensagem" já está escrito dentro do campo.
    !sending && !onlyProfile && plan.context && "Sem texto, o arquivo com o texto da issue também não é enviado.",
    sending && plan.context && "O texto completo da issue vai num arquivo: na abertura, o Maestro acrescenta ao fim do pedido a referência a ele.",
  ].filter((n): n is string => !!n);
  // Pedido editado que ainda não foi usado: fechar pede confirmação.
  const unsaved = draft.edited && !!finalPrompt(draft) && !tabKey && !maestroOpen;
  const close = () => (unsaved && !confirmClose ? setConfirmClose(true) : onCancel());
  const maestroNotes = [
    !sending && files.length > 0 && "Sem texto, os anexos são copiados para a pasta do PDD, mas não são enviados sozinhos.",
    sending && files.length > 0 && "Na abertura, os anexos são copiados para a pasta do PDD e a referência a cada um entra uma vez no fim do pedido.",
    "O texto orienta a coordenação; permissões e ferramentas do maestro não mudam com ele.",
  ].filter((n): n is string => !!n);
  const effective = [
    { value: MODE_LABEL[launch.mode] ?? launch.mode, from: origins.mode },
    { value: modelOpts.find(m => m.value === launch.model)?.label ?? launch.model ?? "Modelo da conta", from: origins.model },
    { value: effortOpts.find(e => e.value === launch.effort)?.label ?? launch.effort ?? "Esforço padrão", from: origins.effort },
  ];
  const codex = EDITION.codex && agent === "codex" && !maestroKey;
  const codexModelBad = codex && !!codexModel.trim() && !validCodexModel(codexModel.trim());
  const launchSummary = codex
    ? ["Codex", codexModel.trim() || settings.codexModel || "modelo do config.toml", codexEffortLabel(codexEffort || settings.codexEffort) ?? "esforço padrão"].join(" · ")
    : effective.map(item => item.value).join(" · ");
  /** O que a sessão guarda para abrir: no Codex, só o agente, o modelo e o esforço escolhidos aqui. */
  const launchToSave = (): Launch =>
    codex ? { agent: "codex", profileName: launch.profileName, model: codexModel.trim() || null, effort: codexEffort || null } : savedLaunch(resolved);
  // O que os Argumentos extras impõem: o campo do Avançado não mostra esse valor.
  const forced = effective.filter(item => item.from === "cli").map(item => item.value);
  const maestroSummary = [pickLabel(model, settings.maestroModel || settings.model, modelOpts), pickLabel(effort, settings.maestroEffort || settings.effort, effortOpts, "esforço")].join(" · ");
  const pickFiles = async () => {
    const picked = await open({ multiple: true }).catch(() => null);
    const list = picked ? (Array.isArray(picked) ? picked : [picked]) : [];
    setFiles((cur) => [...cur, ...list.filter((p) => !cur.includes(p))]);
  };

  const submit = async () => {
    if (busy || classifying) return;
    if (action === "maestro" && classified) {
      // Aba que já existe só recebe foco; para abrir uma nova, o texto precisa estar decidido.
      if (!maestroOpen && mustChoose(draft)) {
        setError(null);
        setChoiceAsked((n) => n + 1);
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const extra: MaestroExtra = { firstPrompt: sending, files, model, effort };
        if (classified.kind === "pdd") await onOpenMaestro(classified.work.key, classified.focus, extra);
        else if (initiative) await onOpenMaestro(initiative.key, null, extra);
      } catch (e) {
        setError(String(e));
        setBusy(false);
      }
      return;
    }
    if (!projectId) return;
    // Texto escrito para outra origem ou outro perfil: a pessoa decide antes de abrir.
    if (!tabKey && mustChoose(draft)) {
      setError(null);
      setChoiceAsked((n) => n + 1);
      return;
    }
    // Investigar primeiro: aba na pasta principal, no grupo do Bug, sem criar a tarefa do projeto.
    if (investigate && project) {
      setBusy(true);
      setError(null);
      const bug = { key: classified.work.key, title: classified.card.titulo ?? classified.work.key };
      try {
        await onCreate(projectId, draftPlan(investigationPlan(bug, project.name), draft, launchToSave()), { kind: "main" });
      } catch (e) {
        setError(String(e));
        setBusy(false);
      }
      return;
    }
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
    // O que está no editor é o que vai (no Bug, com a chave da tarefa do projeto no lugar de {tarefa}).
    // A sessão guarda só o modelo e o esforço escolhidos (perfil ou ajuste manual); o resto segue as Configurações.
    const asked = draftPlan(plan, draft, launchToSave());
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

  const chosenWt = existing.find((w) => w.path === target);
  const whereLabel = target === "new-worktree" && isGit ? "Nova worktree" : chosenWt ? "Worktree existente" : "Pasta principal";
  const whereDetail =
    target === "new-worktree" && isGit ? (action === "bug" ? `feature/${bugTask?.key ?? "<tarefa criada>"}` : plan.branch)
    : chosenWt ? (chosenWt.branch ?? "(sem branch)")
    : null;

  return (
    <dialog
      ref={ref}
      className="dialog new-task-dialog"
      onClose={onCancel}
      onCancel={(e) => {
        // Esc com o pedido editado: pergunta antes de descartar.
        if (unsaved && !confirmClose) {
          e.preventDefault();
          setConfirmClose(true);
        }
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>Nova tarefa</h2>

        <div className="field-row">
          {action !== "maestro" && (
            <div className="field task-select">
              <label htmlFor="task-project">{investigate ? "Projeto por onde começar a procurar" : "Projeto"}</label>
              <select id="task-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="task-from">
              Criar a partir de <span className="optional">· opcional</span>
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
          </div>
        </div>
        {cardKey && cardError
          ? <CardReadNotice error={cardError} retry={() => setCardAttempt(n => n + 1)} />
          : myError && <CardReadNotice error={myError} retry={() => setMyAttempt(n => n + 1)} />}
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
              // O Primeiro pedido, logo abaixo, já mostra o que o Claude recebe: aqui fica só o que foi reconhecido.
              null
            )}
            {classifying && !cardError && <> · lendo o card no ME.PRO…</>}
            {source.kind === "jira" && !issue && !jiraConnected && <>· conecte o Jira nas Configurações para trazer o texto.</>}
            {issue && (
              <>
                · <span className="source-title">{issue.title}</span>
                {(issue.kind || issue.status) && <span className="muted"> ({[issue.kind, issue.status].filter(Boolean).join(" · ")})</span>}
              </>
            )}
            {reading && <> · lendo…</>}
            {current && "error" in current && <span className="source-error"> · {current.error}</span>}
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
          <>
            <label className="check">
              <input type="checkbox" checked={unsure} onChange={(e) => setUnsure(e.target.checked)} />
              <span>Ainda não sei o projeto: investigar antes de criar a tarefa</span>
            </label>
            {investigate && (
              <p className="muted small hint">
                Nada é criado no ME.PRO agora. A aba abre na pasta principal de {project.name}, só para investigar em qual repositório está a correção. Com o seu ok, o Claude abre a tarefa no repositório certo.
              </p>
            )}
          </>
        )}
        {classified?.kind === "bug" && project && !investigate && (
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
            <PromptEditor
              id="task-maestro-prompt"
              draft={draft}
              onAction={editDraft}
              onSubmit={submit}
              placeholder="Sem texto, o maestro abre sem enviar mensagem"
              notes={maestroNotes}
              hint="Acrescente no fim o contexto deste PDD (ex.: o front é só o meweb). Ctrl+Enter abre o maestro."
              attention={choiceAsked}
            />
            <label htmlFor="task-attach">
              Anexos <span className="optional">[Opcional]</span>
            </label>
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
              <button id="task-attach" type="button" className="btn btn-ghost btn-small" onClick={pickFiles}>
                <PlusIcon /> Anexar arquivos
              </button>
            </div>
            <p className="muted small hint">Arquivos (PDF, imagem, texto, código) copiados para a pasta do PDD ao abrir.</p>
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

        {tabKey && (
          <p className="muted small hint" role="status">
            {investigate ? "Já existe uma aba investigando " : "Já existe uma aba aberta para "}
            <span className="mono">{tabKey}</span>: o botão leva até ela e nenhum pedido novo é enviado.
          </p>
        )}

        {action !== "maestro" && !tabKey && (
          <>
            <div className="field-row">
              {/* A aba de investigação tem nome fixo; a tarefa ganha o dela quando for criada. */}
              {!investigate && (
                <div className="field">
                  <label htmlFor="task-title">Nome da tarefa{source && source.kind !== "name" && <span className="optional"> · opcional</span>}</label>
                  <input
                    id="task-title"
                    placeholder={source?.kind === "name" ? source.text : issue?.title || cardTitle || "Ex.: Corrigir login SSO"}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>
              )}
              <div className="field task-select">
                <label htmlFor="task-profile">Perfil de agente <span className="optional">· opcional</span></label>
                <select id="task-profile" value={profileId} onChange={e => setProfileId(e.target.value)}>
                  <option value="">Sem perfil</option>
                  {settings.agentProfiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              {EDITION.codex && (
                <div className="field task-select">
                  <label htmlFor="task-agent">Agente</label>
                  <select id="task-agent" value={agent} onChange={e => setAgent(e.target.value as Agent)}>
                    <option value="claude">Claude Code</option>
                    <option value="codex">Codex</option>
                  </select>
                </div>
              )}
            </div>
            <PromptEditor
              id="task-request"
              draft={draft}
              onAction={editDraft}
              onSubmit={submit}
              placeholder="Sem texto, a sessão abre sem enviar mensagem"
              notes={promptNotes}
              attention={choiceAsked}
            />
            <details className="advanced launch-advanced">
              <summary>
                Avançado <span className="advanced-sum" data-warn={(codex ? codexModelBad : warnings.length > 0) || undefined}>{launchSummary}</span>
              </summary>
              <div className="advanced-body">
                {codex ? (
                <div className="task-launch task-launch-2">
                  <label>
                    <span className="muted small">Modelo</span>
                    <input
                      className="mono"
                      value={codexModel}
                      onChange={(e) => setCodexModel(e.target.value)}
                      placeholder={settings.codexModel || "Do config.toml"}
                      aria-label="Modelo do Codex"
                      aria-invalid={codexModelBad || undefined}
                    />
                  </label>
                  <label>
                    <span className="muted small">Esforço</span>
                    <select value={codexEffort} onChange={(e) => setCodexEffort(e.target.value)} aria-label="Esforço do Codex">
                      <option value="">{codexEffortLabel(settings.codexEffort) ? `Padrão (${codexEffortLabel(settings.codexEffort)})` : "Do config.toml"}</option>
                      {CODEX_EFFORTS.map((x) => (
                        <option key={x.level} value={x.level}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                ) : (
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
                )}
                {codexModelBad && <p className="small hint warning-text">Modelo com caracteres inválidos: o Codex abre com o do config.toml.</p>}
                {codex && <p className="small hint">O modo de permissão do Codex vem do config.toml dele (ou dos argumentos extras nas Configurações).</p>}
                {/* Fechado, o resumo já fica amarelo; as frases aparecem aqui, ao lado do que dá para mudar. */}
                {!codex && warnings.map(w => <p key={w} className="small hint warning-text">{w}</p>)}
                {!codex && forced.length > 0 && (
                  <div className="profile-origins">
                    {forced.map(value => (
                      <span key={value} data-origin="cli">{value} · Argumentos extras</span>
                    ))}
                  </div>
                )}
              </div>
            </details>

            {/* Investigar primeiro: a aba abre sempre na pasta principal. */}
            {!investigate && (
              // Uma linha com o destino; abre para trocar. Abrir e Cancelar ficam sempre à vista.
              <details className="advanced where">
                <summary>
                  Onde trabalhar <span className="advanced-sum where-sum">{whereLabel}{whereDetail && <span className="mono"> · {whereDetail}</span>}</span>
                </summary>
              <fieldset className="choices">
                <legend className="sr-only">Onde trabalhar</legend>
                {isGit && (
                  <label className="choice">
                    <input type="radio" name="target" checked={target === "new-worktree"} onChange={() => setTarget("new-worktree")} />
                    <span>
                      Nova worktree
                      <span className="muted small block">
                        {fromBranch ? "Branch existente " : action === "bug" ? "Branch " : "Branch nova "}
                        {/* Bug: a aba abre na branch da tarefa do projeto, não na do Bug. */}
                        <span className="mono">{action === "bug" ? `feature/${bugTask?.key ?? "<tarefa criada>"}` : plan.branch}</span>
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
              </details>
            )}
          </>
        )}

        {/* Some sozinho quando a pessoa escolhe. */}
        {!maestroOpen && !tabKey && choiceAsked > 0 && mustChoose(draft) && (
          <p className="error" role="alert">
            Antes de abrir, escolha entre manter o seu texto e usar a nova sugestão do primeiro pedido.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {confirmClose && (
          <div className="note" role="alertdialog" aria-label="Descartar o pedido editado">
            O pedido que você editou ainda não foi usado. Fechar descarta o texto.
            <div className="profiles-list">
              <button type="button" className="btn btn-ghost" onClick={onCancel}>
                Descartar e fechar
              </button>
              <button type="button" className="btn btn-ghost" autoFocus onClick={() => setConfirmClose(false)}>
                Continuar editando
              </button>
            </div>
          </div>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={close}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent" disabled={busy || classifying}>
            {busy ? "Abrindo…" : tabKey ? "Ir para a aba" : investigate ? "Abrir investigação" : action === "maestro" ? (maestroOpen ? "Ir para o maestro" : "Abrir maestro") : action === "bug" ? "Criar tarefa e abrir" : "Abrir sessão"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Identidade da origem para o rascunho do pedido; o nome digitado não é origem. */
function sourceId(source: Source | null): string {
  switch (source?.kind) {
    case "card":
    case "jira":
      return `${source.kind}:${source.key}`;
    case "branch":
      return `branch:${source.branch}`;
    case "issue":
      return `issue:${source.number}`;
    case "link":
      return `link:${source.url}`;
    default:
      return "livre";
  }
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
