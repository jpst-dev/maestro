import type { Session } from "../types";
import { observedCr, type ChangeRequest, type ChangeState } from "./board";
import type { SummaryTarget } from "./decisionQueue";
import { currentReturn, type MeproCard } from "./mepro";

export function summaryStage(session: Session, state: ChangeState | undefined, verified: MeproCard | undefined) {
  if (session.mepro?.back === "qa" && verified && currentReturn(session, { [verified.key]: verified })) return "qa";
  return observedCr(state)?.state === "open" ? "review" : "development";
}

export type SummaryPart = "ci" | "review" | "comments";
export type SummaryRequest =
  | { id: string; section: Exclude<SummaryTarget, "pr"> }
  | { id: string; section: "pr"; origin: string; part?: SummaryPart };

// A read-only MR is a valid navigation target too. Keep just its identity, never the discussion.
function origin(s: Session, cr: ChangeRequest | null) {
  const g = cr?.gitlab;
  return JSON.stringify([s.projectId, s.cwd, s.branch, cr?.provider, cr?.webUrl, cr?.number, cr?.state,
    cr?.targetBranch, cr?.headSha, g?.instance, g?.accountId, g?.projectId, g?.project, g?.iid,
    g?.branch, g?.targetBranch, g?.headSha]);
}

export function requestSummary(session: Session, cr: ChangeRequest | null, part?: SummaryPart): SummaryRequest {
  return { id: session.id, section: "pr", origin: origin(session, cr), part };
}

export function sameOrigin(request: SummaryRequest, session: Session, cr: ChangeRequest | null) {
  return request.id === session.id && (request.section !== "pr" || request.origin === origin(session, cr));
}

export const finishReveal = (current: SummaryRequest | null, shown: SummaryRequest) => current === shown ? null : current;
