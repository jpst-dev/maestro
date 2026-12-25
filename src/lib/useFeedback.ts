import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { Session } from "../types";
import { buildsOf, crOf, currentBuilds, sameReview, type BuildState, type ReviewLookup, type ChangeState } from "./board";
import { invoke } from "./diagnostics";
import { canResumeWith, commentsTail, decideFeedback, feedbacksFor, modeOf, nextAuto, type Feedback } from "./feedback";
import { feedbackTransaction, observeNews, pendingNews, verifyFeedback } from "./feedbackDispatch";
import { currentReturn, deferredMeproRead, type MeproCard } from "./mepro";
import { DRAFT_MESSAGE, refusedBeforeWrite } from "./feedbackDelivery";
import { openRequests } from "./permissions";
import { resumeWithFollowup } from "./restore";
import { saveSessions, type Settings } from "./storage";
import { hasTrustCue, parseTerminalPrompt } from "./chat";
import { terminalDraft, terminalLaunch, terminalScreen } from "./terminals";

import { message } from "@tauri-apps/plugin-dialog";
import { confirmScope, type RuleBook } from "./automationApi";
import { heldMode } from "./automationPause";
import { feedbackPolicy, handledInAnotherSession } from "./ruleRuntime";
import { safeRequest, type Rule } from "./rulePolicy";

type Snapshot = {
  book: RuleBook | undefined;
  sessions: Session[];
  settings: Settings;
  /** Automações pausadas: só sai o que a pessoa enviar. */
  held: boolean;
  meproAccount: number;
  cardsAt: number;
  cards: Record<string, MeproCard>;
  reviewSource: object;
  mrs: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  /** O token do GitLab escreve (escopo `api`): o Claude pode responder os fios pelo app. */
  gitlabReply?: boolean;
};

function feedbacksOf(s: Session, { mrs, builds }: Snapshot) {
  return feedbacksFor(crOf(mrs[s.id]), buildsOf(builds[s.id]), s.mepro);
}
const autoOf = (s: Session, snapshot: Snapshot) => nextAuto(feedbacksOf(s, snapshot), snapshot.settings.feedbackModes);
/** A pessoa escolhe qual pedido mandar: basta ele continuar valendo. */
const stillAsked = (s: Session, snapshot: Snapshot, key: string) => feedbacksOf(s, snapshot).some((f) => f.key === key);

/** O terminal recebe só o pedido e o caminho da nota, nunca os logs. */
async function prepareFeedback(s: Session, fb: Feedback, snapshot: Snapshot, polling = false) {
  const message = fb.kind === "comments" ? `${fb.message} ${commentsTail(!!snapshot.gitlabReply)}` : fb.message;
  return withDetails(s, { ...fb, message }, snapshot, polling);
}

async function withDetails(s: Session, fb: Feedback, { settings, mrs, builds }: Snapshot, polling: boolean) {
  const { githubUrl, gitlabUrl, teamcityUrl, jenkinsUrl } = settings;
  const pr = crOf(mrs[s.id]);
  const failed = fb.kind === "ci" ? currentBuilds(pr, buildsOf(builds[s.id])).filter((b) => b.ci === "failed") : [];
  const parts = await Promise.all([
    fb.kind === "mepro" && s.mepro && settings.meproUrl
      ? invoke<string>("mepro_return_details", { key: s.mepro.key, polling })
      : s.branch && pr && (fb.kind === "changes" || fb.kind === "comments" || (fb.kind === "ci" && pr.ci === "failed"))
        ? invoke<string>("review_details", { githubUrl, gitlabUrl, path: s.cwd, branch: s.branch, expected: pr.gitlab, kind: fb.kind === "ci" ? "ci" : "changes" })
        : "",
    failed.length ? invoke<string>("build_details", { teamcityUrl, jenkinsUrl, builds: failed }) : "",
  ]);
  const text = parts.filter((part) => part.trim()).join("\n\n");
  if (!text) return fb.message;
  const path = await invoke<string>("session_note", { id: s.id, name: `retorno-${fb.kind}`, text: `# ${fb.label}\n\n${text}\n` });
  const label = { ci: "O que falhou e o fim dos logs", changes: "Os comentários de review", comments: "Os fios completos", conflict: "Os detalhes", mepro: "Os comentários e anexos do card" };
  return `${fb.message} ${label[fb.kind]} estão em ${path}.`;
}

