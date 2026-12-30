import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BUILD_NAME, buildsOf, crKind, crOf, crRef, currentBuilds, observedCr } from "../lib/board";
import { currentReturn, taskKey } from "../lib/mepro";
import { agentName } from "../lib/codex";
import { useChatItems } from "../lib/chatStore";
import type { DecisionRow } from "../lib/decisionQueue";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { respond, useRequests } from "../lib/permissions";
import { reviewLabel, type InboxIcon as IconKind, type InboxTone, type ReviewItem } from "../lib/reviewInbox";
import type { Proposal } from "../lib/routineSchedule";
import { whereOf } from "../lib/work";
import type { Project } from "../types";
import { InboxActions } from "./InboxActions";
import { stepText } from "./DeliveryTrack";
import { ActionMenu, type MenuItem } from "./ActionMenu";
import { splitTags } from "../lib/projects";
import { requestSummary } from "../lib/summaryStage";
import { FeedbackControls } from "./FeedbackControls";
import { Brand, MeMark } from "./Brand";
import { CardIcon, CodeIcon, TaskActivityIcon, BugIcon, FailIcon, ForwardIcon, InboxIcon, LinkIcon, PddIcon, PrivateIcon } from "./Icons";
import type { InboxProps } from "./Inbox";
import { InboxOpinion } from "./OpinionCard";
import { opinionOf } from "../lib/consultations";
import { Markdown } from "./Markdown";
import { Monogram } from "./Monogram";
import { PermissionCard } from "./PermissionCard";
import { ThreadList } from "./ThreadList";

type Look = { tone: InboxTone; icon: IconKind; label: string };

function Box({ look, title, children, actions }: { look: Look; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="inbox-box" data-tone={look.tone} role="group" aria-label={title}>
      <h3><span className="inbox-tile"><InboxIcon kind={look.icon} /></span>{title}</h3>
      {children}
      {actions && <InboxActions><div className="inbox-actions">{actions}</div></InboxActions>}
    </div>
  );
}

/** O que a resposta precisa do app. Tarefas usa o mesmo para os avisos do cartão. */
export type AskPage = Pick<InboxProps, "states" | "builds" | "feedbackModes" | "held" | "overrides" | "request" | "onOpen" | "onTerminal" | "onRetry" | "onChanges" | "onSeen" | "onFeedback" | "onFeedbackAction">;

/** A última coisa que o agente disse na conversa. */
function useLastWords(id: string): string | null {
  const said = [...useChatItems(id)].reverse().find((i) => i.kind === "assistant");
  return said?.kind === "assistant" ? said.text : null;
}

