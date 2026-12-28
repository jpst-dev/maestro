import { beforeEach, describe, expect, it } from "vitest";
import samples from "../../dev/fixtures/claude-code.json";
import type { QueueEntry, TranscriptEntry } from "./chat";
import { appendTranscript, queuedMessages, transcriptItems } from "./chatStore";

const recorded = samples.queued.entries as (TranscriptEntry | QueueEntry)[];
const enqueue = (text: string): QueueEntry => ({ type: "queue", operation: "enqueue", text });
const waiting = () => queuedMessages("s").map((q) => q.text);
const said = () => transcriptItems("s").flatMap((i) => (i.kind === "user" ? [i.text] : []));

describe("mensagens na fila", () => {
  beforeEach(() => appendTranscript("s", [], true));

  it("espera na fila e entra na conversa uma vez só, lida no meio da rodada ou depois dela", () => {
    const seen = recorded.map((e) => {
      appendTranscript("s", [e], false);
      return [waiting(), said().length];
    });
    expect(seen).toEqual([
      [["Confere o frete também"], 0],
      [[], 0],
      [[], 1],
      [["Agora roda os testes"], 1],
      [[], 1],
      [[], 2],
    ]);
    expect(said()).toEqual(["Confere o frete também", "Agora roda os testes"]);
  });

  it("sai na ordem em que entrou, e a seta para cima tira a que ela cita", () => {
    appendTranscript("s", [enqueue("a"), enqueue("b"), enqueue("c"), { type: "queue", operation: "dequeue" }], false);
    expect(waiting()).toEqual(["b", "c"]);
    appendTranscript("s", [{ type: "queue", operation: "popAll", text: "c" }], false);
    expect(waiting()).toEqual(["b"]);
    appendTranscript("s", [{ type: "queue", operation: "remove", text: "outra" }, { type: "queue", operation: "nova" }], false);
    expect(waiting()).toEqual(["b"]);
  });

  it("não mostra avisos de segundo plano, mas eles contam na ordem", () => {
    appendTranscript("s", [enqueue("<task-notification><summary>Build</summary></task-notification>"), enqueue("a")], false);
    expect(waiting()).toEqual(["a"]);
    appendTranscript("s", [{ type: "queue", operation: "dequeue" }], false);
    expect(waiting()).toEqual(["a"]);
  });

  it("não traz de volta a fila de antes de retomar, e recomeça com a conversa", () => {
    appendTranscript("s", [enqueue("antiga")], false, true);
    expect(waiting()).toEqual([]);
    appendTranscript("s", [enqueue("nova")], false);
    appendTranscript("s", [], true);
    expect(waiting()).toEqual([]);
  });

  it("mostra uma colagem longa sem as marcas do Claude Code", () => {
    const text = '<pasted_content id="8645">\nlinha 1\nlinha 2\n</pasted_content id="8645">\npor que falhou?';
    appendTranscript("s", [enqueue(text), { type: "user", uuid: "u", message: { content: text } }], false);
    expect(waiting()).toEqual(["linha 1\nlinha 2\npor que falhou?"]);
    expect(said()).toEqual(waiting());
  });
});
