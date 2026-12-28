import { describe, expect, it } from "vitest";
import samples from "../../dev/fixtures/claude-code.json";
import { resolveProfile, savedLaunch } from "./agentProfiles";
import { sameModes } from "./feedback";
import { launchArgs } from "./model";
import { buildChat, describeChatTool, latestTodos, hasTrustCue, isModelSwitch, parseTerminalPrompt, pendingTool, promptReply, screenMode, type TranscriptEntry } from "./chat";
import { endsInterrupted, todoProgress } from "./glance";
import { addRequest, approvalToolId, beginPermissionWait, isPermissionPending, closeRequest, endPermissionWait, hasHookPrompt, openRequests, handledByCard, questionsOf, type PermissionRequest } from "./permissions";
import { restoreSessions, resumeRequest, toSaved } from "./restore";

const approval: PermissionRequest = {
  id: 10, session: "sample", toolName: samples.approval.tool_name, toolInput: samples.approval.tool_input,
  suggestions: samples.approval.permission_suggestions,
};
const question = { question: "Qual pasta?", options: [{ label: "Uma" }, { label: "Outra" }] };
const ask = (...questions: unknown[]) => ({ ...approval, toolName: "AskUserQuestion", toolInput: { questions }, suggestions: null });
// O Rust descarta os blocos inválidos da amostra antes de enviar o histórico.
const bashEntry = { ...samples.history, message: { content: [samples.history.message.content[0]] } } as TranscriptEntry;

it("Pedir aprovação na nova tarefa prevalece sobre um padrão permissivo do Claude", () => {
  const { mode, args, cliDefault } = samples.manualLaunch;
  const settings = { permissionMode: "bypassPermissions", model: "", effort: "", claudeArgs: "", feedbackModes: sameModes("button") };
  const launch = savedLaunch(resolveProfile({ settings, manual: { mode } }));
  const extra = launchArgs(settings.claudeArgs, settings, launch);
  const selected = /(?:^|\s)--permission-mode (\S+)/.exec(extra)?.[1] ?? cliDefault;
  expect(selected).toBe("default");
  expect(extra).toBe(args);
});

describe("Claude Code · pedidos estruturados", () => {
  it("não atribui um novo pedido à chamada interrompida da conversa anterior", () => {
    const items = buildChat([bashEntry, samples.interruptedLine as TranscriptEntry]);
    expect(approvalToolId(items, [{ ...approval, baseline: 0 }])).toBeNull();
  });

  it("distingue o pedido de Bash da execução e da mesma chamada em outra sessão", () => {
    const items = buildChat([bashEntry]);
    const tool = pendingTool(items)!;
    expect(tool.id).toBe("tool-2");
    addRequest(approval);
    try {
      const label = (session: string) => describeChatTool(tool, "/r", approvalToolId(items, openRequests(session)) === tool.id).verb;
      expect(label("sample")).toBe("Aguardando aprovação");
      expect(label("other")).toBe("Comando");
      closeRequest(approval.id);
      expect(label("sample")).toBe("Comando");
    } finally {
      closeRequest(approval.id);
      endPermissionWait(approval.session);
    }
  });

  it("preserva aprovações e perguntas completas", () => {
    expect(handledByCard(approval)).toBe(true);
    expect(handledByCard(ask(question))).toBe(true);
    expect(questionsOf(ask(question))).toEqual([question]);
    expect(handledByCard({ ...approval, toolName: "ExitPlanMode" })).toBe(false);
  });

  it("não oferece aprovação a uma pergunta parcial ou ambígua", () => {
    for (const request of [
      ask(), ask(question, null), ask(question, question), ask({ ...question, options: [] }),
      ask({ ...question, options: [null] }), ask({ ...question, multiSelect: "false" }),
      ask({ ...question, options: [{ label: "Sim" }, { label: "Sim" }] }),
    ]) {
      expect(handledByCard(request)).toBe(false);
      expect(questionsOf(request)).toBeNull();
    }
  });

  it("bloqueia o Enter pendente durante a espera, inclusive sem cartão", () => {
    beginPermissionWait("sample");
    expect(isPermissionPending("sample")).toBe(true);
    expect(isPermissionPending("other")).toBe(false);
    expect(hasHookPrompt("sample")).toBe(false);
    endPermissionWait("sample");
    expect(isPermissionPending("sample")).toBe(false);
  });

  it("não reinterpreta o menu de um pedido inválido ou já respondido", () => {
    expect(addRequest(ask(question, null))).toBe(false);
    expect(openRequests(approval.session)).toEqual([]);
    expect(hasHookPrompt(approval.session)).toBe(true);
    expect(hasHookPrompt("other")).toBe(false);
    endPermissionWait(approval.session);
    expect(hasHookPrompt(approval.session)).toBe(false);
    expect(addRequest(approval)).toBe(true);
    closeRequest(approval.id);
    expect(hasHookPrompt(approval.session)).toBe(true);
    endPermissionWait(approval.session);
    expect(addRequest({ ...approval, toolName: "ExitPlanMode" })).toBe(false);
    expect(hasHookPrompt(approval.session)).toBe(false);
  });

  it("não decide sobre payloads desconhecidos ou incompletos", () => {
    for (const override of [
      { toolName: "" }, { toolName: "FutureTool" }, { toolInput: null }, { toolInput: [] }, { toolInput: {} },
      { toolInput: { command: 2 } }, { suggestions: [{}] }, { suggestions: [{ type: "addRules", rules: [null] }] },
      { toolName: "MultiEdit", toolInput: { file_path: "sample", edits: [null] } },
    ]) expect(handledByCard({ ...approval, ...override } as PermissionRequest)).toBe(false);
  });
});

