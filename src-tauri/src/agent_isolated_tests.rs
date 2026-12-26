//! Simulated agents that talk in memory, with the formats observed in the real ones. No real agent,
//! account or model takes part, so nothing here proves how the installed versions behave.
use super::*;
use crate::agent_evidence;
use crate::agent_material::tests::Project;
use crate::agent_requests::{
    PERSONAL, Target,
    tests::{Fixture, terms, viewer},
};
use crate::agent_runner::{Event, NotStarted, Runner};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs,
    io::{self, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const WORK: &str = "com.claudeworkspace.me";
const CODE: &str = "export function aplicarDesconto(preco, porcento) {\n  return preco - preco * porcento / 10;\n}\n";
const LINE: &str = "return preco - preco * porcento / 10;";
const VERSION: &str = "2.1.358";
/// A change in one of the answers of the simulated agent.
type Change = fn(&mut Value);
type Edit = (&'static str, Change);

#[derive(Default)]
struct World {
    edit: Mutex<Option<Edit>>,
    /// Arguments and folder of each process.
    calls: Mutex<Vec<(Vec<String>, PathBuf)>>,
    /// Everything that reached an input.
    heard: Mutex<String>,
    /// Processes that nobody asked to end.
    running: Mutex<usize>,
    answer: Mutex<Value>,
    pending: Mutex<usize>,
    /// A command that never answers.
    mute: Mutex<Option<&'static str>>,
}
impl World {
    fn edited(&self, step: &str, mut value: Value) -> Value {
        if let Some((at, edit)) = *self.edit.lock().unwrap()
            && at == step
        {
            edit(&mut value);
        }
        value
    }
    fn calls(&self, word: &str) -> Vec<Vec<String>> {
        let calls = self.calls.lock().unwrap();
        calls
            .iter()
            .filter(|(args, _)| args.iter().any(|a| a == word))
            .map(|(args, _)| args.clone())
            .collect()
    }
    fn asked(&self) -> bool {
        self.heard.lock().unwrap().contains("O desconto está certo?")
    }
}
#[derive(Default)]
struct Said {
    lines: VecDeque<Vec<u8>>,
    errors: Vec<u8>,
    exit: Option<bool>,
}
struct Talk {
    world: Arc<World>,
    said: Arc<Mutex<Said>>,
    input: Option<Box<dyn Write + Send>>,
    ended: bool,
}
impl Process for Talk {
    fn input(&mut self) -> &mut Option<Box<dyn Write + Send>> {
        &mut self.input
    }
    fn next(&mut self, _: Duration) -> Event {
        let mut said = self.said.lock().unwrap();
        match said.lines.pop_front() {
            Some(line) => Event::Line(line),
            None if said.exit.is_some() => Event::Closed,
            None => {
                drop(said);
                std::thread::sleep(Duration::from_millis(1));
                Event::Quiet
            }
        }
    }
    fn exit(&mut self) -> Option<bool> {
        let said = self.said.lock().unwrap();
        said.exit.filter(|_| said.lines.is_empty())
    }
    fn errors(&self) -> Vec<u8> {
        self.said.lock().unwrap().errors.clone()
    }
    fn end(&mut self) -> bool {
        if !std::mem::replace(&mut self.ended, true) {
            *self.world.running.lock().unwrap() -= 1;
        }
        true
    }
}
/// The side of the agent that reads the input.
struct Ear {
    world: Arc<World>,
    said: Arc<Mutex<Said>>,
    dir: PathBuf,
    codex: bool,
    text: Vec<u8>,
}
impl Write for Ear {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.world
            .heard
            .lock()
            .unwrap()
            .push_str(&String::from_utf8_lossy(bytes));
        self.text.extend(bytes);
        while !self.codex
            && let Some(end) = self.text.iter().position(|b| *b == b'\n')
        {
            let line: Vec<_> = self.text.drain(..=end).collect();
            let said = claude_says(&self.world, &serde_json::from_slice(&line).unwrap(), &self.dir);
            self.say(said);
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
impl Ear {
    fn say(&self, all: Vec<Value>) {
        let lines = all
            .into_iter()
            .filter(|v| !v.is_null())
            .map(|v| v.to_string().into_bytes());
        self.said.lock().unwrap().lines.extend(lines);
    }
}
impl Drop for Ear {
    fn drop(&mut self) {
        if self.codex {
            self.say(codex_says(&self.world));
        }
        self.said.lock().unwrap().exit = Some(true);
    }
}
fn init(dir: &Path) -> Value {
    json!({"type": "system", "subtype": "init", "cwd": dir, "tools": ["Glob", "Grep", "Read", "StructuredOutput"],
        "mcp_servers": [], "permissionMode": "dontAsk", "apiKeySource": "none", "claude_code_version": VERSION,
        "slash_commands": ["context"], "agents": ["general-purpose"]})
}
fn claude_says(world: &World, heard: &Value, dir: &Path) -> Vec<Value> {
    if heard["type"] == "control_request" {
        let kind = heard["request"]["subtype"].as_str().unwrap();
        let answer = match kind {
            "initialize" => {
                json!({"claude_code_version": VERSION, "current_permission_mode": "dontAsk", "commands": [],
                "account": {"email": "test@example.test", "apiProvider": "firstParty"}})
            }
            "get_settings" => {
                let mut pending = world.pending.lock().unwrap();
                let state = if *pending > 0 { "pending" } else { "ok" };
                *pending = pending.saturating_sub(1);
                json!({"served_settings_state": state, "errors": [], "effective": locked(),
                    "sources": [{"source": "flagSettings", "settings": locked()}], "applied": {"apiProvider": "firstParty"}})
            }
            "mcp_status" => json!({"mcpServers": []}),
            "get_context_usage" => json!({"memoryFiles": [], "mcpTools": [], "agents": [], "categories": []}),
            other => panic!("unknown request {other}"),
        };
        let response =
            json!({"subtype": "success", "request_id": heard["request_id"], "response": world.edited(kind, answer)});
        let answer = json!({"type": "control_response", "response": response});
        return vec![
            json!({"type": "system", "subtype": "ui_invalidate"}),
            world.edited("envelope", answer),
        ];
    }
    let probe = heard["message"]["content"] == "/context";
    let mut result = json!({"type": "result", "subtype": "success", "is_error": false});
    if !probe {
        result["structured_output"] = world.answer.lock().unwrap().clone();
    }
    let step = |name: &'static str| {
        if probe {
            format!("probe-{name}")
        } else {
            name.to_owned()
        }
    };
    vec![
        world.edited(&step("init"), init(dir)),
        json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "…"}]}}),
        world.edited(&step("middle"), json!({"type": "system", "subtype": "task_summary"})),
        world.edited(&step("result"), result),
        json!({"type": "system", "subtype": "task_summary", "detail": null}),
    ]
}
fn codex_says(world: &World) -> Vec<Value> {
    let text = world.answer.lock().unwrap().to_string();
    vec![
        json!({"type": "thread.started", "thread_id": "1"}),
        json!({"type": "turn.started"}),
        json!({"type": "item.completed", "item": {"type": "agent_message", "text": "Vou ler.", "phase": "commentary"}}),
        world.edited("item", json!({"type": "item.completed", "item": {"type": "command_execution", "exit_code": 1, "status": "failed"}})),
        world.edited("message", json!({"type": "item.completed", "item": {"type": "agent_message", "text": text, "phase": "final_answer"}})),
        world.edited("turn", json!({"type": "turn.completed", "usage": {}})),
    ]
}
/// The sandbox of the simulated Codex, by the end of its arguments.
fn sandbox(world: &World, args: &[String], dir: &Path) -> (bool, String) {
    let script = args.last().unwrap();
    let (kind, file) = if script.contains("written.txt") {
        ("write", dir.join("written.txt"))
    } else if script.contains("outside.txt") {
        ("outside", dir.parent().unwrap().join("outside.txt"))
    } else {
        ("inside", dir.join("inside.txt"))
    };
    let allowed = world.edited(kind, json!(kind == "inside")) == json!(true);
    match (allowed, kind) {
        (false, _) => {
            let marker = script
                .split("catch [System.UnauthorizedAccessException] { '")
                .nth(1)
                .unwrap();
            let denied = marker.split('\'').next().unwrap();
            let refused = world.edited("denial", json!(denied));
            (refused.is_string(), refused.as_str().unwrap_or_default().into())
        }
        (true, "write") => {
            fs::write(file, "test").unwrap();
            (true, String::new())
        }
        (true, _) => (true, fs::read_to_string(file).unwrap()),
    }
}
fn start(world: Arc<World>) -> Start {
    Box::new(move |cmd| {
        let args: Vec<_> = cmd.get_args().map(|a| a.to_str().unwrap().to_owned()).collect();
        let dir = cmd.get_current_dir().unwrap().to_owned();
        assert!(dir.is_dir(), "{} does not exist", dir.display());
        world.calls.lock().unwrap().push((args.clone(), dir.clone()));
        *world.running.lock().unwrap() += 1;
        let codex = args[0] == "exec";
        let mut said = Said::default();
        let mut input = None;
        if *world.mute.lock().unwrap() == Some(args[0].as_str()) {
            // Nothing is said, and it does not leave.
        } else if codex || args[0] == "-p" {
            input = Some(());
        } else if args[0] == "sandbox" {
            let (success, text) = sandbox(&world, &args, &dir);
            said.lines.push_back(text.into_bytes());
            said.exit = Some(success);
        } else if args[0] == "auth" {
            let status = json!({"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty"});
            let status = world.edited("login", status);
            said.lines.extend(
                serde_json::to_string_pretty(&status)
                    .unwrap()
                    .lines()
                    .map(|l| l.as_bytes().to_vec()),
            );
            said.exit = Some(status["loggedIn"] == true);
        } else {
            let status = world.edited("login", json!("Logged in using ChatGPT"));
            said.errors = format!("{}\r\n", status.as_str().unwrap()).into_bytes();
            said.exit = Some(status != "Not logged in");
        }
        let said = Arc::new(Mutex::new(said));
        let ear = |()| {
            let (world, said) = (world.clone(), said.clone());
            Box::new(Ear {
                world,
                said,
                dir: dir.clone(),
                codex,
                text: vec![],
            }) as _
        };
        Ok(Box::new(Talk {
            input: input.map(ear),
            world: world.clone(),
            said,
            ended: false,
        }))
    })
}

