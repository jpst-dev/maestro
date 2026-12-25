import { runTool, type CheckCall, type McpContext, type ToolResult } from "./mcpTools";

export type Call = {
  requestId: number;
  instance: string;
  launch: string;
  sessionId: string;
  tool: string;
  args: Record<string, unknown>;
};

export async function handleCall(
  call: Call,
  context: (check: CheckCall, call: Call) => Omit<McpContext, "sessionId">,
  launchOf: (id: string) => string | undefined,
  authorize: (command: "mcp_claim" | "mcp_current") => Promise<boolean>,
  respond: (result: ToolResult) => Promise<void>,
  warn?: (message: string) => void,
) {
  const matches = () => !!call.launch && launchOf(call.sessionId) === call.launch;
  if (!matches() || !await authorize("mcp_claim").catch(() => false)) return;
  const check: CheckCall = async (created) => {
    if (!await authorize("mcp_current").catch(() => false) || !matches()) {
      if (created?.kind === "card") {
        warn?.(`A sessão foi encerrada ou o pedido expirou. A tarefa ${created.key} está no ME.PRO. Confira o card antes de tentar abrir a aba de novo.`);
      } else if (created) {
        const detail = created.kind === "clone"
          ? "O repositório foi clonado, mas ficou fora do Maestro. Adicione a pasta pelo menu de projetos."
          : "A worktree foi criada, mas a aba não foi aberta. Selecione a worktree existente ao abrir a tarefa.";
        warn?.(`A sessão foi encerrada ou o pedido expirou. ${detail}\n\n${created.path}`);
      }
      throw new Error("A sessão ou o pedido foi encerrado.");
    }
  };
  let result: ToolResult;
  try {
    await check();
    result = await runTool(call.tool, call.args ?? {}, { ...context(check, call), check, sessionId: call.sessionId });
  } catch (e) {
    result = { ok: false, text: String(e) };
  }
  if (matches()) await respond(result);
}
