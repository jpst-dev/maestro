import { invoke } from "./diagnostics";
import type { ReviewBatch } from "./incomingReviews";

export function listIncomingReviews(projectIds: string[], gitlabUrl: string) {
  return invoke<ReviewBatch[]>("list_incoming_reviews", { projectIds, gitlabUrl });
}

export function setReviewDone(id: string, revision: string, done: boolean) {
  return invoke<void>("set_review_done", { id, revision, done });
}