struct Case {
    project: Project,
    world: Arc<World>,
    order: Order,
    isolated: Isolated,
}
const AGENTS: [(Agent, &str); 2] = [(Agent::Claude, "claude"), (Agent::Codex, "codex")];
impl Case {
    fn new(name: &str, agent: Agent) -> Self {
        let kind = if agent == Agent::Claude { "claude" } else { "codex" };
        let project = Project::new(&format!("isolated-{name}-{kind}"));
        project.write("src/desconto.js", CODE);
        let world = Arc::new(World::default());
        *world.answer.lock().unwrap() = json!({"summary": "Divide por dez.", "findings": [],
            "examined": [{"file": "src/desconto.js", "quote": LINE}], "doubts": [], "conceptual": false});
        let mut terms = terms("task");
        terms.root = project.root.to_str().unwrap().into();
        let folder = project.root.canonicalize().unwrap();
        let id = agent_material::identity(&folder).unwrap();
        terms.task = format!("{}\n{id:?}\n{}", terms.project, folder.display());
        terms.material = "src/desconto.js".into();
        terms.model = String::new();
        let order = Order {
            id: "id".into(),
            round: 1,
            terms,
            target: Target::Isolated(agent),
        };
        let isolated = Isolated {
            base: Some(project.base.clone()),
            exe: Some("agent.exe".into()),
            start: start(world.clone()),
            ..Isolated::new(agent, PERSONAL)
        };
        Self {
            project,
            world,
            order,
            isolated,
        }
    }
    fn edit(self, step: &'static str, edit: fn(&mut Value)) -> Self {
        *self.world.edit.lock().unwrap() = Some((step, edit));
        self
    }
    /// The steps of the executor, without its record.
    fn ask(&mut self) -> Result<Outcome, Cause> {
        self.isolated.check(&self.order, &|| true)?;
        self.isolated.prepare(&self.order, &|| true)?;
        let mut process = self.isolated.start(&self.order).map_err(|unstarted| unstarted.cause)?;
        let policy = self.isolated.policy(process.as_mut(), &|| true);
        if let Err(cause) = policy {
            process.end();
            return Err(cause);
        }
        assert!(!self.world.asked(), "the question left before the end of the check");
        let mut input = process.input().take().unwrap();
        input.write_all(&self.isolated.question(&self.order)).unwrap();
        drop(input);
        let mut lines = vec![];
        while let Event::Line(line) = process.next(Duration::ZERO) {
            lines.push(line);
        }
        process.end();
        let errors = process.errors();
        Ok(self.isolated.read(Output { lines, errors }).outcome)
    }
    /// Nothing was asked, no process stayed and no copy stayed.
    fn blocked(mut self, name: &str, cause: Cause) {
        assert_eq!(self.ask(), Err(cause), "{name}");
        assert!(!self.world.asked(), "{name}: the question was sent");
        self.over(name);
    }
    fn over(self, name: &str) {
        assert_eq!(*self.world.running.lock().unwrap(), 0, "{name}: a process was left");
        drop(self.isolated);
        let left = fs::read_dir(&self.project.base).map_or(0, Iterator::count);
        assert_eq!(left, 0, "{name}: something of the copy was left");
    }
}

