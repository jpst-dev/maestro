import { ReviewError, type ReviewRun, type ReviewSnapshot } from "./reviewSession";
import { invoke } from "./diagnostics";
import type { ReviewBatch } from "./incomingReviews";

export function listIncomingReviews(projectIds: string[], gitlabUrl: string) {
  return invoke<ReviewBatch[]>("list_incoming_reviews", { projectIds, gitlabUrl });
}

export function setReviewDone(id: string, revision: string, done: boolean) {
  return invoke<void>("set_review_done", { id, revision, done });
}

async function review<T>(command:string, args:Record<string,unknown>) {
  try { return await invoke<T>(command, args); }
  catch (e) { throw new ReviewError(typeof e === "string" ? e : "incomplete"); }
}
export async function readReviewDiff(id:string, revision:string) {
  const snapshot = await review<ReviewSnapshot>("read_review_diff", { id, revision });
  if (snapshot.id !== id || snapshot.revision !== revision) throw new ReviewError("changed");
  return snapshot;
}
export async function analyzeReview(data:ReviewSnapshot, runId:string) {
  const { id, revision, receipt:stamp } = data;
  const run = await review<ReviewRun>("analyze_review", { id, revision, stamp, profileId:"review", runId });
  if (run.id !== runId || run.reviewId !== id || run.revision !== revision) throw new ReviewError("changed");
  return run;
}
export function cancelReviewRun(runId:string) {
  return review<void>("cancel_review_run", { runId });
}
