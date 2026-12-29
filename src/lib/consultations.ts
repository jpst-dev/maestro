import type { Session } from "../types";
import type { CallResult } from "./consultationCall";
import { isArmed } from "./permissions";

/** The wire format of agent_consult.rs. Private content never belongs to Session or the queue. */
type Status = "running" | "done" | "failed" | "cancelled" | "interrupted" | "uncertain";
type Stage = "proposed" | "approved" | "running" | "discarded" | { closed: Status };
export type Refused = "edition" | "unsupported" | "invalid" | "unknown" | "revoked" | "window" | "changed" | "unconfirmed"
  | "used" | "cancelled" | "expired" | "notSent" | "notReady" | "redrawn" | "rounds" | "paused" | "private" | "partial"
  | "originTurn" | "turn" | "tabBusy" | "taskBusy" | "full" | "inUse" | "limit" | "storage" | "newer";
export type Cause = "unsupported" | "missing" | "login" | "policy" | "target" | "folder" | "moved" | "material"
  | "large" | "start" | "input" | "output" | "exit" | "quota" | "unproven" | "stopped";
type Agent = "Claude" | "Codex";
type Delivery = "returned" | "uncertain" | { kept: Refused };
export type ReviewKind = "staged" | "local";
export type ExactReview = {
  key: string; kind: ReviewKind; base: string; files: Record<string, string>; omitted: string[];
  /** Whether an open tab can get it whole. */
  fits: boolean;
  /** Whether an isolated agent can prove that it read any side. */
  quotable: boolean;
};
type Duo = { reverse: boolean; rounds: 1 | 2 };
type Decision = "agree" | "disagree" | "unclear" | "rounding" | "boundary" | "missingValue" | "failure" | "concurrency";
export type OpinionRound = {
  number: number; question: string; answer: string | null; delivery: Delivery | null;
  assessment: { decision: Decision; conclusion: string; citation: string } | null;
  gaps: string[]; reason: Refused | null; cause: Cause | null; ended: boolean;
};
export type Consultation = {
  round?: number;
  pending?: boolean;
  id: string;
  stage: Stage;
  delivery: Delivery | null;
  /** Who asked and who answers. */
  from: Agent;
  agent: Agent;
  /** The open tab that answers. Without it, an isolated agent does. */
  tab: string | null;
  /** The other tab took the question, but the last check before it goes out did not end yet. */
  reading?: boolean;
  /** The click asked Maestro to call the other tab, so only its own message counts there, and not the phrase. */
  calls?: boolean;
  /** Where the message that Maestro wrote in the other tab is. Null when it wrote nothing. */
  call?: "typed" | "sent" | "heard" | "missed" | null;
  read: boolean;
  /** The open tabs offered before the click. Null when Maestro does not know the conversation that asked. */
  tabs: { opening: number; tab: string; agent: Agent; busy: boolean }[] | null;
  running: boolean;
  waiting: boolean;
  left: number | null;
  reason: Refused | null;
  content: {
    question: string; goal: string; roles: [string, string]; files: string[];
    review?: ExactReview | null;
    canReverse?: boolean;
    timeline?: OpinionRound[];
    folder: string; branch: string; model: string; effort: string; seconds: number; rounds: number;
    returns: boolean; current: boolean; answer: string | null; gaps: string[]; cause: Cause | null;
  } | null;
};
export type ConsultationPage = {
  requests: Consultation[];
  used: number | null;
  limit: number;
  record: Refused | null;
  history: { id: string; tab: string; round: number; day: number; at: number; state: Status; ended: boolean }[];
};
type Reply = { started: boolean; retry: boolean; reason: Refused | null; cause: Cause | null };
export type OpinionAction = "confirm" | "retry" | "cancel";
type OpinionSignal = { request?: string; waiting?: boolean; sent?: boolean; result?: string };
export type OpinionEntry = {
  page?: ConsultationPage;
  readAt: number;
  problem?: boolean;
  checking?: boolean;
  /** Something changed about the tabs, so what is private stays out of the screen until the next read. */
  hidden?: boolean;
  /** What is left of a request when it can not be read: what to stop, whether a stop counts at once, and its row in the inbox. */
  stopId?: string;
  stopNow?: boolean;
  signal?: OpinionSignal;
  duo?: Duo & { id: string; key?: string };
  selection?: { id: string; kind: ReviewKind | ""; failed?: boolean };
  sending?: string;
  cancelling?: string;
  /** The last request whose cancellation was confirmed. There is nothing left to stop in it, even if it can not be read. */
  ended?: string;
  /** Why Maestro wrote nothing in the other tab. */
  uncalled?: { id: string; why: CallResult };
  reply?: { id: string; value: Reply };
  seen?: string;
  recovery?: string;
};