type News = NonNullable<ReturnType<typeof pendingNews>>;
type Notice = { origin: "auto" | "manual"; fb: Feedback; custom?: { rule: Rule; text: string } } | { origin: "pdd"; news: News };

function stillCurrent(initial: Snapshot, now: Snapshot, s: Session) {
  const current = now.sessions.find(x => x.id === s.id);
  return initial.reviewSource === now.reviewSource && current?.cwd === s.cwd && current.branch === s.branch &&
    current.restarts === s.restarts && sameReview(crOf(initial.mrs[s.id]), crOf(now.mrs[s.id]));
}

async function readReview(s: Session, { settings: { githubUrl, gitlabUrl } }: Snapshot) {
  const result = await invoke<ReviewLookup>("review_status", { githubUrl, gitlabUrl, path: s.cwd, branch: s.branch });
  if (result && "unsupported" in result) throw new Error("A origem da revisão mudou.");
  return result;
}

function verify(s: Session, fb: Feedback, initial: Snapshot) {
  return verifyFeedback(s, fb, buildsOf(initial.builds[s.id]),
    () => invoke<string | null>("git_branch", { path: s.cwd }),
    () => readReview(s, initial), crOf(initial.mrs[s.id])).catch(() => false);
}

async function verifyNews(m: Session, news: News, initial: Snapshot) {
  const mrs = { ...initial.mrs };
  for (const child of news.sources) {
    if (!child.branch || await invoke("git_branch", { path: child.cwd }) !== child.branch) return false;
    const cr = await readReview(child, initial);
    if (!sameReview(crOf(mrs[child.id]), cr)) return false;
    mrs[child.id] = { cr };
  }
  return pendingNews(m, initial.sessions, mrs, initial.builds, initial.book, initial.settings.feedbackModes)?.key === news.key;
}

function policy(snapshot: Snapshot, s: Session, fb: Feedback) {
  const identity = (item: Session) => crOf(snapshot.mrs[item.id])?.gitlab;
  const result = feedbackPolicy(snapshot.book, s, identity(s), fb, modeOf(snapshot.settings.feedbackModes, fb));
  if (result.kind === "ask" && handledInAnotherSession(snapshot.sessions, s, fb, identity)) return {kind:"other"} as const;
  return result;
}

export type FeedbackOverride = { key: string; label: string; request: boolean };
type Proposal = { initial: Snapshot; session: Session; fb: Feedback; rule: Rule };

