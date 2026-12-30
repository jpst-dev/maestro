import { expect, it } from "vitest";
import { toolRows, localTests, activeCommand, localFailure, commandError } from "./chatPresentation";
import type { ToolCall } from "./chat";

const result = { text: "Passed! Failed: 0, Passed: 12, Skipped: 0", error: false };
const test: ToolCall = { id: "test", name: "Bash", input: { command: "dotnet test" }, result };
const edit: ToolCall = { id: "edit", name: "Edit", input: { file_path: "a/name.cs" }, result };
const other = { ...edit, id: "other", input: { file_path: "b/name.cs" } };

it("keeps order, failed, pending and receipted tools separate", () => {
  for (const tool of [{ ...test, result: undefined }, { ...test, name: "Unknown" }, { ...test, input: { run_in_background: true } },
    { ...test, result: { ...result, error: true } }, test]) {
    const tools = [edit, other, tool, edit];
    const rows = toolRows(tools, new Map([["test", "recusado"]]));
    expect(rows.flat()).toEqual(tools);
    expect(rows.map(r => r.length)).toEqual([2, 1, 1]);
  }
  expect(toolRows([edit, { ...other, result: undefined }, edit], new Map()).map(r => r.length)).toEqual([1, 1, 1]);
});

it("only identifies an unambiguous local result", () => {
  expect(localTests(test)).toBe("12 testes passaram localmente");
  for (const tool of [{ ...test, result: undefined }, { ...test, input: { command: "dotnet test --filter Foo" } },
    { ...test, result: { ...result, error: true } }, { ...test, result: { ...result, text: result.text + "\n" + result.text } },
    { ...test, result: { ...result, text: "Failed! Failed: 1" } }, edit]) expect(localTests(tool)).toBeUndefined();
});

it("requires a foreground command from this working period", () => {
  const live = { ...test, timestamp: "2025-01-10T10:00:00Z", result: undefined };
  const now = Date.parse(live.timestamp);
  const session = { status: "working" as const, statusAt: now, tool: "Bash" };
  expect(activeCommand(live, session)).toBe("dotnet test");
  for (const tool of [test, { ...live, timestamp: undefined }, { ...live, input: { ...live.input, run_in_background: true } }])
    expect(activeCommand(tool, session)).toBeNull();
  expect(activeCommand(live, { ...session, tool: null })).toBeNull();
  expect(activeCommand(live, { ...session, statusAt: now + 1 })).toBeNull();
  expect(activeCommand(live, { ...session, status: "paused" })).toBeNull();
});

it("summarizes a single failed test run only with clear local evidence", () => {
  const fail = { ...test, input: { command: "dotnet test --filter FrsServiceTests" },
    result: { error: true, text: "Failed! Failed: 2, Passed: 9" } };
  expect(localFailure(fail)).toBe("2 testes falharam localmente");
  for (const item of [
    { ...fail, input: { command: "echo dotnet test" } },
    { ...fail, result: { ...fail.result, text: fail.result.text + "\n" + fail.result.text } },
    { ...fail, result: { ...fail.result, text: "Failed! Failed: 0, Passed: 12" } },
    { ...fail, input: { ...fail.input, run_in_background: true } },
    { ...fail, result: { ...fail.result, error: false } },
  ]) expect(localFailure(item)).toBeUndefined();
});

it("keeps a successful plan update with adjacent edits, while preserving failures and receipts", () => {
  const plan = { ...test, id: "tasks", name: "TodoWrite", input: { todos: [{ content: "Test", status: "completed" }] } };
  expect(toolRows([plan, edit, other], new Map())).toEqual([[plan, edit, other]]);
  expect(toolRows([plan, edit], new Map([["tasks", "recusado"]]))).toEqual([[plan], [edit]]);
  expect(toolRows([{ ...plan, result: { ...result, error: true } }, edit], new Map())).toHaveLength(2);
});

it("uses only exact tool refusal and interruption signals for a failed Bash call", () => {
  const denied = "The user doesn't want to proceed with this tool use. The tool use was rejected.";
  const interrupted = "[Request interrupted by user for tool use]";
  const tool = (text: string) => ({ ...test, result: { text, error: true } });
  expect(commandError(tool(denied))).toBe("Comando recusado");
  expect(commandError(tool(interrupted))).toBe("Comando interrompido");
  for (const output of ["", "permission denied", "User rejected", "Aborted", denied + " more", "log: " + interrupted,
    "approval granted", "fatal: not a git repository"]) expect(commandError(tool(output))).toBe("Erro local");
  expect(commandError({ ...tool(denied), name: "Read" })).toBeUndefined();
  expect(commandError({ ...test, result: { text: interrupted, error: false } })).toBeUndefined();
  expect(commandError({ ...test, result: undefined })).toBeUndefined();
});
