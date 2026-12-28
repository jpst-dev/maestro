import { deliverFeedback } from "./feedbackDelivery";

/** What only the screen can tell about the terminal of a tab. */
export type TabTerminal = {
  /** Still the terminal of the click, in this window and with its agent. */
  same: () => boolean;
  /** Something there waits for an answer of the person. */
  asks: () => boolean;
  /** Whether there is text in the box. Null when the screen does not tell. */
  draft: () => boolean | null;
  /** Everything in the box. Null when the screen does not tell. */
  text: () => string | null;
  /** How much of what the terminal sent is on the screen, as Rust counts it. */
  shown: () => number;
};
/** How long the screen may take to show the message. After that, the person sends it. */
export const ECHO_MS = 4000;
const LOOK_MS = 50;
/** The message of Maestro, alone. Rust compares it with the one that it wrote for this request. */
const MESSAGE = /^Atenda a consulta do Maestro\. Código [0-9A-Z]{14}\.$/;

/** "typed": the message may be there, without Enter. Any other one but "sent" tells why nothing was written. */
export type CallResult = "sent" | "typed" | "away" | "dialog" | "draft" | "unreadable" | "busy" | "failed" | (string & {});

/**
 * Calls the tab that answers, because of the click of the person. Rust writes a fixed message and never takes
 * a text from here. It checks the request again right before each of the two steps. The Enter only goes when
 * the box has the message and nothing else, and Rust refuses it if the terminal showed anything after that. Then
 * nothing was sent, so the box is read again. `stopped` tells at once that the person stopped.
 */
export async function callTab(tab: string, id: string, terminal: TabTerminal, send: (command: string, args: { id: string; seen?: string; shown?: number }) => Promise<unknown>, stopped: () => boolean): Promise<CallResult> {
  if (stopped()) return "cancelled";
  if (!terminal.same()) return "away";
  if (terminal.asks()) return "dialog";
  const draft = terminal.draft();
  if (draft !== false) return draft ? "draft" : "unreadable";
  let refused = "";
  let seen = "";
  let shown = 0;
  let look = async () => false;
  const result = await deliverFeedback({ id: tab, origin: "mcp" }, {
    prepare: async () => "",
    valid: () => !stopped() && terminal.same() && !terminal.asks(),
    write: () => send("consultation_call", { id }),
    // Only a terminal that failed may have part of the message.
    refused: error => { refused = String(error); return error !== "notSent"; },
    enter: async () => {
      for (;;) {
        try { return await send("consultation_enter", { id, seen, shown }); }
        catch (error) { if (error !== "redrawn" || !await look()) throw error; }
      }
    },
    screenDraft: terminal.draft,
    written: valid => {
      const end = Date.now() + ECHO_MS;
      const read = () => {
        shown = terminal.shown();
        seen = terminal.text() ?? "";
        return MESSAGE.test(seen);
      };
      look = async () => {
        while (valid() && Date.now() < end) {
          await new Promise<void>(resolve => setTimeout(resolve, LOOK_MS));
          if (valid() && read()) return true;
        }
        return false;
      };
      return valid() && read() ? Promise.resolve(true) : look();
    },
  });
  if (result === "uncertain") return "typed";
  return result === "cancelled" ? refused || (stopped() ? "cancelled" : "busy") : result;
}