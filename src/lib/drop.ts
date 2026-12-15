import { useEffect, useRef, type RefObject } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/**
 * Arquivos arrastados de fora (Explorer). O Tauri entrega o soltar à janela
 * inteira, com a posição; aqui ele vai para o alvo embaixo do cursor: o
 * elemento com `data-drop` mais perto, que ganha `data-drop-over` enquanto o
 * arquivo está em cima.
 */
type Handler = (paths: string[], target: HTMLElement) => void;
const targets = new Set<{ ref: RefObject<HTMLElement | null>; drop: RefObject<Handler> }>();

let marked: HTMLElement | null = null;
const mark = (el: HTMLElement | null) => {
  if (marked === el) return;
  marked?.removeAttribute("data-drop-over");
  el?.setAttribute("data-drop-over", "");
  marked = el;
};

// O Tauri dá a posição em pixels físicos.
const at = (p: { x: number; y: number }) =>
  (document.elementFromPoint(p.x / devicePixelRatio, p.y / devicePixelRatio) as HTMLElement | null)?.closest<HTMLElement>("[data-drop]") ?? null;

let started = false;
function start() {
  started = true;
  try {
    void getCurrentWebview()
      .onDragDropEvent(({ payload: p }) => {
        if (p.type === "leave") return mark(null);
        const el = at(p.position);
        if (p.type !== "drop") return mark(el);
        mark(null);
        if (el) for (const t of targets) if (t.ref.current?.contains(el)) t.drop.current(p.paths, el);
      })
      .catch(() => {});
  } catch {
    // Fora do Tauri (prévia no navegador): sem soltar arquivos.
  }
}

/** Chama `onDrop` quando arquivos são soltos num `data-drop` dentro de `ref`. */
export function useFileDrop(ref: RefObject<HTMLElement | null>, onDrop: Handler) {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  useEffect(() => {
    if (!started) start();
    const t = { ref, drop };
    targets.add(t);
    return () => void targets.delete(t);
  }, [ref]);
}
