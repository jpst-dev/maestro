import { expect, it } from "vitest";
import { cardDiff, diffStats, EditorState } from "./editor";

const stats = (before: string, after: string) => diffStats(EditorState.create({ doc: after, extensions: cardDiff(before) }), before);

it("conta as linhas como o git diff", () => {
  expect(stats("a\nb\nc\n", "a\nB\nc\n")).toEqual({ added: 1, removed: 1 });
  expect(stats("a\nb\nc\n", "a\nc\n")).toEqual({ added: 0, removed: 1 });
  expect(stats("a\nc\n", "a\nb\nb2\nc\n")).toEqual({ added: 2, removed: 0 });
  expect(stats("a\n", "a\n")).toEqual({ added: 0, removed: 0 });
});
it("arquivo novo só soma, apagado só tira", () => {
  expect(stats("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
  expect(stats("a\nb\nc", "")).toEqual({ added: 0, removed: 3 });
});
