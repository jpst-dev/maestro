import { StateEffect, StateField, RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from "@codemirror/view";

/** Comentário mostrado no editor: guardado na revisão ou ainda sendo escrito. */
export type LineComment = { id: string; line: number; text: string; draft: boolean; snippet?: string };

/** Ações dos comentários; trocadas a cada montagem do painel. */
export type CommentHandlers = {
  sending: boolean;
  icon?: () => Node | undefined;
  add: (line: number) => void;
  /** Guardar comentário: guarda para mandar depois, junto com os outros. */
  keep: (id: string, text: string) => void;
  /** "Mandar agora": manda este e os guardados ao agente. Só no Codex, que não tem Chat. */
  send?: (id: string, text: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  edit: (id: string) => void;
  /** Texto do rascunho a cada tecla, para não perder ao trocar de arquivo. */
  type: (id: string, text: string) => void;
  takeFocus?: (id: string) => boolean;
  read: (id: string) => string;
  /** Se dá para mandar ao agente agora; senão, o motivo. */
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
    wrap.dataset.commentId = this.c.id;
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", `Comentário na linha ${this.c.line}`);
    const head = el("div", "cm-review-head", this.c.draft ? `Seu comentário · linha ${this.c.line}` : `Linha ${this.c.line} · na revisão`);
    box.append(head);
    // Antes de substituir o widget, mantenha o teclado na mesma leitura. No editor, fora
    // do texto: uma segunda pressão da mesma tecla não pode alterar o arquivo.
    const act = (action: () => void) => {
      const parent = wrap.closest<HTMLElement>(".diff-scroll") ?? wrap.closest<HTMLElement>(".cm-scroller");
      if (box.contains(document.activeElement) && parent?.getClientRects().length && !parent.closest("[inert]")) {
        parent.focus({preventScroll:true});
      }
      action();
    };
    if (this.c.draft) {
      const icon = h.icon?.();
      if (icon) head.prepend(icon);
      head.append(el("span", "spacer"), el("span", "cm-review-local", "Local"));
      const area = el("textarea", "cm-review-input");
      // A decoração pode ser anterior à digitação, por exemplo ao voltar à aba.
      area.value = h.read(this.c.id);
      area.rows = 3;
      area.placeholder = "O que o Claude deve ajustar aqui?";
      area.setAttribute("aria-label", "Comentário");
      area.addEventListener("input", () => h.type(this.c.id, area.value));
      const actions = el("div", "cm-review-actions");
      const why = h.blocked();
      const save = () => area.value.trim() && act(() => h.keep(this.c.id, area.value));
      const submit = (shortcut: boolean) => {
        const actions = this.h();
        if (actions.sending || !area.value.trim()) return;
        const { send } = actions;
        if (!send || actions.blocked()) {
          if (shortcut) save();
          return;
        }
        act(() => send(this.c.id, area.value));
      };
      const send = h.send && button("Mandar agora", "btn btn-ghost btn-small", () => submit(false), why ?? "Manda este e os comentários guardados ao agente da sessão (Ctrl+Enter)");
      const keep = button("Guardar comentário", "btn btn-accent btn-small", save, send ? "Guarda para mandar depois, junto com os outros" : "Guarda para levar ao Chat com os outros (Ctrl+Enter)");
      if (send) send.disabled = !!why;
      const cancel = () => act(() => h.cancel(this.c.id));
      area.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          cancel();
        }
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat && !e.isComposing) submit(true);
        } else return;
        e.preventDefault();
      });
      actions.append(button("Cancelar", "btn btn-ghost btn-small", cancel), el("span", "spacer"), ...(send ? [send] : []), keep);
      box.append(area, actions);
      // Só Abrir e Editar pedem foco. Uma remontagem também pode ter texto vazio.
      if (!h.takeFocus?.(this.c.id)) return wrap;
      const previous = document.activeElement;
      requestAnimationFrame(() => {
        if (!area.isConnected || !area.getClientRects().length || document.querySelector("dialog[open]")) return;
        if (document.activeElement !== previous && document.activeElement !== document.body && document.activeElement !== area) return;
        area.focus({preventScroll:true});
        if (!wrap.closest(".cm-mergeView")) wrap.scrollIntoView({block:"nearest", inline:"nearest"});
      });
    } else {
      head.append(
        el("span", "spacer"),
        button("Editar", "cm-review-link", () => act(() => h.edit(this.c.id))),
        button("Remover", "cm-review-link", () => act(() => h.remove(this.c.id))),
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
    if (c.line < 1 || c.line > doc.lines) continue;
    const line = doc.line(c.line);
    if (c.snippet !== undefined && c.snippet !== line.text) continue;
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
      lineMarker: view => view.state.doc.length ? plus : null,
      initialSpacer: () => plus,
      domEventHandlers: {
        mousedown(view, line) {
          if (!view.state.doc.length) return false;
          handlers().add(view.state.doc.lineAt(line.from).number);
          return true;
        },
      },
    }),
  ];
}
