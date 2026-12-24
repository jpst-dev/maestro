import { describe, expect, it } from "vitest";
import { contextLevel, diffTotals, formatCost, formatDuration, formatTokens, backgroundShells, isFoldOpen, readFolds, recentActivity, toggleFold } from "./summary";
import type { TranscriptEntry } from "./chat";

it("mantém os dados recolhidos e o plano e a revisão abertos inicialmente", () => {
  expect(isFoldOpen({}, "data")).toBe(false);
  expect(isFoldOpen({}, "task")).toBe(true);
  expect(isFoldOpen({}, "pr")).toBe(true);
});

describe("formatação", () => {
  it("tokens", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(86_400)).toBe("86 mil");
    expect(formatTokens(1_200_000)).toBe("1,2 mi");
  });
  it("duração", () => {
    expect(formatDuration(30_000)).toBe("menos de 1 min");
    expect(formatDuration(38 * 60_000)).toBe("38 min");
    expect(formatDuration(72 * 60_000)).toBe("1 h 12 min");
    expect(formatDuration(120 * 60_000)).toBe("2 h");
  });
  it("custo", () => {
    expect(formatCost(1.8432)).toBe("US$ 1,84");
    expect(formatCost(0.004)).toBe("< US$ 0,01");
    expect(formatCost(0)).toBe("US$ 0,00");
  });
  it("faixas do contexto e totais", () => {
    expect([contextLevel(40), contextLevel(70), contextLevel(90)]).toEqual(["ok", "warn", "high"]);
    expect(diffTotals([{ path: "a", added: 3, removed: 1 }, { path: "b", added: null, removed: null }])).toEqual({ added: 3, removed: 1 });
  });
});

describe("recentActivity", () => {
  const tool = (id: string, name: string, input: Record<string, unknown>, ts: string): TranscriptEntry => ({
    type: "assistant",
    timestamp: ts,
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
  const entries: TranscriptEntry[] = [
    { type: "user", uuid: "u1", timestamp: "2026-12-09T14:05:00Z", message: { content: "Corrige o arredondamento do frete" } },
    { type: "user", uuid: "m", isMeta: true, message: { content: "meta" } },
    { type: "user", uuid: "c", message: { content: "<command-name>/model</command-name>" } },
    tool("r1", "Read", { file_path: "C:/wt/x/src/A.cs" }, "2026-12-09T14:06:00Z"),
    tool("r2", "Read", { file_path: "C:/wt/x/src/B.cs" }, "2026-12-09T14:07:00Z"),
    tool("t", "TodoWrite", { todos: [] }, "2026-12-09T14:08:00Z"),
    tool("e1", "Edit", { file_path: "C:/wt/x/src/Frete/Calculo.cs", old_string: "a", new_string: "b" }, "2026-12-09T14:09:00Z"),
    tool("b1", "Bash", { command: "dotnet test" }, "2026-12-09T14:10:00Z"),
  ];

  it("lista do mais novo para o mais velho, junta leituras e ignora meta/comandos/to-dos", () => {
    const ev = recentActivity(entries, "C:/wt/x");
    expect(ev.map((e) => e.text)).toEqual(["Rodou dotnet test", "Editou Calculo.cs", "Leu 2 arquivos", "Você pediu: “Corrige o arredondamento do frete”"]);
    expect(ev[2].at).toBe(Date.parse("2026-12-09T14:07:00Z"));
  });

  it("respeita o limite", () => {
    expect(recentActivity(entries, "C:/wt/x", 2)).toHaveLength(2);
  });
});

describe("backgroundShells", () => {
  const start = (id: string, description: string, at: string): TranscriptEntry[] => [
    { type: "assistant", timestamp: at, message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: `msbuild ${id}`, description, run_in_background: true } }] } },
    {
      type: "user",
      timestamp: at,
      message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: `Command running in background with ID: b${id}. Output is being written to: C:\\Users\\João T\\Temp\\claude\\x\\tasks\\b${id}.output. You will be notified when it completes.` }] },
    },
  ];
  const done = (id: string, status: string, exit: number): TranscriptEntry => ({
    type: "user",
    timestamp: "2026-12-15T10:05:00Z",
    message: { content: `<task-notification>\n<task-id>b${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>C:\\t\\b${id}.output</output-file>\n<status>${status}</status>\n<summary>Background command "x" completed (exit code ${exit})</summary>\n</task-notification>` },
  });

  it("segue cada shell do começo ao fim", () => {
    const list = backgroundShells([
      ...start("t1", "Build the test project with MSBuild", "2026-12-15T10:00:00Z"),
      ...start("t2", "Roda os testes", "2026-12-15T10:01:00Z"),
      ...start("t3", "", "2026-12-15T10:02:00Z"),
      { type: "assistant", message: { content: [{ type: "tool_use", id: "t4", name: "Bash", input: { command: "ls" } }] } },
      done("t1", "completed", 0),
      done("t2", "completed", 1),
    ]);
    expect(list.map((s) => [s.label, s.status, s.exitCode])).toEqual([
      ["Build the test project with MSBuild", "completed", 0],
      ["Roda os testes", "failed", 1],
      ["msbuild t3", "running", null],
    ]);
    expect(list[2].output).toBe("C:\\Users\\João T\\Temp\\claude\\x\\tasks\\bt3.output");
    expect(list[2].at).toBe(Date.parse("2026-12-15T10:02:00Z"));
  });

  it("pedido recusado não vira shell", () => {
    const [use] = start("t5", "x", "2026-12-15T10:00:00Z");
    const refused: TranscriptEntry = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t5", is_error: true, content: "The user doesn't want to proceed" }] } };
    expect(backgroundShells([use, refused])).toEqual([]);
  });
});

