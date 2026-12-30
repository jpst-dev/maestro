import { useLayoutEffect, useRef, useState } from "react";
import type { SummaryRequest } from "../lib/summaryStage";

const unavailable = "Esta seção não está disponível agora.";
const changed = "A revisão mudou. Confira o pedido atual antes de continuar.";

function visible(el: HTMLElement | null): el is HTMLElement {
  return !!el && !el.closest("[hidden], [inert]") && !!el.offsetHeight && !!el.offsetWidth &&
    getComputedStyle(el).visibility === "visible";
}

// The user can move focus while a panel is opening. Keep their choice even if
// the destination changes into a warning or a drawer closes in the meantime.
export function useSummaryReveal(request: SummaryRequest | undefined, valid: boolean, ready: boolean,
  selector: string, onShown: (request: SummaryRequest) => void) {
  const root = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const interrupted = useRef(false);
  const shown = useRef<SummaryRequest | null>(null);
  useLayoutEffect(() => {
    if (!request) return;
    interrupted.current = false;
    setNotice("");
    const interrupt = (event: Event) => {
      // Chat and xterm restore focus on activation. A real pointer/key action
      // has already interrupted us before either automatic focus event.
      if (event.type === "focusin" && event.target instanceof Element && event.target.closest(".xterm, .chat-composer textarea")) return;
      interrupted.current = true;
    };
    const events = ["pointerdown", "keydown", "focusin"];
    events.forEach(event => window.addEventListener(event, interrupt, true));
    return () => events.forEach(event => window.removeEventListener(event, interrupt, true));
  }, [request]);

  useLayoutEffect(() => {
    const panel = root.current;
    if (!request || !ready || !panel || shown.current === request) return;
    let frame = 0;
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    }
    const check = () => {
      if (shown.current === request || !visible(panel)) return;
      const section = valid ? panel.querySelector<HTMLElement>(selector) : null;
      const warning = visible(section) ? "" : valid ? unavailable : changed;
      if (notice !== warning) return setNotice(warning);
      const target = warning ? panel.querySelector<HTMLElement>("[data-reveal-notice]") : section;
      if (!visible(target)) return;
      target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const rect = target.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const x = (Math.max(0, bounds.left, rect.left) + Math.min(innerWidth, bounds.right, rect.right)) / 2;
      const y = (Math.max(0, bounds.top, rect.top) + Math.min(innerHeight, bounds.bottom, rect.bottom)) / 2;
      if (!target.contains(document.elementFromPoint(x, y))) return;
      shown.current = request;
      if (!interrupted.current) target.focus({ preventScroll: true });
      onShown(request);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(panel);
    const cover = new MutationObserver(schedule);
    for (let el: HTMLElement | null = panel; el; el = el.parentElement)
      cover.observe(el, { attributes: true, attributeFilter: ["hidden", "inert"] });
    window.addEventListener("transitionend", schedule);
    schedule();
    return () => {
      window.removeEventListener("transitionend", schedule);
      resize.disconnect();
      cover.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [request, ready, valid, selector, notice, onShown]);
  return { root, notice, dismiss: () => setNotice("") };
}
