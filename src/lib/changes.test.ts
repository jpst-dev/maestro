import { expect, it } from "vitest";
import * as changes from "./changes";
import type { Change } from "./code";
import { centerTabs, NEW_CENTER } from "./centerTabs";

const files: Change[] = [{ path: "a.ts", status: "M" }, { path: "b.ts", status: "?" }];

it("only includes local files, mapping back to repository paths for delivery", () => {
  expect(changes.pickedPaths(files, new Set())).toBeNull();
  expect(changes.pickedPaths(files, new Set(["a.ts"]))).toEqual(["b.ts"]);
  expect(changes.pickedPaths(files, new Set(["a.ts","b.ts"]))).toEqual([]);
  expect(changes.pickedPaths(files, new Set(), "src/")).toEqual(["src/a.ts","src/b.ts"]);
  expect(changes.sessionChanges([...files,{path:"src/a.ts",status:"D"}], "src/")).toEqual([{path:"a.ts",status:"D"}]);
});

it.each(["", "   "])("restores a cleared edit during a send (%j) and drops only new blanks", text => {
  const panel: changes.ReviewState = { comments: [{...note}, {...second}] };
  const batch = changes.beginReview(panel, "a", panel.comments)!;
  Object.assign(panel.comments[0], { previous: {text:note.text,version:note.version}, draft: true, text, version: 3 });
  panel.comments.push({...second, id:"new", draft:true, text});
  panel.comments = changes.leaveBlankDrafts(panel.comments);
  expect(panel.comments).toEqual([{...note,draft:false},second]);
  changes.finishReview(panel,batch,true);
  expect(panel.comments).toEqual([]);
});

it("never includes a draft when the review changes before sending", () => {
  const draft = {...note, draft:true, previous:{text:"Old",version:0}};
  const panel = { comments:[draft,second] };
  expect(changes.beginReview(panel,"a",[draft])).toBeNull();
  expect(changes.beginReview(panel,"a",panel.comments)?.notes).toEqual([second]);
});

it("keeps local and committed comparisons separate from a dirty working tab", () => {
  expect(centerTabs(NEW_CENTER, false, ["a.ts"], false, ["diff:local:a.ts","diff:committed:a.ts"])).toEqual(
    ["agent","file:a.ts","diff:local:a.ts","diff:committed:a.ts"]);
});

it("does not total unknown lines as zero", () => {
  expect(changes.totals([{added:4,removed:1},{added:12,removed:0}])).toEqual({ added:16, removed:1 });
  expect(changes.totals([{added:4,removed:1},{added:null,removed:null}])).toBeNull();
});

it("preserves the comparison identity only for the same resolved Git references", () => {
  const rev = {branch:"topic",base:"dev",baseRef:"refs/heads/dev",headSha:"a",baseSha:"b",mergeBaseSha:"c"};
  const key = changes.revisionKey(rev);
  expect(changes.revisionKey({...rev})).toBe(key);
  for (const field of Object.keys(rev)) {
    expect(changes.revisionKey({...rev,[field]:"other"})).not.toBe(key);
  }
});

const note = { id:"one", path:"src/A.cs", line:142, text:"Original", snippet:"x", fromDiff:true, version:1 };
const second = { ...note, id:"two", path:"tests/A.cs" };
it.each([true,false])("only acknowledges the version sent, draft=%s", draft => {
  const panel = { comments:[{...note},second] };
  const batch = changes.beginReview(panel,"a",panel.comments);
  expect(batch?.notes.map(n => n.path)).toEqual(["src/A.cs","tests/A.cs"]);
  Object.assign(panel.comments[0],{text:"Revised",version:2,draft});
  expect(batch?.notes[0].text).toBe("Original");
  changes.finishReview(panel,batch!,true);
  expect(panel.comments).toEqual([{...note,text:"Revised",version:2,draft}]);
});

for (const success of [true,false]) for (const late of [true,false]) {
  it.each(["cancel","keep","change"])("settles %s once (success="+success+", finish before leaving edit="+late+")", action => {
    const panel: changes.ReviewState = {comments:[{...note}]};
    const batch = changes.beginReview(panel,"a",panel.comments)!;
    const draft = panel.comments[0];
    Object.assign(draft,{draft:true, previous:{text:note.text,version:note.version}, version:5,
      text:action==="change" ? "Updated" : "  Original  "});
    if (late) changes.finishReview(panel,batch,success);
    expect(panel.comments[0]?.draft).toBe(true);
    const saved = action==="cancel" ? changes.cancelDraft(draft) : changes.keepDraft(draft,draft.text);
    panel.comments = saved ? [saved] : [];
    if (!late) changes.finishReview(panel,batch,success);
    panel.comments.push(second);
    const next = changes.beginReview(panel,"a",panel.comments)!;
    const expected = action==="change" ? ["Updated"] : success ? [] : [note.text];
    expect(next.notes.map(n=>n.text)).toEqual([...expected,second.text]);
  });
}

it("blocks concurrent entries and releases only the owner after failure", () => {
  const panel = { comments:[note] }, other = { comments:[second] };
  const batch = changes.beginReview(panel,"a",[note])!;
  expect(changes.beginReview(panel,"a",[note])).toBeNull();
  changes.finishReview(other,batch,true);
  expect(other.comments).toEqual([second]);
  changes.finishReview(panel,batch,false);
  expect(panel.comments).toEqual([note]);
  const retry = changes.beginReview(panel,"a",[note])!;
  changes.finishReview(panel,batch,true);
  expect(panel.comments).toEqual([note]);
  changes.finishReview(panel,retry,true);
  expect(panel.comments).toEqual([]);
});
