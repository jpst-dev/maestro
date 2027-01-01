import { expect, it } from "vitest";
import { modePatch } from "./automations";
import { DEFAULT_SETTINGS, type Settings } from "./storage";
import { settingsWrites, changedSettings } from "./settingsWrites";

it("serializes changes across screens and merges them into the last successful write", async () => {
  const original = { ...DEFAULT_SETTINGS, ...modePatch(DEFAULT_SETTINGS, "comments", "auto") };
  const writes: Settings[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let current = original;
  const queue = settingsWrites(original, async next => {
    writes.push(next);
    if (writes.length === 1) await delayed;
  }, next => { current = next; });
  const first = queue.write(s => modePatch(s, "comments", "off"));
  const second = queue.write(s => modePatch(s, "ci", "off"));
  const other = changedSettings(original, { ...original, notify: !original.notify });
  const third = queue.write(() => other);
  const fourth = queue.write(s => modePatch(s, "status", "off"));
  await Promise.resolve();
  expect(writes).toHaveLength(1);
  expect(current).toBe(original);
  release();
  await Promise.all([first, second, third, fourth]);
  expect(current).toEqual(writes[3]);
  expect(current.feedbackModes).toEqual({ ...original.feedbackModes, comments: "off", ci: "off" });
  expect(current.meproFlow).toBe("off");
  expect(current.notify).toBe(!original.notify);
});

it("never replays a failed activation or adopts stale modes from a settings form", async () => {
  const original = DEFAULT_SETTINGS;
  let current = original;
  let fail = true;
  const queue = settingsWrites(original, async () => {
    if (fail) { fail = false; throw Error("disk"); }
  }, next => { current = next; });
  const failed = queue.write(s => modePatch(s, "ci", "auto"));
  const ok = queue.write(s => modePatch(s, "comments", "off"));
  await expect(failed).rejects.toThrow("disk");
  await ok;
  await queue.write(() => changedSettings(current, { ...original, model: "test", meproFlow: "auto" }));
  expect(current.feedbackModes).toEqual({ ...original.feedbackModes, comments: "off" });
  expect(current.meproFlow).toBe(original.meproFlow);
  expect(current.model).toBe("test");
});

it.each([true,false])("retains A → B → A form edits when the first write fails: %s", async fail => {
  const initial = DEFAULT_SETTINGS;
  const writes: Settings[] = [];
  let release!: () => void;
  const hold = new Promise<void>(r => { release = r; });
  const queue = settingsWrites(initial, async s => {
    writes.push(s);
    if (writes.length === 1) { await hold; if (fail) throw Error("disk"); }
  }, () => {});
  const first = queue.form({ ...initial, permissionMode: "acceptEdits" });
  const second = queue.form(initial);
  const third = queue.write(s => modePatch(s, "ci", "off"));
  release();
  const result = await Promise.allSettled([first,second,third]);
  expect(result[0].status).toBe(fail ? "rejected" : "fulfilled");
  expect(writes.map(s => s.permissionMode)).toEqual(["acceptEdits",initial.permissionMode,initial.permissionMode]);
  expect(writes[2].feedbackModes.ci).toBe("off");
});
