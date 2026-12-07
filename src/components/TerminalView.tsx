import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { enableGpu, getTerminal } from "../lib/terminals";
import { isMac, matchShortcut } from "../lib/shortcuts";

type Props = {
  sessionId: string;
  cwd: string;
  visible: boolean;
  /** Pega o foco ao aparecer (falso quando o chat está por cima). */
  focus?: boolean;
  claudeArgs: string;
  /** Primeiro pedido ao Claude (ex.: ler o card). */
  prompt?: string | null;
  context?: string | null;
  /** MCPs de serviço (GitHub, GitLab, Jira) para esta sessão. */
  externalMcp?: { kind: string; baseUrl: string }[];
  env?: Record<string, string>;
  onSpawnError: (message: string) => void;
};

export function TerminalView({ sessionId, cwd, visible, focus = true, claudeArgs, prompt, context, externalMcp, env, onSpawnError }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const entry = getTerminal(sessionId);
    if (entry.term.element) {
      host.appendChild(entry.term.element);
    } else {
      entry.term.open(host);
      enableGpu(entry);
    }
    const fitSafely = () => {
      if (host.offsetWidth > 0 && host.offsetHeight > 0) entry.fit.fit();
    };
    fitSafely();

    // Atalhos do app passam direto pelo terminal até a janela.
    entry.term.attachCustomKeyEventHandler((e) => !(e.type === "keydown" && matchShortcut(e, isMac)));

    if (!entry.spawned) {
      entry.spawned = true;
      invoke("pty_spawn", { id: sessionId, cwd, cols: entry.term.cols, rows: entry.term.rows, extraArgs: claudeArgs, prompt: prompt ?? null, context: context ?? null, env: env ?? null, externalMcp: externalMcp ?? [] }).catch((e) => {
        entry.term.write(`\r\n\x1b[31m${String(e)}\x1b[0m\r\n`);
        onSpawnError(String(e));
      });
    }

    const observer = new ResizeObserver(fitSafely);
    observer.observe(host);
    return () => observer.disconnect();
    // claudeArgs e prompt só valem na criação da sessão.
  }, [sessionId, cwd, onSpawnError]);

  useEffect(() => {
    if (visible) {
      const entry = getTerminal(sessionId);
      requestAnimationFrame(() => {
        if (ref.current && ref.current.offsetWidth > 0) entry.fit.fit();
        if (focus) entry.term.focus();
        else entry.term.blur();
      });
    }
  }, [visible, focus, sessionId]);

  return <div ref={ref} className="terminal-host" style={{ display: visible ? "block" : "none" }} />;
}
