import { expect, it, vi } from "vitest";
import { captureTask, stopTask } from "./sessionClose";
import type { Session } from "../types";

const task: Session = { id: "a", projectId: "p", branch: "test", cwd: "folder", title: "Test", status: "idle" };
it.each(["reopen", "move", "replace", "shell", "conversation"])("invalidates pending close after %s", async change => {
  let current = task;
  let terminal = "one";
  let shells: number[] = [];
  const target = captureTask(task, () => current, () => "root", () => shells, () => terminal);
  const stop = vi.fn();
  if (change === "reopen") current = { ...task, restarts: 1 };
  if (change === "move") current = { ...task, cwd: "other" };
  if (change === "replace") terminal = "two";
  if (change === "conversation") current = { ...task, claudeSession: "other" };
  if (change === "shell") shells = [1];
  await expect(stopTask(target, async () => {}, stop)).rejects.toThrow();
  expect(stop).not.toHaveBeenCalled();
});

it("reserves and stops only remaining launches after a partial failure", async () => {
  let main: string | undefined = "a";
  const target = captureTask(task, () => task, () => "root", () => [1], id => id === "a" ? main : id);
  const stop = vi.fn(async (id: string) => {
    if (id === "a") main = undefined;
    else throw Error("busy");
  });
  await expect(stopTask(target, async () => {}, stop)).rejects.toThrow("busy");
  expect(target.terminals).toEqual([["a-sh1", "a-sh1"]]);
  const retry = vi.fn(async () => {});
  await stopTask(target, async () => {}, retry);
  expect(retry).toHaveBeenCalledExactlyOnceWith("a-sh1", "a-sh1");
  expect(target.terminals).toEqual([]);
  main = "new";
  expect(() => target.check()).toThrow();
});

it("propagates a failed shell stop and never targets a replacement", async () => {
  const target = captureTask(task, () => task, () => "root", () => [1], id => id);
  const stopped: string[] = [];
  await expect(stopTask(target, async () => {}, async id => {
    stopped.push(id);
    if (id !== "a") throw Error("busy");
  })).rejects.toThrow("busy");
  expect(stopped).toEqual(["a", "a-sh1"]);
});
