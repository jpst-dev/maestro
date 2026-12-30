import { StateEffect, StateField, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from "@codemirror/view";

/** Comentário mostrado no editor: guardado na revisão ou ainda sendo escrito. */
export type LineComment = { id: string; line: number; text: string; draft: boolean };

/** Ações dos comentários; trocadas a cada montagem do painel. */
export type CommentHandlers = {
  add: (line: number) => void;
  /** "Juntar à revisão": guarda para mandar depois, junto com os outros. */
  keep: (id: string, text: string) => void;
  /** "Mandar agora": manda este e os guardados ao Claude. */
  send: (id: string, text: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  edit: (id: string) => void;
  /** Texto do rascunho a cada tecla, para não perder ao trocar de arquivo. */
  type: (id: string, text: string) => void;
  read: (id: string) => string;
  /** Se dá para mandar ao Claude agora; senão, o motivo. */
  blocked: () => string | null;
};

export const setComments = StateEffect.define<LineComment[]>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function button(label: string, cls: string, onClick: () => void, tip?: string) {
  const b = el("button", cls, label);
  b.type = "button";
  if (tip) b.dataset.tip = tip;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", onClick);
  return b;
}

class CommentWidget extends WidgetType {
  constructor(
    readonly c: LineComment,
    readonly h: () => CommentHandlers,
  ) {
    super();
  }
  eq(other: CommentWidget) {
    return other.c.id === this.c.id && other.c.draft === this.c.draft && other.c.line === this.c.line && (this.c.draft || other.c.text === this.c.text);
  }
  toDOM() {
    const h = this.h();
    // O CodeMirror mede a altura sem a margem: o respiro fica no padding de fora.
    const wrap = el("div", "cm-review-wrap");
    const box = el("div", `cm-review${this.c.draft ? " cm-review-draft" : ""}`);
    wrap.append(box);
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Comentário na linha ${this.c.line}`);
    const head = el("div", "cm-review-head", this.c.draft ? `Comentário na linha ${this.c.line}` : `Linha ${this.c.line} · na revisão`);
    box.append(head);
    if (this.c.draft) {
      const area = el("textarea", "cm-review-input");
      // A decoração pode ser anterior à digitação, por exemplo ao voltar à aba.
      area.value = h.read(this.c.id);
      area.rows = 3;
      area.placeholder = "O que o Claude deve ajustar aqui?";
      area.setAttribute("aria-label", "Comentário");
      area.addEventListener("input", () => h.type(this.c.id, area.value));
      const actions = el("div", "cm-review-actions");
      const why = h.blocked();
      const send = button("Mandar agora", "btn btn-accent btn-small", () => area.value.trim() && h.send(this.c.id, area.value), why ?? "Manda este e os comentários guardados ao Claude da sessão (Ctrl+Enter)");
      const keep = button("Juntar à revisão", "btn btn-ghost btn-small", () => area.value.trim() && h.keep(this.c.id, area.value), "Guarda para mandar depois, junto com os outros");
      send.disabled = !!why;
      area.addEventListener("keydown", (e) => {
        if (e.key === "Escape") h.cancel(this.c.id);
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          if (!area.value.trim()) return;
          if (why) h.keep(this.c.id, area.value);
          else h.send(this.c.id, area.value);
        } else return;
        e.preventDefault();
      });
      actions.append(button("Cancelar", "btn btn-ghost btn-small", () => h.cancel(this.c.id)), el("span", "spacer"), keep, send);
      box.append(area, actions);
      // Foca depois de entrar na tela.
      requestAnimationFrame(() => area.isConnected && !area.value && area.focus());
    } else {
      head.append(
        el("span", "spacer"),
        button("Editar", "cm-review-link", () => h.edit(this.c.id)),
        button("Remover", "cm-review-link", () => h.remove(this.c.id)),
      );
      box.append(el("div", "cm-review-text", this.c.text));
    }
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

class PlusMarker extends GutterMarker {
  toDOM() {
    const s = el("span", "cm-review-plus", "+");
    s.setAttribute("aria-hidden", "true");
    return s;
  }
}
const plus = new PlusMarker();

function build(doc: EditorView["state"]["doc"], list: LineComment[], h: () => CommentHandlers): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const sorted = [...list].sort((a, z) => a.line - z.line);
  for (const c of sorted) {
    const line = doc.line(Math.min(Math.max(1, c.line), doc.lines));
    b.add(line.to, line.to, Decoration.widget({ widget: new CommentWidget(c, h), block: true, side: 1 }));
  }
  return b.finish();
}

/** Comentários de revisão: "+" ao lado do número da linha e caixas embaixo das linhas. */
export function commentExtension(handlers: () => CommentHandlers): Extension {
  const field = StateField.define<{ list: LineComment[]; deco: DecorationSet }>({
    create: () => ({ list: [], deco: Decoration.none }),
    update(value, tr) {
      for (const e of tr.effects) if (e.is(setComments)) return { list: e.value, deco: build(tr.state.doc, e.value, handlers) };
      return tr.docChanged ? { list: value.list, deco: build(tr.state.doc, value.list, handlers) } : value;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
  return [
    field,
    gutter({
      class: "cm-review-gutter",
      lineMarker: () => plus,
      initialSpacer: () => plus,
      domEventHandlers: {
        mousedown(view, line) {
          handlers().add(view.state.doc.lineAt(line.from).number);
          return true;
        },
      },
    }),
  ];
}