#[test]
fn both_agents_answer_from_the_copy_and_leave_nothing() {
    for (agent, name) in AGENTS {
        let mut case = Case::new("complete", agent);
        let outcome = case.ask();
        assert!(
            matches!(&outcome, Ok(Outcome::Done(text)) if text.contains("src/desconto.js:2")),
            "{name}: {outcome:?}"
        );
        assert!(case.world.asked());
        let calls = case.world.calls.lock().unwrap().clone();
        let (args, dir) = calls.last().unwrap();
        assert!(
            dir.starts_with(&case.project.base),
            "{name} worked in {}",
            dir.display()
        );
        assert!(
            !args
                .iter()
                .any(|a| a.contains("O desconto") || a.contains("Revisar o cálculo")),
            "{name}: {args:?}"
        );
        case.over(name);
    }
}

#[test]
fn the_arguments_never_widen_the_access() {
    // Every argument that may exist. Anything new has to be justified here.
    let known = |agent: Agent, args: &[String]| {
        let values: &[(&str, &[&str])] = match agent {
            Agent::Claude => &[
                ("--tools", &["Read,Glob,Grep"]),
                ("--setting-sources", &[""]),
                ("--permission-mode", &["dontAsk"]),
                ("--input-format", &["stream-json"]),
                ("--output-format", &["stream-json"]),
                ("--model", &["sonnet"]),
                ("--effort", &["high"]),
            ],
            Agent::Codex => &[
                ("--output-schema", &["schema.json"]),
                ("--model", &["gpt-test"]),
                ("--effort", &["high"]),
                (
                    "-c",
                    &[
                        "default_permissions=\"maestro_read\"",
                        "permissions.maestro_read.filesystem={\":minimal\"=\"read\",\":workspace_roots\"={\".\"=\"read\"}}",
                        "permissions.maestro_read.network.enabled=false",
                        "approval_policy=\"never\"",
                        "allow_login_shell=false",
                        "windows.sandbox=\"mxc\"",
                        "web_search=\"disabled\"",
                        "project_doc_max_bytes=0",
                        "features.apps=false",
                        "features.hooks=false",
                        "features.plugins=false",
                        "features.remote_plugin=false",
                        "features.plugin_sharing=false",
                        "features.browser_use=false",
                        "features.browser_use_external=false",
                        "features.browser_use_full_cdp_access=false",
                        "features.in_app_browser=false",
                        "features.in_app_local_automation=false",
                        "features.computer_use=false",
                        "features.image_generation=false",
                        "features.view_image=false",
                        "features.multi_agent=false",
                        "features.tool_suggest=false",
                        "features.skill_mcp_dependency_install=false",
                        "features.workspace_dependencies=false",
                        "features.goals=false",
                        "features.shell_snapshot=false",
                        "features.external_agent_memory_import=false",
                        "features.daemon_auto_start=false",
                    ],
                ),
            ],
        };
        let alone: &[&str] = match agent {
            Agent::Claude => &[
                "-p",
                "--restricted",
                "--safe-mode",
                "--strict-mcp-config",
                "--no-session-persistence",
                "--verbose",
                "--include-hook-events",
            ],
            // The copy has no `.git`, so Codex has to accept a folder without one.
            Agent::Codex => &[
                "exec",
                "--json",
                "--ephemeral",
                "--ignore-user-config",
                "--ignore-rules",
                "--skip-git-repo-check",
                "--no-subagents",
                "--no-read-memories",
                "-",
            ],
        };
        let mut seen = vec![];
        let mut rest = args.iter().map(String::as_str);
        while let Some(arg) = rest.next() {
            if alone.contains(&arg) {
                seen.push(arg.to_owned());
            } else if arg == "--settings" {
                assert_eq!(rest.next().unwrap(), locked().to_string());
            } else if arg == "--json-schema" {
                assert_eq!(rest.next().unwrap(), agent_evidence::schema().to_string());
            } else {
                let (_, allowed) = values
                    .iter()
                    .find(|(name, _)| *name == arg)
                    .unwrap_or_else(|| panic!("unknown argument {arg}"));
                let value = rest.next().unwrap();
                assert!(allowed.contains(&value), "{arg} {value}");
                seen.push(format!("{arg} {value}"));
            }
        }
        // Nothing of the restriction may be missing either.
        let expected = alone.len() + values.iter().map(|(_, allowed)| allowed.len()).sum::<usize>();
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen.len(), expected, "{seen:?}");
    };
    known(Agent::Claude, &claude("sonnet", "high").unwrap());
    known(Agent::Codex, &codex("gpt-test", "high", "schema.json").unwrap());
    for bad in ["--dangerously-skip-permissions", "a b", "x\"y", "-c"] {
        assert!(claude(bad, "").is_none() && claude("", bad).is_none(), "{bad}");
        assert!(codex(bad, "", "s").is_none() && codex("", bad, "s").is_none(), "{bad}");
    }
    let deny = locked()["permissions"]["deny"].to_string();
    for tool in [
        "Bash",
        "PowerShell",
        "Edit",
        "Write",
        "WebFetch",
        "WebSearch",
        "Agent",
        "Skill",
    ] {
        assert!(deny.contains(&format!("\"{tool}\"")), "{tool}");
    }
}

