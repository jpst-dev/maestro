import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PaletteList } from "./CommandPalette";
import type { PaletteItem } from "../lib/palette";

const items: PaletteItem[] = [
  { kind: "task", id: "a", label: "Cálculo de frete", note: "PF-12 · loja-web" },
  { kind: "action", id: "new", label: "Nova tarefa", note: "" },
];
const html = (list: PaletteItem[], at = 0) => renderToStaticMarkup(<PaletteList items={list} at={at} icon={(x) => <i data-of={x.id} />} onHover={() => {}} onPick={() => {}} />);

describe("lista do Ctrl+K", () => {
  it("marca só a linha escolhida, com o título, a nota e o desenho de cada uma", () => {
    const h = html(items, 1);
    expect(h).toContain('role="listbox"');
    expect(h.match(/role="option"/g)).toHaveLength(2);
    expect(h).toMatch(/id="palette-0"[^>]*aria-selected="false"/);
    expect(h).toMatch(/id="palette-1"[^>]*aria-selected="true"/);
    expect(h).toContain("PF-12 · loja-web");
    expect(h).toContain('data-of="new"');
  });

  it("sem resultado, diz isso em vez de ficar vazia", () => {
    const h = html([]);
    expect(h).toContain("Nada com esse nome");
    expect(h).toContain('role="status"');
  });
});
