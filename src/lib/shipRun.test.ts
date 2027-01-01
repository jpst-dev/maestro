import { expect, it, vi } from "vitest";
import { runShip, type ShipRun, type ShipPlan } from "./shipRun";

const sha = "abc1234";
function setup() {
  const state: ShipRun = {};
  const io = {
    commit: vi.fn(async () => sha), push: vi.fn(async (_sha: string) => {}),
    open: vi.fn(async (_sha: string) => ({created:true, note:null, url:null})),
    head: vi.fn(async () => "a".repeat(40)), committed: vi.fn(), current: vi.fn(() => true),
  };
  const run = (plan: ShipPlan) => runShip(state, plan, io);
  return {state,io,run};
}

it("reserves synchronously and never resumes an interrupted attempt", async () => {
  const {state,io,run} = setup();
  const first = run({mode:"push"});
  const second = run({mode:"push"});
  state.active!.interrupted = true;
  expect(await second).toBeUndefined();
  expect(await first).toMatchObject({kind:"pending",sha});
  expect(io.push).not.toHaveBeenCalled();
  expect(io.commit).toHaveBeenCalledTimes(1);
  expect(io.committed).toHaveBeenCalledOnce();
  expect(state.active).toBeUndefined();
});

it("rejects a stale destination between local work and the external action", async () => {
  for (const mode of ["push","request"] as const) {
    const {io,run} = setup();
    io.committed.mockImplementationOnce(() => { io.current.mockReturnValue(false); });
    expect(await run({mode})).toMatchObject({kind:"pending",sha});
    expect(io.push).not.toHaveBeenCalled();
    expect(io.open).not.toHaveBeenCalled();
  }
  const {io,run} = setup();
  const head = "a".repeat(40);
  io.head.mockImplementationOnce(async () => { io.current.mockReturnValue(false); return head; });
  expect(await run({mode:"clean",sha:head})).toMatchObject({kind:"changed"});
  expect(io.open).not.toHaveBeenCalled();
});

it("checks the pinned local revision even for an entirely clean branch", async () => {
  const {run,io} = setup();
  const head = "a".repeat(40);
  for (const result of [null, "b".repeat(40)]) {
    io.head.mockResolvedValueOnce(result as string);
    expect(await run({mode:"clean",sha:head})).toMatchObject({kind:"changed"});
  }
  expect(io.open).not.toHaveBeenCalled();
  await run({mode:"clean",sha:head});
  expect(io.open).toHaveBeenCalledWith(head);
  expect(io.commit).not.toHaveBeenCalled();
  expect(io.push).not.toHaveBeenCalled();
});

it("keeps the SHA after failure and retries only the push", async () => {
  const {run,io} = setup();
  io.push.mockRejectedValueOnce("O push falhou: offline").mockRejectedValueOnce("O push falhou: offline");
  expect(await run({mode:"push"})).toMatchObject({kind:"pending",sha});
  await run({mode:"retry",sha});
  await run({mode:"retry",sha});
  expect(io.push.mock.calls).toEqual([[sha],[sha],[sha]]);
  expect(io.commit).toHaveBeenCalledOnce();
  expect(io.committed).toHaveBeenCalledOnce();
  expect(io.open).not.toHaveBeenCalled();
});

it("never replays an uncertain commit or composed request", async () => {
  const {run,io} = setup();
  io.commit.mockRejectedValueOnce("no response").mockRejectedValueOnce(new Error("Os arquivos mudaram"));
  expect(await run({mode:"request"})).toMatchObject({kind:"uncertain",stage:"commit"});
  expect(await run({mode:"request"})).toMatchObject({kind:"refused"});
  io.open.mockRejectedValueOnce("response lost");
  expect(await run({mode:"request"})).toMatchObject({kind:"uncertain",stage:"request",sha});
  expect(io.open).toHaveBeenCalledOnce();
  expect(io.push).not.toHaveBeenCalled();
});

it("does not report a lost push response as proof that the branch still needs sending", async () => {
  const {run,io} = setup();
  io.push.mockRejectedValueOnce(new Error("Resposta perdida"));
  expect(await run({mode:"push"})).toMatchObject({kind:"uncertain",stage:"push",sha});
  expect(io.open).not.toHaveBeenCalled();
});

it("keeps the confirmed SHA even when a local callback fails", async () => {
  const {run,io} = setup();
  io.committed.mockImplementationOnce(() => { throw new Error("display"); });
  expect(await run({mode:"push"})).toMatchObject({kind:"pending",sha});
  expect(io.push).not.toHaveBeenCalled();
});

it("preserves an explicitly failed push from the composed command without retrying creation", async () => {
  const {run,io} = setup();
  io.open.mockRejectedValueOnce("O push falhou: offline");
  expect(await run({mode:"request"})).toMatchObject({kind:"pending",sha});
  await run({mode:"retry",sha});
  expect(io.commit).toHaveBeenCalledOnce();
  expect(io.open).toHaveBeenCalledOnce();
  expect(io.push).toHaveBeenCalledWith(sha);
});
