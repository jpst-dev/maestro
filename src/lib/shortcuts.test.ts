import { describe, expect, it } from "vitest";
import { isWebLink, matchShortcut, shortcutLabel, terminalKey } from "./shortcuts";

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
  it("leaves both Tab directions to an engaged shell and cycles only with Ctrl", () => {
    for (const shiftKey of [false, true]) {
      expect(matchShortcut(key("Tab", { shiftKey }), false, true)).toBeNull();
      expect(terminalKey(key("Tab", { shiftKey }), false)).toBeNull();
      expect(matchShortcut(key("Tab", { ctrlKey: true, shiftKey }), false, true)).toEqual({ type: "cycle-tab", step: shiftKey ? -1 : 1 });
    }
  });
  it("Ctrl+K busca em qualquer lugar, menos no terminal, onde apaga a linha", () => {
    expect(matchShortcut(key("KeyK", { ctrlKey: true }), false)).toEqual({ type: "search" });
    expect(matchShortcut(key("KeyK", { ctrlKey: true }), false, true)).toBeNull();
    expect(matchShortcut(key("KeyK", { ctrlKey: true, shiftKey: true }), false, true)).toEqual({ type: "search" });
    expect(matchShortcut(key("KeyK", { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(matchShortcut(key("KeyK", { ctrlKey: true }), true)).toBeNull();
    expect(matchShortcut(key("KeyK", { metaKey: true }), true, true)).toEqual({ type: "search" });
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
    expect(shortcutLabel("K", true)).toBe("⌘K");
    expect(shortcutLabel("K", false)).toBe("Ctrl+K");
  });
});

describe("teclas do terminal", () => {
  it("Ctrl+V no Windows cola pelo sistema", () => {
    expect(terminalKey(key("KeyV", { ctrlKey: true }), false)).toBe("paste");
  });
  it("no macOS o Ctrl+V segue para o terminal (Cmd+V já cola)", () => {
    expect(terminalKey(key("KeyV", { ctrlKey: true }), true)).toBeNull();
  });
  it("Ctrl+Shift+V e Ctrl+Alt+V não são o colar", () => {
    expect(terminalKey(key("KeyV", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(terminalKey(key("KeyV", { ctrlKey: true, altKey: true }), false)).toBeNull();
  });
  it("Shift+Enter quebra linha nos dois sistemas", () => {
    expect(terminalKey(key("Enter", { shiftKey: true }), false)).toBe("newline");
    expect(terminalKey(key("NumpadEnter", { shiftKey: true }), true)).toBe("newline");
  });
  it("Enter e Ctrl+Enter seguem como estão", () => {
    expect(terminalKey(key("Enter"), false)).toBeNull();
    expect(terminalKey(key("Enter", { shiftKey: true, ctrlKey: true }), false)).toBeNull();
  });
});

describe("links do terminal", () => {
  it("abre só endereços da web", () => {
    expect(isWebLink("https://localhost:9001/home/transactions")).toBe(true);
    expect(isWebLink("HTTP://exemplo.com")).toBe(true);
    expect(isWebLink("file:///C:/Windows/system32/calc.exe")).toBe(false);
    expect(isWebLink("javascript:alert(1)")).toBe(false);
  });
});

it("finds in the terminal output without taking Ctrl+F from the shell", () => {
  const key = { code: "KeyF", ctrlKey: true, shiftKey: true, metaKey: false, altKey: false };
  expect(matchShortcut(key, false, true)).toEqual({ type: "find-terminal" });
  expect(matchShortcut({ ...key, shiftKey: false }, false, true)).toBeNull();
  expect(matchShortcut({ ...key, ctrlKey: false, shiftKey: false, metaKey: true }, true, true)).toEqual({ type: "find-terminal" });
});
