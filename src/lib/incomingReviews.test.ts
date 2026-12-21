import { describe, expect, it } from "vitest";
import { clearReviewStatus, removeRequest, revokeScope, mergeIncoming, mergeBatches, type ReviewBatch, type IncomingReview } from "./incomingReviews";

function batch(projectId = 1, userId = 7): ReviewBatch {
  const scope = { userId, instance: "https://git.example", projectId, edition: "me" as const };
  const localProjectIds = ["p" + projectId];
  const row: IncomingReview = {
    id: [userId, projectId, 42].join("/"), scope, localProjectIds, iid: 42, title: "Feature", author: "ana", url: "",
    sourceBranch: "feat", targetBranch: "main", checkedAt: 10, version: null, revision: null, myApproval: "unknown", done: false,
  };
  return { scope, localProjectIds, state: "complete", rows: [row], checkedAt: 10 };
}

describe("incoming reviews", () => {
  it("clears only the exact revision badge after deleting history", () => {
    const a=batch(), b=batch(2);
    const row={...a.rows[0],revision:"v1",done:true,automatic:{partial:false,findings:2}};
    a.rows=[row];
    expect(clearReviewStatus([a],row.id,"v2")[0]).toBe(a);
    const [updated,other]=clearReviewStatus([a,b],row.id,"v1");
    expect(updated.rows[0].automatic).toBeUndefined();
    expect(updated.rows[0].done).toBe(true);
    expect(row.automatic.findings).toBe(2);
    expect(other).toBe(b);
  });
  it("removes the refused scope from the board and attention until a new query", () => {
    const a = batch(), b = batch(2);
    const [revoked, kept] = revokeScope([a,b],a.rows[0].id);
    expect(revoked).toMatchObject({state:"denied",rows:[],checkedAt:null});
    expect(kept).toEqual(b);
    expect(mergeIncoming(revoked, { ...a, state:"error", rows:[] }).rows).toEqual([]);
    expect(mergeIncoming(revoked, a)).toEqual(a);
  });
  it("removes only an ended request and keeps sibling MRs available", () => {
    const a = batch(), b = batch(2);
    const other = { ...a.rows[0], iid:43, id:"7/1/43" };
    a.rows.push(other);
    const [updated, untouched] = removeRequest([a,b],a.rows[0].id);
    expect(updated).toMatchObject({state:"complete",rows:[other],checkedAt:10,scope:a.scope});
    expect(untouched).toBe(b);
    expect(a.rows).toHaveLength(2);
  });
  it("same_iid_two_projects", () => {
    const a = batch(), b = batch(2);
    expect(mergeBatches([a], [a, b]).flatMap(x => x.rows.map(r => r.id))).toEqual(["7/1/42", "7/2/42"]);
    expect(mergeBatches([a, b], [b])).toEqual([b]);
  });
  it("second_page_failed keeps the timestamp until a complete snapshot", () => {
    const a = batch();
    const failed = { ...a, state: "error" as const, checkedAt: null, rows: [] };
    const stale = mergeIncoming(a, failed);
    expect(stale).toMatchObject({ state: "stale", rows: a.rows, checkedAt: 10 });
    expect(mergeIncoming(stale, { ...a, rows: [] }).rows).toHaveLength(0);
    expect(mergeIncoming(stale, { ...failed, state: "denied" }).rows).toHaveLength(0);
  });
  it("account_changed_in_flight never inherits another snapshot", () => {
    const a = batch();
    for (const scope of [batch(1, 8).scope, null, batch(2).scope]) {
      expect(mergeIncoming(a, { ...a, state: "error", scope, checkedAt: null, rows: [] }).rows).toHaveLength(0);
    }
  });
});

it("keeps only matching past completions uncertain while local history cannot be read", () => {
  const previous = batch();
  const row = { ...previous.rows[0], revision: "v1", done: true, myApproval: "present" as const };
  previous.rows = [row];
  const fresh = { ...row, done: false };
  const locked = { ...previous, rows: [fresh], historyUnavailable: true };
  const first = mergeIncoming(previous, locked);
  expect(first.rows[0]).toMatchObject({ done: false, completionUnconfirmed: true });
  expect(mergeIncoming(first, locked).rows[0].completionUnconfirmed).toBe(true);
  for (const change of [{ revision: "v2" }, { revision: null }, { id: "new" }, { myApproval: "absent" as const }, { completionUnconfirmed: false }]) {
    expect(mergeIncoming(previous, { ...locked, rows: [{ ...fresh, ...change }] }).rows[0].completionUnconfirmed).not.toBe(true);
  }
  expect(mergeIncoming(previous, { ...locked, scope: batch(1, 8).scope }).rows[0].completionUnconfirmed).not.toBe(true);
  expect(mergeIncoming(first, previous).rows[0]).toEqual(row);
  expect(mergeIncoming(first, { ...locked, historyUnavailable: false }).rows[0]).toEqual(fresh);
});
