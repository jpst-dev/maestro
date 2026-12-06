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
import { unifiedMergeView } from "@codemirror/merge";
import { tags as t } from "@lezer/highlight";
import { languageFileName } from "../../lib/code";

/** Cores no tom do app (fundo do terminal, azul de destaque). */
const theme = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "#0F0F12", color: "#EDEDF0", fontSize: "13px" },
    ".cm-scroller": { fontFamily: "'Cascadia Mono', 'Cascadia Code', Menlo, 'DejaVu Sans Mono', Consolas, monospace", lineHeight: "1.5" },
    ".cm-content": { caretColor: "#9DB4FF" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#9DB4FF" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "#34343C" },
    ".cm-gutters": { backgroundColor: "#0F0F12", color: "#5c5c66", border: "none" },
    ".cm-activeLine": { backgroundColor: "#16161b" },
    ".cm-activeLineGutter": { backgroundColor: "#16161b", color: "#a1a1aa" },
    ".cm-selectionMatch": { backgroundColor: "#2a3150" },
    ".cm-matchingBracket": { backgroundColor: "#2a3150", outline: "none" },
    ".cm-searchMatch": { backgroundColor: "#4a3d14" },
    ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "#6b5718" },
    ".cm-panels": { backgroundColor: "#131317", color: "#EDEDF0", borderColor: "#23232a" },
    ".cm-panel input, .cm-panel button": { color: "#EDEDF0" },
    ".cm-textfield": { backgroundColor: "#0F0F12", border: "1px solid #34343C", borderRadius: "4px" },
    ".cm-button": { backgroundImage: "none", backgroundColor: "#1c1c22", border: "1px solid #34343C", borderRadius: "4px" },
    ".cm-foldPlaceholder": { backgroundColor: "#1c1c22", border: "none", color: "#a1a1aa" },
    // Diferenças em relação ao último commit.
    ".cm-changedLine": { backgroundColor: "rgba(95, 211, 160, 0.10) !important" },
    ".cm-changedText": { background: "rgba(95, 211, 160, 0.30) !important" },
    ".cm-deletedChunk": { backgroundColor: "rgba(240, 128, 128, 0.12)" },
    ".cm-deletedChunk del, .cm-deletedText": { background: "rgba(240, 128, 128, 0.30)", textDecoration: "none" },
    ".cm-changeGutter": { width: "3px", paddingLeft: "0" },
    ".cm-changedLineGutter": { backgroundColor: "#5fd3a0" },
    ".cm-deletedLineGutter": { backgroundColor: "#f08080" },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: "#c9a2ff" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#a5d6a7" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#f29b6b" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#6b6b78", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.namespace], color: "#6fd0e0" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#9db4ff" },
  { tag: [t.definition(t.variableName)], color: "#ededf0" },
  { tag: [t.propertyName, t.attributeName], color: "#8fc1ff" },
  { tag: [t.tagName], color: "#f28fb8" },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: "#f5d76e" },
  { tag: [t.heading], color: "#9db4ff", fontWeight: "bold" },
  { tag: [t.link, t.url], color: "#8fc1ff", textDecoration: "underline" },
  { tag: [t.invalid], color: "#ff9b9b" },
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

export { EditorState, EditorView };
