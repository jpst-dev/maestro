// Dicas (data-tip) numa camada própria, por cima de tudo.
//
// Antes a dica era um ::after dentro do próprio elemento: ficava presa ao
// overflow do painel (cortada atrás dele) e, nas colunas do quadro, aumentava a
// área de rolagem e criava scroll horizontal. Agora um único elemento fixo no
// <body> mostra a dica, posicionada pela caixa do alvo e mantida dentro da janela.

export type TipSide = "below-end" | "below-start" | "above-end" | "above-start" | "left" | "right";

export interface Box { left: number; top: number; width: number; height: number }

const GAP = 4; // var(--space-1)
const SIDE_GAP = 8; // var(--space-2)
const MARGIN = 8; // distância mínima da borda da janela
const DELAY = 300;

function sideOf(value: string | null): TipSide {
  switch (value) {
    case "below-start": case "above-end": case "above-start": case "left": case "right": return value;
    default: return "below-end";
  }
}

function place(side: TipSide, t: Box, w: number, h: number): { left: number; top: number } {
  switch (side) {
    case "below-end": return { left: t.left + t.width - w, top: t.top + t.height + GAP };
    case "below-start": return { left: t.left, top: t.top + t.height + GAP };
    case "above-end": return { left: t.left + t.width - w, top: t.top - GAP - h };
    case "above-start": return { left: t.left, top: t.top - GAP - h };
    case "left": return { left: t.left - SIDE_GAP - w, top: t.top + t.height / 2 - h / 2 };
    case "right": return { left: t.left + t.width + SIDE_GAP, top: t.top + t.height / 2 - h / 2 };
  }
}

const FLIP: Record<TipSide, TipSide> = {
  "below-end": "above-end", "below-start": "above-start",
  "above-end": "below-end", "above-start": "below-start",
  left: "right", right: "left",
};

function fits(p: { left: number; top: number }, w: number, h: number, vw: number, vh: number, side: TipSide): boolean {
  // Só o eixo principal decide a troca de lado; o outro eixo é ajustado depois.
  if (side === "left" || side === "right") return p.left >= MARGIN && p.left + w <= vw - MARGIN;
  return p.top >= MARGIN && p.top + h <= vh - MARGIN;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));

/** Posição da dica: o lado pedido, o oposto se não couber, e sempre dentro da janela. */
export function tipPosition(side: TipSide, target: Box, w: number, h: number, vw: number, vh: number): { left: number; top: number; side: TipSide } {
  let s = side;
  let p = place(s, target, w, h);
  if (!fits(p, w, h, vw, vh, s)) {
    const other = place(FLIP[s], target, w, h);
    if (fits(other, w, h, vw, vh, FLIP[s])) { s = FLIP[s]; p = other; }
  }
  return { left: clamp(p.left, MARGIN, vw - MARGIN - w), top: clamp(p.top, MARGIN, vh - MARGIN - h), side: s };
}

let installed = false;

export function installTooltips(doc: Document = document): void {
  if (installed) return;
  installed = true;

  const tip = doc.createElement("div");
  tip.className = "tip-layer";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  doc.body.appendChild(tip);

  let target: HTMLElement | null = null;
  let timer: number | undefined;
  const watch = new MutationObserver((records) => {
    if (!target) return;
    if (!target.isConnected) { hide(); return; }
    // Texto da dica mudou com ela aberta (ex.: uso atualizado): redesenha.
    if (records.some((r) => r.type === "attributes") && !tip.hidden) show();
  });

  function show() {
    if (!target) return;
    const text = target.getAttribute("data-tip");
    if (!text) { hide(); return; }
    // O trilho fornece a prévia já renderizada. Nunca interpretar títulos ou branches como HTML.
    const preview = target.querySelector(":scope > [data-tip-content] > .rail-preview");
    if (preview) tip.replaceChildren(preview.cloneNode(true));
    else if (tip.childElementCount || tip.textContent !== text) tip.textContent = text;
    tip.hidden = false;
    const r = target.getBoundingClientRect();
    const { width: w, height: h } = tip.getBoundingClientRect();
    const view = doc.documentElement;
    // Alinhar a prévia a 6 px da borda externa do trilho, inclusive com a árvore rolada.
    const rail = preview && target.closest(".sidebar")?.getBoundingClientRect();
    const anchor = rail ? { left: rail.left, top: r.top, width: rail.width + 6 - SIDE_GAP, height: r.height } : r;
    const p = tipPosition(sideOf(target.getAttribute("data-tip-side")), anchor, w, h, view.clientWidth, view.clientHeight);
    tip.style.left = `${Math.round(p.left)}px`;
    tip.style.top = `${Math.round(p.top)}px`;
  }

  function open(el: HTMLElement, wait: number) {
    if (el === target) return;
    hide();
    target = el;
    watch.observe(el, { attributes: true, attributeFilter: ["data-tip", "data-tip-side"] });
    // Some o alvo da árvore (lista recarregou, aba fechou): a dica some junto.
    watch.observe(doc.body, { childList: true, subtree: true });
    timer = window.setTimeout(show, wait);
  }

  function hide() {
    window.clearTimeout(timer);
    watch.disconnect();
    target = null;
    tip.hidden = true;
  }

  const tipped = (n: EventTarget | null) => (n instanceof Element ? n.closest<HTMLElement>("[data-tip]") : null);

  // mousemove também: depois de uma rolagem ou clique a dica some, e volta
  // quando o mouse mexe de novo sobre o mesmo controle.
  let muted: HTMLElement | null = null; // clicado: sem dica até o mouse sair dele
  const onPointer = (e: Event) => {
    const el = tipped(e.target);
    if (el && el === muted) return;
    muted = null;
    if (el) open(el, DELAY);
    else if (target) hide();
  };
  doc.addEventListener("mouseover", onPointer);
  doc.addEventListener("mousemove", onPointer, { passive: true });
  doc.addEventListener("mouseout", (e) => {
    if (target && !target.contains(e.relatedTarget as Node | null)) hide();
  });
  doc.addEventListener("focusin", (e) => {
    const el = tipped(e.target);
    if (el && el.matches(":focus-visible")) open(el, DELAY);
  });
  doc.addEventListener("focusout", () => hide());
  doc.addEventListener("pointerdown", (e) => { muted = tipped(e.target); hide(); }, true);
  doc.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
  doc.addEventListener("scroll", (e) => {
    // Ao focar uma sessão fora da tela, o navegador rola o trilho depois do focusin.
    // Deixar a dica pendente medir o botão na posição final. A já visível fecha normalmente.
    if (tip.hidden && target?.matches(".rail-session:focus-visible") && e.target instanceof Element && e.target.contains(target)) {
      const row = target.getBoundingClientRect();
      const view = e.target.getBoundingClientRect();
      if (row.top >= view.top && row.bottom <= view.bottom) return;
    }
    hide();
  }, true);
  window.addEventListener("blur", () => hide());
  window.addEventListener("resize", () => hide());
}