export function useFeedback(snapshot: Snapshot, setSessions: Dispatch<SetStateAction<Session[]>>) {
  const [request, setRequest] = useState<Proposal>();
  const latest = useRef(snapshot);
  latest.current = snapshot;
  // Se a consulta direta invalidou o cartão, aguarda a próxima leitura do quadro.
  const stale = useRef(new WeakSet<ChangeState>());

  const deferred = useMemo(() => new Set<string>(), [snapshot.cardsAt, snapshot.meproAccount]);
  const send = useCallback((id: string, notice: Notice) => {
    const initial = latest.current;
    const start = initial.sessions.find((s) => s.id === id);
    if (!start) return;
    const key = notice.origin === "pdd" ? notice.news.key : notice.fb.key;
    const automaticReturn = notice.origin === "auto" && notice.fb.kind === "mepro";
    const automatic = notice.origin !== "manual";
    // No PDD, `pendingNews` já deixa só os assuntos no automático.
    const mode = () => notice.origin === "pdd" ? "auto" : modeOf(latest.current.settings.feedbackModes, notice.fb);
    const startMode = mode();
    const attempt = JSON.stringify([id, key]);
    if (automaticReturn && deferred.has(attempt)) return;
    const custom = notice.origin !== "pdd" ? notice.custom : undefined;
    let verified = true;
    const launch = terminalLaunch(id);
    void feedbackTransaction({ id, key, origin: notice.origin }, {
      current: () => latest.current.sessions.find((s) => s.id === id),
      mode: () => custom ? "button" : automatic ? heldMode(mode(), latest.current.held) : mode(),
      news: notice.origin === "pdd" ? notice.news.keys : undefined,
      // O snapshot salvo precisa incluir também as reservas das outras abas.
      update: (change) => flushSync(() => setSessions((prev) => prev.map((s) => s.id === id ? change(s) : s))),
      save: () => saveSessions(latest.current.sessions, true),
      prepare: async () => {
        // A tela pode estar atrasada: o Rust diz se a pausa continua desligada.
        if (notice.origin !== "manual" && !(await invoke<{ paused: boolean }>("automation_state").then((x) => !x.paused, () => false))) {
          verified = false;
          return "";
        }
        if (notice.origin === "pdd") {
          verified = await verifyNews(start, notice.news, initial).catch(() => false);
          return notice.news.text;
        }
        if (custom) {
          verified = !!initial.book && safeRequest(custom.text) && await confirmScope(initial.book, custom.rule, start.projectId)
            && (notice.fb.kind === "mepro"
              ? !!start.branch && await invoke("git_branch", {path:start.cwd}).catch(() => null) === start.branch
              : await verify(start, notice.fb, initial));
          return custom.text;
        }
        let text: string;
        try {
          text = await prepareFeedback(start, notice.fb, initial, notice.origin === "auto");
        } catch (error) {
          if (automaticReturn && deferredMeproRead(error)) {
            // Cancela antes de reservar o terminal. A próxima leitura do quadro reavalia o retorno.
            deferred.add(attempt);
            verified = false;
            return "";
          }
          text = notice.fb.message;
        }
        verified = await verify(start, notice.fb, initial);
        if (!verified && initial.mrs[id]) stale.current.add(initial.mrs[id]);
        return text;
      },
      valid: () => {
        const now = latest.current;
        const s = now.sessions.find((x) => x.id === id);
        if (notice.origin !== "pdd" && notice.fb.kind === "mepro" && now.meproAccount !== initial.meproAccount) return false;
        if ((automaticReturn || (custom && notice.origin !== "pdd" && notice.fb.kind === "mepro")) && (!s || !now.settings.meproUrl || !currentReturn(s, now.cards))) return false;
        if (automatic && (now.held || !launch || terminalLaunch(id) !== launch || hasTrustCue(terminalScreen(id)) || parseTerminalPrompt(terminalScreen(id)))) return false;
        if (!verified || !s || openRequests(id).length || mode() !== startMode) return false;
        if (now.book !== initial.book || s.projectId !== start.projectId) return false;
        if (notice.origin === "pdd" && now.meproAccount !== initial.meproAccount) return false;
        if (notice.origin === "pdd" ? !notice.news.sources.every(child => stillCurrent(initial, now, child)) :
            notice.fb.kind !== "mepro" && !stillCurrent(initial, now, start)) return false;
        if (notice.origin !== "pdd") {
          const decision = policy(now, s, notice.fb);
          if (custom) {
            if (decision.kind !== "ask" || decision.rule !== custom.rule || decision.rule.action !== "sessionRequest" ||
                s.deliveryIssue || !stillCurrent(initial, now, start)) return false;
          } else if (decision.kind !== "legacy") return false;
        }
        if (notice.origin === "manual") return stillAsked(s, now, key);
        const current = notice.origin === "pdd" ? pendingNews(s, now.sessions, now.mrs, now.builds, now.book, now.settings.feedbackModes) : autoOf(s, now);
        return current?.key === key;
      },
      // O Rust confere a pausa de novo em cada escrita que ninguém clicou.
      write: (data) => invoke("pty_write", { id, launch, data, automatic }),
      enter: () => invoke("pty_write", { id, launch, data: "\r", automatic }),
      refused: (error) => {
        if (!refusedBeforeWrite(error)) return false;
        verified = false;
        return true;
      },
      screenDraft: () => terminalDraft(id, automatic),
    }).then(result => {
      if (result === "draft") {
        if (notice.origin === "manual") void message(DRAFT_MESSAGE, { title: "Maestro" });
        return;
      }
      if (custom && (result === "cancelled" || result === "busy")) void message("Não foi possível confirmar o destino ou a regra. Confira a sessão antes de tentar de novo.", { title:"Automações" });
    });
  }, [setSessions, deferred]);

  const { sessions, settings, mrs, builds } = snapshot;
  useEffect(() => {
    const { feedbackModes } = settings;
    if (modeOf(feedbackModes, null) === "off") return;
    for (const s of sessions) {
      const fb = autoOf(s, latest.current);
      const outdated = fb?.kind !== "mepro" && stale.current.has(mrs[s.id]);
      if (!outdated && fb && policy(latest.current, s, fb).kind === "legacy" && decideFeedback(s, fb, heldMode("auto", snapshot.held), Date.now()).action === "auto") send(s.id, { origin: "auto", fb });

      if (s.kind !== "maestro" || !s.work || !snapshot.book) continue;
      const { pending: news, observed } = observeNews(s, sessions, mrs, builds, snapshot.book, feedbackModes);
      if (observed !== s) {
        setSessions(prev => prev.map(m => m.id === s.id && m.news === s.news && m.work?.key === s.work?.key
          ? { ...m, news:observed.news } : m));
        continue;
      }
      if (news && !snapshot.held && s.status === "finished" && !s.deliveryIssue && !s.automation?.paused) send(s.id, { origin: "pdd", news });
    }
  }, [sessions, mrs, builds, snapshot.book, snapshot.held, settings.feedbackModes, send, setSessions]);

  // Aba pausada não tem Claude para receber o texto: retoma a conversa já com o pedido.
  const resume = useCallback(async (id: string, fb: Feedback) => {
    const initial = latest.current;
    const start = initial.sessions.find((s) => s.id === id);
    if (!start || policy(initial, start, fb).kind !== "legacy" || !canResumeWith(start) || !stillAsked(start, initial, fb.key)) return;
    let text: string;
    try {
      text = await prepareFeedback(start, fb, initial);
    } catch {
      text = fb.message;
    }
    if (!await verify(start, fb, initial)) return;
    const now = latest.current;
    if (now.book !== initial.book || !stillCurrent(initial, now, start) || modeOf(now.settings.feedbackModes, fb) === "off" || openRequests(id).length) return;
    setSessions((prev) => prev.map((s) => s.id === id && canResumeWith(s) &&
      s.claudeSession === start.claudeSession && s.branch === start.branch && stillAsked(s, now, fb.key) ? resumeWithFollowup(s, fb.key, text) : s));
  }, [setSessions]);

  const overrides = new Map<string, FeedbackOverride[]>();
  for (const s of sessions) for (const fb of feedbacksOf(s, snapshot)) {
    const decision = policy(snapshot, s, fb);
    if (decision.kind === "legacy") continue;
    overrides.set(s.id, [...overrides.get(s.id) ?? [], {
      key: fb.key, request: decision.kind === "ask" && decision.rule.action === "sessionRequest",
      label: decision.kind === "ask" ? decision.rule.name : decision.kind === "skip" ? "Regra atendida" :
        decision.kind === "other" ? "Confira o envio na outra sessão" : "Confira o projeto e a conta em Automações",
    }]);
  }
  const sendFeedback = (id: string, fb: Feedback) => {
    const initial = latest.current;
    const s = initial.sessions.find(x => x.id === id);
    if (!s || !stillAsked(s, initial, fb.key)) return;
    const decision = policy(initial, s, fb);
    if (decision.kind === "ask" && decision.rule.action === "sessionRequest") {
      setRequest({ initial, session: s, rule: decision.rule, fb });
    } else if (decision.kind === "legacy") {
      if (canResumeWith(s)) void resume(id, fb);
      else send(id, { origin: "manual", fb });
    }
  };
  const submitRequest = (text: string) => {
    if (!request || !safeRequest(text)) return;
    setRequest(undefined);
    const { initial, session, rule, fb } = request;
    const now = latest.current;
    const s = now.sessions.find(x => x.id === session.id);
    if (!s || now.book !== initial.book || now.meproAccount !== initial.meproAccount ||
        !stillCurrent(initial, now, session) || s.projectId !== session.projectId ||
        s.claudeSession !== session.claudeSession || s.statusAt !== session.statusAt || !stillAsked(s, now, fb.key)) {
      void message("A sessão ou a regra mudou. Confira o pedido de novo.", { title:"Automações" });
      return;
    }
    send(s.id, { origin:"manual", fb, custom:{ rule, text } });
  };
  return { sendFeedback, overrides, request, submitRequest, cancelRequest: () => setRequest(undefined) };
}
