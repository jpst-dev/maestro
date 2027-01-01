import type { Opened } from "./ship";

export type ShipPlan = { mode: "commit" | "push" | "request" } | { mode: "retry" | "clean"; sha: string };
export type ShipRun = { active?: { interrupted: boolean } };
export type ShipResult =
  | { kind: "refused" } | { kind: "changed" }
  | { kind: "committed" | "sent"; sha: string }
  | { kind: "opened"; sha: string; result: Opened }
  | { kind: "pending"; sha: string; error: string }
  | { kind: "uncertain"; stage: "commit" | "request" | "push"; sha?: string; error: string };

type ShipIO = {
  current: () => boolean;
  head: () => Promise<string | null>;
  commit: () => Promise<string>;
  committed: () => void;
  push: (sha: string) => Promise<void>;
  open: (sha: string) => Promise<Opened>;
};

const errorText = (e: unknown) => String(e).replace(/^Error: /, "");

/** The reservation belongs to the session, even when the dialog is gone. */
export async function runShip(state: ShipRun, plan: ShipPlan, io: ShipIO): Promise<ShipResult | undefined> {
  if (state.active) return;
  const attempt = state.active = { interrupted: false };
  try {
    let sha: string;
    if ("sha" in plan) {
      sha = plan.sha;
      if (plan.mode === "clean") {
        const head = await io.head().catch(() => null);
        if (!head || head !== sha || attempt.interrupted || !io.current()) return { kind: "changed" };
      }
    } else {
      try {
        sha = await io.commit();
        if (!/^[a-f0-9]{4,64}$/i.test(sha)) throw new Error("O Git não confirmou a revisão.");
      } catch (error) {
        const message = errorText(error);
        if (message.startsWith("Os arquivos mudaram")) return { kind: "refused" };
        return { kind: "uncertain", stage: "commit", error: message };
      }
      try {
        io.committed();
      } catch {
        if (plan.mode !== "commit") return { kind: "pending", sha, error: "O commit foi criado. A atualização local foi interrompida antes do envio." };
      }
      if (plan.mode === "commit") return { kind: "committed", sha };
      if (attempt.interrupted || !io.current()) return { kind: "pending", sha, error: "O contexto mudou antes do envio." };
    }
    if (plan.mode === "push" || plan.mode === "retry") {
      try {
        await io.push(sha);
        return { kind: "sent", sha };
      } catch (error) {
        const message = errorText(error);
        // The command reports a failed Git operation with a stable prefix.
        if (message.startsWith("O push falhou:") || message.includes("Nada foi enviado") || message.includes("nada foi enviado")) {
          return { kind: "pending", sha, error: message };
        }
        return { kind: "uncertain", stage: "push", sha, error: message };
      }
    }
    try {
      // Both providers push as part of opening. Never replay this operation.
      const result = await io.open(sha);
      if (typeof result?.created !== "boolean") throw new Error("O servidor não confirmou a resposta.");
      return { kind: "opened", sha, result };
    } catch (error) {
      const message = errorText(error);
      if (message.startsWith("O push falhou:")) return { kind: "pending", sha, error: message };
      return { kind: "uncertain", stage: "request", sha, error: message };
    }
  } finally {
    if (state.active === attempt) state.active = undefined;
  }
}