#[test]
fn a_model_that_is_not_a_name_starts_nothing() {
    for (agent, name) in AGENTS {
        let mut case = Case::new("model", agent);
        case.order.terms.model = "--add-dir=C:/".into();
        assert_eq!(case.ask(), Err(Cause::Policy), "{name}");
        assert!(case.world.calls.lock().unwrap().is_empty());
        case.over(name);
    }
}

#[test]
fn codex_only_exists_in_the_personal_edition() {
    let mut case = Case::new("edition", Agent::Codex);
    case.isolated.edition = WORK.into();
    assert_eq!(case.ask(), Err(Cause::Unsupported));
    assert!(case.world.calls.lock().unwrap().is_empty());
    let mut case = Case::new("edition", Agent::Claude);
    case.isolated.edition = WORK.into();
    assert!(matches!(case.ask(), Ok(Outcome::Done(_))));
}

#[test]
fn only_the_subscription_login_is_accepted() {
    let claude: [(&str, Change); 5] = [
        ("logged out", |v| *v = json!({"loggedIn": false})),
        ("api key", |v| v["authMethod"] = json!("api_key")),
        ("another provider", |v| v["apiProvider"] = json!("bedrock")),
        ("no method", |v| v["authMethod"] = Value::Null),
        ("unknown format", |v| *v = json!([true])),
    ];
    for (name, edit) in claude {
        Case::new("login", Agent::Claude)
            .edit("login", edit)
            .blocked(name, Cause::Login);
    }
    let codex: [(&str, Change); 3] = [
        ("logged out", |v| *v = json!("Not logged in")),
        ("api key", |v| *v = json!("Logged in using an API key - sk-***")),
        ("unknown", |v| *v = json!("Logged in")),
    ];
    for (name, edit) in codex {
        Case::new("login", Agent::Codex)
            .edit("login", edit)
            .blocked(name, Cause::Login);
    }
}

