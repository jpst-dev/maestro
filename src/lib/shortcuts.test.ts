import { describe, expect, it } from "vitest";
import { matchShortcut, shortcutLabel } from "./shortcuts";

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("matchShortcut", () => {
  it("usa Cmd no macOS", () => {
    expect(matchShortcut(key("KeyT", { metaKey: true }), true)).toEqual({ type: "new-task" });
    expect(matchShortcut(key("Digit3", { metaKey: true }), true)).toEqual({ type: "select-tab", index: 2 });
    expect(matchShortcut(key("KeyT", { ctrlKey: true }), true)).toBeNull();
  });
  it("usa Ctrl+Shift no Windows/Linux e deixa Ctrl puro para o terminal", () => {
    expect(matchShortcut(key("KeyW", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "close-session" });
    expect(matchShortcut(key("KeyW", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("KeyE", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "toggle-attention" });
    expect(matchShortcut(key("KeyU", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "next-attention" });
    expect(matchShortcut(key("KeyB", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "toggle-board" });
    expect(matchShortcut(key("KeyO", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "toggle-code" });
    expect(matchShortcut(key("KeyM", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "toggle-chat" });
    expect(matchShortcut(key("KeyP", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "find-file" });
    expect(matchShortcut(key("KeyP", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("KeyL", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "toggle-sidebar" });
    expect(matchShortcut(key("KeyK", { ctrlKey: true, shiftKey: true }), false)).toEqual({ type: "search" });
    expect(matchShortcut(key("Tab", { ctrlKey: true }), false)).toEqual({ type: "cycle-tab", step: 1 });
    expect(matchShortcut(key("Tab", { ctrlKey: true, shiftKey: true }), true)).toEqual({ type: "cycle-tab", step: -1 });
    expect(matchShortcut(key("Backquote", { ctrlKey: true, shiftKey: true }), true)).toEqual({ type: "new-terminal" });
    expect(matchShortcut(key("Tab", {}), false)).toBeNull();
  });
  it("ignora outras teclas", () => {
    expect(matchShortcut(key("KeyX", { metaKey: true }), true)).toBeNull();
    expect(matchShortcut(key("Digit0", { metaKey: true }), true)).toBeNull();
  });
});

describe("shortcutLabel", () => {
  it("mostra o atalho de cada sistema", () => {
    expect(shortcutLabel("T", true)).toBe("⌘T");
    expect(shortcutLabel("T", false)).toBe("Ctrl+Shift+T");
  });
});
