import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_ORCA, hasOrcaSteps, isTrusted, orcaSummary, scriptHash, trustScript } from "./orca";
import { isLossy, safetyLines, type Safety } from "./safety";

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
} as Storage;

describe("orca.yaml", () => {
  beforeEach(() => store.clear());
  it("resumo do que o repositório traz", () => {
    expect(orcaSummary(EMPTY_ORCA)).toBeNull();
    const cfg = { ...EMPTY_ORCA, found: true, setup: "pnpm i", waitForSetup: true, archive: "x", sharedDirectories: ["node_modules"], include: [".env"] };
    expect(orcaSummary(cfg)).toContain("o Claude espera");
    expect(hasOrcaSteps(cfg)).toBe(true);
    expect(hasOrcaSteps({ ...EMPTY_ORCA, archive: "x" })).toBe(false);
  });
  it("aprovação vale para o texto exato no projeto", () => {
    expect(isTrusted("C:/r", "")).toBe(true);
    expect(isTrusted("C:/r", "pnpm i")).toBe(false);
    trustScript("C:/r", "pnpm i");
    expect(isTrusted("C:/r", "pnpm i\n")).toBe(true);
    expect(isTrusted("C:/r", "pnpm i && curl x")).toBe(false);
    expect(isTrusted("C:/outro", "pnpm i")).toBe(false);
    expect(scriptHash("a")).not.toBe(scriptHash("b"));
  });
});

const safe: Safety = { changeCount: 0, changes: [], unpushed: { count: 0, upstream: "origin/x", commits: [] }, orphanCommits: 0, localFiles: [], localFilesComplete: true, errors: [] };

describe("remoção segura", () => {
  it("sem riscos diz que nada se perde", () => {
    expect(isLossy(safe)).toBe(false);
    expect(safetyLines(safe)).toEqual([{ level: "ok", text: expect.stringContaining("Nada se perde") }]);
  });
  it("lista perdas e avisos do mais grave ao mais leve", () => {
    const s: Safety = {
      ...safe,
      changeCount: 3,
      changes: [{ status: " M", path: "a.ts" }, { status: "??", path: "b/" }],
      unpushed: { count: 2, upstream: null, commits: ["abc um", "def dois"] },
      localFiles: [".env"],
    };
    expect(isLossy(s)).toBe(true);
    const lines = safetyLines(s);
    expect(lines.map((l) => l.level)).toEqual(["loss", "loss", "warn"]);
    expect(lines[0].text).toBe("3 alterações sem commit vão se perder");
    expect(lines[0].items).toEqual(["M  a.ts", "??  b/", "… e mais 1"]);
    expect(lines[1].text).toContain("1 arquivo local só existe");
    expect(lines[2].text).toContain("nunca foi enviada");
  });
  it("commits só sem push não contam como perda", () => {
    expect(isLossy({ ...safe, unpushed: { count: 1, upstream: "origin/x", commits: [] } })).toBe(false);
  });
});
