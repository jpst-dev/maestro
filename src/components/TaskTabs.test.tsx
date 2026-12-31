import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NEW_CENTER, addShell, centerTabs } from "../lib/centerTabs";
import type { Session } from "../types";
import { TaskTabs, ToolTabs } from "./TaskTabs";

const noop = vi.fn();
function render(agent: Session["agent"], pdd = false) {
  const center = addShell(addShell(NEW_CENTER));
  const files = [{ path: "a/b.ts", dirty: true, preview: false }];
  const session = { id: "a", view: "chat", agent, kind: pdd ? "maestro" : undefined } as Session;
  return renderToStaticMarkup(<>
    <TaskTabs center={NEW_CENTER} onRename={() => {}} session={session} tabs={centerTabs(center, pdd, files.map(f => f.path), !pdd)} files={files} active="agent"
      opinionPending pdd={pdd ? { tasks: 6, asking: true } : undefined} onSelect={noop} onClose={noop} onPin={noop}
      onNew={noop} onMode={noop} action={null} onAction={noop} detailsOpen onDetails={noop} menu={[]} />
    <ToolTabs pdd={pdd} tool="changes" open wide={false} changes={3} unsaved={1} onTool={noop} onExpand={noop} />
  </>);
}

describe("session tabs", () => {
  it("presents independent selections and names pending work", () => {
    const html = render(undefined);
    expect(html.match(/role="tablist"/g)).toHaveLength(2);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(2);
    expect(html).toContain('data-tab="file:a/b.ts"');
    expect(html).toContain("Alterações não salvas");
    expect(html).toContain("Pedido de opinião aguardando decisão");
    expect(html).toContain('data-tab="sh:2"');
    expect(html).toContain('aria-label="Chat"');
    expect(html).toContain('aria-label="Terminal"');
  });
  it("can collapse an overlay when the center is inert", () => {
    const html = renderToStaticMarkup(<ToolTabs pdd={false} tool="summary" open wide={false} changes={0} unsaved={0}
      onTool={noop} onExpand={noop} onCollapse={noop} />);
    expect(html).toContain('aria-label="Recolher painel"');
  });
  it("never offers chat to Codex", () => {
    const html = render("codex");
    expect(html).not.toContain('data-tab="chat"');
    expect(html).toContain("Codex");
    expect(html).toContain("Navegador");
  });
  it("shows only the PDD tools, with progress in the center", () => {
    const html = render(undefined, true);
    expect(html).toContain("Andamento");
    expect(html).toContain("Resumo");
    expect(html).toContain("Arquivos");
    expect(html).not.toContain("Navegador");
  });
});