describe("Claude Code · menus do terminal", () => {
  it("responde somente à tela que originou os botões", () => {
    const menu = parseTerminalPrompt(samples.numbered)!;
    expect(promptReply(menu, "1", samples.numbered)).toBe("1");
    expect(promptReply(menu, "9", samples.numbered)).toBeNull();
    expect(promptReply(menu, "1", samples.numbered.map(line => line.replace("git status --short", "git diff")))).toBeNull();
    expect(promptReply(menu, "1", samples.ambiguous)).toBeNull();
    const trust = parseTerminalPrompt(samples.trust)!;
    expect(promptReply(trust, trust.options[0].key, samples.trust)).toBe("\r");
  });

  it("oferece a confirmação da troca de modelo, e só ela", () => {
    const menu = parseTerminalPrompt(samples.modelSwitch)!;
    expect(isModelSwitch(menu)).toBe(true);
    expect(menu.options.map((o) => [o.key, o.label])).toEqual([["1", "Trocar para Sonnet 5.6"], ["2", "Manter o modelo atual"]]);
    expect(promptReply(menu, "2", samples.modelSwitch)).toBe("2");
    // A mesma opção em outra tela, ou a pergunta já respondida, não vira cartão.
    expect(parseTerminalPrompt(samples.modelSwitch.filter((l) => !l.includes("Switch model?")))).toBeNull();
    expect(parseTerminalPrompt([...samples.modelSwitch, "❯ ", " ⏸ manual mode on"])).toBeNull();
    expect(isModelSwitch(parseTerminalPrompt(samples.numbered))).toBe(false);
  });

  it("mantém o terminal como saída para a confirmação parcial de uma pasta", () => {
    expect(hasTrustCue(["❯ Yes, I trust this folder"])).toBe(true);
    expect(hasTrustCue([...samples.trust, "❯ ", " ⏸ manual mode on"])).toBe(false);
    expect(screenMode([...samples.ambiguous, "❯ ", " ⏸ manual mode on"])).toBe("default");
  });

  it("não usa Shift+Tab se o menu parece uma confirmação desconhecida", () => {
    expect(screenMode(["❯ 1. Allow for now", "  2. Deny", " ⏸ manual mode on"])).toBeNull();
  });

  it("não inventa cursor, opções ou botões em uma lista de texto", () => {
    for (const screen of [
      ["❯ 1. Yes, I trust this folder", "  2. No"], ["❯ 1. Yes", "  2. No, exit"],
      samples.ambiguous, ["1. Yes", "2. No"], ["❯ 1. Teste", "  2. Outra coisa"],
      ["❯ 1. Yes", "❯ 2. No"], ["No, exit", "Yes, I trust this folder"],
      ["❯ No, exit", "❯ Yes, I trust this folder"], ["❯ Yes, I trust this folder", "Yes, I trust this folder"],
      ["❯ 1. Yes", "Texto inesperado", "  2. No"], ["❯ 1. Yes", "  2. Yes", "  3. No"],
      [...samples.numbered, "Novo conteúdo"], [...samples.trust, "Um novo pedido"],
    ]) expect(parseTerminalPrompt(screen), screen.join(" / ")).toBeNull();
  });
});

it("ignora listas de tarefas malformadas no chat e no resumo", () => {
  const entries: TranscriptEntry[] = [{ type: "assistant", message: { content: [
    { type: "tool_use", id: "t", name: "TodoWrite", input: { todos: [null, { content: {}, status: "pending" }] } },
  ] } }];
  expect(latestTodos(buildChat(entries))).toBeNull();
  expect(todoProgress(entries)).toBeUndefined();
});

it("mantém o marcador de interrupção legado e retoma a conversa sem reenviar o pedido", () => {
  expect(endsInterrupted([samples.interruptedLine as TranscriptEntry])).toBe(true);
  const saved = toSaved([{
    id: "sample", title: "A", projectId: "p", cwd: "work", branch: null, status: "input",
    prompt: "teste", claudeSession: samples.resume.session_id, transcript: samples.resume.transcript_path,
    permissionMode: samples.resume.permission_mode,
  }]);
  const [restored] = restoreSessions(saved, ["p"]);
  expect(restored.status).toBe("paused");
  expect(restored.interrupted).toBe(true);
  expect(restored.prompt).toBeUndefined();
  expect(resumeRequest(restored)).toMatchObject({sessionId: "sample-02", transcript: "work/sample-02.jsonl", permissionMode: "plan"});
});
