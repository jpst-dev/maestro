import { describe, expect, it } from "vitest";
import type { Change } from "./code";
import { commitArgs, commitBlock, contentChanged, followList, retryDestination, retryPush, sameTotals, selectedFiles, type CommitCheck } from "./commitCheck";

const files: Change[] = [{ path: "a.cs", status: "M" }, { path: "b.cs", status: "?" }];
const ok: CommitCheck = { changes: files, reviewed: files, picked: null, snapshot: { state: "ready", tree: "t1" } };

describe("lista que segue o Git", () => {
  const next = [files[0]];
  it("acompanha enquanto ninguém começou a entregar", () => {
    expect(followList(files, next, true)).toBe(next);
    expect(followList(files, next, false)).toBe(files);
    expect(followList(files, [...files], true)).toBe(files);
  });
  it("depois de o commit recusar, só a pessoa confirma", () => {
    expect(followList(null, next, true)).toBeNull();
    // Sem nada para commitar, não sobra o que conferir.
    expect(followList(null, [], true)).toEqual([]);
  });
});

it("o envio que falhou só volta na mesma pasta e na mesma branch", () => {
  const pending = { sha: "abc", root: "C:/a", branch: "fix", error: "sem rede" };
  expect(retryPush(pending, "C:/a", "fix")).toBe(pending);
  expect(retryPush(pending, "C:/a", "outra")).toBeNull();
  expect(retryPush(pending, "C:/b", "fix")).toBeNull();
  expect(retryPush(null, "C:/a", "fix")).toBeNull();
});

describe("destino do envio que ficou pendente (08-T3)", () => {
  const a = "gitlab.example.test/a/frs", b = "gitlab.example.test/b/frs";
  it("repete direto só com o mesmo destino já identificado no commit", () => {
    expect(retryDestination(a, a)).toBe("ready");
    expect(retryDestination(a, b)).toBe("changed");
  });
  it("não autoriza envio sem identificação no commit", () => {
    expect(retryDestination(null, null)).toBe("unread");
    expect(retryDestination(null, a)).toBe("changed");
  });
  it("um destino conhecido que não pôde ser relido não vira outro", () => {
    expect(retryDestination(a, null)).toBe("unread");
  });
});

it("a árvore só vale com os totais exibidos (08-N3)", () => {
  const shown = [{ path: "a.cs", status: "M" as const, added: 4, removed: 1 }, { path: "b.png", status: "?" as const, added: null, removed: null }];
  expect(sameTotals(shown, shown.map(f => ({ ...f })))).toBe(true);
  expect(sameTotals(shown, [...shown, { path: "fora.cs", status: "M", added: 9, removed: 0 }])).toBe(true);
  expect(sameTotals(shown, [{ ...shown[0], added: 5 }, shown[1]])).toBe(false);
  expect(sameTotals(shown, [shown[1]])).toBe(false);
  expect(sameTotals([shown[1]], [])).toBe(true);
});

describe("conferência antes do commit", () => {
  it("commita a lista e o conteúdo conferidos", () => {
    expect(commitBlock(ok)).toBeNull();
    expect(commitArgs(ok)).toEqual({ expected: ["a.cs", "b.cs"], tree: "t1", paths: null });
  });
  it("com a leitura do conteúdo pendente, não commita (A2-PRE-01)", () => {
    const c: CommitCheck = { ...ok, snapshot: { state: "loading" } };
    expect(commitBlock(c)?.kind).toBe("loading");
    expect(() => commitArgs(c)).toThrow("Conferindo os arquivos");
  });
  it("se a leitura do conteúdo falhar, também não", () => {
    const c: CommitCheck = { ...ok, snapshot: { state: "failed", error: "git travado" } };
    expect(commitBlock(c)).toEqual({ kind: "failed", text: "Não foi possível conferir os arquivos: git travado" });
    expect(() => commitArgs(c)).toThrow("git travado");
  });
  it("a lista que mudou depois da conferência pede outra", () => {
    expect(commitBlock({ ...ok, changes: [files[0]] })?.kind).toBe("stale");
    expect(commitBlock({ ...ok, reviewed: null })?.kind).toBe("stale");
    expect(commitBlock({ ...ok, changes: [{ ...files[0], status: "D" }, files[1]] })?.kind).toBe("stale");
  });
  it("sem conseguir ler o Git, ou sem nada para commitar, não commita", () => {
    expect(commitBlock({ ...ok, unavailable: true })?.kind).toBe("unavailable");
    expect(commitBlock({ ...ok, changes: [], reviewed: [] })?.kind).toBe("empty");
  });
  it("leva só os arquivos marcados, conferindo a lista inteira", () => {
    expect(commitArgs({ ...ok, picked: ["b.cs"] })).toEqual({ expected: ["a.cs", "b.cs"], tree: "t1", paths: ["b.cs"] });
    expect(commitArgs({ ...ok, picked: ["a.cs", "b.cs"] }).paths).toBeNull();
    expect(commitBlock({ ...ok, picked: [] })).toEqual({ kind: "empty", text: "Marque pelo menos um arquivo." });
  });
});

it("keeps the repository paths and refuses a forged selection of equal length", () => {
  for (const picked of [["b.cs","b.cs"], ["b.cs","sibling"]])
    expect(() => commitArgs({...ok, picked})).toThrow();
  const changes = ["scope/A","scope/B","other/C"].map(path=>({path,status:"M" as const}));
  expect(commitArgs({...ok, changes, reviewed:changes, picked:["scope/A"]})).toEqual({
    tree:"t1", paths:["scope/A"], expected:changes.map(c=>c.path),
  });
});

it("compares each file's content whatever the selection", () => {
  const known = new Map([["a.cs", "100644 1"], ["logo.png", "100644 7"]]);
  expect(contentChanged(known, [{ path: "a.cs", id: "100644 1" }])).toBe(false);
  expect(contentChanged(known, [{ path: "logo.png", id: "100644 8" }])).toBe(true);
  expect(contentChanged(known, [{ path: "a.cs", id: "100755 1" }])).toBe(true);
  // A file never read before has nothing to be compared with.
  expect(contentChanged(known, [{ path: "new.cs", id: "100644 2" }])).toBe(false);
  expect(contentChanged(new Map(), [{ path: "a.cs", id: "100644 1" }])).toBe(false);
});

it("only protects files shown in local diffs during passive refreshes", () => {
  const known = new Map([["scope/a.cs", "a1"], ["scope/b.cs", "b1"]]);
  const shown = new Set(["scope/a.cs"]);
  const next = [{ path: "scope/b.cs", id: "b2" }];
  expect(contentChanged(known, next, shown)).toBe(false);
  expect(contentChanged(known, [...next, { path: "scope/a.cs", id: "a2" }], shown)).toBe(true);
  // Opening the commit dialog still checks every selected file.
  expect(contentChanged(known, next)).toBe(true);
});

it("a known file that leaves the reading counts as changed (183-4)", () => {
  const known = new Map([["a.cs", "100644 1"]]);
  const reading = [{ path: "b.cs", id: "100644 2" }];
  const files = selectedFiles(known, reading, ["a.cs", "b.cs", "new.cs"]);
  // "new.cs" was never read, so its absence says nothing.
  expect(files).toEqual([...reading, { path: "a.cs", id: "" }]);
  expect(contentChanged(known, files)).toBe(true);
  // Left out of the commit, or already accepted as absent.
  expect(contentChanged(known, selectedFiles(known, reading, ["b.cs"]))).toBe(false);
  expect(contentChanged(new Map([["a.cs", ""]]), files)).toBe(false);
});
