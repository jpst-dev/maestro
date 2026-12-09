import { describe, expect, it } from "vitest";
import { contextLevel, diffTotals, formatCost, formatDuration, formatTokens, recentActivity } from "./summary";
import type { TranscriptEntry } from "./chat";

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
