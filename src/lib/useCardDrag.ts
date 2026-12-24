import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { CardStage } from "./cardBoard";

/** Menos que isto ainda é um clique. */
const START = 6;
/** Perto da borda, o quadro rola junto. */
const EDGE = 48;

/**
 * Arrastar um cartão até uma coluna (`[data-stage]`). Usa eventos de ponteiro:
 * no Windows o Tauri fica com o drag and drop do navegador para os arquivos.
 * Esc, perder o foco da janela ou soltar fora de uma coluna cancela.
 */
export function useCardDrag(onDrop: (key: string, stage: CardStage) => void) {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return (e: ReactPointerEvent<HTMLElement>, key: string) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    stop.current?.();
    const card = e.currentTarget;
    const { clientX: x0, clientY: y0 } = e;
    const box = card.getBoundingClientRect();
    const scroller = card.closest<HTMLElement>(".list-scroll");
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    let at = { x: x0, y: y0 };
    let frame = 0;

    const aim = () => {
      const next = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-stage][data-drop]") ?? null;
      if (next === over) return;
      delete over?.dataset.over;
      if (next) next.dataset.over = "";
      over = next;
    };
    const roll = () => {
      frame = requestAnimationFrame(roll);
      if (!scroller) return;
      const r = scroller.getBoundingClientRect();
      const push = (p: number, from: number, to: number) => (p < from + EDGE ? -10 : p > to - EDGE ? 10 : 0);
      const [dx, dy] = [push(at.x, r.left, r.right), push(at.y, r.top, r.bottom)];
      if (dx || dy) { scroller.scrollBy(dx, dy); aim(); }
    };
    const start = () => {
      ghost = card.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.classList.add("card-ghost");
      ghost.style.width = `${box.width}px`;
      document.body.append(ghost);
      document.body.dataset.cardDrag = "";
      card.dataset.dragging = "";
      frame = requestAnimationFrame(roll);
    };
    const move = (ev: PointerEvent) => {
      at = { x: ev.clientX, y: ev.clientY };
      if (!ghost && Math.hypot(at.x - x0, at.y - y0) < START) return;
      if (!ghost) start();
      ghost!.style.transform = `translate(${box.left + at.x - x0}px, ${box.top + at.y - y0}px)`;
      aim();
    };
    const end = () => {
      cancelAnimationFrame(frame);
      ghost?.remove();
      delete over?.dataset.over;
      delete card.dataset.dragging;
      delete document.body.dataset.cardDrag;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
      window.removeEventListener("keydown", onKey, true);
      stop.current = null;
    };
    const up = () => {
      const stage = over?.dataset.stage as CardStage | undefined;
      const dragged = !!ghost;
      end();
      if (!dragged) return;
      // Soltar em cima do próprio cartão ainda gera um clique, que abriria o card.
      const swallow = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (stage) drop.current(key, stage);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !ghost) return;
      ev.preventDefault();
      ev.stopPropagation();
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    window.addEventListener("keydown", onKey, true);
    stop.current = end;
  };
}
