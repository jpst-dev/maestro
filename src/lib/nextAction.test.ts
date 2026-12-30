import { describe, expect, it } from "vitest";
import type { Step } from "./deliverySteps";
import { nextAction } from "./nextAction";

const steps = (over: Partial<Record<Step["id"], Partial<Step>>> = {}): Step[] =>
  (["code", "mr", "ci", "review", "merge"] as const).map((id) => ({ id, label: id, state: "todo", ...over[id] }));
const base = { status: "idle" as const, onAgent: true, onOpinion: false, changesVisible: false, steps: steps(), provider: null, changes: 0, canShip: true, canArchive: false, request: "MR" as const };

describe("ação sugerida da tarefa", () => {
  it("opens the opinion from another tab while work continues", () => {
    const pending = { ...base, opinion: true, status: "working" as const };
    expect(nextAction(pending)).toEqual({ id: "opinion", label: "Ver pedido de opinião", urgent: true });
    expect(nextAction({ ...pending, onOpinion: true, onAgent: false })).toBeNull();
  });
  it("leva ao pedido do agente quando a pessoa está em outra aba", () => {
    expect(nextAction({ ...base, status: "input", changesVisible: true, onAgent: false })).toMatchObject({ id: "agent", label: "Responder", urgent: true });
    expect(nextAction({ ...base, status: "input", onAgent: true, changesVisible: true })).toBeNull();
    expect(nextAction({ ...base, status: "input", onAgent: true })).toBeNull();
    expect(nextAction({ ...base, status: "input", onAgent: false })).toMatchObject({ id: "agent" });
    expect(nextAction({ ...base, status: "error", onAgent: false })).toMatchObject({ id: "agent", label: "Ver o erro" });
  });
  it("não sugere nada enquanto o agente trabalha", () => {
    expect(nextAction({ ...base, status: "working", changesVisible: true, onAgent: false, changes: 3, steps: steps({ review: { state: "you", tone: "talk" } }) })).toBeNull();
  });
  it("mostra comentários, CI e conflito do MR", () => {
    expect(nextAction({ ...base, steps: steps({ review: { state: "you", tone: "talk" } }) })).toMatchObject({ id: "review", label: "Ver comentários" });
    expect(nextAction({ ...base, steps: steps({ ci: { state: "you" } }) })).toMatchObject({ id: "review", label: "Ver o erro" });
    expect(nextAction({ ...base, steps: steps({ merge: { state: "you", hint: "Conflito" } }) })).toMatchObject({ id: "review", label: "Ver conflito" });
  });
  it("com mais de um motivo, segue a ordem da fila Precisa de você", () => {
    const you = { state: "you" as const };
    const label = (over: Parameters<typeof steps>[0]) => nextAction({ ...base, steps: [...steps(over), ...("qa" in over! ? [{ id: "qa" as const, label: "QA", ...you }] : [])] })?.label;
    expect(label({ ci: you, review: you, merge: you, qa: you })).toBe("Ver retorno");
    expect(label({ ci: you, review: you, merge: you })).toBe("Ver comentários");
    expect(label({ ci: you, merge: you })).toBe("Ver conflito");
    expect(label({ ci: you })).toBe("Ver o erro");
  });
  it("com tudo aprovado, o merge é feito no GitLab ou no GitHub", () => {
    expect(nextAction({ ...base, provider: "gitlab", steps: steps({ merge: { state: "now" } }) })).toMatchObject({ id: "merge", label: "Fazer merge no GitLab" });
    expect(nextAction({ ...base, provider: "github", steps: steps({ merge: { state: "now" } }) })).toMatchObject({ label: "Fazer merge no GitHub" });
  });
  it("sem MR e com arquivos alterados, convida a revisar", () => {
    expect(nextAction({ ...base, changes: 2 })).toMatchObject({ id: "changes", label: "Revisar e abrir MR" });
    expect(nextAction({ ...base, changes: 2, changesVisible: true, onAgent: false })).toBeNull();
    expect(nextAction({ ...base, changes: 2, canShip: false })).toBeNull();
    expect(nextAction({ ...base, changes: 0 })).toBeNull();
  });
  it("com o MR no ar, novas alterações pedem o envio", () => {
    expect(nextAction({ ...base, changes: 2, provider: "github", steps: steps({ mr: { state: "done" }, review: { state: "now" } }) })).toMatchObject({ id: "changes", label: "Revisar e enviar" });
  });
  it("depois do merge, oferece arquivar", () => {
    expect(nextAction({ ...base, canArchive: true })).toMatchObject({ id: "archive", label: "Arquivar e limpar" });
  });
});