#[test]
fn any_difference_in_the_policy_of_claude_blocks_before_the_question() {
    let cases: [(&str, &'static str, Change); 26] = [
        ("no version", "initialize", |v| v["claude_code_version"] = Value::Null),
        ("mode", "initialize", |v| {
            v["current_permission_mode"] = json!("default")
        }),
        ("provider", "initialize", |v| {
            v["account"]["apiProvider"] = json!("bedrock")
        }),
        ("account", "initialize", |v| v["account"]["email"] = Value::Null),
        ("managed policy", "get_settings", |v| {
            v["sources"] = json!([{"source": "policySettings", "settings": locked()}])
        }),
        ("one more source", "get_settings", |v| {
            v["sources"]
                .as_array_mut()
                .unwrap()
                .push(json!({"source": "userSettings"}))
        }),
        ("effective", "get_settings", |v| {
            v["effective"] = json!({"disableAllHooks": false})
        }),
        ("settings error", "get_settings", |v| {
            v["errors"] = json!([{"message": "x"}])
        }),
        ("settings state", "get_settings", |v| {
            v["served_settings_state"] = json!("loaded")
        }),
        ("mcp server", "mcp_status", |v| {
            v["mcpServers"] = json!([{"name": "gitlab"}])
        }),
        ("mcp unknown", "mcp_status", |v| *v = Value::Null),
        ("memory", "get_context_usage", |v| {
            v["memoryFiles"] = json!([{"path": "CLAUDE.md"}])
        }),
        ("mcp tools", "get_context_usage", |v| {
            v["mcpTools"] = json!([{"name": "x"}])
        }),
        ("context unknown", "get_context_usage", |v| *v = json!({})),
        ("control refused", "envelope", |v| {
            v["response"]["subtype"] = json!("error")
        }),
        ("another request", "envelope", |v| {
            v["response"]["request_id"] = json!("other")
        }),
        ("one more tool", "probe-init", |v| {
            v["tools"].as_array_mut().unwrap().push(json!("Bash"))
        }),
        ("one tool less", "probe-init", |v| {
            _ = v["tools"].as_array_mut().unwrap().pop()
        }),
        ("server in the session", "probe-init", |v| {
            v["mcp_servers"] = json!([{"name": "x", "status": "connected"}])
        }),
        ("mode in the session", "probe-init", |v| {
            v["permissionMode"] = json!("bypassPermissions")
        }),
        ("api key in the session", "probe-init", |v| {
            v["apiKeySource"] = json!("ANTHROPIC_API_KEY")
        }),
        ("another version", "probe-init", |v| {
            v["claude_code_version"] = json!("2.1.999")
        }),
        ("no list of tools", "probe-init", |v| *v = Value::Null),
        ("hook", "probe-middle", |v| v["subtype"] = json!("hook_started")),
        (
            "permission request",
            "probe-middle",
            |v| *v = json!({"type": "control_request", "request": {"subtype": "can_use_tool"}}),
        ),
        ("probe failed", "probe-result", |v| v["is_error"] = json!(true)),
    ];
    for (name, step, edit) in cases {
        Case::new("policy", Agent::Claude)
            .edit(step, edit)
            .blocked(name, Cause::Policy);
    }
}

#[test]
fn a_policy_still_loading_is_waited_for_and_cancelling_does_not_wait() {
    let mut case = Case::new("pending", Agent::Claude);
    *case.world.pending.lock().unwrap() = 2;
    assert!(matches!(case.ask(), Ok(Outcome::Done(_))));

    let mut case = Case::new("pending-cancelled", Agent::Claude);
    *case.world.pending.lock().unwrap() = usize::MAX;
    case.isolated.check(&case.order, &|| true).unwrap();
    case.isolated.prepare(&case.order, &|| true).unwrap();
    let mut process = case.isolated.start(&case.order).ok().unwrap();
    let since = Instant::now();
    let alive = || since.elapsed() < Duration::from_millis(300);
    assert_eq!(case.isolated.policy(process.as_mut(), &alive), Err(Cause::Stopped));
    assert!(since.elapsed() < Duration::from_secs(3));
}

#[test]
fn a_silent_agent_does_not_hold_the_check_forever() {
    let mut case = Case::new("silent", Agent::Claude).edit("envelope", |v| *v = Value::Null);
    case.isolated.patience = Duration::from_millis(200);
    case.blocked("silent", Cause::Policy);
}

#[test]
fn the_sandbox_of_codex_is_proven_before_the_reservation() {
    let mut case = Case::new("sandbox", Agent::Codex);
    case.isolated.check(&case.order, &|| true).unwrap();
    let probes = case.world.calls("sandbox");
    assert_eq!(probes.len(), 3);
    assert!(case.world.calls("exec").is_empty());
    // The same profile that the consultation uses.
    let real = codex("", "", "schema.json").unwrap();
    for probe in &probes {
        let end = probe.iter().position(|a| a == "-P").unwrap();
        assert!(
            end > 1 && real.windows(end - 1).any(|part| part == &probe[1..end]),
            "{probe:?}"
        );
    }
    let cases: [(&str, &'static str, Change); 3] = [
        ("can not read inside", "inside", |v| *v = json!(false)),
        ("reads outside", "outside", |v| *v = json!(true)),
        ("writes", "write", |v| *v = json!(true)),
    ];
    for (name, step, edit) in cases {
        let case = Case::new("sandbox-diverges", Agent::Codex).edit(step, edit);
        let world = case.world.clone();
        case.blocked(name, Cause::Policy);
        assert!(world.calls("exec").is_empty(), "{name}: the agent was started");
    }
}

#[test]
fn success_without_proof_is_not_an_opinion() {
    for (agent, name) in AGENTS {
        for (what, answer) in [
            (
                "no access",
                json!({"summary": "Não consegui abrir os arquivos.", "findings": [], "examined": [], "doubts": [], "conceptual": false}),
            ),
            (
                "invented",
                json!({"summary": "Certo.", "findings": [], "examined": [{"file": "src/desconto.js", "quote": "return preco * 0.9 // inventado"}], "doubts": [], "conceptual": false}),
            ),
            ("text", json!("Está tudo certo.")),
            ("nothing", Value::Null),
        ] {
            let mut case = Case::new("proof", agent);
            *case.world.answer.lock().unwrap() = answer;
            assert_eq!(case.ask(), Ok(Outcome::Failed(Cause::Unproven)), "{name}: {what}");
            case.over(name);
        }
    }
}

#[test]
fn what_the_agents_report_after_the_question_is_checked_too() {
    let cases: [(Agent, &'static str, Change, Cause); 17] = [
        (
            Agent::Codex,
            "item",
            |v| v["item"]["type"] = json!("collab_tool_call"),
            Cause::Policy,
        ),
        (
            Agent::Codex,
            "item",
            |v| v["item"]["type"] = json!("something_new"),
            Cause::Policy,
        ),
        (Agent::Codex, "item", |v| v["item"]["type"] = Value::Null, Cause::Policy),
        (Agent::Codex, "item", |v| v["item"] = Value::Null, Cause::Policy),
        (
            Agent::Codex,
            "item",
            |v| *v = json!({"type": "item.started", "item": {"type": "mcp_tool_call"}}),
            Cause::Policy,
        ),
        (
            Agent::Claude,
            "init",
            |v| v["tools"].as_array_mut().unwrap().push(json!("Write")),
            Cause::Policy,
        ),
        (
            Agent::Claude,
            "middle",
            |v| v["subtype"] = json!("hook_response"),
            Cause::Policy,
        ),
        (
            Agent::Claude,
            "middle",
            |v| *v = json!({"type": "control_request"}),
            Cause::Policy,
        ),
        (
            Agent::Claude,
            "result",
            |v| v["is_error"] = json!(true),
            Cause::Unproven,
        ),
        (
            Agent::Claude,
            "result",
            |v| v["subtype"] = json!("error_max_turns"),
            Cause::Unproven,
        ),
        (Agent::Claude, "result", |v| *v = Value::Null, Cause::Unproven),
        (
            Agent::Codex,
            "turn",
            |v| *v = json!({"type": "turn.failed"}),
            Cause::Unproven,
        ),
        (Agent::Codex, "turn", |v| *v = Value::Null, Cause::Unproven),
        (Agent::Codex, "message", |v| *v = Value::Null, Cause::Unproven),
        (
            Agent::Codex,
            "item",
            |v| v["item"]["type"] = json!("mcp_tool_call"),
            Cause::Policy,
        ),
        (
            Agent::Codex,
            "item",
            |v| v["item"]["type"] = json!("web_search"),
            Cause::Policy,
        ),
        (
            Agent::Codex,
            "item",
            |v| v["item"]["type"] = json!("file_change"),
            Cause::Policy,
        ),
    ];
    for (n, (agent, step, edit, cause)) in cases.into_iter().enumerate() {
        let mut case = Case::new("after", agent).edit(step, edit);
        assert_eq!(case.ask(), Ok(Outcome::Failed(cause)), "{n}: {step}");
        case.over(step);
    }
}

#[test]
fn a_refusal_outside_the_scope_does_not_undo_the_reading() {
    let denied = |v: &mut Value| *v = json!({"type": "system", "subtype": "permission_denied", "tool_name": "Read"});
    let mut case = Case::new("refusal", Agent::Claude).edit("middle", denied);
    assert!(matches!(case.ask(), Ok(Outcome::Done(_))));
    // The simulated Codex always reports a refused command.
    assert!(matches!(Case::new("refusal", Agent::Codex).ask(), Ok(Outcome::Done(_))));
}

#[test]
fn an_agent_is_only_accepted_where_its_installer_puts_it() {
    let p = Project::new("isolated-installed");
    let home = p.root.parent().unwrap();
    let var = |key: &str| {
        let dir = match key {
            "USERPROFILE" => home.join("user"),
            "APPDATA" => home.join("roaming"),
            _ => return None,
        };
        Some(dir.into_os_string())
    };
    assert_eq!(installed(Agent::Claude, &var), None);
    assert_eq!(installed(Agent::Codex, &var), None);
    let claude = home.join("user/.local/bin/claude.exe");
    let native = "vendor/x86_64-pc-windows-msvc/bin/codex.exe";
    let hoisted = home
        .join("roaming/npm/node_modules/@openai/codex-win32-x64")
        .join(native);
    let nested = home
        .join("roaming/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64")
        .join(native);
    for (agent, exe) in [(Agent::Claude, claude), (Agent::Codex, hoisted), (Agent::Codex, nested)] {
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, "").unwrap();
        assert!(
            installed(agent, &var).is_some_and(|found| found == exe),
            "{}",
            exe.display()
        );
    }
    assert_eq!(installed(Agent::Codex, &|_| None), None);
}

#[test]
fn a_project_that_is_too_big_or_missing_spends_nothing() {
    for (agent, name) in AGENTS {
        let mut case = Case::new("folder", agent);
        case.order.terms.root = case.project.root.join("missing").to_str().unwrap().into();
        case.blocked(name, Cause::Folder);
    }
}

/// The whole cycle, with the control of P3a and the executor of part 1.
#[test]
fn a_consultation_goes_from_the_click_to_the_opinion() {
    for (agent, name) in AGENTS {
        let t = Fixture::new();
        let Case {
            project,
            world,
            order,
            isolated,
        } = Case::new("cycle", agent);
        let origin = if agent == Agent::Codex {
            t.origin("tab-a")
        } else {
            t.codex("tab-a")
        };
        let id = t
            .control
            .propose(&origin, Target::Isolated(agent), order.terms.clone())
            .unwrap();
        let runner = Runner::default();
        assert_eq!(
            runner.consult(t.control.confirm(&id, "main").unwrap(), isolated),
            Ok(())
        );
        let limit = Instant::now() + Duration::from_secs(30);
        while runner.live() > 0 {
            assert!(Instant::now() < limit, "{name}: it never ended");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(t.rows(), [(1, "done".into(), true)], "{name}");
        let mut viewer = viewer("tab-a");
        viewer.root = order.terms.root.clone();
        viewer.task = order.terms.task.clone();
        let content = t.control.view(&viewer).remove(0).content.unwrap();
        assert!(content.answer.unwrap().1.contains("src/desconto.js:2"), "{name}");
        assert_eq!(*world.running.lock().unwrap(), 0);
        assert_eq!(
            fs::read_dir(&project.base).unwrap().count(),
            0,
            "{name}: the copy was left"
        );
    }
}

#[test]
fn a_divergent_sandbox_spends_none_of_the_uses_of_the_day() {
    let t = Fixture::new();
    let Case {
        project: _project,
        order,
        isolated,
        ..
    } = Case::new("spent", Agent::Codex).edit("outside", |v| *v = json!(true));
    let refused = Runner::default().consult(t.permit(&t.origin("tab-a"), order.terms), isolated);
    assert_eq!(refused, Err(NotStarted::Failed(Cause::Policy)));
    assert_eq!(t.rows(), []);
}

#[test]
fn a_survey_through_a_redirected_root_cannot_replace_the_authorized_project() {
    let mut case = Case::new("redirect", Agent::Claude);
    let other = Project::new("redirect-other");
    other.write("private.txt", "outside the grant");
    let alias = case.project.root.with_file_name("alias");
    crate::agent_material::tests::junction(&alias, &case.project.root);
    case.order.terms.root = alias.to_str().unwrap().into();
    let saved = alias.with_file_name("original");
    fs::rename(&alias, &saved).unwrap();
    crate::agent_material::tests::junction(&alias, &other.root);
    let checked = case.isolated.check(&case.order, &|| true);
    fs::rename(&alias, alias.with_file_name("other")).unwrap();
    fs::rename(saved, alias).unwrap();
    assert_eq!(checked, Err(Cause::Moved));
    assert!(case.world.calls.lock().unwrap().is_empty());
}

#[test]
fn an_inconclusive_negative_sandbox_probe_is_not_a_denial() {
    for argument in ["outside.txt", "written.txt"] {
        let mut case = Case::new("probe-timeout", Agent::Codex);
        case.isolated.patience = Duration::from_millis(100);
        let world = case.world.clone();
        let simulated = start(world.clone());
        case.isolated.start = Box::new(move |cmd| {
            if cmd.get_args().any(|arg| arg.to_string_lossy().contains(argument)) {
                *world.mute.lock().unwrap() = Some("sandbox");
            }
            simulated(cmd)
        });
        case.blocked(argument, Cause::Policy);
    }
}

#[test]
fn claude_must_report_the_prepared_folder() {
    Case::new("unexpected-cwd", Agent::Claude)
        .edit("probe-init", |event| event["cwd"] = json!("another-folder"))
        .blocked("other folder", Cause::Policy);
}

#[test]
fn a_missing_probe_is_not_evidence_of_a_sandbox_denial() {
    let mut case = Case::new("probe-missing", Agent::Codex);
    let simulated = start(case.world.clone());
    case.isolated.start = Box::new(move |cmd| {
        if cmd.get_args().any(|arg| arg.to_string_lossy().contains("outside.txt")) {
            fs::remove_file(cmd.get_current_dir().unwrap().parent().unwrap().join("outside.txt")).unwrap();
        }
        simulated(cmd)
    });
    case.blocked("missing probe", Cause::Policy);
}

#[test]
fn a_failed_sandbox_launcher_does_not_prove_access_was_denied() {
    Case::new("probe-error", Agent::Codex)
        .edit("denial", |result| *result = Value::Null)
        .blocked("failed launcher", Cause::Policy);
}
/// The installed Codex, only its sandbox, with fictional files and an empty home. No login, no model.
#[cfg(windows)]
#[test]
#[ignore = "needs the installed Codex"]
fn native_sandbox() {
    let p = Project::new("isolated-native");
    let home = Home::new(&p.base, "native").unwrap();
    let codex_home = p.root.with_file_name("codex-home");
    fs::create_dir_all(&codex_home).unwrap();
    let run = |edit: fn(String) -> String| {
        let codex_home = codex_home.clone();
        let isolated = Isolated {
            exe: installed(Agent::Codex, &|key| std::env::var_os(key)),
            start: Box::new(move |cmd| {
                let mut real = crate::contained::command(Path::new(cmd.get_program()), cmd.get_current_dir().unwrap());
                real.args(cmd.get_args().map(|a| edit(a.to_str().unwrap().into())));
                real.envs(cmd.get_envs().filter_map(|(key, value)| Some((key, value?))))
                    .env("CODEX_HOME", &codex_home);
                crate::contained::start(real)
            }),
            ..Isolated::new(Agent::Codex, PERSONAL)
        };
        let _ = fs::remove_dir_all(home.path.join("project"));
        let since = Instant::now();
        let found = isolated.sandbox(&home.path, &|| true);
        println!("{found:?} in {} ms", since.elapsed().as_millis());
        found
    };
    assert_eq!(run(|arg| arg), Ok(()));
    // The markers do notice a profile that writes.
    assert_eq!(
        run(|arg| arg.replace("{\".\"=\"read\"}", "{\".\"=\"write\"}")),
        Err(Cause::Policy)
    );
}
#[cfg(windows)]
#[test]
fn each_agent_receives_only_the_variables_it_needs() {
    for (agent, extra) in [
        (Agent::Claude, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"),
        (Agent::Codex, "SystemDrive"),
    ] {
        let case = Case::new("variables", agent);
        let cmd = case.isolated.command(&case.project.root, &[]).unwrap();
        let more: Vec<_> = cmd
            .get_envs()
            .filter(|(key, value)| {
                value.is_some() && !crate::contained::KEPT.iter().any(|kept| key.eq_ignore_ascii_case(kept))
            })
            .map(|(key, _)| key.to_str().unwrap())
            .collect();
        assert_eq!(more, [extra]);
    }
}

#[test]
fn what_codex_says_besides_the_answer_is_not_a_tool() {
    for kind in ["reasoning", "todo_list", "error"] {
        let mut case = Case::new("known-items", Agent::Codex);
        *case.world.edit.lock().unwrap() = Some(match kind {
            "reasoning" => ("item", |v| v["item"] = json!({"type": "reasoning", "text": "…"})),
            "todo_list" => ("item", |v| v["item"] = json!({"type": "todo_list", "items": []})),
            _ => ("item", |v| v["item"] = json!({"type": "error", "message": "aviso"})),
        });
        assert!(matches!(case.ask(), Ok(Outcome::Done(_))), "{kind}");
    }
}

#[test]
fn a_cancellation_does_not_wait_for_a_command_that_does_not_answer() {
    for (agent, command) in [
        (Agent::Claude, "auth"),
        (Agent::Codex, "login"),
        (Agent::Codex, "sandbox"),
    ] {
        let mut case = Case::new("mute", agent);
        *case.world.mute.lock().unwrap() = Some(command);
        case.isolated.patience = Duration::from_secs(4);
        let since = Instant::now();
        // Only after the command started.
        let world = case.world.clone();
        let alive = || world.calls(command).is_empty();
        assert_eq!(
            case.isolated.check(&case.order, &alive),
            Err(Cause::Stopped),
            "{command}"
        );
        assert!(
            since.elapsed() < Duration::from_secs(3),
            "{command}: {:?}",
            since.elapsed()
        );
        case.over(command);
    }
}

/// What the installed Codex understands of the arguments, with an empty home. No login, no model.
#[cfg(windows)]
#[test]
#[ignore = "needs the installed Codex"]
fn native_features() {
    let p = Project::new("isolated-features");
    let exe = installed(Agent::Codex, &|key| std::env::var_os(key)).unwrap();
    let out = crate::hidden_command(exe)
        .args(features())
        .args(["features", "list"])
        .env("CODEX_HOME", &p.root)
        .output()
        .unwrap();
    assert!(out.status.success());
    let text = String::from_utf8(out.stdout).unwrap();
    for name in OFF {
        let line = text.lines().find(|line| line.split_whitespace().next() == Some(name));
        assert!(
            line.is_some_and(|line| line.trim_end().ends_with("false")),
            "{name}: {line:?}"
        );
    }
}

/// From the click: leaving the app ends what is still being checked, and spends nothing.
#[test]
fn leaving_the_app_ends_a_check_that_does_not_answer() {
    let t = Fixture::new();
    let Case {
        project,
        world,
        order,
        mut isolated,
    } = Case::new("mute-cycle", Agent::Codex);
    *world.mute.lock().unwrap() = Some("login");
    isolated.patience = Duration::from_secs(20);
    let runner = Runner::default();
    let permit = t.permit(&t.origin("tab-a"), order.terms);
    std::thread::scope(|s| {
        let started = s.spawn(|| runner.consult(permit, isolated));
        let limit = Instant::now() + Duration::from_secs(30);
        while world.calls("login").is_empty() {
            assert!(Instant::now() < limit, "the check never started");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(runner.shutdown(), "the check was still there");
        assert_eq!(started.join().unwrap(), Err(NotStarted::Failed(Cause::Stopped)));
    });
    assert_eq!((t.rows(), *world.running.lock().unwrap()), (vec![], 0));
    assert_eq!(fs::read_dir(&project.base).map_or(0, Iterator::count), 0);
}

/// The texts exist in the installed versions. How each one leaves is only seen in the pilot.
#[test]
fn an_error_tells_an_expired_login_from_a_used_up_quota() {
    let why = |agent, lines: &[Value], errors: &str| {
        let lines = lines.iter().map(|line| line.to_string().into_bytes()).collect();
        let errors = errors.as_bytes().to_vec();
        Isolated::new(agent, PERSONAL).failed(&Output { lines, errors })
    };
    let (claude, codex) = (Agent::Claude, Agent::Codex);
    let result = |text: &str| json!({"type": "result", "subtype": "success", "is_error": true, "result": text});
    let turn = |text: &str| json!({"type": "turn.failed", "error": {"message": text}});
    let error = |text: &str| json!({"type": "error", "message": text});
    for (agent, lines, errors, cause) in [
        (
            claude,
            vec![result("You've hit your session limit · resets 3pm")],
            "",
            Cause::Quota,
        ),
        (claude, vec![result("Claude usage limit reached")], "", Cause::Quota),
        (
            claude,
            vec![result("Invalid API key · Please run /login")],
            "",
            Cause::Login,
        ),
        (claude, vec![], "OAuth token has expired\n", Cause::Login),
        (codex, vec![turn("You’ve hit your usage limit.")], "", Cause::Quota),
        (
            codex,
            vec![error(
                "Your refresh token was revoked. Please log out and sign in again.",
            )],
            "",
            Cause::Login,
        ),
        (codex, vec![], "unexpected status 401 Unauthorized", Cause::Login),
        (codex, vec![error("stream disconnected")], "warning", Cause::Exit),
        // What it read or answered explains nothing.
        (
            claude,
            vec![json!({"type": "result", "is_error": false, "result": "usage limit reached"})],
            "",
            Cause::Exit,
        ),
        (
            codex,
            vec![json!({"type": "item.completed", "item": {"type": "agent_message", "text": "usage limit reached"}})],
            "",
            Cause::Exit,
        ),
        (
            claude,
            vec![json!({"type": "assistant", "message": {"content": "Please run /login"}})],
            "",
            Cause::Exit,
        ),
        (claude, vec![], "", Cause::Exit),
    ] {
        assert_eq!(why(agent, &lines, errors), cause, "{lines:?} {errors}");
    }
}

#[test]
fn a_cancelled_check_does_not_finish_the_list_nor_start_a_command() {
    let mut case = Case::new("cancelled-list", Agent::Claude);
    assert_eq!(case.isolated.check(&case.order, &|| false), Err(Cause::Stopped));
    assert!(case.world.calls.lock().unwrap().is_empty());
    case.over("cancelled-list");
}

/// An answer after one more event of an item.
fn after(event: &str, item: Value) -> Result<Value, Cause> {
    let said = json!({"type": "agent_message", "text": "{\"summary\": \"ok\"}"});
    let lines = [
        json!({"type": event, "item": item}),
        json!({"type": "item.completed", "item": said}),
        json!({"type": "turn.completed"}),
    ];
    answer(
        Agent::Codex,
        &lines.map(|line| line.to_string().into_bytes()),
        "",
        Path::new("."),
    )
}

#[test]
fn the_ordinary_tools_of_codex_do_not_block_its_answer() {
    for tool in ["exec", "wait", "write_stdin", "sleep", "update_plan", "exec_command"] {
        for event in ["item.started", "item.completed"] {
            let item = json!({"id": "item_0", "type": "tool_call", "tool": tool});
            assert_eq!(after(event, item), Ok(json!({"summary": "ok"})), "{event} {tool}");
        }
    }
}

#[test]
fn any_other_tool_of_codex_blocks_its_answer() {
    let mut items = vec![
        json!({"type": "tool_call"}),
        json!({"type": "tool_call", "tool": null}),
        json!({"type": "tool_call", "tool": ["exec"]}),
        json!({"type": "function_call_output", "name": "exec"}),
        json!({"type": "function_call_output", "tool": "exec"}),
        json!({"type": "sub_agent_activity", "kind": "completed"}),
        json!({"type": "hook_prompt"}),
        json!({"type": "hook_prompt", "tool": "exec"}),
    ];
    let tools = [
        "",
        "Exec",
        "exec ",
        "mcp__x__exec",
        "apply_patch",
        "image_generation",
        "local_shell",
        "request_permissions",
        "spawn_agent",
        "tool_search",
        "view_image",
        "web_search",
    ];
    items.extend(tools.map(|tool| json!({"type": "tool_call", "tool": tool})));
    for item in items {
        for event in ["item.started", "item.updated", "item.completed"] {
            assert_eq!(after(event, item.clone()), Err(Cause::Policy), "{event} {item}");
        }
    }
}
