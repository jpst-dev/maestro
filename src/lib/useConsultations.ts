import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Project, Session } from "../types";
import { invoke } from "./diagnostics";
import { EDITION } from "./edition";
import { hasTrustCue, parseTerminalPrompt } from "./chat";
import { callTab, type TabTerminal } from "./consultationCall";
import { ConsultationBook, opinionOf } from "./consultations";
import { isPermissionPending, openRequests } from "./permissions";
import { terminalDraft, terminalDraftText, terminalLaunch, terminalScreen, terminalShown } from "./terminals";
import type { Settings } from "./storage";

function tabTerminal(tab: string, held: () => boolean): TabTerminal {
  const launch = terminalLaunch(tab);
  return {
    same: () => !!launch && terminalLaunch(tab) === launch && !held(),
    asks: () => {
      const screen = terminalScreen(tab);
      return isPermissionPending(tab) || !!openRequests(tab).length || hasTrustCue(screen) || !!parseTerminalPrompt(screen);
    },
    draft: () => terminalDraft(tab, true),
    text: () => terminalDraftText(tab),
    shown: () => terminalShown(tab),
  };
}

/**
 * Subscribe first, then reconcile restored tabs. Events only invalidate a page, never authorize a call.
 * `held` tells whether nothing may be written in the terminal of a tab now.
 */
export function useConsultations(loaded: boolean, sessions: Session[], projects: Project[], settings: Settings, held: (tab: string) => boolean) {
  const heldNow = useRef(held);
  heldNow.current = held;
  const [book] = useState(() => new ConsultationBook(invoke, (tab, id, stopped) => callTab(tab, id, tabTerminal(tab, () => heldNow.current(tab)), invoke, stopped)));
  const entries = useSyncExternalStore(book.subscribe, book.snapshot);
  const ready = useRef(false);
  const enabled = loaded && EDITION.id === "personal";
  const models = JSON.stringify([settings.model, settings.effort, settings.codexModel, settings.codexEffort]);

  useLayoutEffect(() => {
    if (!enabled || book.unavailable) return;
    const scopes = new Map<string, string>();
    for (const s of sessions) {
      const project = projects.find(p => p.id === s.projectId);
      if (project && !s.opening) scopes.set(s.id, JSON.stringify([s.projectId, project.path, s.cwd, s.branch, s.agent, s.restarts]));
    }
    const added = book.sync(scopes);
    if (ready.current) for (const tab of added) void book.refresh(tab);
  }, [book, enabled, sessions, projects]);

  useEffect(() => {
    if (!enabled || book.unavailable) return;
    let closed = false;
    const queued = new Set<string>();
    const refresh = () => { void book.recheck(); };
    const start = async () => {
      const off = await getCurrentWindow().listen<{ tab: string }>("consultation://changed", ({ payload }) => {
        if (closed || queued.has(payload.tab)) return;
        queued.add(payload.tab);
        queueMicrotask(() => {
          queued.delete(payload.tab);
          if (!closed) void book.refresh(payload.tab, true);
        });
      });
      if (closed) { off(); return; }
      ready.current = true;
      for (const tab of book.tabs()) {
        if (closed || book.unavailable) break;
        await book.refresh(tab);
      }
      if (closed || book.unavailable) { off(); return; }
      window.addEventListener("focus", refresh);
      await book.checkRetained();
      return off;
    };
    const listening = start().catch(() => undefined);
    return () => {
      closed = true;
      ready.current = false;
      window.removeEventListener("focus", refresh);
      void listening.then(off => off?.());
    };
  }, [enabled, book]);

  useEffect(() => {
    if (enabled) for (const tab of book.snapshot().keys()) void book.refresh(tab);
  }, [enabled, book, models]);

  const notified = useRef(new Map<string, string>());
  useEffect(() => {
    const timers: number[] = [];
    for (const tab of notified.current.keys()) if (!entries.has(tab)) notified.current.delete(tab);
    for (const [tab, entry] of entries) {
      const { decision, running } = opinionOf(entry);
      // Rust gives the other tab 20 seconds to start.
      if (running?.call === "sent") timers.push(window.setTimeout(() => void book.refresh(tab), Math.max(1000, entry.readAt + 21_000 - performance.now())));
      if (!decision) continue;
      if (decision.left != null) {
        const delay = entry.readAt + (decision.left + 1) * 1000 - performance.now();
        timers.push(window.setTimeout(() => void book.refresh(tab), Math.max(1000, delay)));
      }
      if (decision.stage !== "proposed" || notified.current.get(tab) === decision.id) continue;
      notified.current.set(tab, decision.id);
      const visible = document.hasFocus() && Array.from(document.querySelectorAll<HTMLElement>("[data-opinion]"))
        .some(el => el.dataset.opinion === decision.id && el.getClientRects().length);
      if (settings.notify && !visible) {
        void invoke("notify_session", { sessionId: tab, opinion: true, title: EDITION.name, body: "Uma tarefa pede uma segunda opinião." }).catch(() => {});
      }
    }
    return () => timers.forEach(window.clearTimeout);
  }, [book, entries, settings.notify]);
  return { book, entries };
}
