/** The wire format of agent_consult.rs. Private content never belongs to Session or the queue. */
type Status = "running" | "done" | "failed" | "cancelled" | "interrupted" | "uncertain";
type Stage = "proposed" | "approved" | "running" | "discarded" | { closed: Status };
export type Refused = "edition" | "unsupported" | "invalid" | "unknown" | "revoked" | "window" | "changed" | "unconfirmed"
  | "used" | "cancelled" | "expired" | "notSent" | "notReady" | "rounds" | "paused" | "private" | "partial"
  | "tabBusy" | "taskBusy" | "full" | "inUse" | "limit" | "storage" | "newer";
export type Cause = "unsupported" | "missing" | "login" | "policy" | "target" | "folder" | "moved" | "material"
  | "large" | "start" | "input" | "output" | "exit" | "quota" | "unproven" | "stopped";
type Delivery = "returned" | "uncertain" | { kept: Refused };
export type Consultation = {
  id: string;
  stage: Stage;
  delivery: Delivery | null;
  agent: "Claude" | "Codex";
  running: boolean;
  waiting: boolean;
  left: number | null;
  reason: Refused | null;
  content: {
    question: string; goal: string; roles: [string, string]; files: string[];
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
export type OpinionEntry = {
  page?: ConsultationPage;
  readAt: number;
  problem?: boolean;
  checking?: boolean;
  stopId?: string;
  sending?: string;
  cancelling?: string;
  reply?: { id: string; value: Reply };
  seen?: string;
  recovery?: string;
};

export function opinionOf(entry?: OpinionEntry) {
  const page = entry?.page;
  const requests = page?.requests ?? [];
  const running = requests.find(r => r.running);
  const decision = requests.find(r => r.stage === "proposed" || (r.stage === "approved" && r.waiting));
  const result = requests.find(r => r.content?.answer && r.delivery && typeof r.delivery === "object" && r.delivery.kept && r.id !== entry?.seen);
  return { running, decision, result, visible: !!(requests.length || page?.history.length || entry?.problem) };
}

export function opinionSignals(entries: ReadonlyMap<string, OpinionEntry>) {
  const signals = new Map<string, { request?: string; waiting?: boolean; result?: string }>();
  for (const [tab, entry] of entries) {
    const { decision, result } = opinionOf(entry);
    if (decision || result) signals.set(tab, { request: decision?.id, waiting: decision?.waiting, result: result?.id });
  }
  return signals;
}

export function secondsLeft(item: Consultation, readAt: number, now: number) {
  if (item.left == null) return 0;
  return Math.max(0, item.left - Math.floor(Math.max(0, now - readAt) / 1000));
}

/** The only effect allowed before a new read completes. Rust verifies ownership again. */
export function knownStop(entry: OpinionEntry) {
  if (!entry.page) return entry.stopId;
  return entry.page.requests.find(r => (r.running && r.stage === "running") || r.stage === "approved"
    || (r.stage === "proposed" && r.id === entry.sending))?.id;
}

export function canStart(entry: OpinionEntry, item: Consultation, now: number) {
  const page = entry.page;
  return !!page && !entry.checking && !entry.sending && !entry.cancelling && !page.record && page.used != null && page.used < page.limit
    && !!item.content?.current && !item.reason && !item.running && secondsLeft(item, entry.readAt, now) > 0
    && (item.stage === "proposed" || (item.stage === "approved" && item.waiting));
}

type Send = (command: string, args?: Record<string, string>) => Promise<unknown>;

/** One owner for the two surfaces. Rust checks the window, context and permit again at the effect. */
export class ConsultationBook {
  private pages = new Map<string, OpinionEntry>();
  private scopes = new Map<string, string>();
  private reads = new Map<string, number>();
  private missed = new Set<string>();
  private serial = 0;
  private recovering = false;
  private listeners = new Set<() => void>();
  unavailable = false;

  constructor(private send: Send) {}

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
    for (const [tab, old] of this.scopes) {
      if (scopes.get(tab) === old) continue;
      this.reads.delete(tab);
      this.missed.delete(tab);
      if (this.pages.has(tab)) this.update(tab);
    }
    for (const [tab, scope] of scopes) if (scope !== this.scopes.get(tab)) added.push(tab);
    this.scopes = scopes;
    return added;
  }

  async refresh(tab: string, announced = false) {
    if (this.unavailable || !this.scopes.has(tab)) return;
    const serial = ++this.serial;
    this.reads.set(tab, serial);
    const readAt = performance.now();
    try {
      const page = await this.send("consultation_view", { tab }) as ConsultationPage;
      if (this.reads.get(tab) !== serial || !page) return;
      this.missed.delete(tab);
      const old = this.pages.get(tab);
      const next = { page, readAt, problem: false, checking: false, stopId: undefined };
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
      this.update(tab, { page: undefined, problem: true, checking: false, stopId: old && knownStop(old) });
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

  async act(tab: string, id: string, action: OpinionAction) {
    const entry = this.pages.get(tab);
    const item = entry?.page?.requests.find(r => r.id === id);
    if (!entry || entry.cancelling) return;
    const cancel = action === "cancel";
    if (cancel) {
      const proposal = !entry.checking && item?.stage === "proposed";
      if (!proposal && knownStop(entry) !== id) return;
    } else if (!item || !canStart(entry, item, performance.now()) || (action === "retry") !== item.waiting) return;

    const key = cancel ? "cancelling" : "sending";
    this.update(tab, { [key]: id, reply: undefined });
    let reply: OpinionEntry["reply"];
    try {
      const value = await this.send("consultation_" + action, { id }) as Reply | undefined;
      if (value) reply = { id, value };
    } catch {
      reply = { id, value: { started: false, retry: false, cause: null, reason: "unknown" } };
    }
    if (this.pages.get(tab)?.[key] !== id) return;
    await this.refresh(tab);
    const current = this.pages.get(tab);
    if (current?.[key] !== id) return;
    const active = current.page?.requests.find(r => r.id === id);
    this.update(tab, { [key]: undefined, reply: active && (!active.running || cancel) ? reply : undefined });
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
