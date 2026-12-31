import { describe, expect, it } from "vitest";
import { addShell, centerTabs, cycleTab, dropShell, NEW_CENTER, parseShellId, renameShell, revealEditor, selectTab, selectTool, shellId, shellName, toolsFor } from "./centerTabs";

describe("session navigation", () => {
  it("keeps the active agent, shell or file when choosing a tool", () => {
    const extra = addShell(NEW_CENTER);
    const reading = selectTool(extra, "changes");
    expect(reading.active).toBe("sh:1");
    expect(selectTool(NEW_CENTER, "changes").active).toBe("agent");
    expect(selectTool(reading, "browser").tool).toBe("browser");
    expect(selectTool(selectTab(reading, "file:src/a.ts"), "summary").active).toBe("file:src/a.ts");
    expect(dropShell(reading, 1)).toMatchObject({ active: "agent", tool: "changes" });
  });

  it("keeps a paused inspection separate from selecting a file or falling back to the agent", () => {
    const changes = selectTool(NEW_CENTER, "changes", true);
    expect(changes).toMatchObject({ active: "agent", wide: true, inspecting: true });
    const reading = selectTab(changes, "file:src/a.ts");
    const back = selectTab(selectTool(reading, "summary"), "agent");
    expect(back).toMatchObject({ wide: false, inspecting: true });
    expect(dropShell(addShell(back), 1).inspecting).toBe(true);
    expect(selectTab(back, "agent", true).inspecting).toBe(false);
    expect(selectTool(NEW_CENTER, "changes").inspecting).toBe(false);
  });

  it("distinguishes a file fallback from an explicit choice of the same destination", () => {
    const reading = selectTab(NEW_CENTER, "file:a.ts");
    const neighbor = revealEditor(reading, "b.ts");
    expect(neighbor).toMatchObject({ active: "file:b.ts", selection: reading.selection });
    const last = revealEditor(neighbor, null);
    expect(last).toMatchObject({ active: "agent", selection: reading.selection });
    expect(selectTab(last, "agent").selection).not.toBe(last.selection);
    expect(addShell(last).selection).not.toBe(last.selection);
  });

  it("cycles only through the central destinations in display order", () => {
    const extra = addShell(NEW_CENTER);
    const tabs = centerTabs(extra, false, ["src/a.ts", "test/a.ts"], true);
    expect(tabs).toEqual(["agent", "sh:1", "file:src/a.ts", "file:test/a.ts", "opinion"]);
    expect(cycleTab(tabs, "opinion", 1)).toBe("agent");
    expect(cycleTab(tabs, "agent", -1)).toBe("opinion");
    expect(cycleTab(tabs, "sh:1", 1)).toBe("file:src/a.ts");
    expect(centerTabs(NEW_CENTER, false, [], false)).toEqual(["agent"]);
    expect(centerTabs(NEW_CENTER, true, [], false)).toEqual(["agent", "score"]);
    expect(toolsFor(false)).toEqual(["summary", "changes", "browser"]);
    expect(toolsFor(true)).toEqual(["summary", "changes"]);
  });

  it("preserves an enlarged tool until a central destination is requested", () => {
    const wide = selectTool({ ...NEW_CENTER, wide: true }, "browser");
    expect(wide.wide).toBe(true);
    expect(selectTab(wide, "opinion")).toMatchObject({ active: "opinion", wide: false, tool: "browser" });
    expect(addShell(wide)).toMatchObject({ active: "sh:1", wide: false, tool: "browser" });
  });

  it("returns to a neighboring shell, never reusing a PTY number or taking another tab's focus", () => {
    const c = addShell(addShell(NEW_CENTER));
    expect(c).toMatchObject({ shells: [1, 2], active: "sh:2" });
    expect(dropShell(c, 2)).toMatchObject({ shells: [1], active: "sh:1" });
    expect(dropShell(dropShell(c, 2), 1)).toMatchObject({ shells: [], active: "agent" });
    expect(dropShell(selectTab(c, "opinion"), 2).active).toBe("opinion");
    expect(addShell(dropShell(c, 2)).active).toBe("sh:3");
  });

  it("names a terminal while it exists", () => {
    const c = addShell(NEW_CENTER);
    expect(shellName(c, 1)).toBe("Terminal 1");
    expect(shellName(renameShell(c, 1, "  Servidor  "), 1)).toBe("Servidor");
    expect(renameShell(c, 1, "   ")).toBe(c);
    expect(shellName(renameShell(c, 1, "x".repeat(40)), 1)).toHaveLength(30);
    expect(renameShell(c, 9, "Outro")).toBe(c);
    expect(dropShell(renameShell(c, 1, "Testes"), 1).names).toEqual({});
  });

  it("round trips terminal ids", () => {
    expect(shellId("s-12", 4)).toBe("s-12-sh4");
    expect(parseShellId("s-12-sh4")).toEqual({ sessionId: "s-12", n: 4 });
    expect(parseShellId("s-12")).toBeNull();
  });
});
