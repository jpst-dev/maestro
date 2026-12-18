import { describe, expect, it } from "vitest";
import { ago, endsInterrupted, glanceOf, hideRepeatedNow, railLabel, todoProgress } from "./glance";
import { applyActivity } from "./attention";
import type { TranscriptEntry } from "./chat";
import type { Session } from "../types";

const user = (content: TranscriptEntry["message"] extends infer M ? (M extends { content: infer C } ? C : never) : never): TranscriptEntry => ({ type: "user", message: { content } });
const todo = (statuses: string[]): TranscriptEntry => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id: "t", name: "TodoWrite", input: { todos: statuses.map((status, i) => ({ content: `t${i}`, status })) } }] },
});
const said = (text: string): TranscriptEntry => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const base: Session = { id: "s", projectId: "p", title: "Tarefa", status: "idle", branch: null, cwd: "/" };
const MIN = 60_000;

describe("todoProgress", () => {
  it("lê a última lista de tarefas", () => {
    expect(todoProgress([todo(["completed", "pending"]), said("ok"), todo(["completed", "completed", "in_progress"])])).toEqual({ done: 2, total: 3 });
  });
  it("sem lista devolve undefined", () => {
    expect(todoProgress([said("oi")])).toBeUndefined();
  });
});

describe("endsInterrupted", () => {
  it("Esc no meio do trabalho", () => {
    expect(endsInterrupted([said("vou rodar"), user("[Request interrupted by user]")])).toBe(true);
    expect(endsInterrupted([user([{ type: "text", text: "[Request interrupted by user for tool use]" }]), { type: "system", subtype: "x" }])).toBe(true);
  });
  it("o Claude respondeu depois, ou é só resultado de ferramenta", () => {
    expect(endsInterrupted([user("[Request interrupted by user]"), said("continuo")])).toBe(false);
    expect(endsInterrupted([user([{ type: "tool_result", tool_use_id: "t", content: "ok", is_error: false }])])).toBe(false);
    expect(endsInterrupted([user("corrige o bug")])).toBe(false);
  });
});

describe("ago", () => {
  it("formata", () => {
    expect(ago(0, 20_000)).toBe("agora");
    expect(ago(0, 6 * MIN)).toBe("6 min");
    expect(ago(0, 125 * MIN)).toBe("2 h");
    expect(ago(0, 30 * 60 * MIN)).toBe("ontem");
    expect(ago(0, 72 * 60 * MIN)).toBe("3 d");
  });
});

describe("glanceOf", () => {
  it("omite o tempo na lateral apenas quando todas as sessões repetem agora", () => {
    const first = { ...base, statusAt: 0 };
    const next = { ...base, id: "next", statusAt: 5000 };
    expect(hideRepeatedNow([first, next], MIN - 1)).toBe(true);
    expect(hideRepeatedNow([first, next], MIN)).toBe(false);
    expect(hideRepeatedNow([first], 1000)).toBe(false);
    expect(hideRepeatedNow([first, base], 1000)).toBe(false);
  });
  it("não esconde o tempo de espera nem o de trabalho quando só o status mudou há pouco", () => {
    const fresh = { ...base, statusAt: MIN };
    expect(hideRepeatedNow([fresh, { ...fresh, id: "a", status: "input", attentionAt: 0 }], MIN)).toBe(false);
    expect(hideRepeatedNow([fresh, { ...fresh, id: "b", status: "working", workingSince: 0 }], MIN)).toBe(false);
  });

  it("precisa de você: o que pede e há quanto tempo espera", () => {
    const g = glanceOf({ ...base, status: "input", tool: "Bash", attentionAt: 0 }, 6 * MIN);
    expect(g).toEqual({ detail: "Quer usar Bash", age: "6 min", tone: "attention" });
  });
  it("trabalhando: progresso e ferramenta", () => {
    const g = glanceOf({ ...base, status: "working", tool: "Bash", summary: "Corrige", todos: { done: 1, total: 3 }, workingSince: 0 }, 14 * MIN);
    expect(g).toEqual({ detail: "1/3 · Usando Bash", age: "14 min", tone: "neutral" });
  });
  it("parada não tem segunda linha", () => {
    expect(glanceOf({ ...base, statusAt: 0 }, 3 * MIN)).toEqual({ detail: null, age: "3 min", tone: "neutral" });
  });
  it("erro mostra a mensagem", () => {
    expect(glanceOf({ ...base, status: "error", error: "Limite de uso" }).detail).toBe("Limite de uso");
  });
});

describe("statusAt", () => {
  it("muda só quando o estado muda", () => {
    const p = { id: "s", status: "working" as const, summary: null, tool: null, subagents: 0, error: null };
    const a = applyActivity(base, p, false, 100);
    expect(a.statusAt).toBe(100);
    expect(applyActivity(a, { ...p, tool: "Read" }, false, 200).statusAt).toBe(100);
  });
});

describe("railLabel", () => {
  it("número do card, da chave no título ou iniciais", () => {
    expect(railLabel({ title: "Frete", card: { key: "PF-1234", url: "" } })).toBe("1234");
    expect(railLabel({ title: "feature/PI-6037", card: null })).toBe("6037");
    expect(railLabel({ title: "Paginação da API" })).toBe("PD");
    expect(railLabel({ title: "x", kind: "maestro" })).toBe("PDD");
  });
});
