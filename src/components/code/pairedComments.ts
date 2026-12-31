import { Compartment } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import type { MergeView } from "@codemirror/merge";
import { setComments, type LineComment } from "./comments";
import { gapLine } from "./editor";

// Só Depois possui os comentários. Em Antes, reserve espaço sem criar
// outra cópia do texto, controles, estado de edição ou alvo de teclado.
export const gaps = new Compartment();

class CommentGap extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: CommentGap) { return this.id === other.id; }
  toDOM() {
    const gap = document.createElement("div");
    gap.dataset.commentGap = this.id;
    gap.setAttribute("aria-hidden", "true");
    return gap;
  }
}

export function pairedComments(pair: MergeView) {
  const { a, b } = pair;
  let frame = 0, remeasure = 0;
  let reveal: string | undefined;
  let drafts = new Set<string>();
  let width = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(align);
  };
  const resize = new ResizeObserver(schedule);
  // Uma linha pode quebrar em alturas diferentes nas duas versões.
  // Desconte as reservas anteriores para não acumular altura a cada medição.
  function align() {
    frame = 0;
    const resized = width !== b.scrollDOM.clientWidth;
    width = b.scrollDOM.clientWidth;
    const left = new Map(Array.from(a.contentDOM.querySelectorAll<HTMLElement>("[data-comment-gap]"),
      el => [el.dataset.commentGap, el]));
    const rows = Array.from(b.contentDOM.querySelectorAll<HTMLElement>("[data-comment-id]"), right => {
      const gap = left.get(right.dataset.commentId);
      const box = right.firstElementChild as HTMLElement;
      const rect = right.getBoundingClientRect();
      return {gap, right, box, before:gap?.getBoundingClientRect(), after:rect, height:box.offsetHeight};
    });
    let shiftA = 0, shiftB = 0;
    for (const {gap, right, box, before, after, height} of rows) {
      if (!height) continue;
      const delta = before ? before.top + shiftA - after.top - shiftB : 0;
      const above = Math.max(0, delta);
      const needed = height + 12;
      if (gap && before) {
        const size = needed + Math.max(0, -delta);
        gap.style.height = size + "px";
        gap.style.backgroundSize = "100% " + (size - needed) + "px";
        shiftA += size - before.height;
      }
      box.style.marginTop = above + 6 + "px";
      right.style.height = needed + above + "px";
      shiftB += needed + above - after.height;
    }
    if (shiftA || shiftB) {
      a.requestMeasure();
      b.requestMeasure();
      // Recalcule também os espaçadores do MergeView após medir os widgets.
      cancelAnimationFrame(remeasure);
      remeasure = requestAnimationFrame(() => pair.reconfigure({}));
    }
    if (reveal || resized) {
      const target = rows.find(row => row.box.contains(document.activeElement))
        ?? rows.find(row => row.right.dataset.commentId === reveal);
      if (target?.height) {
        target.box.scrollIntoView({block:"nearest",inline:"nearest"});
        reveal = undefined;
      }
    }
  }
  function observe() {
    resize.disconnect();
    resize.observe(a.contentDOM);
    resize.observe(b.contentDOM);
    b.contentDOM.querySelectorAll(".cm-review").forEach(box => resize.observe(box));
    schedule();
  }
  // O CodeMirror pode recolocar widgets no DOM ao mudar a faixa visível.
  const mounted = new MutationObserver(records => {
    if (records.some(r => [...r.addedNodes].some(n => n instanceof HTMLElement && n.hasAttribute("data-comment-id")))) observe();
  });
  mounted.observe(b.contentDOM, {childList:true});
  return {
    sync(notes: LineComment[], revealNew = true) {
      const pending = notes.filter(note => note.draft);
      // Entrar no par revela a nota. Reler o mesmo par preserva a leitura.
      if (revealNew) for (const note of pending) if (!drafts.has(note.id)) reveal = note.id;
      drafts = new Set(pending.map(note => note.id));
      const before = a.state.doc, after = b.state.doc;
      // Várias linhas inseridas compartilham uma posição em Antes. Mantenha
      // a mesma ordem dos widgets em Depois, inclusive nos empates.
      const spaces = [...notes].sort((x,y) => x.line - y.line).flatMap(note => {
        if (note.line < 1 || note.line > after.lines || after.line(note.line).text !== note.snippet) return [];
        const line = gapLine(before, after, pair.chunks, note.line);
        return Decoration.widget({widget:new CommentGap(note.id), block:true, side:line ? 1 : -1})
          .range(line ? before.line(line).to : 0);
      });
      a.dispatch({effects:gaps.reconfigure(EditorView.decorations.of(Decoration.set(spaces,true)))});
      b.dispatch({effects:setComments.of(notes)});
      observe();
    },
    destroy() {
      mounted.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(remeasure);
    },
  };
}
