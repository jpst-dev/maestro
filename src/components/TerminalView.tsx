import { useEffect, useRef } from "react";
import { invoke } from "../lib/diagnostics";
import { enableGpu, getTerminal } from "../lib/terminals";
import { isMac, matchShortcut, terminalKey } from "../lib/shortcuts";
import type { resumeRequest } from "../lib/restore";
import type { GrantSpec } from "../lib/grant";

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
  /** Segura o Claude até o preparo da worktree terminar (wait-for-setup). */
  hold?: boolean;
  /** Terminal comum (shell do sistema), aberto pelo "+" das abas: sem Claude. */
  shell?: boolean;
  /** Concessão do PDD para o Claude desta aba (só vale ao abrir). */
  grant?: GrantSpec | null;
  onStarted: (id: string) => void;
  onSpawnError: (id: string, message: string) => void;
};

export function TerminalView({ sessionId, cwd, visible, focus = true, claudeArgs, prompt, context, externalMcp, env, resume, deferred, hold = false, shell = false, grant, onStarted, onSpawnError }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Valores da criação: a função é chamada uma vez, na montagem ou ao aparecer.
  const spawnRef = useRef<() => void>(() => {});
  spawnRef.current = () => {
    const entry = getTerminal(sessionId);
    if (entry.spawned) return;
    if (hold) {
      if (!entry.waiting) {
        entry.waiting = true;
        entry.term.write("\x1b[2mO Claude abre quando o setup do orca.yaml terminar (setupAgentStartupPolicy: wait-for-setup)…\x1b[0m\r\n");
      }
      return;
    }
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
      shell,
      grant: grant ?? null,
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
    entry.term.attachCustomKeyEventHandler((e) => {
      const key = terminalKey(e, isMac);
      // Ctrl+V: o xterm deixa passar e o colar do sistema entra pelo evento de colar.
      if (key === "paste") return false;
      if (key === "newline") {
        e.preventDefault();
        if (e.type === "keydown") entry.term.input("\x1b\r");
        return false;
      }
      return !(e.type === "keydown" && matchShortcut(e, isMac));
    });

    if (!deferred) spawnRef.current();

    const observer = new ResizeObserver(fitSafely);
    observer.observe(host);
    return () => observer.disconnect();
    // claudeArgs, prompt e resume só valem na criação da sessão.
  }, [sessionId, cwd]);

  // wait-for-setup: abre o Claude quando o preparo termina.
  useEffect(() => {
    if (!hold && !deferred) spawnRef.current();
  }, [hold, deferred]);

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
