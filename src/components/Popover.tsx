import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from "react";
import { createPortal } from "react-dom";
import { tipPosition, type TipSide } from "../lib/tooltip";

export type PopoverSide = Extract<TipSide, "below-end" | "below-start" | "above-end" | "above-start">;

type Props = HTMLAttributes<HTMLDivElement> & {
  /** Elemento que abre o menu (o clique nele não conta como "fora"). */
  anchor: RefObject<HTMLElement | null>;
  /** Lado preferido; troca para o oposto se não couber. */
  side?: PopoverSide;
  /** Clique fora, clique numa página embutida ou Esc. */
  onClose: () => void;
};

/**
 * Camada de menus, listas e painéis que abrem de um botão. Como as dicas
 * (lib/tooltip.ts), vai num portal no <body> com posição fixa: nenhum
 * overflow de painel corta e fica sempre por cima (z-index em --z-popover).
 * Dentro de um <dialog> modal o portal vai para o próprio dialog, para não
 * ficar atrás da top layer.
 */
export function Popover({ anchor, side = "below-end", onClose, className, children, ...rest }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const a = anchor.current;
      if (!a) return;
      const { width, height } = el.getBoundingClientRect();
      const view = document.documentElement;
      const p = tipPosition(side, a.getBoundingClientRect(), width, height, view.clientWidth, view.clientHeight);
      el.style.left = `${Math.round(p.left)}px`;
      el.style.top = `${Math.round(p.top)}px`;
    };
    place();
    const resized = new ResizeObserver(place); // o conteúdo muda (ex.: pedido de confirmação)
    resized.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, side]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    // O clique numa página embutida não chega aqui: a janela só perde o foco para ela.
    const onBlur = () => {
      const frame = document.activeElement;
      if (!(frame instanceof HTMLIFrameElement)) return;
      close.current();
      // Fechar pode devolver o foco ao botão do menu, mas a pessoa já está na página.
      frame.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [anchor]);

  const host = anchor.current?.closest("dialog") ?? document.body;
  return createPortal(
    <div ref={ref} {...rest} className={className ? `popover ${className}` : "popover"}>
      {children}
    </div>,
    host,
  );
}
