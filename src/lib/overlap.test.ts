import { expect, it } from "vitest";
import { collectSnapshots, findOverlaps, type WorktreeSnapshot } from "./overlap";

const snapshot = (id: string, patch: Partial<WorktreeSnapshot> = {}): WorktreeSnapshot => ({
  id, root: id, repo: "repo", paths: ["src/ação.cs"], ignoreCase: false, head: "abc", base: "main", complete: true, ...patch,
});

it("agrupa caminhos por par e distingue clones, caixa e a própria sessão", () => {
  const a = snapshot("a", { paths: ["src/ação.cs", "a", "a"] });
  const b = snapshot("b", { paths: ["a", "src/ação.cs"] });
  expect(findOverlaps([a, b, snapshot("c", { repo: "outro" }), snapshot("d", { paths: ["A"] })]))
    .toEqual([{ left: "a", right: "b", shared: false, paths: ["a", "src/ação.cs"] }]);
  expect(findOverlaps([a, a])).toEqual([]);
});

it("respeita core.ignorecase, separadores Windows e pastas compartilhadas sem alterações", () => {
  expect(findOverlaps([snapshot("a", { ignoreCase: true }), snapshot("b", { ignoreCase: true, paths: ["SRC\\ação.cs"] })])).toHaveLength(1);
  expect(findOverlaps(["a","b"].map(id => snapshot(id, { root: "dir", paths: [] }))))
    .toEqual([{ left: "a", right: "b", shared: true, paths: [] }]);
});

it("lê cada pasta uma vez, limita a duas leituras e preserva falhas como parciais", async () => {
  let active = 0, max = 0, calls = 0;
  const inputs = ["a","a","b","c"].map((root, i) => ({ id: String(i), root, base: null }));
  const result = await collectSnapshots(inputs, async ({ root }) => {
    calls++;
    max = Math.max(max, ++active);
    await Promise.resolve();
    active--;
    if (root === "c") throw Error();
    return snapshot(root);
  });
  expect([calls, max]).toEqual([3, 2]);
  expect(result.map(s => s.id)).toEqual(["0","1","2","3"]);
  expect(result[3].complete).toBe(false);
  expect(findOverlaps(result)).toHaveLength(3);
});

it("descarta uma coleta que perdeu validade durante a leitura", async () => {
  let valid = true;
  expect(await collectSnapshots([{ id: "a", root: "a", base: null }], async () => {
    valid = false;
    return snapshot("a");
  }, () => valid)).toEqual([]);
});

it("consulta apenas uma vez a mesma pasta com separadores do Windows diferentes", async () => {
  let calls = 0;
  const result = await collectSnapshots(["C:\\dev\\work", "C:/dev/work/"].map((root, i) => ({
    id: String(i), root, base: null,
  })), async ({ root }) => {
    calls++;
    return snapshot(root);
  });
  expect(calls).toBe(1);
  expect(findOverlaps(result)[0].shared).toBe(true);
});
