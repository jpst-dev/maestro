/**
 * Medidas do layout que a pessoa ajusta (barra lateral, terminal/código,
 * coluna de arquivos) e o arrasto das divisórias. Tudo fica salvo no
 * localStorage e volta igual na próxima abertura.
 */

export const sidebarOverlay = (width: number) => width <= 1000;

export const SIDEBAR = { min: 220, max: 480, initial: 280, /** Abaixo disto, soltar recolhe. */ collapseBelow: 160 };
/** Abaixo de `narrow` os Detalhes começam fechados, salvo na conversa com trilho. */
export const DETAILS = { min: 264, max: 480, initial: 304, task: 360, narrow: 1200 };

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Usa a moldura da sessão depois da lateral. O limite temporário não vira preferência. */
export function sessionLayout(frame: number, saved: number, pdd: boolean) {
  const compact = frame <= (pdd ? 950 : 1000);
  const preferred = saved || (compact ? 310 : clamp(frame * 0.34, 360, 420));
  const available = frame - 320;
  const overlay = available < DETAILS.min;
  const limit = overlay ? frame * 0.9 : available;
  return { width: Math.min(clamp(preferred, DETAILS.min, DETAILS.max), limit), overlay };
}

/** Número salvo, ou o padrão quando não há valor válido. */
export function loadNumber(key: string, fallback: number): number {
  const value = Number(localStorage.getItem(key));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Sem preferência, a tela pode escolher o padrão conforme o conteúdo. */
export function storedFlag(key: string): boolean | undefined {
  const value = localStorage.getItem(key);
  return value === "1" ? true : value === "0" ? false : undefined;
}

export function loadFlag(key: string): boolean {
  return storedFlag(key) ?? false;
}

export function saveFlag(key: string, value: boolean) {
  localStorage.setItem(key, value ? "1" : "0");
}

/**
 * Arrasta uma divisória: chama `onMove` com o deslocamento desde o clique e
 * `onEnd` ao soltar. Marca o body para o cursor não piscar e o terminal não
 * roubar o mouse no caminho.
 */
export function startDrag(e: React.MouseEvent, onMove: (dx: number) => void, onEnd?: () => void) {
  if (e.button !== 0) return;
  e.preventDefault();
  const startX = e.clientX;
  const target = e.currentTarget as HTMLElement;
  document.body.dataset.resizing = "";
  target.dataset.dragging = "";
  const move = (ev: MouseEvent) => onMove(ev.clientX - startX);
  const up = () => {
    delete document.body.dataset.resizing;
    delete target.dataset.dragging;
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    onEnd?.();
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

/** Setas mexem a divisória pelo teclado (16 px; 64 px com Shift). */
export function keyStep(e: React.KeyboardEvent): number {
  const step = e.shiftKey ? 64 : 16;
  if (e.key === "ArrowLeft") return -step;
  if (e.key === "ArrowRight") return step;
  return 0;
}
