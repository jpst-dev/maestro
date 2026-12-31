import { useEffect, useRef } from "react";
import { invoke } from "../lib/diagnostics";
import { enableGpu, getTerminal, startTerminal, terminalLaunch } from "../lib/terminals";
import { isMac, matchShortcut, terminalKey } from "../lib/shortcuts";
import type { resumeRequest } from "../lib/restore";
import { grantStamp, type GrantSpec } from "../lib/grant";
import { attachmentRef, pasteImages } from "../lib/chat";
import { useFileDrop } from "../lib/drop";
import { TerminalFoot, type FootProps } from "./TerminalFoot";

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
  /** Aba do Codex: abre o `codex` no lugar do `claude` (claudeArgs = extras do Codex). */
  codex?: { model: string | null; effort: string | null; bypassHookTrust: boolean } | null;
  generation?: number;
  foot: Omit<FootProps, "terminalId">;
  onStarting?: (id: string, generation: number, grant: string) => void;
  /** `grant` é a identidade da concessão que foi de fato nesta abertura. */
  onStarted: (id: string, generation: number, grant: string) => void;
  onSpawnError: (id: string, generation: number, message: string) => void;
};

export function TerminalView({ sessionId, cwd, visible, focus = true, claudeArgs, prompt, context, externalMcp, env, resume, deferred, hold = false, shell = false, grant, codex, generation = 0, foot, onStarting, onStarted, onSpawnError }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // Arquivo colado ou solto entra como @caminho no Claude; no terminal comum, entre aspas.
  const typePaths = (paths: string[]) => {
    if (paths.length) getTerminal(sessionId).term.input(paths.map((p) => (shell ? `"${p}"` : attachmentRef(p, cwd))).join(" ") + " ");
  };
  useFileDrop(ref, (paths) => {
    typePaths(paths);
    getTerminal(sessionId).term.focus();
  });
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
    const stamp = grantStamp(grant ?? null);
    onStarting?.(sessionId, generation, stamp);
    startTerminal(() => invoke<boolean>("pty_spawn", {
      id: sessionId,
      launch: entry.launch,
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
      codex: codex ?? null,
    }), () => entry.launch === terminalLaunch(sessionId))
      .then(() => {
        if (entry.launch === terminalLaunch(sessionId)) onStarted(sessionId, generation, stamp);
      })
      .catch((e) => {
        if (entry.launch !== terminalLaunch(sessionId)) return;
        entry.exited = true;
        entry.term.write(`\r\n\x1b[31m${String(e)}\x1b[0m\r\n`);
        onSpawnError(sessionId, generation, String(e));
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
    // Tab pela interface não entra no shell. A aba e o clique ainda focam a entrada.
    if (entry.term.textarea) entry.term.textarea.tabIndex = -1;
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
      return !(e.type === "keydown" && matchShortcut(e, isMac, true));
    });

    // Print colado vira arquivo e entra como @caminho, igual ao chat (o xterm só cola texto).
    const onPaste = async (e: ClipboardEvent) => {
      const images = pasteImages([...(e.clipboardData?.files ?? [])], e.clipboardData?.getData("text/plain") ?? "");
      if (!images.length) return;
      e.preventDefault();
      e.stopPropagation();
      const paths: string[] = [];
      for (const f of images) {
        const ext = f.type.slice(6) === "jpeg" ? "jpg" : f.type.slice(6);
        try {
          paths.push(await invoke<string>("chat_save_image", { session: sessionId, ext, data: Array.from(new Uint8Array(await f.arrayBuffer())) }));
        } catch (err) {
          entry.term.write(`\r\n\x1b[31mNão deu para colar a imagem: ${String(err)}\x1b[0m\r\n`);
        }
      }
      typePaths(paths);
    };
    host.addEventListener("paste", onPaste, true);

    if (!deferred) spawnRef.current();

    const observer = new ResizeObserver(fitSafely);
    observer.observe(host);
    return () => {
      observer.disconnect();
      host.removeEventListener("paste", onPaste, true);
    };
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
      const previous = document.activeElement;
      const frame = requestAnimationFrame(() => {
        const host = ref.current;
        if (!host || !host.offsetWidth) return;
        entry.fit.fit();
        if (!focus) return entry.term.blur();
        if (host.closest("[inert]") || document.querySelector("dialog[open], .popover")) return;
        if (document.activeElement?.closest(".session-side, .task-details-btn, .focus-rest, .sidebar :is(input, textarea)")) return;
        if (document.activeElement === previous || document.activeElement === document.body) entry.term.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [visible, focus, sessionId]);

  return (
    <div className="terminal-view" hidden={!visible}>
      <div ref={ref} className="terminal-host" data-drop />
      <TerminalFoot terminalId={sessionId} {...foot} />
    </div>
  );
}