export function opinionOf(entry?: OpinionEntry) {
  const page = entry?.page;
  const requests = page?.requests ?? [];
  const running = requests.find(r => r.running);
  // A question sent to an open tab still needs the person, unless Maestro called that tab and it did not fail.
  // Until then it stays there, because it can still be stopped.
  const decision = requests.find(r => r.stage === "proposed" || (r.stage === "approved" && r.round !== 2 && (r.waiting || r.tab))
    || (r.stage === "running" && r.round !== 2 && r.running && r.tab && !r.read && !r.reading && r.call !== "sent" && r.call !== "heard"));
  const result = requests.find(r => r.content?.answer && r.delivery && typeof r.delivery === "object" && r.delivery.kept && r.id !== entry?.seen);
  return { running, decision, result, visible: !!(requests.length || page?.history.length || entry?.problem) };
}

function signalOf(entry: OpinionEntry): OpinionSignal | undefined {
  if (!entry.page) return entry.ended && entry.signal?.request === entry.ended ? undefined : entry.signal;
  const { decision: found, result } = opinionOf(entry);
  const decision = found?.id === entry.ended ? undefined : found;
  if (decision || result) return { request: decision?.id, waiting: decision?.waiting, sent: decision?.stage === "running" && entry.sending !== decision.id, result: result?.id };
}

export function opinionSignals(entries: ReadonlyMap<string, OpinionEntry>) {
  const signals = new Map<string, OpinionSignal>();
  for (const [tab, entry] of entries) {
    const signal = signalOf(entry);
    if (signal) signals.set(tab, signal);
  }
  return signals;
}

/** What the person chose for one request. Null is the isolated agent. A lost choice needs another click. */
export type Pick = { id: string; opening: number | null; lost: boolean };

/** Who answers, as the card shows it. A tab that closed or got busy is never swapped for another target. */
export function pickedTarget(item: Consultation, pick?: Pick) {
  if (!item.tab && pick?.lost) return { agent: item.agent, tab: null, open: false };
  if (item.tab || pick?.opening == null)
    return { agent: item.agent, tab: item.tab, open: !!item.tab || item.content?.review?.quotable !== false };
  const choice = item.tabs?.find(t => t.opening === pick.opening);
  return { agent: choice?.agent ?? item.agent, tab: choice?.tab ?? null, open: !!choice && !choice.busy && item.content?.review?.fits !== false };
}

const folderKey = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** Where an open tab works, and what sets it apart from the others of the project with the same name. */
export function tabPlace(sessions: Session[], id: string, title: (s: Session) => string) {
  const tab = sessions.find(s => s.id === id);
  if (!tab) return;
  const where = [tab.branch, tab.cwd].filter(Boolean).join(" · ");
  const same = sessions.filter(s => s.projectId === tab.projectId && title(s) === title(tab));
  if (same.length < 2) return { where, mark: "", last: "" };
  const folder = (s: Session) => folderKey(s.cwd);
  const twin = (a: Session, b: Session) => (a.branch || "") === (b.branch || "") && folder(a) === folder(b);
  const twins = same.filter(s => twin(s, tab));
  const others = same.filter(s => !twin(s, tab));
  // The shortest that none of the others has.
  const place = tab.branch && others.every(s => s.branch !== tab.branch) ? tab.branch : others.every(s => folder(s) !== folder(tab)) ? tab.cwd : where;
  if (twins.length === 1) return { where, mark: place, last: "" };
  const order = (twins.indexOf(tab) + 1) + "ª de " + twins.length + " iguais, pela ordem de abertura";
  const repeats = others.some(a => others.some(b => a !== b && twin(a, b)));
  return { where, mark: repeats ? place + ", " + order : order, last: tab.summary ?? "" };
}

export function secondsLeft(item: Consultation, readAt: number, now: number) {
  if (item.left == null) return 0;
  return Math.max(0, item.left - Math.floor(Math.max(0, now - readAt) / 1000));
}

