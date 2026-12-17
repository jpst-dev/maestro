import { describe, expect, it } from "vitest";
import { failOpening, openingSteps, setStep } from "./opening";

describe("etapas da aba que está abrindo", () => {
  it("Bug numa worktree nova: ME.PRO, worktree e Claude, todas esperando", () => {
    const o = openingSteps({ bug: "PF-1", worktree: "feature/PF-1" });
    expect(o.steps.map((s) => [s.key, s.state])).toEqual([
      ["mepro", "wait"],
      ["worktree", "wait"],
      ["claude", "wait"],
    ]);
    expect(o.steps[1].detail).toBe("feature/PF-1");
  });

  it("sem Bug e na pasta principal: só abre o Claude", () => {
    expect(openingSteps({ bug: null, worktree: null }).steps.map((s) => s.key)).toEqual(["claude"]);
  });

  it("muda uma etapa sem mexer nas outras", () => {
    const o = setStep(openingSteps({ bug: "PF-1", worktree: "feature/PF-1" }), "mepro", { state: "done", label: "Tarefa PF-2 pronta no ME.PRO" });
    expect(o.steps[0]).toMatchObject({ state: "done", label: "Tarefa PF-2 pronta no ME.PRO" });
    expect(o.steps[1].state).toBe("wait");
    // Etapa que não existe nesta aba: nada muda.
    expect(setStep(openingSteps({ bug: null, worktree: null }), "mepro", { state: "done" }).steps).toHaveLength(1);
  });

  it("o erro cai na etapa em andamento e fica guardado", () => {
    let o = openingSteps({ bug: "PF-1", worktree: "feature/PF-1" });
    o = setStep(setStep(o, "mepro", { state: "done" }), "worktree", { state: "run" });
    o = failOpening(o, "branch em uso");
    expect(o.steps.map((s) => s.state)).toEqual(["done", "error", "wait"]);
    expect(o.steps[1].detail).toBe("branch em uso");
    expect(o.error).toBe("branch em uso");
  });

  it("erro antes de qualquer etapa começar cai na primeira que falta", () => {
    const o = failOpening(openingSteps({ bug: "PF-1", worktree: null }), "sem token");
    expect(o.steps.map((s) => s.state)).toEqual(["error", "wait"]);
  });
});
