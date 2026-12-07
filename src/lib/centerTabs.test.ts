import { describe, expect, it } from "vitest";
import { NEW_CENTER, parseShellId, shellId, tabOrder } from "./centerTabs";
import { cycleTab } from "../components/SessionTabs";

describe("abas do centro", () => {
  it("ordena Claude, terminais e arquivos", () => {
    const c = { ...NEW_CENTER, shells: [1, 3] };
    expect(tabOrder(c, [{ path: "a.ts" }])).toEqual(["claude", "sh:1", "sh:3", "file:a.ts"]);
  });
  it("troca de aba em círculo", () => {
    const order = tabOrder({ ...NEW_CENTER, shells: [2] }, [{ path: "x" }]);
    expect(cycleTab(order, "file:x", 1)).toBe("claude");
    expect(cycleTab(order, "claude", -1)).toBe("file:x");
    expect(cycleTab(order, "claude", 1)).toBe("sh:2");
  });
  it("monta e lê o id do terminal", () => {
    expect(shellId("s-12", 4)).toBe("s-12-sh4");
    expect(parseShellId("s-12-sh4")).toEqual({ sessionId: "s-12", n: 4 });
    expect(parseShellId("s-12")).toBeNull();
  });
});
