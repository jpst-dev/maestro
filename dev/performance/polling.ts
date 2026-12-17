// Offline experiment only. Never used by the application to schedule a request.
import type { BuildState, ChangeState } from "../../src/lib/board";
import { emptyReview, quietSession } from "../../src/lib/reviewPoll";
import type { Session } from "../../src/types";

export type Observation = {
  session: Session;
  change?: ChangeState;
  build?: BuildState;
  visible?: boolean;
};
type Trigger = "timer" | "manual" | "focus" | "resume" | "configuration" | "branch";

export function shouldRead({ session, change, build, visible }: Observation, minute: number, slot: number, trigger: Trigger = "timer") {
  return trigger !== "timer" || !!visible || !quietSession(session) || !emptyReview(change, build) || minute % 3 === slot % 3;
}

// One review and one CI command per read. No setup, focus change or manual refresh.
export function simulate(open: number, active: number, protectedIdle: number) {
  let busiest = 0;
  let candidate = 0;
  for (let minute = 1; minute <= 12; minute++) {
    let commands = 0;
    for (let i = 0; i < open; i++) {
      const status = i < active ? "working" : i < active + protectedIdle ? "finished" : "idle";
      const row: Observation = {
        session: { id: String(i), title: "Test", projectId: "p", cwd: "work", branch: "test/" + i, status },
        change: { cr: null }, build: { builds: [], error: null },
      };
      if (shouldRead(row, minute, i)) commands += 2;
    }
    candidate += commands;
    busiest = Math.max(busiest, commands);
  }
  return { current: open * 12 * 2, candidate, busiest };
}
