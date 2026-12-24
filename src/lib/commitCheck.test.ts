import { describe, expect, it } from "vitest";
import type { Change } from "./code";
import { commitArgs, commitBlock, followList, retryPush, type CommitCheck } from "./commitCheck";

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
