import { Compartment, EditorState, type Extension, type Text } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { getChunks, unifiedMergeView } from "@codemirror/merge";
import { tags as t } from "@lezer/highlight";
import { languageFileName } from "../../lib/code";

/** Cores do tema do app: lê os tokens de src/styles.css (docs/UI.md). */
const theme = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "var(--code)", color: "var(--text)", fontSize: "var(--text-md)" },
    ".cm-scroller": { fontFamily: "var(--font-code)", lineHeight: "1.5" },
    ".cm-content": { caretColor: "var(--accent)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--border-strong)" },
    ".cm-gutters": { backgroundColor: "var(--code)", color: "var(--faint)", border: "none" },
    ".cm-activeLine": { backgroundColor: "var(--code-active)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--code-active)", color: "var(--muted)" },
    ".cm-selectionMatch": { backgroundColor: "var(--accent-soft-border)" },
    ".cm-matchingBracket": { backgroundColor: "var(--accent-soft-border)", outline: "none" },
    ".cm-searchMatch": { backgroundColor: "var(--code-match)" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--code-match-current)" },
    ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--text)", borderColor: "var(--border)" },
    ".cm-panel input, .cm-panel button": { color: "var(--text)" },
    ".cm-textfield": { backgroundColor: "var(--bg)", border: "1px solid var(--border-strong)", borderRadius: "4px" },
    ".cm-button": { backgroundImage: "none", backgroundColor: "var(--raised)", border: "1px solid var(--border-strong)", borderRadius: "4px" },
    ".cm-foldPlaceholder": { backgroundColor: "var(--raised)", border: "none", color: "var(--muted)" },
    // Diferenças em relação ao último commit.
    ".cm-changedLine": { backgroundColor: "var(--diff-add) !important" },
    ".cm-changedText": { background: "var(--diff-add-text) !important" },
    ".cm-deletedChunk": { backgroundColor: "var(--diff-del)" },
    ".cm-deletedChunk del, .cm-deletedText": { background: "var(--diff-del-text)", textDecoration: "none" },
    ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
    ".cm-changedLineGutter": { backgroundColor: "var(--success)" },
    ".cm-deletedLineGutter": { backgroundColor: "var(--danger)" },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--syn-type)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--syn-function)" },
  { tag: [t.definition(t.variableName)], color: "var(--text)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--syn-property)" },
  { tag: [t.tagName], color: "var(--syn-tag)" },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: "var(--syn-meta)" },
  { tag: [t.heading], color: "var(--syn-function)", fontWeight: "bold" },
  { tag: [t.link, t.url], color: "var(--syn-property)", textDecoration: "underline" },
  { tag: [t.invalid], color: "var(--danger-text)" },
]);

/** Partes trocadas sem recriar o editor. */
export const languageSlot = new Compartment();
export const diffSlot = new Compartment();

/** Base do editor, comum a todos os arquivos. */
export function baseExtensions(onSave: () => void, onChange: (doc: Text) => void): Extension[] {
  return [
    lineNumbers(),
    foldGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(highlight, { fallback: true }),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([
      { key: "Mod-s", run: () => (onSave(), true), preventDefault: true },
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc);
    }),
    theme,
    languageSlot.of([]),
    diffSlot.of([]),
  ];
}

/** Carrega a linguagem do arquivo sob demanda (cada uma é um pedaço separado). */
export async function languageFor(path: string): Promise<Extension> {
  const desc = LanguageDescription.matchFilename(languages, languageFileName(path));
  if (!desc) return [];
  try {
    return await desc.load();
  } catch {
    return [];
  }
}

/** Marca as diferenças em relação ao conteúdo do último commit. */
export function diffExtension(original: string): Extension {
  return unifiedMergeView({ original, mergeControls: false, gutter: true, highlightChanges: true, syntaxHighlightDeletions: true });
}

/** Cartão de diferença: só leitura, com a altura do conteúdo, e o que não mudou recolhido. */
export function cardExtensions(): Extension[] {
  return [
    lineNumbers(),
    highlightSpecialChars(),
    syntaxHighlighting(highlight, { fallback: true }),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    EditorState.phrases.of({ "$ unchanged lines": "$ linhas iguais" }),
    theme,
    EditorView.theme({ "&": { height: "auto" }, ".cm-scroller": { overflowX: "auto" }, ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "transparent" } }, { dark: true }),
    languageSlot.of([]),
  ];
}

export const cardDiff = (original: string): Extension =>
  unifiedMergeView({ original, mergeControls: false, gutter: true, highlightChanges: original !== "", syntaxHighlightDeletions: true, collapseUnchanged: { margin: 3, minSize: 5 } });

/** Linhas de um trecho; o fim aponta para o começo da linha seguinte. */
const linesIn = (doc: Text, from: number, to: number) => (to <= from ? 0 : doc.lineAt(Math.min(to - 1, doc.length)).number - doc.lineAt(from).number + 1);
const lineCount = (text: string) => (text ? text.replace(/\n$/, "").split("\n").length : 0);

/** Linhas que entraram e saíram, como no `git diff --numstat`. */
export function diffStats(state: EditorState, original: string): { added: number; removed: number } {
  const text = state.doc.toString();
  if (!original || !text) return { added: lineCount(text), removed: lineCount(original) };
  const before = EditorState.create({ doc: original }).doc;
  let added = 0;
  let removed = 0;
  for (const c of getChunks(state)?.chunks ?? []) {
    removed += linesIn(before, c.fromA, c.toA);
    added += linesIn(state.doc, c.fromB, c.toB);
  }
  return { added, removed };
}

export { EditorState, EditorView };
