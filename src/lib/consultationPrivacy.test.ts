import { expect, it, vi } from "vitest";
import { invoke } from "./diagnostics";
import { invoke as ipc } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("never logs consultation errors, even if transport includes private text", async () => {
  const send = vi.mocked(ipc);
  send.mockImplementation(async cmd => {
    if (cmd.startsWith("consultation_")) throw "private text";
    return undefined;
  });
  for (const name of ["view", "review", "confirm", "cancel", "retry", "recover", "tabs"])
    await expect(invoke("consultation_" + name)).rejects.toBe("private text");
  expect(send.mock.calls.some(([cmd]) => cmd === "log_write")).toBe(false);
});