/** A pendência com a resposta. */
function TaskAsk({ row, look, page: p, onNextDecision }: { row: DecisionRow; look: Look; page: InboxProps; onNextDecision?: () => void }) {
  const { session } = row;
  const { id } = session;
  const [reason] = row.reasons;
  const requests = useRequests(id);
  const words = useLastWords(id);
  const state = p.states[id];
  const cr = crOf(state);
  const link = observedCr(state);
  const builds = buildsOf(p.builds[id]);
  // O botão pede o que a caixa mostra: com o build quebrado, os comentários continuam com o pedido deles.
  const verified = currentReturn(session, p.verifiedCards ?? {});
  const asks = feedbacksFor(cr, builds, verified || session.kind === "maestro" ? session.mepro : undefined);
  const about = reason.kind === "failed" ? asks.find((f) => modeOf(p.feedbackModes, f) !== "off") ?? asks[0] : asks.find((f) => f.key === reason.key);
  const override = p.overrides.get(id)?.find((o) => o.key === about?.key);
  const fb = !about || (modeOf(p.feedbackModes, about) === "off" && !override) ? null : about;
  const mr = link ? `${crKind(link.provider)} ${crRef(link)}` : p.request;
  const goTo = (text: string, main = false) => <button type="button" className={`btn btn-small ${main ? "btn-accent" : "btn-primary"}`} data-act onClick={() => p.onOpen(id, reason.key)}>{text}</button>;
  const ask = <FeedbackControls primary onNextDecision={onNextDecision} override={override} session={session} feedback={fb} modes={p.feedbackModes} held={p.held} onSend={(f) => p.onFeedback(id, f)} onAction={p.onFeedbackAction} />;
  const outside = (text: string, url: string) => <button type="button" className="btn btn-small btn-quiet" onClick={() => void openUrl(url)}>{text} <LinkIcon /></button>;
  const cardLink = verified && session.card && outside("Abrir card", session.card.url);

  switch (reason.kind) {
    case "input":
      if (requests[0])
        return <PermissionCard inbox branch={session.branch} req={requests[0]} more={requests.length - 1} root={session.cwd} active={false} onAnswer={(d) => respond(requests[0], d)} onShowTerminal={() => p.onTerminal(id)} />;
      return <Box look={look} title="O pedido está no terminal" actions={goTo("Abrir o terminal", true)}><p>Este só dá para responder por lá.</p></Box>;
    case "uncertain":
      return <Box look={look} title="Envio incerto" actions={goTo("Conferir no terminal", true)}><p>O texto foi para o terminal, mas o app não confirmou o envio. Confira antes de repetir.</p></Box>;
    case "opening":
      return (
        <Box look={look} title="A tarefa não abriu" actions={<><button type="button" className="btn btn-small btn-accent" data-act onClick={() => p.onRetry(id)}>Tentar de novo</button>{goTo("Ver os passos")}</>}>
          <pre className="chat-pre">{session.opening?.error}</pre>
        </Box>
      );
    case "error":
      return <Box look={look} title="Parou com erro" actions={goTo("Ver o erro", true)}>{session.error && <pre className="chat-pre">{session.error}</pre>}</Box>;
    case "qa":
      if (!verified) return <Box look={look} title="Retorno não confirmado" actions={goTo("Ver tarefa", true)}>
        <p>Confira o vínculo e a leitura do card antes de continuar.</p>
      </Box>;
      return <Box look={look} title={session.mepro?.back === "qa" ? "Retorno do QA" : reason.label} actions={<>{ask}{goTo("Ver retorno")}{cardLink}</>}>
        <p>{session.mepro?.key} está em {session.mepro?.status}.</p>
        <p>Motivo não disponível na fila</p>
        {link?.state === "merged" && <p className="inbox-related">{mr} integrado em <code>{link.targetBranch}</code></p>}
      </Box>;
    case "review": {
      const threads = cr?.threads ?? [];
      return (
        <Box look={look} title={reason.label.replace(/ a resolver$/, " em aberto")} actions={<>{ask}{onNextDecision
          ? <button type="button" className="btn btn-small btn-primary" onClick={() => p.onChanges(id)}>Ver alterações <LinkIcon /></button>
          : goTo("Ver nos Detalhes")}</>}>
          {threads.length > 0 && <ThreadList threads={threads} max={5} summary />}
        </Box>
      );
    }
    case "ci": {
      const failed = cr ? currentBuilds(cr, builds).filter((b) => b.ci === "failed") : [];
      const url = failed.find((b) => b.webUrl)?.webUrl ?? cr?.webUrl;
      return (
        <Box look={look} title={`${reason.label} no ${mr}`} actions={<>{ask}{goTo("Ver nos Detalhes")}{url && outside(failed.length ? "Abrir o build" : `Abrir o ${mr}`, url)}</>}>
          {failed.length > 0 && <ul className="inbox-builds">{failed.map((b) => <li key={b.provider + b.config}><b>{b.name}</b> {BUILD_NAME[b.provider]} #{b.number}{b.statusText && <span className="muted"> {b.statusText}</span>}</li>)}</ul>}
        </Box>
      );
    }
    case "failed":
    case "conflict":
      return <Box look={look} title={reason.kind === "conflict" ? `${reason.label} no ${mr}` : reason.label} actions={<>{ask}{goTo("Ver nos Detalhes")}</>} />;
    case "base":
      return <Box look={look} title={reason.label} actions={goTo("Abrir Detalhes", true)}><p>Revise as alterações antes de atualizar sua branch.</p></Box>;
    case "overlap":
      return <Box look={look} title={reason.label} actions={goTo("Ver comparação", true)}><p>Outra tarefa mexe nos mesmos arquivos.</p></Box>;
    case "result":
      return (
        <Box look={look} title={`${reason.label}`} actions={<>
          {session.branch && session.kind !== "maestro" ? <button type="button" className="btn btn-small btn-accent" data-act onClick={() => p.onChanges(id)}>Ver alterações</button> : goTo("Abrir a conversa", true)}
          <button type="button" className="btn btn-small btn-primary" data-act-done onClick={() => p.onSeen(id)}>Marcar como vista <kbd>E</kbd></button>
        </>}>
          {words ? <Markdown text={words} /> : session.summary && <p>{session.summary}</p>}
        </Box>
      );
  }
}

/** Tarefa que pede algo: de onde veio, em que etapa está, o que o agente disse e a resposta. */
export function InboxTask({ row, title, look, page: p, onNextDecision }: { row: DecisionRow; title: string; look: Look; page: InboxProps; onNextDecision?: () => void }) {
  const { session } = row;
  const { id } = session;
  const [reason, ...others] = row.reasons;
  const entry = p.opinions?.entries.get(id);
  const { decision, result } = opinionOf(entry);
  const opinion = entry && p.opinions && {
    tab: id, entry, book: p.opinions.book, paused: !!p.held, tabs: p.opinionTabs,
    broad: session.permissionMode === "bypassPermissions" || session.permissionMode === "auto",
  };
  const open = () => reason.target === "opinion" ? p.onOpen(id, reason.key) : p.onTask(id);
  const words = useLastWords(id);
  const project = p.projects.find((x) => x.id === session.projectId);
  const where = whereOf(session, p.cards, p.trees);
  const { name, tags } = splitTags(title);
  const key = taskKey(session);
  const steps = p.stepsOf(session);
  const request = observedCr(p.states[id]);
  const readOnly = !!request && !crOf(p.states[id]);
  const githubLogin = request?.provider === "github" ? p.githubLogin : undefined;
  const card = session.card && (session.card.tracker === "jira" || p.verifiedCards?.[session.card.key]) ? session.card : null;
  const go = (step: typeof steps[number]) => p.onDelivery({
    session, step, request, githubLogin, readOnly,
    part: step.id === "ci" ? "ci" : undefined,
  });
  const mrStep = steps.find(s => s.id === "mr");
  const menu: MenuItem[] = [];
  for (const step of steps) {
    if (step.id === "qa" && session.card && !card) continue;
    if (step.id === "mr" && request) continue;
    const agent = step.state === "you" || step.state === "run";
    const action = step.id === "qa" && card ? "Abrir card" : step.id === "code" && reason.target === "opinion" ? "Abrir Opinião"
      : step.id === "code" && agent ? "Abrir agente" : step.id === "code" || !request ? "Ver alterações"
      : step.id === "merge" ? "Abrir pedido" : "Ver no Resumo";
    menu.push({ icon: <ForwardIcon />, label: step.label + " · " + action, note: stepText(step), onClick: () => go(step) });
  }
  const menuKey = JSON.stringify([requestSummary(session, request), session.restarts, session.kind, githubLogin, readOnly, card?.url, reason.key, steps]);
  const unverified = reason.kind === "qa" && !currentReturn(session, p.verifiedCards ?? {});
  const working = !unverified && session.status === "working" && row.group === 1;
  const cr = crOf(p.states[id]);
  const build = cr && others.some((r) => r.kind === "ci")
    ? currentBuilds(cr, buildsOf(p.builds[id])).find(b => b.ci === "failed") : undefined;

  return (
    <>
      <div className="inbox-context">
        <div className="inbox-heading">
          <h2>{name}{tags && <small>{tags}</small>}</h2>
          <button type="button" className="inbox-link" onClick={open} data-tip="Abrir sessão (Enter)">Abrir sessão <LinkIcon /></button>
          {!!menu.length && <ActionMenu label="Mais ações" tip="Mais ações" items={menu} menuKey={menuKey} />}
        </div>
        <div className="inbox-where">
          <span><CodeIcon />{session.kind === "maestro" ? "Maestro do PDD" : project?.name}</span>
          {card ? <button type="button" className="inbox-link" onClick={() => void openUrl(card.url)} data-tip="Abrir card (T)">{card.tracker === "jira" ? <CardIcon /> : <MeMark size={14} />}{card.key}</button>
            : key && p.verifiedCards?.[key] && <span className="mono">{key}</span>}
          {request && mrStep && <button type="button" className="inbox-link" data-request-link onClick={() => go(mrStep)} data-tip={stepText(mrStep)}>
            <Brand of={request.provider} size={16} />{crKind(request.provider)} {crRef(request)}
          </button>}
          {session.kind === "maestro" && session.work && !session.card && <span className="mono">{session.work.key}</span>}
          {where && where.work.key !== key && <span className="inbox-work" title={where.workTitle ?? where.work.key}>{where.work.kind === "bug" ? <BugIcon /> : <PddIcon />}<span>{where.workTitle ?? where.work.key}</span></span>}
        </div>
      </div>
      {reason.kind === "opinion" && opinion ? <InboxOpinion key={reason.key} {...opinion} covered={p.covered} item={decision} />
        : reason.kind === "opinionResult" && opinion && result ?
        <Box look={look} title="O parecer ficou com você" actions={<>
          <button type="button" className="btn btn-small btn-accent" data-act onClick={open}>Ver parecer</button>
          <button type="button" className="btn btn-small btn-primary" data-act-done onClick={() => opinion.book.seen(id, result.id)}>Marcar como visto <kbd>E</kbd></button>
        </>} />
        : <TaskAsk row={row} look={look} page={p} onNextDecision={working ? onNextDecision : undefined} />}
      {others.length > 0 && (
        <div className="inbox-others" data-build={!!build || undefined}>
          <h3 className={others.length === 1 && (build || reason.kind === "input") ? "sr-only" : undefined}>Também nesta tarefa</h3>
          {others.map((r) => {
            const failed = r.kind === "ci" ? build : undefined;
            const detail = failed ? [failed.name, failed.statusText].filter(Boolean).join(" · ") : undefined;
            return (
              <button type="button" key={r.key} onClick={() => p.onOpen(id, r.key)} data-tip={detail}>
                {r.kind === "ci" && <FailIcon />}
                <span>
                  <b>{r.label}</b>
                  {failed && <small>{BUILD_NAME[failed.provider]} #{failed.number}<span className="sr-only"> · {detail}</span></small>}
                </span>
                <span className="muted">{r.action}</span><ForwardIcon />
              </button>
            );
          })}
        </div>
      )}
      {working ? (
        <div className="inbox-activity">
          <TaskActivityIcon />
          <span>
            {agentName(session)}{session.summary ? <> · <span>{session.summary}</span></> : " trabalhando"}
            {onNextDecision && " · Aguarde para pedir ajustes."}
          </span>
        </div>
      ) : !unverified && words && reason.kind !== "result" && reason.target !== "opinion" && (
        <details className="inbox-said"><summary>Última mensagem do agente</summary><Markdown text={words} /></details>
      )}
    </>
  );
}

/** MR de colega: aqui só o convite. A leitura, a análise e a publicação ficam na revisão. */
export function InboxReview({ mr, look, project, onOpen }: { mr: ReviewItem; look: Look; project?: Project; onOpen: () => void }) {
  return (
    <>
      <h2>{mr.title}</h2>
      <div className="inbox-where">
        {project && <Monogram project={project} size={20} />}
        <span>{mr.projectName}</span>
        <span className="mono">!{mr.iid}</span>
        <span>de {mr.author}</span>
        {mr.cardMatch.keys[0] && <span className="mono">{mr.cardMatch.keys[0]}</span>}
      </div>
      <Box look={look} title={look.label} actions={<>
        <button type="button" className="btn btn-small btn-accent" data-act onClick={onOpen}>{mr.automatic ? "Ver a análise" : "Revisar"}</button>
        <button type="button" className="btn btn-small btn-quiet" onClick={() => void openUrl(mr.url)}>Abrir o MR <LinkIcon /></button>
      </>}>
        <p className="mono inbox-branch">{mr.sourceBranch} → {mr.targetBranch}{mr.version?.headSha && <> · {mr.version.headSha.slice(0, 8)}</>}</p>
        <p>{reviewLabel(mr) !== look.label && reviewLabel(mr) !== "Revisar" ? reviewLabel(mr) + ". " : ""}Abre só para leitura.</p>
        <p className="inbox-private"><PrivateIcon />Só você vê a análise. Nada vai para o GitLab sem sua confirmação.</p>
      </Box>
    </>
  );
}

/** Lembrete ou relatório da agenda: o app só executa com o clique. */
export function InboxRoutine({ proposal: r }: { proposal: Proposal }) {
  return (
    <>
      <h2>{r.title}</h2>
      <Box look={{ tone: "calm", icon: "reminder", label: r.title }} title={r.run ? "Pronto para executar" : "Lembrete de hoje"} actions={<>
        {r.run && <button type="button" className="btn btn-small btn-accent" data-act disabled={r.busy} onClick={r.run}>{r.busy ? "Executando…" : r.failure ? "Tentar de novo" : "Executar"}</button>}
        <button type="button" className="btn btn-small btn-primary" data-act-done disabled={r.busy} onClick={r.dismiss}>Dispensar <kbd>E</kbd></button>
      </>}>
        <p>{r.detail}</p>
        {r.failure && !r.busy && <p role="alert">{r.failure}</p>}
      </Box>
    </>
  );
}
