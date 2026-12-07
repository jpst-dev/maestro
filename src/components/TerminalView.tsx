import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { enableGpu, getTerminal } from "../lib/terminals";
import { isMac, matchShortcut } from "../lib/shortcuts";
import type { resumeRequest } from "../lib/restore";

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
  /** Conversa a retomar (`claude --resume`), para abas reabertas com o app. */
  resume?: ReturnType<typeof resumeRequest>;
  /** Só abre o Claude quando a aba aparecer na tela (abas reabertas). */
  deferred?: boolean;
  onStarted: (id: string) => void;
  onSpawnError: (id: string, message: string) => void;
};

export function TerminalView({ sessionId, cwd, visible, focus = true, claudeArgs, prompt, context, externalMcp, env, resume, deferred, onStarted, onSpawnError }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Valores da criação: a função é chamada uma vez, na montagem ou ao aparecer.
  const spawnRef = useRef<() => void>(() => {});
  spawnRef.current = () => {
    const entry = getTerminal(sessionId);
    if (entry.spawned) return;
    entry.spawned = true;
    invoke("pty_spawn", {
      id: sessionId,
      cwd,
      cols: entry.term.cols,
      rows: entry.term.rows,
      extraArgs: claudeArgs,
      prompt: prompt ?? null,
      context: context ?? null,
      env: env ?? null,
      externalMcp: externalMcp ?? [],
      resume: resume ?? null,
    })
      .then(() => onStarted(sessionId))
      .catch((e) => {
        entry.term.write(`\r\n\x1b[31m${String(e)}\x1b[0m\r\n`);
        onSpawnError(sessionId, String(e));
      });
  };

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

    if (!deferred) spawnRef.current();

    const observer = new ResizeObserver(fitSafely);
    observer.observe(host);
    return () => observer.disconnect();
    // claudeArgs, prompt e resume só valem na criação da sessão.
  }, [sessionId, cwd]);

  useEffect(() => {
    if (visible) {
      const entry = getTerminal(sessionId);
      // Aba reaberta: a conversa volta na primeira vez que ela aparece, já
      // no tamanho certo (o Claude desenha a conversa antiga na largura dada).
      if (!entry.spawned && ref.current && ref.current.offsetWidth > 0) entry.fit.fit();
      spawnRef.current();
      requestAnimationFrame(() => {
        if (ref.current && ref.current.offsetWidth > 0) entry.fit.fit();
        if (focus) entry.term.focus();
        else entry.term.blur();
      });
    }
  }, [visible, focus, sessionId]);

  return <div ref={ref} className="terminal-host" style={{ display: visible ? "block" : "none" }} />;
}
