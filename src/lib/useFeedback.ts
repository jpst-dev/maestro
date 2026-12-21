import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { Session } from "../types";
import { buildsOf, crOf, currentBuilds, sameReview, type BuildState, type ReviewLookup, type ChangeState } from "./board";
import { invoke } from "./diagnostics";
import { canResumeWith, commentsTail, decideFeedback, feedbackFor, type Feedback } from "./feedback";
import { feedbackTransaction, initialNews, pendingNews, verifyFeedback } from "./feedbackDispatch";
import { currentReturn, deferredMeproRead, type MeproCard } from "./mepro";
import { openRequests } from "./permissions";
import { resumeWithFollowup } from "./restore";
import { saveSessions, type Settings } from "./storage";

type Snapshot = {
  sessions: Session[];
  settings: Settings;
  meproAccount: number;
  cardsAt: number;
  cards: Record<string, MeproCard>;
  reviewSource: object;
  mrs: Record<string, ChangeState>;
  builds: Record<string, BuildState>;
  /** O token do GitLab escreve (escopo `api`): o Claude pode responder os fios pelo app. */
  gitlabReply?: boolean;
};

function feedbackOf(s: Session, { mrs, builds }: Snapshot) {
  return feedbackFor(crOf(mrs[s.id]), buildsOf(builds[s.id]), s.mepro);
}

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
type Notice = { origin: "auto" | "manual"; fb: Feedback } | { origin: "pdd"; news: News };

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
  return pendingNews(m, initial.sessions, mrs, initial.builds)?.key === news.key;
}

export function useFeedback(snapshot: Snapshot, setSessions: Dispatch<SetStateAction<Session[]>>) {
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
    const attempt = JSON.stringify([id, key]);
    if (automaticReturn && deferred.has(attempt)) return;
    let verified = true;
    void feedbackTransaction({ id, key, origin: notice.origin }, {
      current: () => latest.current.sessions.find((s) => s.id === id),
      mode: () => latest.current.settings.feedbackMode,
      news: notice.origin === "pdd" ? notice.news.keys : undefined,
      // O snapshot salvo precisa incluir também as reservas das outras abas.
      update: (change) => flushSync(() => setSessions((prev) => prev.map((s) => s.id === id ? change(s) : s))),
      save: () => saveSessions(latest.current.sessions, true),
      prepare: async () => {
        if (notice.origin === "pdd") {
          verified = await verifyNews(start, notice.news, initial).catch(() => false);
          return notice.news.text;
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
        if (automaticReturn && (!s || !now.settings.meproUrl || !currentReturn(s, now.cards))) return false;
        if (!verified || !s || openRequests(id).length || now.settings.feedbackMode !== initial.settings.feedbackMode) return false;
        if (notice.origin === "pdd" ? !notice.news.sources.every(child => stillCurrent(initial, now, child)) :
            notice.fb.kind !== "mepro" && !stillCurrent(initial, now, start)) return false;
        const current = notice.origin === "pdd" ? pendingNews(s, now.sessions, now.mrs, now.builds) : feedbackOf(s, now);
        return current?.key === key;
      },
      write: (data) => invoke("pty_write", { id, data }),
      enter: () => invoke("pty_write", { id, data: "\r" }),
    });
  }, [setSessions, deferred]);

  const { sessions, settings, mrs, builds } = snapshot;
  useEffect(() => {
    if (settings.feedbackMode === "off") return;
    for (const s of sessions) {
      const fb = feedbackOf(s, latest.current);
      const outdated = fb?.kind !== "mepro" && stale.current.has(mrs[s.id]);
      if (!outdated && fb && decideFeedback(s, fb, settings.feedbackMode, Date.now()).action === "auto") send(s.id, { origin: "auto", fb });

      if (s.kind !== "maestro" || !s.work) continue;
      const news = pendingNews(s, sessions, mrs, builds);
      // Na primeira leitura, só marca os eventos existentes como vistos.
      if (!s.news) setSessions((prev) => prev.map((m) => m.id === s.id ? initialNews(m, news) : m));
      else if (news && settings.feedbackMode === "auto" && s.status === "finished" && !s.deliveryIssue && !s.automation?.paused) send(s.id, { origin: "pdd", news });
    }
  }, [sessions, mrs, builds, settings.feedbackMode, send, setSessions]);

  // Aba pausada não tem Claude para receber o texto: retoma a conversa já com o pedido.
  const resume = useCallback(async (id: string, fb: Feedback) => {
    const initial = latest.current;
    const start = initial.sessions.find((s) => s.id === id);
    if (!start || !canResumeWith(start) || feedbackOf(start, initial)?.key !== fb.key) return;
    let text: string;
    try {
      text = await prepareFeedback(start, fb, initial);
    } catch {
      text = fb.message;
    }
    if (!await verify(start, fb, initial)) return;
    const now = latest.current;
    if (!stillCurrent(initial, now, start) || now.settings.feedbackMode === "off" || openRequests(id).length) return;
    setSessions((prev) => prev.map((s) => s.id === id && canResumeWith(s) &&
      s.claudeSession === start.claudeSession && s.branch === start.branch && feedbackOf(s, now)?.key === fb.key ? resumeWithFollowup(s, fb.key, text) : s));
  }, [setSessions]);

  return (id: string, fb: Feedback) => {
    const s = latest.current.sessions.find((x) => x.id === id);
    if (s && canResumeWith(s)) void resume(id, fb);
    else send(id, { origin: "manual", fb });
  };
}
