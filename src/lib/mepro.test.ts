import { describe, expect, it, vi } from "vitest";
import { meproReadError, currentReturn, deploySaid, runDeployment, acceptedStatus, backKey, cardLine, evidencePrompt, parentStatus, READY_TESTING, trackCard, CODE_REVIEW, IN_DEV, IN_REVIEW, meproKey, mrEvent, nextStatus, WAITING_BUILD, type MeproCard } from "./mepro";
import type { Session } from "../types";

const card = (status: string, statusCategoria: string, macro = "PI", profundidade: string | null = "subtarefa"): MeproCard => ({ key: `${macro}-1`, titulo: "t", tipo: "Tarefa", status, statusCategoria, responsavelNome: "Ana", paiKey: null, macro, profundidade, raizKey: null });

describe("mepro", () => {
  it("only sends a return confirmed in the current account and session", () => {
    const back = card("Return QA", "in_progress");
    const session = { branch: "fix/PI-1", mepro: trackCard(undefined, back) };
    const cards = { "PI-1": back };
    expect(currentReturn(session, cards)).toBe(true);
    expect(currentReturn(session, {})).toBe(false);
    expect(currentReturn(session, { "PI-1": { ...back, status: "QA" } })).toBe(false);
    expect(currentReturn({ ...session, branch: "fix/PI-2" }, cards)).toBe(false);
    expect(currentReturn({ ...session, mepro: undefined }, cards)).toBe(false);
  });

  it("abrir a aba tira o card de To Do", () => {
    expect(nextStatus(card("To Do", "todo"), "open")).toBe(IN_DEV);
    expect(nextStatus(card(IN_DEV, "in_progress"), "open")).toBeNull();
    expect(nextStatus(undefined, "open")).toBeNull();
  });

  it("mergear leva a Waiting for Build, sem voltar quem já passou", () => {
    expect(nextStatus(card(IN_DEV, "in_progress"), "merged")).toBe(WAITING_BUILD);
    expect(nextStatus(card("To Do", "todo"), "merged")).toBe(WAITING_BUILD);
    expect(nextStatus(card(WAITING_BUILD, "in_progress"), "merged")).toBeNull();
    expect(nextStatus(card("QA", "in_progress"), "merged")).toBeNull();
    expect(nextStatus(card("Concluído", "done"), "merged")).toBeNull();
  });

  it("MR aberto leva a Revisão de Código; rascunho não conta", () => {
    expect(mrEvent({ state: "open", draft: false })).toBe("review");
    expect(mrEvent({ state: "open", draft: true })).toBeNull();
    expect(mrEvent({ state: "merged", draft: false })).toBe("merged");
    expect(mrEvent(null)).toBeNull();
    expect(nextStatus(card(IN_DEV, "in_progress"), "review")).toBe(IN_REVIEW);
    expect(nextStatus(card("To Do", "todo"), "review")).toBe(IN_REVIEW);
    expect(nextStatus(card(IN_REVIEW, "in_progress"), "review")).toBeNull();
    expect(nextStatus(card("QA", "in_progress"), "review")).toBeNull();
    expect(nextStatus(card(IN_REVIEW, "in_progress"), "merged")).toBe(WAITING_BUILD);
  });

  it("PD e PF partem de Tarefas pendentes e revisam em Code Review", () => {
    for (const macro of ["PD", "PF"]) {
      expect(nextStatus(card("Tarefas pendentes", "todo", macro, "tarefa"), "open")).toBe(IN_DEV);
      expect(nextStatus(card("Ready for Development", "todo", macro, "tarefa"), "open")).toBe(IN_DEV);
      expect(nextStatus(card(IN_DEV, "in_progress", macro, "tarefa"), "review")).toBe(CODE_REVIEW);
      expect(nextStatus(card(CODE_REVIEW, "in_progress", macro, "tarefa"), "review")).toBeNull();
      expect(nextStatus(card(CODE_REVIEW, "in_progress", macro, "tarefa"), "merged")).toBe(WAITING_BUILD);
    }
    expect(nextStatus(card("Em Andamento", "in_progress", "TASK", null), "review")).toBe(IN_REVIEW);
  });

  it("nunca mexe em card com o QA, o suporte ou fechado", () => {
    for (const status of ["Return QA", "Devolvido Solicitante", "Devolução N2", "LIBERADO EM STG", "Preparation For Production"]) {
      for (const event of ["open", "review", "merged"] as const) {
        // Devolvido Solicitante é "a fazer" no ME.PRO, e mesmo assim não sai do lugar.
        expect(nextStatus(card(status, status === "Devolvido Solicitante" ? "todo" : "in_progress", "PF", "tarefa"), event)).toBeNull();
      }
    }
    expect(nextStatus(card("Concluído", "done", "PF", "tarefa"), "open")).toBeNull();
  });

  it("CP e níveis de produto não têm fluxo de dev", () => {
    expect(nextStatus(card("A Iniciar", "todo", "CP", "tarefa"), "open")).toBeNull();
    expect(nextStatus(card("Backlog de Produtos", "todo", "PI", "iniciativa"), "open")).toBeNull();
    expect(nextStatus(card("Backlog de Produtos", "todo", "PI", null), "open")).toBeNull();
    expect(nextStatus(card("Planejamento", "todo", "PD", "subprojeto"), "open")).toBeNull();
    expect(nextStatus(card("To Do", "todo", "TASK", null), "open")).toBe(IN_DEV);
  });

  it("confere o destino com o que o card aceita", () => {
    expect(acceptedStatus(IN_DEV, null)).toBe(IN_DEV);
    expect(acceptedStatus(IN_DEV, [])).toBe(IN_DEV);
    expect(acceptedStatus(IN_REVIEW, [IN_DEV, CODE_REVIEW])).toBe(CODE_REVIEW);
    expect(acceptedStatus(CODE_REVIEW, [IN_DEV, IN_REVIEW])).toBe(IN_REVIEW);
    expect(acceptedStatus(CODE_REVIEW, [IN_DEV, CODE_REVIEW, IN_REVIEW])).toBe(CODE_REVIEW);
    expect(acceptedStatus(IN_DEV, ["A Iniciar", "Concluído"])).toBeNull();
  });

  it("aba maestro não tem chave para mover status", () => {
    expect(meproKey({ card: { key: "PI-5877", url: "" }, branch: null, kind: "maestro" })).toBeNull();
  });

  it("chave só de cards do ME.PRO", () => {
    expect(meproKey({ card: { key: "PI-1", url: "" } } as Session)).toBe("PI-1");
    expect(meproKey({ card: { key: "AB-1", url: "", tracker: "jira" } } as Session)).toBeNull();
    expect(meproKey({ card: null, branch: "feature/PI-6037" })).toBe("PI-6037");
    expect(meproKey({ card: null, branch: "PD-10-login" })).toBe("PD-10");
    expect(meproKey({ card: null, branch: "develop" })).toBeNull();
    expect(meproKey({ card: { key: "PI-1", url: "" }, branch: "feature/PD-9" })).toBe("PI-1");
    expect(cardLine(card(IN_DEV, "in_progress"))).toBe("In Development · Ana");
  });
});

