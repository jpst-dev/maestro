import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "../lib/diagnostics";
import { maestroPrompt, withMaestroContext, type MaestroExtra } from "../lib/maestro";
import { AttachIcon, BranchIcon, BugIcon, CardIcon, ChevronIcon, ClaudeCodeMark, CloseIcon, CodexMark, FileIcon, FolderIcon, ModeIcon, ModelIcon, PddIcon, ProfileIcon } from "./Icons";
import { Monogram } from "./Monogram";
import { CardReadNotice, ChipPop, EffortChoice, FoundBox, ModelChoice, StoryChoice, SuggestionList } from "./NewTaskParts";
import { PickMenu } from "./PickMenu";
import { PromptEditor } from "./PromptEditor";
import type { Project, TaskTarget, Worktree } from "../types";
import { resolveProfile, savedLaunch } from "../lib/agentProfiles";
import { draftPlan, emptyDraft, finalPrompt, mustChoose, promptDraft, promptToSend } from "../lib/promptDraft";
import { cardProject, entryTitle, readEntry, storyNote, suggestions, type EntryCard, type Suggestion } from "../lib/newTask";
import { isMac } from "../lib/shortcuts";
import { withRequest, planTask, SOURCE_HINT, withTemplate, type IssueDetails, type Source, type TaskPlan, type TemplateOrigin } from "../lib/source";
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
  /** ME.PRO conectado: dá para ler o card antes de abrir. */
  meproConnected: boolean;
  /** Meus cards sem tarefa aberta, os mesmos da página de Cards. */
  cards: EntryCard[];
  /** A última leitura dos meus cards falhou. */
  cardsError: string | null;
  onRetryCards: () => void;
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

