import { expect, it } from "vitest";
import { Chunk } from "@codemirror/merge";
import { gapLine, cardDiff, firstHunk, originalLine, diffStats, EditorState } from "./editor";

it("reserves space opposite a note without treating insertions as original lines", () => {
  const gaps = (a:string,b:string) => {
    const before = EditorState.create({doc:a}).doc, after = EditorState.create({doc:b}).doc;
    const chunks = Chunk.build(before, after);
    return Array.from({length:after.lines},(_,i)=>gapLine(before,after,chunks,i+1));
  };
  expect(gaps("one\ntwo","start\none\ntwo")).toEqual([0,1,2]);
  expect(gaps("a\nb\nc","a\nb\nnew\nc")).toEqual([1,2,2,3]);
  expect(gaps("a\nb\nc","a\nX\nY\nZ\nc")).toEqual([1,2,2,2,3]);
  expect(gaps("a\nb\nc\nd","a\nX\nd")).toEqual([1,2,4]);
  expect(gaps("a\nb\nc","a\nc")).toEqual([1,3]);
});

const stats = (before: string, after: string) => diffStats(EditorState.create({ doc: after, extensions: cardDiff(before) }), before);

it("conta as linhas como o git diff", () => {
  expect(stats("a\nb\nc\n", "a\nB\nc\n")).toEqual({ added: 1, removed: 1 });
  expect(stats("a\nb\nc\n", "a\nc\n")).toEqual({ added: 0, removed: 1 });
  expect(stats("a\nc\n", "a\nb\nb2\nc\n")).toEqual({ added: 2, removed: 0 });
  expect(stats("a\n", "a\n")).toEqual({ added: 0, removed: 0 });
});

it("numera contexto e primeira região unificada sem inventar linhas nas adições", () => {
  const prefix = "x\n".repeat(10);
  const state = EditorState.create({doc: prefix + "A\nB\nC\nend", extensions: cardDiff(prefix + "a\nend")});
  expect(firstHunk(state)).toEqual({ label: "@@ −8,5 +8,7 @@", line: 13 });
  expect(originalLine(state, 10)).toBe(10);
  expect(originalLine(state, 11)).toBeNull();
  expect(originalLine(state, 14)).toBe(12);
  expect(firstHunk(EditorState.create({doc:"a",extensions:cardDiff("a")}))).toBeNull();
  const separate = EditorState.create({doc:"A\n"+prefix+"B", extensions:cardDiff("a\n"+prefix+"b")});
  expect(firstHunk(separate)?.label).toBe("@@ −1,4 +1,4 @@");
});
it("arquivo novo só soma, apagado só tira", () => {
  expect(stats("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
  expect(stats("a\nb\nc", "")).toEqual({ added: 0, removed: 3 });
});
