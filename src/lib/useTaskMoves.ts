import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ask, message } from "@tauri-apps/plugin-dialog";
import type { Session } from "../types";
import { categoryOf } from "./cardBoard";
import { crOf, sameReview, type ReviewLookup, type ChangeState } from "./board";
import { invoke } from "./diagnostics";
import { keepReads, writeCard, type KeptStore } from "./kept";
import { canWrite, forgetCards, scopeOf } from "./cardScope";
import {
  acceptedStatus, deferredMeproRead, meproKey, meproReadError, mrEvent, nextStatus, parentStatus, runDeployment, deploySaid,
  type Deployment, type MeproCard, type MeproEvent, type MeproFlow,
} from "./mepro";
import { canApplyTaskEffect, requiresMoveApproval, taskMrKey, type ReviewSource, type TaskOrigin } from "./reviewPoll";

import { taskPolicy } from "./ruleRuntime";
import { confirmScope, type RuleBook } from "./automationApi";

type Context = {
  book: RuleBook | undefined;
  /** Automações pausadas: só o clique da pessoa move um card. */
  held: boolean;
  connected: boolean;
  account: number;
  access: KeptStore;
  cardsAt: number;
  connection: number;
  source: ReviewSource;
  flow: MeproFlow;
  sessions: Session[];
  mrs: Record<string, ChangeState>;
  cards: Record<string, MeproCard>;
  /** Uma atualização visual vinda do PDD não dispara o ciclo automático. */
  batch: Record<string, MeproCard>;
  /** Meus cards, com ou sem tarefa aqui, e a conexão em que foram lidos. */
  mine: { cards: MeproCard[]; connection: number };
};
type Opening = { branch: string | null; origin: TaskOrigin; key: string };
type Check = () => Promise<boolean>;

function destinations(card: MeproCard, connection: number, polling = false) {
  return invoke<string[]>("mepro_transitions", { key: card.key, connection, expectedStatus: card.status, polling }).catch(() => null);
}

// O pai é outro card. Mesmo no automático, exige confirmação própria.
export async function moveParent(
  key: string, child: string, to: string, connection: number, valid: Check, current: () => boolean,
  cards: Context["cards"] = {}, polling = false, access?: KeptStore,
) {
  // O orçamento continua em até três leituras. Se faltar o pai no lote do quadro,
  // a pergunta é condicional e a consulta completa de filhas fica para depois do aceite.
  const cached = cards[key];
  const readChildren = (background = false) => invoke<MeproCard[]>("mepro_children", { key, connection, polling: background });
  let parent: MeproCard;
  let before: MeproCard[] | null;
  try {
    parent = cached ?? await invoke<MeproCard>("mepro_issue", { key, connection, polling });
    if (parent.key !== key || !parent.status) return;
    before = cached ? await readChildren(polling) : null;
  } catch (error) {
    if (polling && deferredMeproRead(error)) return "deferred";
    throw error;
  }
  const eligible = (list: MeproCard[]) => list.some(c => c.key === child && c.status === to) && parentStatus(parent, list, to) === to;
  if (before) {
    if (!eligible(before)) return "ineligible";
  } else {
    const siblings = Object.values(cards).filter(c => c.paiKey === key && c.key !== child);
    if (!parentStatus(parent, [...siblings, { status: to, statusCategoria: "in_progress" }], to)) return "ineligible";
  }
  if (!await valid()) return;
  const ok = await ask(`${child} passou para "${to}". Mover também o pai ${key} de "${parent.status}" para "${to}" se todas as tarefas já chegaram a essa etapa?`,
    { title: "ME.PRO", okLabel: "Mover", cancelLabel: "Agora não" });
  if (!ok || !await valid() || !(await destinations(parent, connection))?.includes(to) || !current()) return;
  const after = await readChildren().catch(() => null);
  if (!current()) return;
  if (!after || !eligible(after)) {
    await message(`O pai ${key} não foi movido. Não foi possível confirmar que todas as tarefas chegaram a "${to}".`, { title: "ME.PRO" });
    return;
  }
  await writeCard<string>("mepro_transition", { key, status: to, connection }, current)
    .catch(e => {
      if (!current()) return;
      if (access && meproReadError(e).denied) forgetCards(access, { key });
      return message(`Não deu para mover o card ${key}: ${e}`, { title: "ME.PRO", kind: "error" });
    });
}

