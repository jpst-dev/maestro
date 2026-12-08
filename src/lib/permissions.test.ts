import { describe, expect, test } from "vitest";
import { appendTranscript, transcriptItems } from "./chatStore";
import {
  addRequest,
  allowDecision,
  allowSessionDecision,
  answerDecision,
  answersFor,
  approvalTitle,
  closeRequest,
  denyDecision,
  isRecommended,
  openRequests,
  planApproveDecision,
  planReviseDecision,
  receiptMap,
  receiptText,
  ruleText,
  sameCall,
  settle,
  type PermissionRequest,
} from "./permissions";

const req = (id: number, session: string, toolName = "Bash", toolInput: Record<string, unknown> = { command: "dotnet test" }): PermissionRequest => ({
  id,
  session,
  toolName,
  toolInput,
  suggestions: null,
});
const use = (id: string, input: Record<string, unknown>, name = "Bash") => ({ type: "assistant" as const, uuid: `a-${id}`, message: { content: [{ type: "tool_use" as const, id, name, input }] } });
const result = (id: string) => ({ type: "user" as const, uuid: `r-${id}`, message: { content: [{ type: "tool_result" as const, tool_use_id: id, content: "ok", is_error: false }] } });

describe("decisões", () => {
  test("montam o que o hook espera", () => {
    expect(allowDecision()).toEqual({ behavior: "allow" });
    expect(denyDecision("  ")).toEqual({ behavior: "deny", interrupt: true });
    expect(denyDecision(" use o pnpm ")).toEqual({ behavior: "deny", message: "use o pnpm" });
    expect(allowSessionDecision([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }], behavior: "allow", destination: "localSettings" }])).toEqual({
      behavior: "allow",
      updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }], behavior: "allow", destination: "session" }],
    });
    expect(planApproveDecision("acceptEdits")).toEqual({ behavior: "allow", updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
    expect(planReviseDecision("")).toEqual({ behavior: "deny", message: "Ainda não aprovado: continue planejando." });
    expect(planReviseDecision(" corta o passo 2 ")).toEqual({ behavior: "deny", message: "corta o passo 2" });
    expect(answerDecision({ questions: [] }, { "Cor?": "Azul" })).toEqual({ behavior: "allow", updatedInput: { questions: [], answers: { "Cor?": "Azul" } } });
  });

  test("marca de cada decisão", () => {
    expect(receiptText(allowDecision())).toBe("permitido por você");
    expect(receiptText(allowSessionDecision([]))).toBe("permitido nesta sessão");
    expect(receiptText(denyDecision("use o pnpm"))).toBe("recusado: use o pnpm");
    expect(receiptText(denyDecision(""))).toBe("recusado");
  });
});

describe("textos", () => {
  test("títulos e regras", () => {
    expect(approvalTitle(req(1, "x"), "C:/r")).toBe("Rodar este comando?");
    expect(approvalTitle(req(1, "x", "Write", { file_path: "C:/r/a.txt" }), "C:/r")).toBe("Criar este arquivo?");
    expect(approvalTitle(req(1, "x", "Edit", { file_path: "C:/r/a.txt" }), "C:/r")).toBe("Editar este arquivo?");
    expect(approvalTitle(req(1, "x", "Foo", {}), "C:/r")).toBe("Usar Foo?");
    expect(ruleText([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git commit:*" }, { toolName: "Read" }] }])).toBe("Bash(git commit:*), Read");
    expect(isRecommended("Azul (Recommended)")).toBe(true);
    expect(isRecommended("Azul (recomendado)")).toBe(true);
    expect(isRecommended("Recommended: azul")).toBe(false);
  });

  test("respostas das perguntas", () => {
    const qs = [
      { question: "Cor?", options: [{ label: "Azul" }, { label: "Verde" }] },
      { question: "Onde?", multiSelect: true, options: [{ label: "A" }, { label: "B" }] },
    ];
    expect(answersFor(qs, [{ labels: [], other: "Roxo" }, { labels: ["A", "B"], other: "C" }])).toEqual({ "Cor?": "Roxo", "Onde?": "A, B, C" });
    expect(answersFor(qs, [{ labels: ["Verde"], other: " " }, { labels: ["B"], other: "" }])).toEqual({ "Cor?": "Verde", "Onde?": "B" });
  });
});

describe("casamento com a conversa", () => {
  test("sameCall aceita campos a mais no hook", () => {
    expect(sameCall({ toolName: "Edit", toolInput: { file_path: "a", old_string: "x", new_string: "y", replace_all: false } }, { id: "t", name: "Edit", input: { file_path: "a", old_string: "x", new_string: "y" } })).toBe(true);
    expect(sameCall({ toolName: "Bash", toolInput: { command: "ls" } }, { id: "t", name: "Bash", input: { command: "pwd" } })).toBe(false);
    expect(sameCall({ toolName: "Bash", toolInput: { command: "ls" } }, { id: "t", name: "Read", input: { command: "ls" } })).toBe(false);
    // Ordem das chaves não importa, nem dentro de objetos.
    expect(sameCall({ toolName: "X", toolInput: { a: { y: 1, x: 2 }, b: 1 } }, { id: "t", name: "X", input: { b: 1, a: { x: 2, y: 1 } } })).toBe(true);
  });

  test("pedidos na ordem de chegada", () => {
    addRequest(req(101, "ordem-1"));
    addRequest(req(102, "ordem-1"));
    addRequest(req(103, "ordem-2"));
    expect(openRequests("ordem-1").map((r) => r.id)).toEqual([101, 102]);
    closeRequest(101);
    expect(openRequests("ordem-1").map((r) => r.id)).toEqual([102]);
    expect(openRequests("ordem-2").map((r) => r.id)).toEqual([103]);
  });

  test("settle ignora resultado de chamada anterior igual", () => {
    const s = "settle-1";
    appendTranscript(s, [use("t1", { command: "dotnet test" }), result("t1")], true);
    addRequest(req(201, s));
    expect(openRequests(s)[0].baseline).toBe(1);
    expect(settle(s)).toEqual([]);
    appendTranscript(s, [use("t2", { command: "dotnet test" })], false);
    expect(settle(s)).toEqual([]);
    appendTranscript(s, [result("t2")], false);
    expect(settle(s)).toEqual([201]);
    expect(openRequests(s)).toEqual([]);
  });

  test("receiptMap marca a chamada certa", () => {
    const s = "recibo-1";
    appendTranscript(s, [use("t1", { command: "dotnet test" }), result("t1"), use("t2", { command: "dotnet test" }), result("t2")], true);
    const map = receiptMap([{ toolName: "Bash", toolInput: { command: "dotnet test" }, nth: 1, text: "permitido por você" }], transcriptItems(s));
    expect([...map]).toEqual([["t2", "permitido por você"]]);
  });
});
