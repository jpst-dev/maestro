import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BUILD_NAME, buildsOf, crKind, crOf, crRef, currentBuilds, observedCr } from "../lib/board";
import { taskKey } from "../lib/mepro";
import { agentName } from "../lib/codex";
import { buildSaid } from "../lib/mrList";
import { useChatItems } from "../lib/chatStore";
import type { DecisionRow } from "../lib/decisionQueue";
import { feedbacksFor, modeOf } from "../lib/feedback";
import { respond, useRequests } from "../lib/permissions";
import { reviewLabel, type InboxIcon as IconKind, type InboxTone, type ReviewItem } from "../lib/reviewInbox";
import type { Proposal } from "../lib/routineSchedule";
import { whereOf } from "../lib/work";
import type { Project } from "../types";
import { DeliveryTrack } from "./DeliveryTrack";
import { FeedbackControls } from "./FeedbackControls";
import { BugIcon, ForwardIcon, InboxIcon, LinkIcon, PddIcon, PrivateIcon } from "./Icons";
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
      {actions && <div className="inbox-actions">{actions}</div>}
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
function TaskAsk({ row, look, page: p, onNextDecision }: { row: DecisionRow; look: Look; page: AskPage; onNextDecision?: () => void }) {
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
  const asks = feedbacksFor(cr, builds, session.mepro);
  const about = reason.kind === "failed" ? asks.find((f) => modeOf(p.feedbackModes, f) !== "off") ?? asks[0] : asks.find((f) => f.key === reason.key);
  const override = p.overrides.get(id)?.find((o) => o.key === about?.key);
  const fb = !about || (modeOf(p.feedbackModes, about) === "off" && !override) ? null : about;
  const mr = link ? `${crKind(link.provider)} ${crRef(link)}` : p.request;
  const goTo = (text: string, main = false) => <button type="button" className={`btn btn-small ${main ? "btn-accent" : "btn-primary"}`} data-act onClick={() => p.onOpen(id, reason.key)}>{text}</button>;
  const ask = <FeedbackControls primary onNextDecision={onNextDecision} override={override} session={session} feedback={fb} modes={p.feedbackModes} held={p.held} onSend={(f) => p.onFeedback(id, f)} onAction={p.onFeedbackAction} />;
  const outside = (text: string, url: string) => <button type="button" className="btn btn-small btn-quiet" onClick={() => void openUrl(url)}>{text} <LinkIcon /></button>;
  const cardLink = session.card && outside("Abrir o card", session.card.url);

  switch (reason.kind) {
    case "input":
      if (requests[0])
        return <PermissionCard inbox req={requests[0]} more={requests.length - 1} root={session.cwd} active={false} onAnswer={(d) => respond(requests[0], d)} onShowTerminal={() => p.onTerminal(id)} />;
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
      return <Box look={look} title={session.mepro?.back === "qa" ? "O QA devolveu o card" : reason.label} actions={<>{ask}{goTo("Ver retorno")}{cardLink}</>}><p>{session.mepro?.key} está em {session.mepro?.status}.</p></Box>;
    case "review": {
      const threads = cr?.threads ?? [];
      return (
        <Box look={look} title={`${reason.label} no ${mr}`} actions={<>{ask}{goTo("Ver nos Detalhes")}</>}>
          {threads.length > 0 && <ThreadList threads={threads} max={5} />}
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
  const key = taskKey(session);
  const steps = p.stepsOf(session);
  const working = session.status === "working" && row.group === 1;
  const cr = crOf(p.states[id]);
  const build = cr && others.some((r) => r.kind === "ci") ? buildSaid(cr, p.builds[id]) : "";
  const { linesAdded, linesRemoved } = session.usage ?? {};

  return (
    <>
      <h2>{title}</h2>
      <div className="inbox-where">
        {project && <Monogram project={project} size={20} />}
        <span>{session.kind === "maestro" ? "Maestro do PDD" : project?.name}</span>
        {key && (session.card || p.cards[key]) && <span className="mono">{key}</span>}
        {session.kind === "maestro" && session.work && !session.card && <span className="mono">{session.work.key}</span>}
        {where && where.work.key !== key && <span className="inbox-work" title={where.workTitle ?? where.work.key}>{where.work.kind === "bug" ? <BugIcon /> : <PddIcon />}<span>{where.workTitle ?? where.work.key}</span></span>}
        <button type="button" className="btn btn-quiet btn-small" onClick={open}>Abrir tarefa <ForwardIcon /> <kbd>↵</kbd></button>
      </div>
      {steps.length > 0 && <DeliveryTrack wide steps={steps} lines={linesAdded != null ? { added: linesAdded, removed: linesRemoved ?? 0 } : null} onStep={(step) => p.onStep(session, step)} />}
      {working ? (
        <div className="inbox-activity">
          <span className="meter" aria-hidden="true"><i /><i /><i /></span>
          <div><strong>{agentName(session)} trabalhando</strong>{session.summary && <p title={session.summary}>{session.summary}</p>}</div>
        </div>
      ) : words && reason.kind !== "result" && reason.target !== "opinion" && <div className="inbox-said"><Markdown text={words} /></div>}
      {reason.kind === "opinion" && opinion ? <InboxOpinion key={reason.key} {...opinion} covered={p.covered} item={decision} />
        : reason.kind === "opinionResult" && opinion && result ?
        <Box look={look} title="O parecer ficou com você" actions={<>
          <button type="button" className="btn btn-small btn-accent" data-act onClick={open}>Ver parecer</button>
          <button type="button" className="btn btn-small btn-primary" data-act-done onClick={() => opinion.book.seen(id, result.id)}>Marcar como visto <kbd>E</kbd></button>
        </>} />
        : <TaskAsk row={row} look={look} page={p} onNextDecision={working ? onNextDecision : undefined} />}
      {others.length > 0 && (
        <div className="inbox-others">
          <h3>Também nesta tarefa</h3>
          {others.map((r) => <button type="button" key={r.key} onClick={() => p.onOpen(id, r.key)}><span>{r.label}{r.kind === "ci" && build && <small>{build}</small>}</span><span className="muted">{r.action}</span><ForwardIcon /></button>)}
        </div>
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
        <p className="mono inbox-branch" title={`${mr.sourceBranch} para ${mr.targetBranch}`}>{mr.sourceBranch}</p>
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
      <div id={"proposal-" + r.id} className="agenda-proposal" tabIndex={-1} aria-busy={!!r.busy}>
        <Box look={{ tone: "calm", icon: "reminder", label: r.title }} title={r.run ? "Pronto para executar" : "Lembrete de hoje"} actions={<>
          {r.run && <button type="button" className="btn btn-small btn-accent" data-act disabled={r.busy} onClick={r.run}>{r.busy ? "Executando…" : r.failure ? "Tentar de novo" : "Executar"}</button>}
          <button type="button" className="btn btn-small btn-primary" data-act-done disabled={r.busy} onClick={r.dismiss}>Dispensar <kbd>E</kbd></button>
        </>}>
          <p>{r.detail}</p>
          {r.failure && !r.busy && <p role="alert">{r.failure}</p>}
        </Box>
      </div>
    </>
  );
}