/** The only effect allowed before a new read completes. Rust verifies ownership again. */
export function knownStop(entry: OpinionEntry) {
  if (!entry.page) return entry.stopId === entry.ended ? undefined : entry.stopId;
  return entry.page.requests.find(r => r.id !== entry.ended && (r.pending || (r.running && r.stage === "running") || r.stage === "approved"
    || (r.stage === "proposed" && r.id === entry.sending)))?.id;
}

/**
 * Whether a click stops the request. While another tab is being asked it counts at once, even on a card that has just
 * changed. Only the second click of a double click on the button that authorized, in the same place, is left out.
 */
export function stops(clicks: number, asking: boolean, mountedAt: number, now: number) {
  return asking ? clicks !== 2 : clicks <= 1 && isArmed(mountedAt, now);
}

export function canStart(entry: OpinionEntry, item: Consultation, now: number) {
  const page = entry.page;
  return !!page && !entry.checking && !entry.hidden && !entry.sending && !entry.cancelling && !page.record && page.used != null && page.used < page.limit
    && entry.selection?.id !== item.id && (!item.content?.review || Object.keys(item.content.review.files).length > 0)
    && !!item.content?.current && !item.reason && !item.running && secondsLeft(item, entry.readAt, now) > 0
    && (item.stage === "proposed" || (item.stage === "approved" && item.waiting));
}

type Send = (command: string, args?: Record<string, string | number | boolean | Duo>) => Promise<unknown>;
/** Writes the fixed message in the terminal of a tab, for one request. */
type CallTab = (tab: string, id: string, stopped: () => boolean) => Promise<CallResult>;

/** One owner for the two surfaces. Rust checks the window, context and permit again at the effect. */
export class ConsultationBook {
  private pages = new Map<string, OpinionEntry>();
  private scopes = new Map<string, string>();
  private reads = new Map<string, number>();
  private picks = new Map<string, Pick>();
  private missed = new Set<string>();
  private serial = 0;
  private recovering = false;
  /** Clicks on their way to another tab. A stop counts here at once, before Rust answers. */
  private calling = new Map<string, { stopped: boolean }>();
  private listeners = new Set<() => void>();
  unavailable = false;

  constructor(private send: Send, private callTab?: CallTab) {}

  snapshot = () => this.pages;
  tabs = () => this.scopes.keys();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private update(tab: string, changes?: Partial<OpinionEntry>) {
    this.pages = new Map(this.pages);
    if (changes) this.pages.set(tab, { readAt: 0, ...this.pages.get(tab), ...changes });
    else this.pages.delete(tab);
    this.listeners.forEach(fn => fn());
  }

  sync(scopes: Map<string, string>) {
    const added: string[] = [];
    for (const [tab, scope] of this.scopes) {
      if (scopes.get(tab) === scope) continue;
      this.reads.delete(tab);
      this.missed.delete(tab);
      this.keepPick(tab);
      const old = this.pages.get(tab);
      if (!old) continue;
      const left = this.leftOf(tab, old);
      this.update(tab);
      if (left.signal && scopes.has(tab)) this.update(tab, { checking: true, ...left });
    }
    for (const [tab, scope] of scopes) if (scope !== this.scopes.get(tab)) added.push(tab);
    this.scopes = scopes;
    return added;
  }

  /** Whether the request goes to an open tab, so that a stop counts at once. */
  asksTab(tab: string, id: string) {
    const entry = this.pages.get(tab);
    if (!entry?.page) return !!entry?.stopNow;
    return !!entry.page.requests.find(r => r.id === id)?.tab || (entry.sending === id && this.picked(tab, id)?.opening != null);
  }

  /** Nothing private. The row in the inbox stays while the last thing known is that the other tab did not start. */
  private leftOf(tab: string, old: OpinionEntry): Partial<OpinionEntry> {
    const stopId = knownStop(old);
    const stopNow = !!stopId && this.asksTab(tab, stopId);
    const signal = signalOf(old);
    return { stopId, stopNow, signal: stopNow && signal?.request === stopId ? { ...signal, result: undefined } : undefined };
  }

  picked(tab: string, id: string) {
    const pick = this.picks.get(tab);
    return pick?.id === id ? pick : undefined;
  }