describe("seções dos Detalhes", () => {
  it("por padrão só o essencial fica aberto", () => {
    for (const id of ["numbers", "task", "score", "pr"]) expect(isFoldOpen({}, id)).toBe(true);
    for (const id of ["overlap", "changes", "activity", "history"]) expect(isFoldOpen({}, id)).toBe(false);
  });

  it("a escolha da pessoa vale mais que o padrão, nos dois sentidos", () => {
    const folds = readFolds('{"history":true,"pr":false}', null);
    expect(isFoldOpen(folds, "history")).toBe(true);
    expect(isFoldOpen(folds, "pr")).toBe(false);
    expect(isFoldOpen(folds, "changes")).toBe(false);
    expect(isFoldOpen(toggleFold(folds, "changes"), "changes")).toBe(true);
    expect(isFoldOpen(toggleFold(folds, "history"), "history")).toBe(false);
    expect(toggleFold(folds, "pr")).toEqual({ history: true, pr: true });
  });

  it("quem já tinha recolhido seções continua com elas recolhidas", () => {
    const folds = readFolds(null, '["pr","numbers"]');
    expect(isFoldOpen(folds, "pr")).toBe(false);
    expect(isFoldOpen(folds, "numbers")).toBe(false);
    expect(isFoldOpen(folds, "task")).toBe(true);
    // O que estava aberto só por ser o padrão antigo segue o padrão novo.
    expect(isFoldOpen(folds, "activity")).toBe(false);
  });

  it("conteúdo estragado volta ao padrão", () => {
    for (const [saved, legacy] of [["x", "{"], ["[1]", "3"], ['{"pr":"sim"}', '[4,"task"]']] as const) {
      const folds = readFolds(saved, legacy);
      expect(isFoldOpen(folds, "pr")).toBe(true);
      expect(isFoldOpen(folds, "history")).toBe(false);
    }
    expect(isFoldOpen(readFolds('{"pr":"sim"}', '[4,"task"]'), "task")).toBe(false);
  });
});
