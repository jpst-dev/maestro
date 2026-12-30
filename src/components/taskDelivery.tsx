import { openUrl } from "@tauri-apps/plugin-opener";
import { buildsOf, crKind, crOf, crRef, currentBuilds, observedCr, type BuildState, type ChangeRequest, type ChangeState } from "../lib/board";
import type { Step } from "../lib/deliverySteps";
import { crTrack, type TrackPoint } from "../lib/mrList";
import { requestSummary, sameOrigin } from "../lib/summaryStage";
import type { TaskItem } from "../lib/taskList";
import type { Session } from "../types";
import type { MenuItem } from "./ActionMenu";
import { ChangesIcon, ChatIcon, LinkIcon, StageReviewIcon, SummaryIcon } from "./Icons";

/** O consumidor confere a sessão e o pedido observado antes de revelar o destino. */
export type DeliveryIntent = {
  session: Session;
  step: Step;
  request: ChangeRequest | null;
  githubLogin?: string;
  readOnly?: boolean;
  part?: "ci" | "comments";
};

// undefined = consultando, null = desconectada. Só a navegação por um pedido
// já observado admite uma consulta de perfil que falhou.
type DeliveryAccounts = {
  github: { username: string | null } | "failed" | null | undefined;
  gitlab: number | "failed" | null | undefined;
};

/** Confira o destino no clique. O MR observado pode ser uma referência de leitura. */
export function resolveDeliveryStep(intent: DeliveryIntent, current: Session | undefined, state: ChangeState | undefined,
  steps: Step[], account: DeliveryAccounts): Step | undefined {
  if (!current || current.restarts !== intent.session.restarts || current.kind !== intent.session.kind) return;
  const cr = observedCr(state);
  if (!sameOrigin(requestSummary(intent.session, intent.request), current, cr)) return;
  if (cr) {
    if (!!intent.readOnly !== !crOf(state) || cr.gitlab?.role !== intent.request?.gitlab?.role) return;
    if (cr.provider === "github") {
      if (!account.github) return;
      // O PR não informa o ID da conta. Confira o login disponível ao criar o destino.
      const login = account.github === "failed" ? undefined : account.github.username ?? undefined;
      if (intent.githubLogin !== login) return;
    } else if (!cr.gitlab?.accountId || (account.gitlab !== "failed" && cr.gitlab.accountId !== account.gitlab)) return;
  }
  return steps.find(s => s.id === intent.step.id && s.state === intent.step.state);
}

export type TaskPoint = TrackPoint & { buildKey?: string; destination?: { label: string; run: () => void } };

type Input = {
  task: TaskItem;
  state: ChangeState | undefined;
  builds: BuildState | undefined;
  compact: boolean;
  githubLogin?: string;
  onDelivery?: (intent: DeliveryIntent) => void;
  onMr?: (id: string) => void;
};

/** Os pontos e o menu usam a mesma leitura, inclusive na faixa Depois do merge. */
export function taskDelivery({ task, state, builds, compact, githubLogin, onDelivery, onMr }: Input) {
  const { session, steps, row } = task;
  const request = observedCr(state);
  const login = request?.provider === "github" ? githubLogin : undefined;
  const step = (id: Step["id"]) => steps.find(s => s.id === id);
  const current = currentBuilds(request, buildsOf(builds));
  const points: TaskPoint[] = request ? crTrack(request, builds, step("merge")) : [];
  const ci = points.find(p => p.id === "ci");
  if (ci?.url && !current.some(b => b.webUrl === ci.url)) ci.url = undefined;
  const menu: Exclude<MenuItem, "separator">[] = [];
  // Replace only controls whose target changed between pointer/key down and click.
  // A status update on the same revision must keep focus and an open menu.
  const readOnly = request && !crOf(state) ? true : undefined;
  const requestKey = JSON.stringify([requestSummary(session, request), session.restarts, session.kind, request?.gitlab?.role, readOnly, login]);
  const build = current.find(b => b.webUrl === ci?.url) ?? current.find(b => b.webUrl) ?? current[0];
  const buildKey = build && JSON.stringify([build.provider, build.config, build.id, build.number, build.revision, build.webUrl]);
  if (ci) ci.buildKey = buildKey;
  const delivery = { points, menu, requestKey, buildKey };
  if (!onDelivery || !steps.length) return delivery;

  const go = (step: Step, part?: DeliveryIntent["part"]) => () => onDelivery({ session, step, request, part, readOnly, githubLogin: login });
  const code = step("code");
  const mr = step("mr");
  const opinion = row?.target === "opinion";
  const agent = code?.state === "run" || code?.state === "you";
  if (code && (opinion || agent)) {
    menu.push({ icon: <ChatIcon />, label: opinion ? "Abrir Opinião" : "Abrir agente", onClick: go(code) });
  }
  // Sem pedido, as etapas após Código também levam a Alterações.
  const changes = opinion || agent ? !request && mr : code;
  if (changes) menu.push({ icon: <ChangesIcon />, label: "Abrir Alterações", onClick: go(changes) });
  if (!request) return delivery;

  const ref = `${crKind(request.provider)} ${crRef(request)}`;
  if (compact && request.state === "merged" && onMr) {
    menu.push({ icon: <StageReviewIcon />, label: `Ver detalhes do ${ref}`, onClick: () => onMr(task.id) });
  }
  for (const part of ["ci", "comments"] as const) {
    const source = step(part === "ci" ? "ci" : "review");
    if (!source) continue;
    const label = part === "ci" ? "Ver CI no Resumo" : "Ver comentários no Resumo";
    const point = points.find(p => p.id === part);
    if (point) point.destination = { label, run: go(source, part) };
    else menu.push({ icon: <SummaryIcon />, label, onClick: go(source, part) });
  }
  const url = build?.webUrl;
  if (url) menu.push({ icon: <LinkIcon />, label: "Abrir o build", onClick: () => void openUrl(url) });

  // O menu comum já abre o card do QA e o pedido próprio. Referências também admitem leitura.
  if (request.webUrl) {
    const label = `Abrir o ${ref} no ${request.provider === "gitlab" ? "GitLab" : "GitHub"}`;
    if (mr && !crOf(state)) menu.push({ icon: <LinkIcon />, label, onClick: go(mr) });
    const merge = step("merge");
    const point = points.find(p => p.id === "merge");
    if (merge && point) point.destination = { label, run: go(merge) };
  }
  return delivery;
}