export function NewTaskDialog({ projects, defaultProjectId, defaultSource, settings, jiraConnected, meproConnected, cards, cardsError, onRetryCards, onCreate, onOpenMaestro, maestroKeys, cardKeys, investigations, onCancel }: Props) {
  const meproUrl = settings.meproUrl;
  const ref = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // Campo principal: o que a pessoa colou ou escreveu (ver lib/newTask).
  const [text, setText] = useState(defaultSource ?? "");
  // Origem que a pessoa disse ser só texto ("SHA-256 errado").
  const [asText, setAsText] = useState("");
  // Sugestão escolhida pelas setas; -1 é nenhuma.
  const [at, setAt] = useState(-1);
  const [showPrompt, setShowPrompt] = useState(false);
  // Histórias do PDD que ficam para depois.
  const [later, setLater] = useState<ReadonlySet<string>>(new Set());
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
  useEffect(() => {
    ref.current?.showModal();
    const el = field.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // O projeto escolhido aqui; senão, o que o título do card diz; senão, o de onde a pessoa veio.
  const [classification, setClassification] = useState<Classification | null>(null);
  const projectId = picked ?? cardProject(cardOf(classification?.c)?.titulo ?? null, projects) ?? defaultProjectId ?? projects[0]?.id ?? "";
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
  const options = { meproUrl, jiraUrl: settings.jiraUrl, keys: settings.keySource };
  const recognized = readEntry(text, branches, options);
  const plain = !!asText && sourceId(recognized.source) === asText;
  const { source, request } = plain ? readEntry(text, branches, options, true) : recognized;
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
  const [initiativeKey, setInitiativeKey] = useState<string | null>(null);
  const initiative = classified?.kind === "pick-initiative" ? (classified.options.find((o) => o.key === initiativeKey) ?? classified.options[0]) : null;
  const bugTask = classified?.kind === "bug" && project ? findBugTask(classification!.bugChildren, project.name) : null;

  const current = details && details.key === detailsKey ? details : null;
  const issue = current && "issue" in current ? current.issue : null;
  const reading = !!current && "loading" in current;
  // Sem nome digitado, a tarefa do ME.PRO leva o título do card (a chave fica na segunda linha da lateral).
  const card = cardOf(classified);
  const cardTitle = card?.titulo?.trim() || null;
  // Card e issue já têm nome; no resto, o começo do que a pessoa escreveu.
  const hasTitle = source?.kind === "card" || source?.kind === "jira" || source?.kind === "issue";
  const named = title.trim() || cardTitle || (hasTitle ? "" : entryTitle(request));
  const plan = withTemplate(planTask(named, source, meproUrl, issue), named, source, templates, issue);
  const maestroKey = action !== "maestro" ? null : classified?.kind === "pdd" ? classified.work.key : (initiative?.key ?? null);
  const maestroOpen = !!maestroKey && maestroKeys.includes(maestroKey);
  const modelOpts = MODELS.map((m) => ({ value: m.alias, label: m.label }));
  const effortOpts = EFFORTS.map((x) => ({ value: x.level, label: x.label }));
  const profile = settings.agentProfiles.find(p => p.id === profileId);
  const resolved = resolveProfile({ settings, profile, manual: { model, effort, mode: manualMode } });
  const { launch, instructions, warnings, origins } = resolved;
  // Sugestão do primeiro pedido: modelo da origem, instruções do perfil e o que a pessoa escreveu no campo.
  // Num PDD, o modelo do coordenador (os perfis não entram) com o texto dela como contexto.
  const maestroFocus = classified?.kind === "pdd" ? classified.focus : null;
  // Origem e perfil da sugestão: trocar um deles depois de editar pede uma escolha (o maestro não usa perfil).
  const investigate = classified?.kind === "bug" && unsure;
  const origin = maestroKey ? `maestro:${maestroKey}|${maestroFocus ?? ""}` : investigate ? `investigar:${classified.work.key}` : (detailsKey ?? sourceId(source));
  const suggestProfile = maestroKey ? "" : profileId;
  // Histórias do PDD, lidas uma vez para a pessoa dizer por quais começar.
  const pddKey = maestroOpen || maestroFocus ? null : maestroKey;
  const [stories, setStories] = useState<{ key: string; list: MeproCard[] | null } | null>(null);
  useEffect(() => {
    if (!pddKey) return;
    let alive = true;
    meproApi.children(pddKey)
      .then((list) => alive && setStories({ key: pddKey, list: list.filter((c) => c.profundidade === "tarefa") }))
      .catch(() => alive && setStories({ key: pddKey, list: null }));
    return () => { alive = false; };
  }, [pddKey]);
  const pddStories = pddKey && stories?.key === pddKey ? stories : null;
  const note = pddStories?.list ? storyNote(pddStories.list.filter((s) => s.statusCategoria !== "done").map((s) => s.key), later) : "";
  const mine = [request, note].filter(Boolean).join("\n\n");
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
    onlyProfile && !files.length && "Só as instruções do perfil não são enviadas. Sem o seu pedido, a tarefa abre sem mensagem.",
    // "Sem texto, a sessão abre sem enviar mensagem" já está escrito dentro do campo.
    !sending && !onlyProfile && !files.length && plan.context && "Sem texto, o arquivo com o texto da issue também não é enviado.",
    sending && plan.context && "O texto completo da issue vai num arquivo: na abertura, o Maestro acrescenta ao fim do pedido a referência a ele.",
  ].filter((n): n is string => !!n);
  // Pedido escrito ou editado que ainda não foi usado: fechar pede confirmação. Uma ou duas palavras de busca não contam.
  const written = text !== defaultSource && request.length > 20;
  const unsaved = (written || (draft.edited && !!finalPrompt(draft))) && !tabKey && !maestroOpen;
  const close = () => (unsaved && !confirmClose ? setConfirmClose(true) : onCancel());
  const maestroNotes = [
    !sending && files.length > 0 && "Sem texto, os anexos são copiados para a pasta do PDD, mas não são enviados sozinhos.",
    sending && files.length > 0 && "Na abertura, os anexos são copiados para a pasta do PDD e a referência a cada um entra uma vez no fim do pedido.",
    "O texto orienta a coordenação; permissões e ferramentas do maestro não mudam com ele.",
  ].filter((n): n is string => !!n);
  const codex = EDITION.codex && agent === "codex" && !maestroKey;
  const codexModelBad = codex && !!codexModel.trim() && !validCodexModel(codexModel.trim());
  const label = (value: string | null, options: { value: string; label: string }[], none: string) => options.find((o) => o.value === value)?.label ?? value ?? none;
  const [modelFace, effortFace] = codex
    ? [codexModel.trim() || settings.codexModel || "config.toml", codexEffortLabel(codexEffort || settings.codexEffort) ?? ""]
    : maestroKey
      ? [label(model || settings.maestroModel || settings.model || null, modelOpts, "Modelo da conta"), label(effort || settings.maestroEffort || settings.effort || null, effortOpts, "")]
      : [label(launch.model, modelOpts, "Modelo da conta"), label(launch.effort, effortOpts, "")];
  /** O que a sessão guarda para abrir: no Codex, só o agente, o modelo e o esforço escolhidos aqui. */
  const launchToSave = (): Launch =>
    codex ? { agent: "codex", profileName: launch.profileName, model: codexModel.trim() || null, effort: codexEffort || null } : savedLaunch(resolved);
  // Os Argumentos extras ganham da escolha daqui: o painel diz isso em vez de deixar a pessoa trocar em vão.
  const forced = !codex && !maestroKey && (origins.model === "cli" || origins.effort === "cli");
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
        await onCreate(projectId, draftPlan(investigationPlan(bug, project.name), draft, launchToSave(), files), { kind: "main" });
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
    const asked = draftPlan(plan, draft, launchToSave(), files);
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
  const newBranch = action === "bug" ? `feature/${bugTask?.key ?? "<tarefa criada>"}` : plan.branch;

  // Abaixo do campo: o que foi reconhecido ou, sem origem, sugestões.
  const offered = source ? [] : suggestions(text, cards, branches);
  const index = Math.min(at, offered.length - 1);
  useEffect(() => setAt(-1), [text]);
  const use = (value: string) => {
    // Espaço no fim: o que vier depois é o pedido da pessoa.
    setText(`${value} `);
    field.current?.focus();
  };
  const iconOf = (item: Suggestion): ReactNode => {
    const p = projects.find((x) => x.id === cardProject(item.title, projects));
    if (p) return <Monogram project={p} size={18} />;
    return { branch: <BranchIcon />, pdd: <PddIcon />, bug: <BugIcon />, card: <CardIcon /> }[item.kind];
  };

  const opens = action === "maestro";
  const goes = !!tabKey || maestroOpen;
  // O texto final só interessa quando não é igual ao que está no campo.
  const hasPrompt = !goes && (!opens || !!maestroKey) && (suggested.trim() !== request.trim() || draft.edited || !!draft.pending);
  const promptOpen = showPrompt || !!draft.pending;
  const go = busy ? "Abrindo…" : maestroOpen ? "Ir para o PDD" : tabKey ? "Ir para a tarefa" : investigate ? "Investigar" : opens ? "Abrir com o maestro" : action === "bug" && !bugTask ? "Criar tarefa e abrir" : "Abrir tarefa";
  const noteOf = (type: string | null | undefined, status: string | null | undefined) => [type, status].filter(Boolean).join(" · ");

  /** O que o ME.PRO diz sobre o card, e para onde ele leva. */
  const cardWay = !classified ? null
    : opens && maestroKey ? (maestroOpen ? "Este PDD já está aberto. O botão leva até ele." : `${classified.kind === "pdd" && classified.focus ? `História do PDD ${classified.work.key}. ` : ""}O maestro lê o PDD e propõe a divisão. Nada é criado sem o seu ok.`)
    : classified.kind === "no-planning" ? `${classifiedLabel(classified)}. Abre como card comum.`
    : classified.kind === "repo-task" || classified.kind === "bug-task" ? `${classifiedLabel(classified)}. A tarefa entra no grupo de ${classified.work.key}.`
    : null;
  const bugWay = !project || classified?.kind !== "bug" || tabKey ? null
    : investigate ? `Nada é criado no ME.PRO agora. A tarefa abre na pasta principal de ${project.name}, só para descobrir em qual repositório está a correção. Com o seu ok, o Claude abre a tarefa no lugar certo.`
    : bugTask ? `Usa a tarefa ${bugTask.key}, que o Bug já tem para ${project.name}.`
    : `Cria a tarefa [${project.name}] ${displayTitle(classified.card.titulo ?? classified.work.key, null, project.name)} no ME.PRO, dentro do Bug.`;
  const useAsText = <button type="button" className="link-btn" onClick={() => { setAsText(sourceId(source)); field.current?.focus(); }}>Não é um card, usar só como texto</button>;

  const found = source && (
    source.kind === "card" ? (
      <FoundBox code={card?.key ?? source.key} title={cardTitle ?? (meproConnected ? null : SOURCE_HINT.card)} note={card ? noteOf(classified?.kind === "pdd" && !classified.focus ? "PDD" : card.tipo, card.status) : undefined} text={card?.descricao}>
        {classifying && !cardError && <p className="found-text">Lendo o card no ME.PRO…</p>}
        {cardError && <CardReadNotice error={cardError} retry={() => setCardAttempt((n) => n + 1)} />}
        {(cardError || (!meproConnected && request)) && useAsText}
        {classified?.kind === "pick-initiative" && (
          <div className="found-pick">
            <span className="found-text">Esta Ideia tem mais de um PDD:</span>
            <PickMenu label="PDD" value={initiative?.key ?? ""} options={classified.options.map((o) => ({ id: o.key, label: o.titulo ?? o.key, code: o.key }))} onPick={setInitiativeKey}>
              <span className="pick-value">{initiative?.titulo ?? initiative?.key}</span>
            </PickMenu>
          </div>
        )}
        {cardWay && <p className="found-text">{cardWay}</p>}
        {bugWay && <p className="found-text">{bugWay}</p>}
        {pddKey && !pddStories && <p className="found-text">Lendo as histórias…</p>}
        {pddStories && !pddStories.list && <p className="found-text">Não consegui ler as histórias agora. O maestro lê de novo ao abrir.</p>}
        {!!pddStories?.list?.length && (
          <StoryChoice stories={pddStories.list} off={later} onToggle={(key) => setLater((cur) => { const next = new Set(cur); if (!next.delete(key)) next.add(key); return next; })} />
        )}
      </FoundBox>
    ) : source.kind === "jira" || source.kind === "issue" ? (
      <FoundBox code={source.kind === "jira" ? source.key : `#${source.number}`} title={issue?.title ?? SOURCE_HINT[source.kind]} note={noteOf(issue?.kind, issue?.status)} text={issue?.body}>
        {reading && <p className="found-text">Lendo a issue…</p>}
        {source.kind === "jira" && !jiraConnected && <p className="found-text">Conecte o Jira nas Configurações para trazer o texto.</p>}
        {current && "error" in current && <p className="found-text source-error">{current.error}</p>}
        {source.kind === "jira" && !issue && !reading && useAsText}
      </FoundBox>
    ) : source.kind === "branch" ? (
      <FoundBox code={source.branch.replace(/^origin\//, "")} note={SOURCE_HINT.branch} text="A tarefa continua nesta branch." />
    ) : (
      <FoundBox title={SOURCE_HINT.link} text="O Claude lê o conteúdo e propõe um plano antes de mudar código." />
    )
  );

  return (
    <dialog
      ref={ref}
      className="dialog new-task-dialog"
      aria-label="Nova tarefa"
      onClose={onCancel}
      onKeyDownCapture={(e) => {
        // Esc com um menu aberto fecha só o menu.
        if (e.key === "Escape" && ref.current?.querySelector(".popover")) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.defaultPrevented) return;
        e.preventDefault();
        void submit();
      }}
      onCancel={(e) => {
        // Esc com o pedido escrito: pergunta antes de descartar.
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
          void submit();
        }}
      >
        <div className="new-task-body">
          <textarea
            ref={field}
            id="task-entry"
            className="new-task-entry"
            role="combobox"
            aria-label="O que você precisa"
            aria-expanded={offered.length > 0}
            aria-controls="new-task-list"
            aria-autocomplete="list"
            aria-activedescendant={index >= 0 ? `new-task-opt-${index}` : undefined}
            rows={Math.min(8, Math.max(2, text.split("\n").length))}
            placeholder={`Cole ${meproUrl ? "um card" : "uma issue"}, uma branch ou um link, ou escreva o que precisa`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !offered.length) return;
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (step && (index >= 0 || step > 0)) setAt(index + step < offered.length ? index + step : 0);
              else if (e.key === "Enter" && index >= 0 && !e.ctrlKey && !e.metaKey) use(offered[index].value);
              else if (e.key === "Escape" && index >= 0) setAt(-1);
              else return;
              e.preventDefault();
            }}
          />
          {found}
          {offered.length > 0 && (
            <SuggestionList
              items={offered}
              at={index}
              heading={text.trim() ? "Cards e branches com esse nome" : "Seus cards prontos para começar"}
              icon={iconOf}
              onHover={setAt}
              onPick={(item) => use(item.value)}
            />
          )}
          {!source && cardsError && <CardReadNotice error={cardsError} retry={onRetryCards} />}
          {tabKey && (
            <p className="new-task-line" role="status">
              {investigate ? "Já existe uma tarefa investigando " : "Já existe uma tarefa aberta para "}
              <span className="mono">{tabKey}</span>. O botão leva até ela e nenhum pedido novo é enviado.
            </p>
          )}
          {classified?.kind === "bug" && (
            <label className="check new-task-line">
              <input type="checkbox" checked={unsure} onChange={(e) => setUnsure(e.target.checked)} />
              <span>Ainda não sei o projeto: investigar antes de criar a tarefa</span>
            </label>
          )}

          {hasPrompt && (
            <div className="new-task-prompt">
              <button type="button" className="btn btn-quiet btn-small" aria-expanded={promptOpen} aria-controls="task-prompt-panel" onClick={() => setShowPrompt(!promptOpen)}>
                <ChevronIcon open={promptOpen} /> Primeiro pedido
                {draft.edited && <span className="muted">editado</span>}
                {onlyProfile && !promptOpen && <span className="muted">falta o seu pedido</span>}
              </button>
              {promptOpen && (
                <div id="task-prompt-panel">
                  <PromptEditor
                    id="task-request"
                    draft={draft}
                    onAction={editDraft}
                    onSubmit={submit}
                    placeholder={opens ? "Sem texto, o maestro abre sem enviar mensagem" : "Sem texto, a tarefa abre sem enviar mensagem"}
                    notes={opens ? maestroNotes : promptNotes}
                    hint={opens ? "O que o maestro recebe ao abrir. Ctrl+Enter abre." : "O que o agente recebe ao abrir. @arquivo funciona como no terminal. Ctrl+Enter abre."}
                    attention={choiceAsked}
                  />
                </div>
              )}
            </div>
          )}

          {!goes && (
            <div className="new-task-chips" role="group" aria-label="Como abrir">
              {!opens && (
                <PickMenu label="Projeto" tip={investigate ? "Projeto por onde começar a procurar" : "Projeto"} value={projectId} options={projects.map((p) => ({ id: p.id, label: p.name, icon: <Monogram project={p} size={18} /> }))} onPick={setPicked}>
                  {investigate ? <span className="pick-label">Começar por</span> : <span className="sr-only">Projeto: </span>}
                  {project && <Monogram project={project} size={16} />}
                  <span className="pick-value">{project?.name}</span>
                </PickMenu>
              )}
              {/* Investigar abre sempre na pasta principal, com nome próprio. */}
              {!opens && !investigate && (
                <ChipPop
                  label="Onde trabalhar"
                  className="where-pop"
                  face={target === "new-worktree" && isGit ? <><BranchIcon /><span className="pick-value">{action === "bug" && !bugTask ? "Branch da tarefa" : source || named ? newBranch : "Nova worktree"}</span></> : chosenWt ? <><BranchIcon /><span className="pick-value">{chosenWt.branch ?? "(sem branch)"}</span></> : <><FolderIcon /><span className="pick-value">Pasta principal</span></>}
                >
                  {(close) => (
                    <>
                      <label htmlFor="task-title">Nome da tarefa</label>
                      <input
                        id="task-title"
                        placeholder={plan.title}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
                          e.preventDefault();
                          close();
                        }}
                      />
                      <fieldset className="choices">
                        <legend className="sr-only">Onde trabalhar</legend>
                        {isGit && (
                          <label className="choice">
                            <input type="radio" name="target" checked={target === "new-worktree"} onChange={() => setTarget("new-worktree")} />
                            <span>
                              Nova worktree
                              <span className="muted small block">
                                {source?.kind === "branch" ? "Branch existente " : action === "bug" ? "Branch " : "Branch nova "}
                                {/* Bug: a tarefa abre na branch da tarefa do projeto, não na do Bug. */}
                                <span className="mono">{newBranch}</span>
                              </span>
                            </span>
                          </label>
                        )}
                        <label className="choice">
                          <input type="radio" name="target" checked={target === "main"} onChange={() => setTarget("main")} />
                          <span>
                            Pasta principal do projeto
                            {!isGit && <span className="muted small block">Esta pasta não é um repositório git.</span>}
                            {isGit && source?.kind === "branch" && <span className="muted small block">Fica na branch atual da pasta principal.</span>}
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
                        {isGit && worktrees === null && <button type="button" className="link-btn" onClick={findWorktrees}>Procurar worktrees existentes</button>}
                        {worktrees === "loading" && <p className="muted small">Procurando worktrees…</p>}
                        {Array.isArray(worktrees) && existing.length === 0 && <p className="muted small">Nenhuma outra worktree neste repositório.</p>}
                      </fieldset>
                    </>
                  )}
                </ChipPop>
              )}
              {EDITION.codex && !opens && (
                <PickMenu label="Agente" tip="Agente" value={agent} options={[{ id: "claude", label: "Claude Code", icon: <ClaudeCodeMark size={16} /> }, { id: "codex", label: "Codex", icon: <CodexMark size={16} /> }]} onPick={(id) => setAgent(id as Agent)}>
                  <span className="sr-only">Agente: </span>
                  {agent === "codex" ? <CodexMark size={14} /> : <ClaudeCodeMark size={14} />}
                  <span className="pick-value">{agent === "codex" ? "Codex" : "Claude Code"}</span>
                </PickMenu>
              )}
              {!opens && (
                <PickMenu label="Perfil de agente" tip="Perfil de agente" value={profileId} options={[{ id: "", label: "Sem perfil" }, ...settings.agentProfiles.map((p) => ({ id: p.id, label: p.name }))]} onPick={setProfileId}>
                  <span className="sr-only">Perfil: </span><ProfileIcon /><span className="pick-value">{profile?.name ?? "Sem perfil"}</span>
                </PickMenu>
              )}
              <ChipPop label="Modelo e esforço" className="menu-model" warn={codexModelBad} face={<><ModelIcon /><span className="pick-value">{modelFace}</span>{effortFace && <span className="pick-label">{effortFace}</span>}</>}>
                {() => codex ? (
                  <>
                    <label className="codex-model">
                      Modelo
                      <input className="mono" value={codexModel} onChange={(e) => setCodexModel(e.target.value)} placeholder={settings.codexModel || "Do config.toml"} aria-label="Modelo do Codex" aria-invalid={codexModelBad || undefined} />
                    </label>
                    {codexModelBad && <p className="pick-warning">Modelo com caracteres inválidos: o Codex abre com o do config.toml.</p>}
                    <EffortChoice levels={CODEX_EFFORTS} value={codexEffort} fallback={codexEffortLabel(settings.codexEffort) ? `Padrão (${codexEffortLabel(settings.codexEffort)})` : "Do config.toml"} onPick={setCodexEffort} />
                    <p className="menu-heading">O modo de permissão do Codex vem do config.toml dele ou dos argumentos extras.</p>
                  </>
                ) : (
                  <>
                    <ModelChoice
                      model={model}
                      effort={effort}
                      modelDefault={opens ? defaultLabel(settings.maestroModel || settings.model, modelOpts) : profile?.model ? `Perfil (${modelOpts.find((m) => m.value === profile.model)?.label})` : defaultLabel(settings.model, modelOpts)}
                      effortDefault={opens ? defaultLabel(settings.maestroEffort || settings.effort, effortOpts) : profile?.effort ? `Perfil (${effortOpts.find((x) => x.value === profile.effort)?.label})` : defaultLabel(settings.effort, effortOpts)}
                      onModel={setModel}
                      onEffort={setEffort}
                    />
                    {forced && <p className="pick-warning">Os argumentos extras das Configurações têm prioridade sobre esta escolha.</p>}
                  </>
                )}
              </ChipPop>
              {!opens && !codex && (
                <PickMenu label="Modo de permissão" tip="Modo de permissão" value={launch.mode} options={LAUNCH_MODES.map((m) => ({ id: m, label: MODE_LABEL[m], icon: <ModeIcon mode={m} /> }))} onPick={setMode} warning={warnings.length ? warnings.map((w) => <p key={w}>{w}</p>) : undefined}>
                  <span className="sr-only">Modo: </span><ModeIcon mode={launch.mode} /><span className="pick-value">{MODE_LABEL[launch.mode] ?? launch.mode}</span>
                </PickMenu>
              )}
            </div>
          )}

          {!goes && files.length > 0 && (
            <div className="new-task-files">
              {files.map((f) => (
                <span key={f} className="chat-attachment" title={f}>
                  <FileIcon />
                  <span className="chat-attachment-name">{fileName(f)}</span>
                  <button type="button" aria-label={`Tirar ${fileName(f)}`} onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}>
                    <CloseIcon />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Some sozinho quando a pessoa escolhe. */}
        {!goes && choiceAsked > 0 && mustChoose(draft) && (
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
          <div className="note" role="alertdialog" aria-label="Descartar o pedido">
            O que você escreveu ainda não foi usado. Fechar descarta o texto.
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

        <footer className="new-task-foot">
          {!goes && (
            <button type="button" className="btn btn-quiet btn-small" data-tip={opens ? "Arquivos copiados para a pasta do PDD ao abrir" : "Arquivos citados no fim do primeiro pedido"} onClick={pickFiles}>
              <AttachIcon /> Anexar
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-quiet" onClick={close}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-accent" disabled={busy || classifying}>
            {go} <kbd>{isMac ? "⌘" : "Ctrl"} ↵</kbd>
          </button>
        </footer>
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

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** "Padrão (Opus)" quando as Configurações escolhem um valor; "Padrão" quando não. */
function defaultLabel(value: string, options: { value: string; label: string }[]): string {
  const label = options.find((o) => o.value === value)?.label;
  return label ? `Padrão (${label})` : "Padrão";
}

/** Card lido, quando a classificação traz um. */
const cardOf = (c: Classified | null | undefined): MeproCard | null => (c && "card" in c ? c.card : null);
