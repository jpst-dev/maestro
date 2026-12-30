import type { Session } from "../types";
import { passedTests, validTodos, type ToolCall } from "./chat";

export function localTests(tool: ToolCall) {
  if (tool.name !== "Bash" || tool.input.command !== "dotnet test" || tool.input.run_in_background || tool.result?.error !== false) return;
  const label = passedTests(tool.result.text);
  return label && label + " localmente";
}

export function isTestCommand(command: string) {
  return /^(?:dotnet test|npm test|cargo test|pytest)(?: [\w./:=+-]+)*$/.test(command);
}

// Display only. A tool error does not establish whether the command ran.
export function commandError(tool: ToolCall) {
  if (tool.name !== "Bash" || tool.result?.error !== true) return;
  switch (tool.result.text.trim()) {
    case "The user doesn't want to proceed with this tool use. The tool use was rejected.":
      return "Comando recusado";
    case "[Request interrupted by user for tool use]":
    case "[Request interrupted by user]":
      return "Comando interrompido";
    default:
      return "Erro local";
  }
}

export function localFailure(tool: ToolCall) {
  const command = tool.input.command;
  if (tool.name !== "Bash" || !tool.result?.error || tool.input.run_in_background ||
      typeof command !== "string" || !command.startsWith("dotnet test") || !isTestCommand(command)) return;
  const lines = tool.result.text.trim().split(/\r?\n/);
  const last = lines.pop() ?? "";
  if (lines.some(line => /^(Passed|Aprovado|Failed|Falha|Reprovado)!/i.test(line))) return;
  const count = /^Failed!\s*[-–]?\s*Failed:\s*([1-9]\d*),\s*Passed:\s*\d+(?:,|$)/i.exec(last)?.[1];
  if (count) return count === "1" ? "1 teste falhou localmente" : count + " testes falharam localmente";
}

// A live tool or a refusal must not make earlier edits disappear into its status.
export function toolRows(tools: ToolCall[], receipts: ReadonlyMap<string, string>): ToolCall[][] {
  const rows: ToolCall[][] = [];
  let previous = "";
  for (const tool of tools) {
    let kind = "";
    if (tool.result?.error === false && !receipts.has(tool.id) && !tool.input.run_in_background) {
      if (["Edit", "MultiEdit", "Write"].includes(tool.name) ||
          (tool.name === "TodoWrite" && validTodos(tool.input.todos))) kind = "edit";
      if (["Read", "Grep", "Glob"].includes(tool.name)) kind = "explore";
      if (tool.name === "Bash") kind = "run";
    }
    if (kind && previous === kind) rows[rows.length - 1].push(tool);
    else rows.push([tool]);
    previous = kind;
  }
  return rows;
}

export function activeCommand(tool: ToolCall | null, session: Pick<Session, "status" | "statusAt" | "tool">) {
  if (session.status !== "working" || session.tool !== "Bash" || tool?.name !== "Bash" ||
      tool.result || tool.input.run_in_background || typeof tool.input.command !== "string") return null;
  const at = Date.parse(tool.timestamp ?? "");
  return session.statusAt != null && at >= session.statusAt && at <= Date.now() ? tool.input.command : null;
}
