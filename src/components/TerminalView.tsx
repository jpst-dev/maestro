import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getTerminal } from "../lib/terminals";

type Props = {
  sessionId: string;
  cwd: string;
  visible: boolean;
  onSpawnError: (message: string) => void;
};

export function TerminalView({ sessionId, cwd, visible, onSpawnError }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const entry = getTerminal(sessionId);
    if (entry.term.element) {
      host.appendChild(entry.term.element);
    } else {
      entry.term.open(host);
    }
    const fitSafely = () => {
      if (host.offsetWidth > 0 && host.offsetHeight > 0) entry.fit.fit();
    };
    fitSafely();

    if (!entry.spawned) {
      entry.spawned = true;
      invoke("pty_spawn", { id: sessionId, cwd, cols: entry.term.cols, rows: entry.term.rows }).catch((e) => {
        entry.term.write(`\r\n\x1b[31m${String(e)}\x1b[0m\r\n`);
        onSpawnError(String(e));
      });
    }

    const observer = new ResizeObserver(fitSafely);
    observer.observe(host);
    return () => observer.disconnect();
  }, [sessionId, cwd, onSpawnError]);

  useEffect(() => {
    if (visible) {
      const entry = getTerminal(sessionId);
      requestAnimationFrame(() => {
        if (ref.current && ref.current.offsetWidth > 0) entry.fit.fit();
        entry.term.focus();
      });
    }
  }, [visible, sessionId]);

  return <div ref={ref} className="terminal-host" style={{ display: visible ? "block" : "none" }} />;
}