  pick(tab: string, id: string, opening: number | null) {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.sending || entry.cancelling || item?.stage !== "proposed") return;
    const pick = { id, opening, lost: false };
    if (!pickedTarget(item, pick).open) return;
    this.picks.set(tab, pick);
    this.update(tab, {});
  }

  /** Only a completed read tells that the target is gone. Once lost, it does not come back by itself. */
  private keepPick(tab: string, page?: ConsultationPage) {
    const pick = this.picks.get(tab);
    if (pick?.opening == null || pick.lost) return;
    const item = page?.requests.find(r => r.id === pick.id);
    if (!item || !pickedTarget(item, pick).open) this.picks.set(tab, { ...pick, lost: true });
  }

  async refresh(tab: string, announced = false) {
    if (this.unavailable || !this.scopes.has(tab)) return;
    const serial = ++this.serial;
    this.reads.set(tab, serial);
    const readAt = performance.now();
    if (announced && this.pages.get(tab)?.page?.requests.some(r => r.content && (r.content.answer || r.running || r.stage === "proposed" || r.stage === "approved")))
      this.update(tab, { hidden: true });
    try {
      const page = await this.send("consultation_view", { tab }) as ConsultationPage;
      if (this.reads.get(tab) !== serial || !page) return;
      this.missed.delete(tab);
      this.keepPick(tab, page);
      const old = this.pages.get(tab);
      const choice = old?.duo;
      const duo = choice && page.requests.some(r => r.id === choice.id && r.stage === "proposed" && r.content
        && r.content.review?.key === choice.key && (!choice.reverse || r.content.canReverse)) ? choice : undefined;
      const next = { page, readAt, duo, problem: false, checking: false, hidden: false, stopId: undefined, stopNow: undefined, signal: undefined };
      if (opinionOf(next).visible) this.update(tab, next);
      else if (old) this.update(tab);
      // A reservation in a different tab also changes the daily count shown before a click.
      if (old?.page && old.page.used !== page.used) {
        for (const [id, entry] of this.pages) {
          if (id !== tab && opinionOf(entry).decision && entry.page?.used !== page.used) void this.refresh(id);
        }
      }
      return page;
    } catch (error) {
      if (this.reads.get(tab) !== serial) return;
      if (error === "unsupported") { this.unavailable = true; return; }
      const old = this.pages.get(tab);
      if (!old && !announced) { this.missed.add(tab); return; }
      this.update(tab, { page: undefined, problem: true, checking: false, hidden: false, ...(old && this.leftOf(tab, old)) });
    }
  }

  // A failed initial read is not evidence that this tab has a consultation.
  // Only the in-memory list of retained tabs can establish that in a reload.
  async checkRetained() {
    if (!this.missed.size || this.unavailable) return;
    const retained = await this.send("consultation_tabs").catch(() => null) as string[] | null;
    for (const tab of retained ?? []) {
      if (this.missed.delete(tab) && !this.pages.has(tab)) this.update(tab, { problem: true });
    }
  }

  async recheck() {
    for (const tab of this.pages.keys()) this.update(tab, { checking: true });
    await Promise.all([...new Set([...this.pages.keys(), ...this.missed])].map(tab => this.refresh(tab)));
  }

  seen(tab: string, id: string) {
    if (opinionOf(this.pages.get(tab)).result?.id === id) this.update(tab, { seen: id });
  }

  chooseDuo(tab: string, id: string, choice: Duo) {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.hidden || entry.checking || entry.sending || entry.cancelling || entry.selection?.id === id
      || item?.stage !== "proposed" || !item.content || (choice.reverse && !item.content.canReverse)
      || (choice.rounds === 2 && !item.content.review)) return;
    this.update(tab, { duo: { id, key: item.content.review?.key, ...choice } });
  }

  async selectReview(tab: string, id: string, kind: ReviewKind | "") {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.hidden || entry.checking || entry.sending || entry.cancelling || !item?.content || item.stage !== "proposed") return;
    if (entry.selection?.id === id && !entry.selection.failed) return;
    const selection = { id, kind };
    this.update(tab, { selection, duo: undefined });
    let failed = false;
    try {
      await this.send("consultation_review", { id, ...(kind && { kind }) });
    } catch {
      failed = true;
    }
    if (this.pages.get(tab)?.selection !== selection) return;
    await this.refresh(tab);
    if (this.pages.get(tab)?.selection === selection)
      this.update(tab, { selection: failed ? { ...selection, failed } : undefined });
  }

  async act(tab: string, id: string, action: OpinionAction) {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.cancelling) return;
    const pick = this.picked(tab, id);
    const cancel = action === "cancel";
    if (cancel) {
      const proposal = !entry.checking && item?.stage === "proposed";
      if (!proposal && knownStop(entry) !== id) return;
    } else if (!item || !canStart(entry, item, performance.now()) || (action === "retry") !== item.waiting
      || !pickedTarget(item, pick).open) return;

    const key = cancel ? "cancelling" : "sending";
    const call = { stopped: false };
    if (cancel) { const other = this.calling.get(id); if (other) other.stopped = true; }
    else this.calling.set(id, call);
    this.update(tab, { [key]: id, reply: undefined, ...(cancel ? {} : { uncalled: undefined }) });
    const target = item && pickedTarget(item, pick);
    // Decided with the click, and Rust keeps it: a request that Maestro calls never takes the phrase instead.
    const opening = action === "confirm" ? pick?.opening : undefined;
    const review = action === "confirm" ? item?.content?.review?.key : undefined;
    const duo = action === "confirm" && entry.duo?.id === id && entry.duo.key === review
      ? { reverse: entry.duo.reverse, rounds: entry.duo.rounds } : undefined;
    const calls = !!this.callTab && !cancel && (opening != null ? target?.agent === "Claude" : !!item?.calls);
    let reply: OpinionEntry["reply"];
    let uncalled: OpinionEntry["uncalled"];
    let pressed = false;
    try {
      const value = await this.send("consultation_" + action, { id, ...(review && { review }), ...(duo && { duo }), ...(opening != null ? { opening } : {}), ...(opening != null && calls ? { call: true } : {}) }) as Reply | undefined;
      if (value) reply = { id, value };
      if (cancel && this.pages.has(tab)) this.update(tab, { ended: id });
    } catch {
      reply = { id, value: { started: false, retry: false, cause: null, reason: "unknown" } };
    }
    if (calls && reply?.value.started && target?.tab && this.callTab && !call.stopped) {
      // The same click. Nothing here is ever tried again.
      const why = await this.callTab(target.tab, id, () => call.stopped).catch(() => "failed");
      pressed = why === "sent";
      if (!pressed && why !== "typed" && !call.stopped) uncalled = { id, why };
    }
    if (!cancel) this.calling.delete(id);
    if (this.pages.get(tab)?.[key] !== id) return;
    await this.refresh(tab);
    const current = this.pages.get(tab);
    if (current?.[key] !== id) return;
    let page = current.page;
    const active = page?.requests.find(r => r.id === id);
    // A change event can supersede our read and leave the pre-Enter page in the panel.
    if (pressed && page && active?.stage === "running" && (active.call == null || active.call === "typed")) {
      page = { ...page, requests: page.requests.map(r => r === active ? { ...r, call: "sent" } : r) };
    }
    this.update(tab, {
      page, ...(pressed && !page ? { signal: undefined } : {}), [key]: undefined,
      reply: active && (!active.running || cancel) ? reply : undefined, ...(cancel ? {} : { uncalled }),
    });
  }

  /** Another click, when Maestro wrote nothing there: from here on the person asks the other tab. */
  async byHand(tab: string, id: string) {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.sending || entry.cancelling || !item?.running || item.stage !== "running" || !item.calls || item.call) return false;
    const done = await this.send("consultation_by_hand", { id }).then(() => true, () => false);
    await this.refresh(tab);
    return done;
  }

  async recover(tab: string) {
    if (this.recovering || this.pages.get(tab)?.page?.record !== "storage") return;
    this.recovering = true;
    let recovery: string;
    try {
      const kept = await this.send("consultation_recover");
      recovery = kept ? "Registro anterior preservado. A contagem de hoje recomeçou." : "Registro recriado. A contagem de hoje recomeçou.";
    } catch {
      recovery = "Não foi possível recuperar o registro. Confira se há consultas em andamento ou outro app aberto e releia o registro.";
    }
    this.recovering = false;
    if (this.pages.has(tab)) this.update(tab, { recovery });
    await Promise.all([...this.pages.keys()].map(id => this.refresh(id)));
  }
}
