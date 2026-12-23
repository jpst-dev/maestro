import { describe, expect, test } from "vitest";
import { appendTranscript, transcriptItems } from "./chatStore";
import {
  addReceipt,
  addRequest,
  allowDecision,
  clearReceipts,
  isArmed,
  mayTakeFocus,
  receiptsOf,
  trackTerminalPrompt,
  allowSessionDecision,
  answerDecision,
  answersFor,
  approvalToolId,
  approvalTitle,
  closeRequest,
  denyDecision,
  isRecommended,
  openRequests,
  planApproveDecision,
  planReviseDecision,
  receiptMap,
  receiptText,
  requestLabel,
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
  test("só associa a ocorrência atual após uma chamada anterior resolvida", () => {
    const s = "approval-resume";
    const request = req(501, s);
    const input = request.toolInput;
    appendTranscript(s, [use("old", input), result("old"), use("new", input)], true);
    const items = transcriptItems(s);
    expect(approvalToolId(items, [{ ...request, baseline: 0 }])).toBeNull();
    expect(approvalToolId(items, [{ ...request, baseline: 1 }])).toBe("new");
    appendTranscript(s, [result("new")], false);
    expect(approvalToolId(transcriptItems(s), [{ ...request, baseline: 1 }])).toBeNull();
  });

  test("não adivinha entre pedidos iguais, chamadas em aberto ou entradas incompletas", () => {
    const s = "approval-ambiguous";
    const request = { ...req(502, s), baseline: 0 };
    const input = request.toolInput;
    appendTranscript(s, [use("one", input)], true);
    expect(approvalToolId(transcriptItems(s), [request, { ...request, id: 503 }])).toBeNull();
    appendTranscript(s, [use("two", input)], false);
    expect(approvalToolId(transcriptItems(s), [request])).toBeNull();
    appendTranscript(s, [use("empty", {})], true);
    expect(approvalToolId(transcriptItems(s), [request])).toBeNull();
    appendTranscript(s, [use("other", { command: "pwd" })], true);
    expect(approvalToolId(transcriptItems(s), [request])).toBeNull();
  });

  test("o cartão identifica a chamada mesmo com outra ferramenta no mesmo lote", () => {
    const s = "approval-parallel";
    const request = { ...req(504, s), baseline: 0 };
    appendTranscript(s, [use("cmd", request.toolInput), use("file", { file_path: "README.md" }, "Read")], true);
    expect(approvalToolId(transcriptItems(s), [request])).toBe("cmd");
  });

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

  test("a retomada não responde a um cartão atual com um resultado do histórico", () => {
    const s = "settle-resume";
    addRequest(req(202, s));
    appendTranscript(s, [use("old", { command: "dotnet test" }), result("old")], true);
    expect(settle(s, true)).toEqual([]);
    expect(settle(s)).toEqual([]);
    appendTranscript(s, [use("new", { command: "dotnet test" }), result("new")], false);
    expect(settle(s)).toEqual([202]);
  });

  test("receiptMap marca a chamada certa", () => {
    const s = "recibo-1";
    appendTranscript(s, [use("t1", { command: "dotnet test" }), result("t1"), use("t2", { command: "dotnet test" }), result("t2")], true);
    const map = receiptMap([{ toolName: "Bash", toolInput: { command: "dotnet test" }, nth: 1, text: "permitido por você" }], transcriptItems(s));
    expect([...map]).toEqual([["t2", "permitido por você"]]);
  });
});

describe("revisão final", () => {
  test("trackTerminalPrompt: a caixa do terminal apareceu e sumiu = respondido lá", () => {
    let st = trackTerminalPrompt(null, 7, false);
    expect(st.answered).toBe(false); // ainda não apareceu: não conta
    st = trackTerminalPrompt(st, 7, true);
    expect(st.answered).toBe(false);
    st = trackTerminalPrompt(st, 7, false);
    expect(st.answered).toBe(false); // uma leitura sem a caixa pode ser só redesenho
    st = trackTerminalPrompt(st, 7, false);
    expect(st.answered).toBe(true);
    // Outro pedido recomeça a contagem.
    expect(trackTerminalPrompt(st, 8, false)).toEqual({ id: 8, seen: false, misses: 0, answered: false });
    // Caixa volta antes da segunda leitura: não conta.
    let b = trackTerminalPrompt(trackTerminalPrompt(trackTerminalPrompt(null, 9, true), 9, false), 9, true);
    b = trackTerminalPrompt(b, 9, false);
    expect(b.answered).toBe(false);
  });

  test("cartão só pega o foco se ninguém está digitando", () => {
    expect(mayTakeFocus({ active: true, lastKeyAt: 0, now: 10_000, editableElsewhere: false })).toBe(true);
    expect(mayTakeFocus({ active: false, lastKeyAt: 0, now: 10_000, editableElsewhere: false })).toBe(false);
    expect(mayTakeFocus({ active: true, lastKeyAt: 9_000, now: 10_000, editableElsewhere: false })).toBe(false);
    expect(mayTakeFocus({ active: true, lastKeyAt: 0, now: 10_000, editableElsewhere: true })).toBe(false);
  });

  test("cartão ignora Enter e cliques logo que aparece", () => {
    expect(isArmed(1_000, 1_100)).toBe(false);
    expect(isArmed(1_000, 1_500)).toBe(true);
  });

  test("marcas somem no /clear e perguntas não ganham marca", () => {
    const s = "limpa-1";
    addReceipt({ ...req(301, s), baseline: 0 }, "permitido por você");
    addReceipt({ ...req(302, s, "AskUserQuestion", { questions: [] }), baseline: 0 }, "permitido por você");
    expect(receiptsOf(s).map((r) => r.toolName)).toEqual(["Bash"]);
    clearReceipts(s);
    expect(receiptsOf(s)).toEqual([]);
  });
});

test("diz o pedido em poucas palavras", () => {
  expect(["Bash", "Edit", "Write", "AskUserQuestion", "mcp__x__y"].map((toolName) => requestLabel({ toolName })))
    .toEqual(["Quer rodar um comando", "Quer editar um arquivo", "Quer criar um arquivo", "Fez uma pergunta", "Pediu permissão"]);
});
