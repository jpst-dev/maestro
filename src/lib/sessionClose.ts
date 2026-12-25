import { shellId } from "./centerTabs";
import type { Session } from "../types";

export function captureTask(session: Session, current: () => Session | undefined, repo: () => string | undefined,
  shells: () => number[], launch: (id: string) => string | undefined) {
  const root = repo();
  const ids = () => [session.id, ...shells().map(n => shellId(session.id, n))];
  const initial = new Map(ids().map(id => [id, launch(id)]));
  const stopped = new Set<string>();
  const terminals: [string, string][] = [];
  for (const [id, value] of initial) if (value) terminals.push([id, value]);
  const check = () => {
    const now = current();
    const active = ids();
    if (!now || repo() !== root || now.id !== session.id || now.projectId !== session.projectId ||
        now.claudeSession !== session.claudeSession || now.restarts !== session.restarts || now.cwd !== session.cwd || now.branch !== session.branch ||
        now.worktreePath !== session.worktreePath || now.title !== session.title || now.agent !== session.agent ||
        now.work?.kind !== session.work?.kind || now.work?.key !== session.work?.key || now.opening !== session.opening ||
        active.some(id => !initial.has(id)) || [...initial].some(([id, value]) => {
          const next = launch(id);
          return !(stopped.has(id) && !next) && (!active.includes(id) || next !== value);
        })) throw Error("A sessão mudou. Confira a tarefa antes de tentar novamente.");
  };
  return { session, root, get terminals() { return terminals.filter(([id]) => !stopped.has(id)); }, check, stopped };
}

export type CloseTarget = ReturnType<typeof captureTask>;

export async function stopTask(target: CloseTarget, authorize: () => Promise<void>, stop: (id: string, launch: string) => Promise<void>) {
  target.check();
  for (const [id, launch] of target.terminals) {
    await authorize();
    target.check();
    await stop(id, launch);
    target.stopped.add(id);
  }
  await authorize();
  target.check();
}