describe("volta do card", () => {
  const c = (status: string, statusCategoria: string, key = "PF-1") => ({ key, status, statusCategoria });

  it("Return QA marca a volta e conta cada reprovação", () => {
    let t = trackCard(undefined, c("Ready for Testing", "in_progress"));
    expect(t).toMatchObject({ returns: 0, back: null });
    t = trackCard(t, c("Return QA", "in_progress"));
    expect(t).toMatchObject({ returns: 1, back: "qa" });
    expect(backKey(t)).toBe("mepro:PF-1:1");
    // Mesmo status: nada muda (nem a referência).
    expect(trackCard(t, c("Return QA", "in_progress"))).toBe(t);
    t = trackCard(t, c("In Development", "in_progress"));
    expect(t).toMatchObject({ returns: 1, back: null });
    t = trackCard(trackCard(t, c("Ready for Testing", "in_progress")), c("Return QA", "in_progress"));
    expect(backKey(t)).toBe("mepro:PF-1:2");
  });

  it("card concluído que volta a pendente é reaberto", () => {
    const t = trackCard(trackCard(undefined, c("Concluído", "done")), c("Tarefas pendentes", "todo"));
    expect(t).toMatchObject({ back: "reopened", returns: 1 });
    expect(trackCard(undefined, c("Tarefas pendentes", "todo")).back).toBeNull();
  });

  it("já em Return QA na primeira leitura também avisa; trocar de card zera", () => {
    expect(trackCard(undefined, c("Return QA", "in_progress")).back).toBe("qa");
    const t = trackCard(trackCard(undefined, c("Return QA", "in_progress")), c("Concluído", "done", "PF-2"));
    expect(t).toMatchObject({ key: "PF-2", returns: 0, back: null });
  });
});

