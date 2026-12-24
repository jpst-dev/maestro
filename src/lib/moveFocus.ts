import type { KeyboardEvent } from "react";

/**
 * Setas entre os itens: vai para o mais próximo na direção, pela posição na
 * tela, então vale igual para colunas, grupos e lista. `item` é o que recebe o
 * foco; o cartão ou a linha é o `article` em volta.
 */
export function moveFocus(e: KeyboardEvent<HTMLElement>, item: string) {
  const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  const from = e.target as HTMLElement;
  if (!dir || !from.matches(item) || !from.closest("article") || e.altKey || e.ctrlKey || e.metaKey) return;
  const middle = (el: Element) => { const r = el.closest("article")!.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const [ax, ay] = middle(from);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of e.currentTarget.querySelectorAll<HTMLElement>(`article ${item}`)) {
    const [bx, by] = middle(el);
    // Só o que está à frente na direção; o desvio lateral pesa mais que a distância.
    const along = (bx - ax) * dir[0] + (by - ay) * dir[1];
    const score = along + Math.abs(dir[0] ? by - ay : bx - ax) * 3;
    if (el === from || along <= 1 || score >= bestScore) continue;
    [best, bestScore] = [el, score];
  }
  if (!best) return;
  e.preventDefault();
  best.focus();
  best.scrollIntoView({ block: "nearest", inline: "nearest" });
}
