import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { Session } from "../types";
import type { Step } from "../lib/deliverySteps";
import { DeliveryTrack } from "./DeliveryTrack";
import { TaskHeader } from "./TaskHeader";

const steps: Step[] = [{ id: "mr", label: "MR !418", state: "done" }, { id: "ci", label: "CI", state: "now" }];

it("keeps the draggable task identity without a second delivery track", () => {
  const session = { branch: "feature/PI-6034" } as Session;
  const project = { id: "p", name: "MeWeb", path: "C:/repo", color: "#456", mono: "MW" };
  const html = renderToStaticMarkup(<TaskHeader session={session} project={project} title="Conferir FRS" railOnly={false} />);
  expect(html).not.toContain('aria-label="Etapas da entrega"');
  expect(html).toContain("data-tauri-drag-region");
  for (const text of ["Conferir FRS", "MeWeb", "MW", "feature/PI-6034"]) expect(html).toContain(text);
});

it.each([false, true])("keeps the review and inbox tracks intact (wide=%s)", wide => {
  const html = renderToStaticMarkup(<DeliveryTrack wide={wide} steps={steps} onStep={() => {}} />);
  expect(html).toContain('aria-label="Etapas da entrega"');
  expect(html).toContain("MR !418");
  expect(html).toContain('aria-current="step"');
  expect(html.includes("track-detail")).toBe(wide);
});
