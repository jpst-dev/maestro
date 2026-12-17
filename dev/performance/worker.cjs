// Run only inside a benchmark PTY. The app watches these files as in a normal session.
const fs = require("node:fs");
const events = process.env.CLAUDE_WORKSPACE_EVENTS;
const transcript = events + ".conversation";
const tag = process.argv[2];
const active = process.argv[3] === "active";
let index = 0;
function message() {
  const id = tag + "-" + ++index;
  const role = index % 2 ? "user" : "assistant";
  const text = tag + " message " + index + " — " + "Sample project update. ".repeat(6);
  return JSON.stringify({ type: role, uuid: id, message: { role, id, content: [{ type: "text", text }] } }) + "\n";
}
fs.writeFileSync(transcript, Array.from({length: 40}, message).join(""));
fs.appendFileSync(events, JSON.stringify({
  hook_event_name: active ? "UserPromptSubmit" : "SessionStart",
  transcript_path: transcript, prompt: tag,
}) + "\n");
console.log(tag, "ready");
if (active) {
  setInterval(() => console.log(tag, "x".repeat(100)), 100);
  setInterval(() => fs.appendFileSync(transcript, message()), 1000);
}
process.stdin.resume();
setTimeout(() => process.exit(), process.argv[4] === "long" ? 230000 : 105000);
