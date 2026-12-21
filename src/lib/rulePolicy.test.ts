import { describe, expect, it } from "vitest";
import { blankRule, duplicateRule, previewRule, resolveEffect, activationIssue, overlaps, templateRule, type RuleEvent } from "./rulePolicy";

const caps = { me: true, mepro: true, gitlab: true, reviewProjects: ["a"] };
const draft = { ...templateRule("comment"), name: "Retorno", projectIds: ["a","b"] };
const rule = { ...draft, id: "r", version: 1, mode: "ask" as const, remoteIds: [17,18] };
const event: RuleEvent = { trigger: "comment", projectId: "a", remoteId: 17, branch: "fix/login", pdd: "PI-81", label: ["api"], key: "k" };

describe("personalized rules", () => {
  it("from_scratch", () => {
    expect(blankRule()).toMatchObject({ name:"", projectIds:[], mode:"off", where:{} });
    expect(duplicateRule(rule)).toMatchObject({ id:"", version:0, mode:"off", remoteIds:[] });
    expect(activationIssue({ ...draft, projectIds:[] }, caps)).toBeTruthy();
  });
  it("and_filters", () => {
    const filtered = { ...draft, where:{ prefix:"fix/", label:"api", pdd:"PI-81" } };
    const events = [event, { ...event, projectId:"b" }, { ...event, branch:"main" }, { ...event, projectId:"c" }];
    expect(previewRule(filtered, events, caps).map(r => r.match)).toEqual(["yes","yes","no","no"]);
    expect(previewRule({ ...draft, projectIds:[] }, events, caps).every(r=>r.match==="no")).toBe(true);
  });
  it("unknown_pdd", () => {
    const filtered = { ...rule, where:{ pdd:"PI-81" } };
    expect(resolveEffect({ ...event, pdd:undefined }, [filtered], "auto").kind).toBe("check");
    expect(resolveEffect({ ...event, pdd:"PI-7" }, [filtered], "auto").kind).toBe("legacy");
  });
  it("overlap_global_and_project", () => {
    expect(resolveEffect(event, [rule], "auto").kind).toBe("ask");
    expect(resolveEffect({ ...event, projectId:"c", remoteId:20 }, [rule], "auto")).toMatchObject({ kind:"legacy", mode:"auto" });
    expect(resolveEffect(event, [rule, { ...rule, id:"r2" }], "auto").kind).toBe("check");
    expect(overlaps({ ...rule, where:{ prefix:"fix/" } }, { ...rule, where:{ prefix:"feat/" } })).toBe(false);
  });
  it("same_remote_two_folders", () => {
    const alias = { ...rule, id:"r2", projectIds:["c"], remoteIds:[17] };
    expect(overlaps(rule, alias)).toBe(true);
    expect(resolveEffect(event,[alias],"auto").kind).toBe("ask");
    expect(resolveEffect({ ...event, remoteId:99 },[rule],"auto").kind).toBe("check");
  });
  it("auto_session_blocked", () => {
    expect(activationIssue({ ...rule, mode:"auto" },caps)).toBeTruthy();
    expect(activationIssue({ ...rule, trigger:"qa" },{...caps,me:false})).toBeTruthy();
    expect(activationIssue({ ...rule, action:"transition" },caps)).toBeTruthy();
  });
  it("paused_custom_falls_back", () => {
    expect(resolveEffect(event,[{ ...rule, mode:"off" }],"auto")).toEqual({kind:"legacy", mode:"auto"});
  });
  it("supports passive suggestions after merge and rejects terminal commands", () => {
    expect(activationIssue({...draft, trigger:"merged", action:"suggestArchive", instructions:"",projectIds:["a"]},caps)).toBeUndefined();
    for (const instructions of ["/clear","!git status","a\nsecond","\x1b[0m"]) {
      expect(activationIssue({...draft,instructions},caps)).toBeTruthy();
    }
  });
  it("duplicate_event", () => {
    expect(resolveEffect({ ...event, handled:true },[rule],"auto").kind).toBe("skip");
  });
});