/** Status que a pessoa escolheu na lista: a escolha já é o aceite. Rejeita com o motivo e nunca repete a mudança. */
export async function pickStatus(card: MeproCard, to: string, connection: number, current: () => boolean): Promise<string> {
  const targets = await destinations(card, connection);
  if (!targets) throw new Error("Não foi possível confirmar o status atual no ME.PRO.");
  if (!targets.includes(to)) throw new Error(`O card não aceita mais "${to}".`);
  if (!current()) throw new Error("O card mudou enquanto a lista estava aberta.");
  return writeCard<string>("mepro_transition", { key: card.key, status: to, connection }, current);
}

export function useTaskMoves(context: Context, setCards: Dispatch<SetStateAction<Context["cards"]>>, onMoved: (key: string, status: string, category: string) => void) {
  const latest = useRef(context);
  latest.current = context;
  const opening = useRef(new Map<string, Opening>());
  const pending = useRef(new Set<string>());
  const moved = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const deferredParents = useRef(new Map<string, () => void>());
  const checked = useRef(new Map<string, number>());
  // Só dispensa o aceite se esta sessão acompanhou o mesmo MR aberto para este card.
  const observedOpen = useRef(new Map<string, string>());
  // Só para mostrar a lista na hora: `pickStatus` confere os destinos no ME.PRO antes de mover.
  const listed = useRef(keepReads<string[] | null>(4 * 3_600_000));
  const [unconfirmed, setUnconfirmed] = useState<Record<string, string>>({});

  useEffect(() => {
    moved.current.clear();
    listed.current.clear();
    failed.current.clear();
    checked.current.clear();
    deferredParents.current.clear();
    opening.current.clear();
    observedOpen.current.clear();
    setUnconfirmed({});
  }, [context.account, context.source]);

  useEffect(() => {
    const pending = [...deferredParents.current.values()];
    deferredParents.current.clear();
    for (const retry of pending) retry();
  }, [context.cardsAt]);

  // A abertura é um evento único. Restaurar uma sessão não abre um card de novo.
  const opened = (s: Session, origin: TaskOrigin) => {
    const key = meproKey(s);
    const { connected, flow, book } = latest.current;
    if (connected && (flow !== "off" || book?.rules.some(r => r.trigger === "taskFlow" && r.mode === "ask")) && key && s.branch && origin !== "investigation") {
      opening.current.set(s.id, { key, origin, branch: s.branch });
    }
  };

  const move = useCallback(async (id: string, event: MeproEvent, origin: TaskOrigin, manual = false) => {
    const start = latest.current;
    if (!manual && start.held) return;
    const s = start.sessions.find(x => x.id === id);
    const key = s && meproKey(s);
    const card = key && start.cards[key];
    if (!s?.branch || s.opening || !key || !card || !start.connection || !start.connected || s.kind) return;
    const epoch = scopeOf(start.access).epoch;
    if (!canWrite(start.access, key, epoch)) return;
    const next = nextStatus(card, event);
    const state = start.mrs[id];
    if (!next || !canApplyTaskEffect(origin, state, event, start.source.connected)) return;
    const cr = crOf(state);
    const policy = taskPolicy(start.book, s, cr?.gitlab, card.status ?? undefined);
    const custom = !manual && policy.kind === "ask" ? policy.rule : undefined;
    if (!manual && !custom && (policy.kind !== "legacy" || start.flow === "off")) return;
    const mrKey = taskMrKey(s, state);
    const sawOpen = !!mrKey && observedOpen.current.get(id) === mrKey;
    const inherited = cr?.provider === "gitlab" && cr.state === "merged" && !sawOpen;
    const askFirst = !!custom || !manual && (event === "deployed" || requiresMoveApproval(start.flow, origin, state, event, sawOpen));
    const op = JSON.stringify([key, event, mrKey]);
    if (pending.current.has(key) || (!manual && (moved.current.has(op) || failed.current.has(op)))) return;
    const valid = (status = card.status) => {
      const now = latest.current;
      const session = now.sessions.find(x => x.id === id);
      const current = now.cards[key];
      return canWrite(start.access, key, epoch) && (manual || (now.book === start.book && !now.held)) && now.connected && now.account === start.account && now.connection === start.connection && now.source === start.source && now.flow === start.flow &&
        session?.branch === s.branch && session.cwd === s.cwd && session.projectId === s.projectId && !session.kind && !session.opening &&
        session.restarts === s.restarts && meproKey(session) === key && current?.key === key &&
        current.status === status && current.paiKey === card.paiKey && current.profundidade === card.profundidade &&
        canApplyTaskEffect(origin, now.mrs[id], event, now.source.connected) && sameReview(cr, crOf(now.mrs[id]));
    };
    const verify = async (status = card.status) => {
      if (!valid(status)) return false;
      try {
        if (await invoke("git_branch", { path: s.cwd }) !== s.branch) return false;
        if (start.source.connected) {
          const { githubUrl, gitlabUrl } = start.source;
          const fresh = await invoke<ReviewLookup>("review_status", { path: s.cwd, branch: s.branch, githubUrl, gitlabUrl });
          if ("unsupported" in fresh) return !!state && "unsupported" in state && valid(status);
          if (!sameReview(cr, fresh.cr) || (state && "unsupported" in state)) return false;
        }
        return valid(status);
      } catch {
        return false;
      }
    };
    const approve = async (to: string, seen = "") => {
      if (!await verify()) return false;
      const why = inherited
        ? `O Maestro encontrou o MR !${cr.number} já mergeado na branch ${s.branch}. Confirme que ele corresponde ao card ${key}.${seen && ` ${seen}`}`
        : {
        open: origin === "reused" && !cr
          ? `Você reutilizou a branch ${s.branch} sem MR. A autoria não foi confirmada. Card ${key}${card.responsavelNome ? " de " + card.responsavelNome : ""}.`
          : `Você abriu uma aba para o card ${key}.`,
        review: `O MR do card ${key} está aberto para revisão.`,
        merged: `O MR do card ${key} foi mergeado.`, deployed: seen,
      }[event];
      const ok = await ask(`${custom ? custom.name + " · " : ""}${why} Mover de "${card.status}" para "${to}" no ME.PRO?`,
        { title: "ME.PRO", okLabel: "Mover", cancelLabel: "Agora não" }).catch(() => false);
      if (!ok && valid()) moved.current.add(op);
      return ok && valid();
    };
    const allowed = async () => await verify() ? destinations(card, start.connection, !manual && !askFirst) : null;
    const submit = async (to: string) => {
      if (!valid()) return;
      try {
        if (custom && (!start.book || !await confirmScope(start.book, custom, s.projectId) || !await verify())) {
          if (valid()) {
            failed.current.add(op);
            void message("O card não foi movido. Confira a conta e o projeto em Automações.", { title: "ME.PRO" });
          }
          return;
        }
        const status = await writeCard<string>("mepro_transition", { key, status: to, connection: start.connection, automatic: !manual }, () => canWrite(start.access, key, epoch));
        if (!valid() || status !== to) return;
        moved.current.add(op);
        failed.current.delete(op);
        setCards(prev => ({ ...prev, [key]: { ...card, status, statusCategoria: "in_progress" } }));
        onMoved(key, status, "in_progress");
        const parent = card.paiKey;
        if (parent && start.flow !== "off") {
          // Repete apenas a leitura anterior à pergunta, nunca o efeito no card filho.
          const checkParent = async () => {
            const current = () => valid(status) && canWrite(start.access, parent, epoch);
            // O React ainda vai aplicar o status do filho. A conferência dele vem depois da leitura.
            if (!canWrite(start.access, parent, epoch)) return;
            const result = await moveParent(parent, key, status, start.connection, () => verify(status), current,
              latest.current.cards, !manual && !askFirst, start.access);
            if (result === "deferred" && latest.current.account === start.account && latest.current.source === start.source) {
              deferredParents.current.set(key, () => {
                if (valid(status)) void checkParent().catch(() => {});
              });
            }
          };
          void checkParent().catch(() => {});
        }
      } catch (error) {
        if (!valid()) return;
        if (meproReadError(error).denied) forgetCards(start.access, { key });
        failed.current.add(op);
        void message(`Não deu para mover o card ${key}: ${error}`, { title: "ME.PRO", kind: "error" }).catch(() => {});
      }
    };

    pending.current.add(key);
    try {
      if (event === "deployed") {
        const expected = cr?.gitlab;
        if (!expected || Date.now() - (checked.current.get(key) ?? 0) < 120_000) return;
        checked.current.set(key, Date.now());
        const proof = await invoke<Deployment>("mepro_deployed", { key, expected, connection: start.connection }).catch((): Deployment => ({ state: "unknown" }));
        if (!valid()) return;
        const reported = proof.state === "reported" ? proof : null;
        setUnconfirmed(prev => ({ ...prev, [id]: reported ? "" : JSON.stringify([key, expected]) }));
        await runDeployment(card, custom ? "ask" : start.flow, proof, {
          valid, approve: () => approve(next, reported ? deploySaid(reported) : ""), allowed, move: () => submit(next),
        });
      } else {
        if (askFirst && !await approve(next)) return;
        const targets = await allowed();
        const to = targets?.length ? acceptedStatus(next, targets) : null;
        if (!to || !valid()) return;
        if (askFirst && to !== next && !await approve(to)) return;
        await submit(to);
      }
    } finally {
      pending.current.delete(key);
    }
  }, [setCards, onMoved]);

  const { connected, account, flow, mrs, batch, sessions } = context;
  const taskKey = JSON.stringify(sessions.map(s => [s.id, s.branch, meproKey(s), !!s.opening]));
  useEffect(() => {
    const cards = latest.current.cards;
    for (const id of observedOpen.current.keys()) {
      if (!sessions.some(s => s.id === id)) observedOpen.current.delete(id);
    }
    if (!connected || !context.book || (flow === "off" && !context.book.rules.some(r => r.trigger === "taskFlow" && r.mode === "ask"))) return;
    for (const s of sessions) {
      const key = meproKey(s);
      const first = opening.current.get(s.id);
      if (first && (first.key !== key || first.branch !== s.branch)) opening.current.delete(s.id);
      const state = mrs[s.id];
      const cr = crOf(state);
      const mrKey = taskMrKey(s, state);
      if (!s.kind && !s.opening && key && mrKey && cr?.state === "open") observedOpen.current.set(s.id, mrKey);
      else if (observedOpen.current.get(s.id) !== mrKey || cr?.state !== "merged") observedOpen.current.delete(s.id);
      if (context.held || !key || !cards[key] || s.kind || s.opening) continue;
      const event = mrEvent(cr);
      if (opening.current.has(s.id) && first && ((first.origin === "new" && (!context.source.connected || (state && "unsupported" in state))) || (state && "cr" in state))) {
        opening.current.delete(s.id);
        if (!event) void move(s.id, "open", first.origin);
      }
      if (event) void move(s.id, event, "reused");
      if (event === "merged" && nextStatus(cards[key], "deployed")) void move(s.id, "deployed", "reused");
    }
  // `cardsAt`: a conferência do deploy se repete a cada ciclo, mesmo sem mudança nos cards.
  }, [connected, account, flow, context.book, context.held, context.cardsAt, mrs, batch, taskKey, move]);

  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const linked = (now: Context) => now.connection || now.mine.connection;
  const cardIn = (now: Context, key: string) => now.cards[key] ?? now.mine.cards.find(c => c.key === key);
  /** Só vale enquanto a conta e o card forem os que estavam na tela. */
  const sameCard = (start: Context, card: MeproCard) => () => {
    const now = latest.current;
    const seen = cardIn(now, card.key);
    return now.connected && now.account === start.account && linked(now) === linked(start) && seen?.status === card.status && seen.paiKey === card.paiKey;
  };
  /** Muda o status do card, com ou sem tarefa aqui. Diz se o ME.PRO confirmou. */
  const setStatus = async (key: string, to: string): Promise<boolean> => {
    const start = latest.current;
    const connection = linked(start);
    const card = cardIn(start, key);
    const epoch = scopeOf(start.access).epoch;
    const allowed = () => canWrite(start.access, key, epoch);
    if (!card || !start.connected || !connection || !allowed() || pending.current.has(key)) return false;
    pending.current.add(key);
    try {
      const same = sameCard(start, card);
      const status = await pickStatus(card, to, connection, () => allowed() && same());
      if (!allowed() || !same()) return false;
      const category = categoryOf(status);
      setCards(prev => (prev[key] === card ? { ...prev, [key]: { ...card, status, statusCategoria: category } } : prev));
      onMoved(key, status, category);
      if (card.paiKey && start.flow !== "off") {
        const parent = card.paiKey;
        const valid = () => { const now = latest.current; return allowed() && canWrite(start.access, parent, epoch) && now.account === start.account && linked(now) === connection && cardIn(now, key)?.status === status; };
        if (canWrite(start.access, parent, epoch)) void moveParent(parent, key, status, connection, async () => valid(), valid, latest.current.cards, false, start.access).catch(() => {});
      }
      return true;
    } catch (error) {
      if (!allowed()) return false;
      if (meproReadError(error).denied) forgetCards(start.access, { key });
      listed.current.clear();
      void message(`O card ${key} não foi movido. ${reason(error)}`, { title: "ME.PRO", kind: "error" }).catch(() => {});
      return false;
    } finally {
      pending.current.delete(key);
    }
  };
  /** O Bug ou a história, quando todas as tarefas já avançaram: confere as filhas e pergunta antes. */
  const moveUp = async (parent: string, child: string, to: string) => {
    const start = latest.current;
    const epoch = scopeOf(start.access).epoch;
    const allowed = () => canWrite(start.access, parent, epoch) && canWrite(start.access, child, epoch);
    if (!start.connected || !linked(start) || !allowed() || pending.current.has(parent)) return;
    pending.current.add(parent);
    const same = () => { const now = latest.current; return allowed() && now.connected && now.account === start.account && linked(now) === linked(start); };
    try {
      if (await moveParent(parent, child, to, linked(start), async () => same(), same, start.cards, false, start.access) === "ineligible") {
        await message(`O ${parent} não foi movido: nem todas as tarefas dele chegaram a "${to}".`, { title: "ME.PRO" });
      }
    } catch (error) {
      void message(`O ${parent} não foi movido. ${reason(error)}`, { title: "ME.PRO", kind: "error" }).catch(() => {});
    } finally {
      pending.current.delete(parent);
    }
  };

  return {
    opened,
    unconfirmed,
    setStatus,
    moveUp,
    /** Status que o card aceita; `null` se não deu para confirmar. */
    statuses: (card: MeproCard) => {
      const connection = linked(latest.current);
      return listed.current.get(JSON.stringify([connection, card.key, card.status]), () => destinations(card, connection));
    },
    /** A pessoa pediu para atualizar. */
    forgetStatuses: () => listed.current.clear(),
    manualMove: (id: string, event: MeproEvent) => void move(id, event, "reused", true),
  };
}
