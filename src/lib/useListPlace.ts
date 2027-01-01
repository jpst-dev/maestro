import { useLayoutEffect, useRef } from "react";
import type { KeptStore } from "./kept";

/** Onde a lista estava: a linha de referência e a distância dela até o topo. */
type Place = { id: string; offset: number; top: number };
/** O cabeçalho das colunas e o do grupo ficam presos no topo. */
const STICKY = 76;
type Options = {
  hidden: boolean;
  /** O item aberto ao lado. */
  opened: string | null;
  /** Mudou, a lista é outra: volta ao topo. */
  filter: string;
  /** Onde cada linha guarda o nome dela. */
  attr: "data-mr" | "data-card";
};
/**
 * A lista de MRs e a de Cards encolhem ao lado do item aberto e somem quando
 * ele as cobre ou a página sai. Na volta, a mesma linha aparece na mesma altura.
 */
export function useListPlace(store: KeptStore, { hidden, opened, filter, attr }: Options) {
  const list = useRef<HTMLDivElement>(null);
  const lines = () => [...list.current?.querySelectorAll<HTMLElement>(`[${attr}]`) ?? []];
  const idOf = (el: HTMLElement) => el.getAttribute(attr)!;
  const lineOf = (id: string | null) => lines().find((x) => idOf(x) === id);
  const box = (el: HTMLElement) => el.closest<HTMLElement>(".mr-row, .mr-item") ?? el;
  const remember = (id?: string) => {
    const pane = list.current;
    if (!pane || opened || !pane.clientHeight) return;
    const top = pane.getBoundingClientRect().top;
    const line = lineOf(id ?? null) ?? lines().find((x) => box(x).getBoundingClientRect().bottom > top + STICKY);
    if (line) store.set<Place | null>("place", { id: idOf(line), offset: box(line).getBoundingClientRect().top - top, top: pane.scrollTop });
  };
  const before = useRef<string | null>(null);
  useLayoutEffect(() => {
    const pane = list.current;
    if (!pane || hidden) return;
    const closed = before.current;
    before.current = opened;
    if (opened) {
      const line = lineOf(opened);
      if (line) box(line).scrollIntoView({ block: "nearest" });
      return;
    }
    const place = store.first<Place | null>("place", () => null);
    const line = place && lineOf(place.id);
    if (line) pane.scrollTop += box(line).getBoundingClientRect().top - pane.getBoundingClientRect().top - place.offset;
    else if (place) pane.scrollTop = place.top;
    if (!closed) return;
    const target = lineOf(closed) ?? lines()[0];
    // Quem já está em outro lugar continua lá.
    const settled = pane.closest("[inert]") || (document.activeElement && document.activeElement !== document.body);
    if (!target) {
      // Sem nenhuma linha, o que a lista oferece no lugar; senão, a busca.
      if (!settled) (pane.querySelector<HTMLElement>(".empty button:enabled") ?? pane.closest(".list-page")?.querySelector<HTMLElement>(".board-search input"))?.focus({ preventScroll: true });
      return;
    }
    const [at, view] = [box(target).getBoundingClientRect(), pane.getBoundingClientRect()];
    // Aberto pela lista, ele volta onde estava. Trocado de dentro dele, pode ter ficado fora da vista.
    if (at.bottom <= view.top + STICKY || at.top >= view.bottom) pane.scrollTop += at.top - view.top - STICKY;
    if (settled) return;
    target.focus({ preventScroll: true });
  }, [hidden, opened]);
  const shown = useRef(filter);
  useLayoutEffect(() => {
    if (shown.current === filter) return;
    shown.current = filter;
    store.set<Place | null>("place", null);
    if (list.current) list.current.scrollTop = 0;
  }, [filter]);
  return { list, remember };
}
