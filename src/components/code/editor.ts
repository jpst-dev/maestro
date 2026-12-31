import { Compartment, EditorState, Prec, type Extension, type Text } from "@codemirror/state";
import {
  gutter, GutterMarker,
  crosshairCursor,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  type KeyBinding,
  keymap,
  lineNumbers,
  rectangularSelection,
  runScopeHandlers,
  ViewPlugin,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { type Chunk, getOriginalDoc, getChunks, unifiedMergeView } from "@codemirror/merge";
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
    ".cm-gutters": { backgroundColor: "var(--code)", color: "var(--muted)", border: "none" },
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

// Depois de uma ação num comentário, o foco fica na área de rolagem, fora do texto.
// Ali valem só salvar, buscar, desfazer e refazer: nenhuma outra tecla altera o arquivo.
const READING = "reading";
const alsoReading = (keys: readonly KeyBinding[]) => keys.map(k => ({ ...k, scope: `${k.scope ?? "editor"} ${READING}` }));
const readingKeys = ViewPlugin.define(view => {
  const onKey = (event: KeyboardEvent) => {
    if (event.target === view.scrollDOM && runScopeHandlers(view, event, READING)) event.preventDefault();
  };
  view.scrollDOM.addEventListener("keydown", onKey);
  return { destroy: () => view.scrollDOM.removeEventListener("keydown", onKey) };
});

/** Base do editor, comum a todos os arquivos. */
export function baseExtensions(onSave: () => void, onChange: (doc: Text) => void): Extension[] {
  // O comentário pode devolver o foco enquanto a tecla ainda está pressionada.
  // Só o código que recebeu o primeiro keydown pode aceitar suas repetições.
  const held = new Set<string>();
  return [
    Prec.highest(EditorView.domEventHandlers({
      keydown(event, view) {
        if (view.state.readOnly || event.isComposing || event.keyCode === 229) return false;
        const key = event.code || event.key;
        if (!event.repeat) held.add(key);
        return !held.has(key);
      },
      keyup(event) { held.delete(event.code || event.key); },
      blur() { held.clear(); },
    })),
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
      ...alsoReading([{ key: "Mod-s", run: () => (onSave(), true), preventDefault: true }]),
      ...defaultKeymap,
      ...alsoReading(searchKeymap),
      ...alsoReading(historyKeymap),
      ...foldKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc);
    }),
    readingKeys,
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
    highlightActiveLineGutter(),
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

// A lacuna em Antes não é uma anotação. Uma inserção no início precede
// inclusive a primeira linha. Num bloco desigual, limite ao fim do trecho.
export function gapLine(before: Text, after: Text, chunks: readonly Chunk[], number: number) {
  const at = after.line(number).from;
  let offset = 0;
  for (const chunk of chunks) {
    if (at < chunk.fromB) break;
    if (at < chunk.toB) {
      if (chunk.fromA === chunk.toA) return chunk.fromA ? before.lineAt(chunk.fromA - 1).number : 0;
      const first = before.lineAt(chunk.fromA).number;
      const last = before.lineAt(chunk.endA).number;
      return Math.min(last, first + number - after.lineAt(chunk.fromB).number);
    }
    offset = chunk.toA - chunk.toB;
  }
  return before.lineAt(at + offset).number;
}

/** Numeração da versão anterior. Nas inserções só a coluna nova tem número. */
export function originalLine(state: EditorState, line: number) {
  const at = state.doc.line(line).from;
  const chunks = getChunks(state)?.chunks ?? [];
  let lo = 0, hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chunks[mid].fromB <= at) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return line;
  const previous = chunks[lo - 1];
  if (at < previous.toB) return null;
  const original = getOriginalDoc(state);
  const pos = at - previous.toB + previous.toA;
  return pos > original.length ? null : original.lineAt(pos).number;
}

class BeforeNumber extends GutterMarker {
  constructor(readonly n: number) { super(); }
  eq(other: BeforeNumber) { return other.n === this.n; }
  toDOM() { return document.createTextNode(String(this.n)); }
}

export const beforeNumbers = gutter({
  class: "before-numbers",
  lineMarker(view, line) {
    const n = originalLine(view.state, view.state.doc.lineAt(line.from).number);
    return n === null ? null : new BeforeNumber(n);
  },
  widgetMarker(view, _widget, block) {
    const chunk = getChunks(view.state)?.chunks.find(c => c.fromB === block.from && c.fromA < c.toA);
    return chunk ? new BeforeNumber(getOriginalDoc(view.state).lineAt(Math.min(chunk.fromA, getOriginalDoc(view.state).length)).number) : null;
  },
});

/** Primeiro trecho com três linhas de contexto de cada lado. */
export function firstHunk(state: EditorState) {
  const chunks = getChunks(state)?.chunks;
  if (!chunks?.length) return null;
  const before = getOriginalDoc(state), after = state.doc;
  const start = chunks[0];
  const from = (doc: Text, pos: number) => Math.max(1, doc.lineAt(Math.min(pos, doc.length)).number - 3);
  const end = (doc: Text, pos: number) => Math.min(doc.lines, (pos ? doc.lineAt(Math.min(doc.length,pos-1)).number : 0) + 3);
  let last = start;
  for (const next of chunks.slice(1)) {
    if (from(after, next.fromB) > end(after, last.toB) + 1) break;
    last = next;
  }
  const a = from(before,start.fromA), b = from(after,start.fromB);
  const count = (doc: Text, pos: number, first: number) =>
    Math.min(end(doc,pos), doc.lines - Number(!doc.line(doc.lines).length)) - first + 1;
  const label = `@@ −${a},${count(before,last.toA,a)} +${b},${count(after,last.toB,b)} @@`;
  return {label, line: after.lineAt(Math.min(after.length, Math.max(0,start.toB-1))).number};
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
