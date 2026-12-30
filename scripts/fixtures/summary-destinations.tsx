// Component test only. Vite loads the same receiver as the application.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { SessionSummary } from "../../src/components/SessionSummary";
import { requestSummary } from "../../src/lib/summaryStage";
import "../../src/styles.css";
import "../../src/styles/task.css";
import "../../src/styles/chat-summary.css";

const session = { id: "test", projectId: "app", title: "FRS", cwd: "C:/example", status: "paused" };
const cr = { provider: "gitlab", number: 418, title: "FRS", webUrl: "https://example.test/418",
  state: "open", targetBranch: "develop", ci: "failed", approvedBy: [], threads: [], review: "pending" };
const host = createRoot(document.getElementById("root")!);
const events = [];
localStorage.setItem("summary.folds", JSON.stringify({ pr: false, comments: false }));
const onRevealed = request => events.push(request.click);
let request;
function render(click, target, covered = false, number = 418) {
  const part = ["ci", "review", "comments"].includes(target) ? target : undefined;
  if (request?.click !== click) request = click && { ...(part || target === "pr"
    ? requestSummary(session, cr, part) : { id: session.id, section: target }), click };
  flushSync(() => host.render(<>
    <button id="elsewhere">Outro controle</button>
    <div className="details" inert={covered} style={{ width: 340, height: 290 }}>
      <SessionSummary session={session} sessions={[session]} reveal={request || undefined} onRevealed={onRevealed}
        state={{ cr: { ...cr, number } }} connected request="MR" overlap={{ count: 2 }}
        feedbackModes={{ comments: "off", conflict: "off", ci: "off", qa: "off" }} />
    </div>
  </>));
}
Object.assign(window, { render, events });
render(0);