describe("deploy no trunk e pai junto", () => {
  it("deploy no trunk leva a Ready for Testing, sem voltar quem já passou", () => {
    expect(nextStatus(card(WAITING_BUILD, "in_progress", "PF", "tarefa"), "deployed")).toBe(READY_TESTING);
    expect(nextStatus(card(IN_DEV, "in_progress", "PD", "subtarefa"), "deployed")).toBeNull();
    expect(nextStatus(card(WAITING_BUILD, "in_progress", "PF", "historia"), "deployed")).toBeNull();
    expect(nextStatus(card(READY_TESTING, "in_progress", "PF", "tarefa"), "deployed")).toBeNull();
    expect(nextStatus(card("Return QA", "in_progress", "PF", "tarefa"), "deployed")).toBeNull();
    // Merge continua levando a Waiting for Build, e não passa dele.
    expect(nextStatus(card(WAITING_BUILD, "in_progress", "PF", "tarefa"), "merged")).toBeNull();
  });

  it("o pai vai junto quando todas as filhas chegaram", () => {
    const bug = card(IN_DEV, "in_progress", "PF", null);
    const kid = (status: string, cat = "in_progress") => ({ status, statusCategoria: cat });
    expect(parentStatus(bug, [kid(READY_TESTING)], READY_TESTING)).toBe(READY_TESTING);
    expect(parentStatus(bug, [kid(READY_TESTING), kid("Concluído", "done"), kid("Cancelado", "done")], READY_TESTING)).toBe(READY_TESTING);
    expect(parentStatus(bug, [kid(READY_TESTING), kid(IN_DEV)], READY_TESTING)).toBeNull();
    expect(parentStatus(bug, [kid("Cancelado", "done")], READY_TESTING)).toBeNull();
    // Nunca volta o pai, nem mexe nele com o QA.
    expect(parentStatus(card("Preparação para QA", "in_progress", "PF", null), [kid(READY_TESTING)], READY_TESTING)).toBeNull();
    expect(parentStatus(card("Return QA", "in_progress", "PF", null), [kid(READY_TESTING)], READY_TESTING)).toBeNull();
    expect(parentStatus(card("Tarefas pendentes", "todo", "PD", "tarefa"), [kid(IN_DEV)], IN_DEV)).toBe(IN_DEV);
    // Iniciativa do PI não é pai que anda junto.
    expect(parentStatus(card("Desenvolvimento", "in_progress", "PI", "iniciativa"), [kid(READY_TESTING)], READY_TESTING)).toBeNull();
    expect(parentStatus(undefined, [kid(READY_TESTING)], READY_TESTING)).toBeNull();
  });
});

describe("evidência para o QA", () => {
  it("pede o formato do time e o envio só depois do ok", () => {
    const p = evidencePrompt("PF-9", "meweb");
    expect(p).toContain("*Evidência de teste – PF-9 (meweb)*");
    expect(p).toContain("mepro_comment");
    expect(p).toContain("Não invente dado de teste");
  });
});

describe("deployment gate", () => {
  const waiting = card(WAITING_BUILD, "in_progress");
  const reported = { state: "reported", title: "TeamCity/app #9 → trunk", at: "2026-12-14T14:00:00Z" } as const;
  it("sempre pergunta, mesmo no Mover sozinho, e só com o deploy à vista", async () => {
    for (const flow of ["ask", "auto", "off"] as const) {
      for (const proof of [{ state: "waiting" }, { state: "unknown" }, reported] as const) {
        const approve = vi.fn(async () => true);
        const move = vi.fn(async () => {});
        await runDeployment(waiting, flow, proof, { valid: () => true, approve, allowed: async () => [READY_TESTING], move });
        const times = proof.state === "reported" && flow !== "off" ? 1 : 0;
        expect(move).toHaveBeenCalledTimes(times);
        expect(approve).toHaveBeenCalledTimes(times);
      }
    }
  });
  it("não move sem o aceite, sem o destino ou se algo mudou enquanto perguntava", async () => {
    const move = vi.fn(async () => {});
    await runDeployment(waiting, "auto", reported, { valid: () => true, allowed: async () => [READY_TESTING], approve: async () => false, move });
    for (const targets of [null, [], [IN_DEV]])
      await runDeployment(waiting, "auto", reported, { valid: () => true, allowed: async () => targets, approve: async () => true, move });
    let current = true;
    await runDeployment(waiting, "ask", reported, { valid: () => current, allowed: async () => [READY_TESTING], approve: async () => { current = false; return true; }, move });
    expect(move).not.toHaveBeenCalled();
  });
  it("mostra qual deploy viu, para a pessoa conferir", () => {
    expect(deploySaid(reported)).toMatch(/^O ME\.PRO mostra o deploy "TeamCity\/app #9 → trunk" em \d\d\/\d\d\/\d+,? \d\d:\d\d, depois do merge\.$/);
    expect(deploySaid({ ...reported, title: "" })).toMatch(/^O ME\.PRO mostra um deploy no trunk em /);
  });
});

it("distinguishes access loss from a failed refresh without leaking server messages", () => {
  for (const error of ["Token do ME.PRO inválido ou vencido", "Sem acesso ao ME.PRO (403)", "Conecte o ME.PRO nas Configurações", "A conexão com o ME.PRO mudou. Atualize o quadro."]) {
    expect(meproReadError(error).denied).toBe(true);
  }
  expect(meproReadError("untrusted detail").denied).toBe(false);
  expect(meproReadError("untrusted detail").text).not.toContain("untrusted");
  expect(meproReadError("MEPRO_READ_DEFERRED")).toMatchObject({ denied: false, deferred: true });
  expect(meproReadError("Leitura incompleta").deferred).toBe(false);
});
