import type { Session } from "../types";
import { buildsOf, crOf, sameReview, type Build, type BuildState, type ChangeRequest, type ChangeState } from "./board";
import { canSendNow, decideFeedback, feedbacksFor, recordFeedback, type Feedback, type FeedbackMode, type FeedbackModes } from "./feedback";
import { deliverFeedback, type DeliveryDeps, type DeliveryRequest, type DeliveryResult } from "./feedbackDelivery";
import { isPermissionPending } from "./permissions";
import type { RuleBook } from "./automationApi";
import { allowsCoordinatorEvent } from "./ruleRuntime";
import { childNews, childrenOf, newsMessage, type MaestroNews } from "./maestroNews";

/** O Claude pode ter feito push entre a leitura do quadro e o fim da rodada. */
export async function verifyFeedback(
  s: Session, fb: Feedback, builds: Build[],
  readBranch: () => Promise<string | null>, readReview: () => Promise<ChangeRequest | null>, expected: ChangeRequest | null,
) {
  if (fb.kind === "mepro") return true;
  if (!s.branch || await readBranch() !== s.branch) return false;
  const fresh = await readReview();
  return sameReview(expected, fresh) && feedbacksFor(fresh, builds).some((f) => f.key === fb.key);
}

/** MR aberto e mergeado não têm modo próprio: vão com qualquer outro aviso que o coordenador receba sozinho. */
const sendsNews = (subject: MaestroNews["subject"], modes: FeedbackModes) =>
  subject ? modes[subject] === "auto" : modes.comments === "auto" || modes.ci === "auto" || modes.qa === "auto";

export function pendingNews(
  m: Session, sessions: Session[], mrs: Record<string, ChangeState>, builds: Record<string, BuildState>, book: RuleBook | undefined,
  /** Só os assuntos no automático. Sem os modos, tudo o que aconteceu. */
  modes?: FeedbackModes, excluded?: string[],
) {
  if (m.kind !== "maestro" || !m.work || !book) return null;
  const review = (s: Session) => crOf(mrs[s.id]);
  const news = childNews(childrenOf(m, sessions), review, s => buildsOf(builds[s.id]),
    (s, trigger, key) => {
      const allowed = allowsCoordinatorEvent(book, s, review(s)?.gitlab, trigger, key);
      if (!allowed) excluded?.push(`${s.id}:${key}`);
      return allowed;
    });
  const seen = new Set(m.news ?? []);
  const fresh = news.filter((n) => !seen.has(n.key) && (!modes || sendsNews(n.subject, modes)));
  const text = newsMessage(m.work.key, fresh);
  if (!text) return null;
  const ids = fresh.map((n) => n.key);
  const sources = childrenOf(m, sessions).filter(s => ids.some(id => id.startsWith(`${s.id}:`) && !id.startsWith(`${s.id}:mepro:`)));
  return { text, sources, key: JSON.stringify(ids), keys: [...seen, ...ids].slice(-200) };
}

/** Uma primeira leitura vazia também encerra a inicialização. */
export function initialNews(s: Session, news: ReturnType<typeof pendingNews>): Session {
  return s.news || !s.work || s.kind !== "maestro" ? s : { ...s, news: news?.keys ?? [] };
}

/** A protected occurrence is already known to the coordinator, but was never delivered.
 * Keep only its key so pausing a rule cannot turn it into new work. */
export function observeNews(
  m: Session, sessions: Session[], mrs: Record<string, ChangeState>, builds: Record<string, BuildState>, book: RuleBook,
  modes?: FeedbackModes,
) {
  const excluded: string[] = [];
  const all = pendingNews(m, sessions, mrs, builds, book, undefined, excluded);
  // O que já existia ao abrir conta como visto em todos os assuntos, no automático ou não.
  const observed = initialNews(m, all);
  const pending = modes ? pendingNews(m, sessions, mrs, builds, book, modes) : all;
  if (!observed.news || !excluded.length) return { pending, observed };
  const previous = observed.news;
  const keys = [...new Set([...previous, ...excluded.slice(-200)])].slice(-200);
  const same = keys.length === previous.length && keys.every((key, i) => key === previous[i]);
  return { pending, observed:same ? observed : { ...observed, news:keys } };
}

/** O destino é a sessão original, mesmo que outra aba esteja em primeiro plano. */
export function canDispatch(req: DeliveryRequest, start: Session, current: Session | undefined, key: string | undefined, mode: FeedbackMode): boolean {
  if (!current || current.id !== req.id || !canSendNow(current) || key !== req.key || mode === "off") return false;
  if (current.statusAt !== start.statusAt || current.restarts !== start.restarts || current.claudeSession !== start.claudeSession ||
      current.branch !== start.branch || current.cwd !== start.cwd) return false;
  if (req.origin === "pdd") return mode === "auto" && !current.deliveryIssue && !current.pendingFeedback && !current.automation?.paused;
  const { action } = decideFeedback(current, req, mode, Date.now());
  return req.origin === "manual" ? action !== "blocked" : action === "auto";
}

export function deliveryUpdate(s: Session, req: DeliveryRequest, result: DeliveryResult, at: number, news?: string[]): Session {
  if (result === "failed" || result === "uncertain") return { ...s, pendingFeedback: undefined, deliveryIssue: result };
  if (result !== "sent") return result === "cancelled" && s.pendingFeedback ? { ...s, pendingFeedback: undefined } : s;
  return req.origin === "pdd"
    ? { ...s, news: [...new Set([...(s.news ?? []), ...(news ?? [])])].slice(-200), pendingFeedback: undefined, deliveryIssue: undefined }
    : recordFeedback(s, req.key, req.origin === "auto", at);
}

type Transaction = Pick<DeliveryDeps, "prepare" | "write" | "enter" | "refused" | "valid" | "screenDraft"> & {
  current: () => Session | undefined;
  mode: () => FeedbackMode;
  update: (change: (s: Session) => Session) => void;
  save: () => Promise<void>;
  news?: string[];
};

/** Só a tentativa que gravou a reserva pode prosseguir com ela presente. */
export async function feedbackTransaction(req: DeliveryRequest, tx: Transaction): Promise<DeliveryResult> {
  const start = tx.current();
  if (!start || start.pendingFeedback) return "cancelled";
  let reserved = false;
  const valid = () => {
    const s = tx.current();
    if (!s || isPermissionPending(req.id) || !tx.valid() || (reserved && s.pendingFeedback !== req.key)) return false;
    const target = reserved ? { ...s, pendingFeedback: undefined } : s;
    return canDispatch(req, start, target, req.key, tx.mode());
  };
  return deliverFeedback(req, {
    prepare: tx.prepare,
    valid,
    write: tx.write,
    enter: tx.enter,
    refused: tx.refused,
    screenDraft: tx.screenDraft,
    reserve: async () => {
      tx.update((s) => ({ ...s, pendingFeedback: req.key }));
      reserved = true;
      await tx.save();
    },
    finish: async (result) => {
      // Uma interrupção sem mudança de estado pode ser um rascunho na linha do Claude.
      if (result === "cancelled" && valid()) result = "failed";
      if (result === "cancelled" && !reserved) return;
      const at = Date.now();
      tx.update((s) => deliveryUpdate(s, req, result, at, tx.news));
      try {
        await tx.save();
      } catch (error) {
        const issue = result === "sent" || result === "uncertain" ? "uncertain" : "failed";
        tx.update((s) => ({ ...s, deliveryIssue: issue }));
        throw error;
      }
    },
  });
}
