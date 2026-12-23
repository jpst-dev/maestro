import { describe, expect, it } from "vitest";
import type { Session } from "../types";
import type { ChangeRequest, ChangeState } from "./board";
import { decisionQueue } from "./decisionQueue";
import { deliverySteps } from "./deliverySteps";
import type { MeproCard } from "./mepro";
import { isParked, taskState, type TaskState } from "./taskState";

const DAY = 86_400_000;
const NOW = 100 * DAY;
const s = (over: Partial<Session> = {}): Session => ({ id: "s", projectId: "p", title: "Tela", status: "idle", branch: "feature/x", cwd: "/x", ...over });
const cr = (over: Partial<ChangeRequest> = {}): ChangeState => ({
  cr: {
    provider: "gitlab", number: 7, title: "Tela", url: "https://gitlab.exemplo.dev/g/r/-/merge_requests/7", state: "open", draft: false, headSha: "a",
    ci: "none", ciUrl: null, conflict: false, conflictChecked: true, blocker: null, review: "none", approvedBy: [], comments: 0, threads: [],
    gitlab: { role: "self" }, ...over,
  } as ChangeRequest,
});
/** O estado como o App monta: a fila de Precisa de você e a linha do tempo da mesma aba. */
function state(session: Session, mr?: ChangeState, card?: MeproCard, qa = false): TaskState {
  const mrs: Record<string, ChangeState> = mr ? { s: mr } : {};
  return taskState({
    session,
    steps: deliverySteps({ session, state: mr, card, qa }),
    decision: decisionQueue({ sessions: [session], mrs, now: NOW })[0],
  });
}

describe("taskState", () => {
  it("diz o que o agente pediu, curto na lateral e inteiro no cartão", () => {
    expect(state(s({ status: "input", tool: "Bash" }))).toMatchObject({ situation: "you", tone: "attention", icon: "permission", label: "Quer rodar um comando", brief: "Pede autorização" });
    expect(state(s({ status: "input", tool: "AskUserQuestion" }))).toMatchObject({ icon: "question", label: "Fez uma pergunta", brief: "Fez uma pergunta" });
    expect(state(s({ status: "input" }))).toMatchObject({ icon: "question", label: "Claude aguarda resposta", brief: "Pede resposta" });
  });

  it("precisa de você só quando a fila de Precisa de você diz isso", () => {
    const commented = cr({ threads: [{ id: "1", lastNote: 1 }, { id: "2", lastNote: 2 }] as never });
    expect(state(s(), commented)).toMatchObject({ situation: "you", tone: "talk", icon: "comments", label: "2 comentários a resolver", brief: "2 comentários" });
    expect(state(s(), cr({ ci: "failed" }))).toMatchObject({ situation: "you", tone: "danger", brief: "CI falhou" });
    expect(state(s({ mepro: { back: "qa" } as never }), undefined, undefined, true)).toMatchObject({ situation: "you", brief: "Voltou do QA" });
    // Sem linha na fila, a mesma etapa vermelha não vira pendência sua.
    expect(taskState({ session: s(), steps: deliverySteps({ session: s(), state: commented, qa: false }) })).toMatchObject({ situation: "wait" });
  });

  it("mostra o agente andando, mesmo com o MR aberto", () => {
    expect(state(s({ status: "working" }), cr())).toMatchObject({ situation: "work", tone: "run", icon: "work", brief: "Trabalhando" });
    expect(state(s({ opening: { steps: [] } as never }))).toMatchObject({ situation: "work", brief: "Abrindo" });
  });

  it("separa o que falta só o merge do que espera alguém", () => {
    expect(state(s(), cr({ ci: "passed", review: "approved" }))).toMatchObject({ situation: "merge", tone: "success", icon: "merge", label: "Aprovada. Falta o merge", brief: "Falta o merge" });
    expect(state(s(), cr({ ci: "running" }))).toMatchObject({ situation: "wait", tone: "run", icon: "running", brief: "CI rodando" });
    expect(state(s(), cr({ ci: "passed" }))).toMatchObject({ situation: "wait", tone: "calm", icon: "review", brief: "Esperando revisão" });
    expect(state(s(), cr({ draft: true }))).toMatchObject({ situation: "wait", brief: "Rascunho" });
  });

  it("depois do merge espera o QA, e sem QA está concluída", () => {
    const merged = cr({ state: "merged" });
    expect(state(s(), merged, undefined, true)).toMatchObject({ situation: "wait", icon: "qa", brief: "Aguardando o QA" });
    expect(state(s(), merged)).toMatchObject({ situation: "idle", icon: "merged", tone: "calm", brief: "Concluída" });
  });

  it("agente parado sem MR diz como parou", () => {
    expect(state(s())).toMatchObject({ situation: "idle", icon: "ready", brief: "Pronta" });
    expect(state(s({ status: "paused" }))).toMatchObject({ situation: "idle", icon: "paused", brief: "Pausada" });
    expect(state(s({ status: "exited" }))).toMatchObject({ situation: "idle", icon: "exited", brief: "Encerrada" });
  });

  it("pasta sem git não tem etapas", () => {
    expect(taskState({ session: s({ branch: null }), steps: [] })).toMatchObject({ situation: "idle", brief: "Pronta" });
  });
});

describe("isParked", () => {
  const parked = (session: Session, mr?: ChangeState) => isParked(session, state(session, mr), NOW);
  it("é a tarefa sem mexer há 3 dias, sem nada andando nem pedindo você", () => {
    expect(parked(s({ status: "paused", statusAt: NOW - 3 * DAY }))).toBe(true);
    expect(parked(s({ status: "paused", statusAt: NOW - 2 * DAY }))).toBe(false);
    expect(parked(s({ statusAt: NOW - 4 * DAY }), cr({ ci: "running" }))).toBe(false);
    expect(parked(s({ status: "input", statusAt: NOW - 4 * DAY }))).toBe(false);
  });
  it("aba restaurada sem data conta como parada, aba nova não", () => {
    expect(parked(s({ status: "paused" }))).toBe(true);
    expect(parked(s())).toBe(false);
  });
});
