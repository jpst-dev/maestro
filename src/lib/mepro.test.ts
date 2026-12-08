import { describe, expect, it } from "vitest";
import { cardLine, IN_DEV, IN_REVIEW, meproKey, mrEvent, nextStatus, WAITING_BUILD, type MeproCard } from "./mepro";
import type { Session } from "../types";

const card = (status: string, statusCategoria: string): MeproCard => ({ key: "PI-1", titulo: "t", tipo: "Tarefa", status, statusCategoria, responsavelNome: "Ana", paiKey: null, macro: "PI", profundidade: "subtarefa", raizKey: null });

describe("mepro", () => {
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
