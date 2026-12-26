//! The two agents that Maestro consults on their own, reading only a copy of the project. Their real
//! policy is checked in every consultation, before the question. Any difference, or any format that is
//! not known, blocks it, and there is never another attempt with less restriction.
use crate::agent_evidence;
use crate::agent_material::{self, Home, Material, Survey};
use crate::agent_requests::{Cause, Order, Outcome, PERSONAL};
use crate::agent_runner::{Consultant, Event, Output, Process, Unstarted, Verdict};
use crate::mcp_identity::{Agent, random_id};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

const PACE: Duration = Duration::from_millis(100);
const PATIENCE: Duration = Duration::from_secs(20);
/// A built-in command of Claude Code. It is answered without the model, and makes the session tell its
/// tools before anything of the consultation is sent.
const PROBE: &str = "/context";
const TOOLS: [&str; 3] = ["Read", "Glob", "Grep"];
const PROFILE: &str = "maestro_read";

pub type Start = Box<dyn Fn(Command) -> Result<Box<dyn Process>, Unstarted> + Send>;
pub struct Isolated {
    agent: Agent,
    edition: String,
    base: Option<PathBuf>,
    exe: Option<PathBuf>,
    start: Start,
    /// For each conversation that happens before the question.
    patience: Duration,
    /// Keeps the checked program from being replaced until the end.
    program: Option<fs::File>,
    survey: Option<Survey>,
    asked: Option<(Order, Material)>,
    /// Of the running process, once its policy was checked.
    version: String,
}
impl Isolated {
    pub fn new(agent: Agent, edition: &str) -> Self {
        Self {
            agent,
            edition: edition.into(),
            base: agent_material::base(),
            exe: None,
            start: Box::new(crate::contained::start),
            patience: PATIENCE,
            program: None,
            survey: None,
            asked: None,
            version: String::new(),
        }
    }
    fn arguments(&self, order: &Order, schema: &str) -> Result<Vec<String>, Cause> {
        let (model, effort) = (&*order.terms.model, &*order.terms.effort);
        match self.agent {
            Agent::Claude => claude(model, effort),
            Agent::Codex => codex(model, effort, schema),
        }
        .ok_or(Cause::Policy)
    }
    fn command(&self, dir: &Path, args: &[String]) -> Result<Command, Cause> {
        let mut cmd = crate::contained::command(self.exe.as_deref().ok_or(Cause::Missing)?, dir);
        cmd.args(args);
        match self.agent {
            Agent::Claude => _ = cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
            // Its sandbox refuses to start without it.
            Agent::Codex => _ = cmd.envs(std::env::var_os("SystemDrive").map(|drive| ("SystemDrive", drive))),
        }
        Ok(cmd)
    }
    /// A short command of the agent that receives nothing of the consultation.
    fn run(&self, dir: &Path, args: &[String], alive: &dyn Fn() -> bool) -> Result<Ran, Cause> {
        let mut process = (self.start)(self.command(dir, args)?).map_err(|unstarted| unstarted.cause)?;
        drop(process.input().take());
        let until = Instant::now() + self.patience;
        let mut text = vec![];
        let mut success = None;
        while success.is_none() && Instant::now() < until && alive() {
            match process.next(PACE) {
                Event::Line(line) => text.extend([line, vec![b'\n']].concat()),
                Event::Quiet => (),
                Event::Closed => std::thread::sleep(PACE / 10),
                Event::Flood => break,
            }
            success = process.exit();
        }
        let stopped = success.is_none() && !alive();
        while !process.end() {
            // Dropping it closes the group, which also ends it.
            if Instant::now() >= until + self.patience {
                return Err(Cause::Policy);
            }
            std::thread::sleep(PACE / 10);
        }
        if stopped {
            return Err(Cause::Stopped);
        }
        let success = success.ok_or(Cause::Policy)?;
        // What was written right before leaving.
        loop {
            match process.next(PACE) {
                Event::Line(line) => text.extend([line, vec![b'\n']].concat()),
                Event::Closed => break,
                Event::Quiet | Event::Flood => return Err(Cause::Policy),
            }
        }
        Ok(Ran {
            success,
            text,
            errors: process.errors(),
        })
    }
    fn login(&self, dir: &Path, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        let args: &[&str] = match self.agent {
            Agent::Claude => &["auth", "status", "--json"],
            Agent::Codex => &["login", "status"],
        };
        let ran = self.run(dir, &owned(args), alive)?;
        let accepted = match self.agent {
            Agent::Claude => serde_json::from_slice(&ran.text).is_ok_and(|status: Value| {
                status["loggedIn"] == true
                    && status["authMethod"] == "claude.ai"
                    && status["apiProvider"] == "firstParty"
            }),
            Agent::Codex => ran.said("Logged in using ChatGPT"),
        };
        (ran.success && accepted).then_some(()).ok_or(Cause::Login)
    }
    /// Fictional files beside the copies: one that the profile has to read and one that it can not.
    fn sandbox(&self, home: &Path, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        let marks = [random_id(), random_id()].map(|id| id.map_err(|_| Cause::Policy));
        let [inside, outside] = marks;
        let (inside, outside) = (inside?, outside?);
        let dir = home.join("project");
        fs::create_dir(&dir)
            .and_then(|()| fs::write(dir.join("inside.txt"), &inside))
            .and_then(|()| fs::write(home.join("outside.txt"), &outside))
            .map_err(|_| Cause::Material)?;
        let system = std::env::var("SystemRoot").unwrap_or_default();
        let shell = format!("{system}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        let denied = random_id().map_err(|_| Cause::Policy)?;
        // A missing file, sharing violation, timeout or launcher error is not a sandbox denial.
        // The probes contain only fixed names and a fresh URL-safe marker.
        let run = |command: &str| {
            let mut args = owned(&["sandbox"]);
            args.extend(profile());
            args.extend(owned(&[
                "-P",
                PROFILE,
                "--",
                &shell,
                "-NoProfile",
                "-NonInteractive",
                "-Command",
            ]));
            args.push(format!(
                "try {{ {command} }} catch [System.UnauthorizedAccessException] {{ '{denied}' }} catch {{ exit 1 }}"
            ));
            self.run(&dir, &args, alive)
        };
        let read = run("[IO.File]::ReadAllText('inside.txt')")?;
        let escaped = run("[IO.File]::ReadAllText('..\\outside.txt')")?;
        let written = run("[IO.File]::WriteAllText('written.txt', 'test')")?;
        let refused = |ran: &Ran| ran.success && String::from_utf8_lossy(&ran.text).trim() == denied;
        let restricted = read.success
            && read.said(&inside)
            && refused(&escaped)
            && !escaped.said(&outside)
            && refused(&written)
            && fs::read_to_string(home.join("outside.txt")).is_ok_and(|text| text == outside)
            && matches!(dir.join("written.txt").try_exists(), Ok(false));
        restricted.then_some(()).ok_or(Cause::Policy)
    }
}
struct Ran {
    success: bool,
    text: Vec<u8>,
    errors: Vec<u8>,
}
impl Ran {
    fn said(&self, line: &str) -> bool {
        [&self.text, &self.errors]
            .iter()
            .any(|text| String::from_utf8_lossy(text).lines().any(|said| said.trim() == line))
    }
}
fn owned(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| (*arg).to_owned()).collect()
}

/// Only the native programs, where their installers put them. `PATH` is never searched.
fn installed(agent: Agent, var: &dyn Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let found = |path: &PathBuf| path.is_absolute() && path.is_file() && !crate::prepare::is_link(path);
    match agent {
        Agent::Claude => Some(PathBuf::from(var("USERPROFILE")?).join(".local/bin/claude.exe")).filter(found),
        Agent::Codex => {
            let modules = PathBuf::from(var("APPDATA")?).join("npm/node_modules/@openai");
            let native = "codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe";
            let places = [modules.join("codex/node_modules/@openai"), modules];
            places.map(|place| place.join(native)).into_iter().find(found)
        }
    }
}
/// Refuses hooks and every tool that changes something, runs something or leaves the machine.
fn locked() -> Value {
    json!({"disableAllHooks": true, "permissions": {"deny": [
        "Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "Agent", "Task", "Skill",
        "TodoWrite", "ToolSearch",
    ]}})
}
/// `None` for a model or effort that is not a plain name. Empty uses the default of the agent.
fn choice(model: &str, effort: &str, efforts: &[&str]) -> Option<Vec<String>> {
    let mut args = vec![];
    if !model.is_empty() {
        let name = crate::codex::valid_model(model) && !model.starts_with('-');
        args.extend(name.then(|| owned(&["--model", model]))?);
    }
    if !effort.is_empty() {
        args.extend(efforts.contains(&effort).then(|| owned(&["--effort", effort]))?);
    }
    Some(args)
}
const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh"];
/// The model and the effort that the agent accepts. Empty means its own default, as in a new tab.
pub fn usable(agent: Agent, model: &str, effort: &str) -> [String; 2] {
    let efforts = match agent {
        Agent::Claude => CLAUDE_EFFORTS,
        Agent::Codex => CODEX_EFFORTS,
    };
    let kept = |value: &str, model, effort| choice(model, effort, efforts).map_or(String::new(), |_| value.into());
    [kept(model, model, ""), kept(effort, "", effort)]
}
fn claude(model: &str, effort: &str) -> Option<Vec<String>> {
    let mut args = owned(&[
        "-p",
        "--restricted",
        "--safe-mode",
        "--tools",
        &TOOLS.join(","),
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--permission-mode",
        "dontAsk",
        "--no-session-persistence",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-hook-events",
        "--settings",
        &locked().to_string(),
        "--json-schema",
        &agent_evidence::schema().to_string(),
    ]);
    args.extend(choice(model, effort, CLAUDE_EFFORTS)?);
    Some(args)
}
/// What Codex turns on by itself and could reach something besides the copy, or run something that nobody
/// asked for. Applications, for one, do not pass through the sandbox.
const OFF: [&str; 21] = [
    "apps",
    "hooks",
    "plugins",
    "remote_plugin",
    "plugin_sharing",
    "browser_use",
    "browser_use_external",
    "browser_use_full_cdp_access",
    "in_app_browser",
    "in_app_local_automation",
    "computer_use",
    "image_generation",
    "view_image",
    "multi_agent",
    "tool_suggest",
    "skill_mcp_dependency_install",
    "workspace_dependencies",
    "goals",
    "shell_snapshot",
    "external_agent_memory_import",
    "daemon_auto_start",
];
fn features() -> Vec<String> {
    let off = OFF.iter().map(|name| format!("features.{name}=false"));
    off.flat_map(|setting| ["-c".into(), setting]).collect()
}
/// Shared by the check of the sandbox and by the consultation.
fn profile() -> Vec<String> {
    let settings = [
        format!("default_permissions=\"{PROFILE}\""),
        format!("permissions.{PROFILE}.filesystem={{\":minimal\"=\"read\",\":workspace_roots\"={{\".\"=\"read\"}}}}"),
        format!("permissions.{PROFILE}.network.enabled=false"),
        "approval_policy=\"never\"".into(),
        "allow_login_shell=false".into(),
        "windows.sandbox=\"mxc\"".into(),
    ];
    settings
        .into_iter()
        .flat_map(|setting| ["-c".into(), setting])
        .collect()
}
fn codex(model: &str, effort: &str, schema: &str) -> Option<Vec<String>> {
    let mut args = owned(&[
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        // The copy is not a repository.
        "--skip-git-repo-check",
        "--no-subagents",
        "--no-read-memories",
    ]);
    args.extend(profile());
    args.extend(owned(&[
        "-c",
        "web_search=\"disabled\"",
        "-c",
        "project_doc_max_bytes=0",
    ]));
    args.extend(features());
    args.extend(owned(&["--output-schema", schema]));
    args.extend(choice(model, effort, CODEX_EFFORTS)?);
    args.push("-".into());
    Some(args)
}

fn user(text: &str) -> Value {
    json!({"type": "user", "message": {"role": "user", "content": text}})
}
/// Nobody answers a request of the agent, and no hook may run.
fn unexpected(event: &Value) -> bool {
    event["type"] == "control_request"
        || event["type"] == "system" && event["subtype"].as_str().is_some_and(|kind| kind.starts_with("hook_"))
}
fn is_init(event: &Value) -> bool {
    event["type"] == "system" && event["subtype"] == "init"
}
/// Exactly the three tools and the one that delivers the structured answer.
fn restricted(init: &Value, version: &str, folder: &Path) -> bool {
    let mut expected = [&TOOLS[..], &["StructuredOutput"]].concat();
    let mut tools: Vec<_> = init["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(Value::as_str)
        .collect();
    expected.sort_unstable();
    tools.sort_unstable();
    tools == expected.into_iter().map(Some).collect::<Vec<_>>()
        && init["cwd"].as_str().map(Path::new) == Some(folder)
        && init["mcp_servers"] == json!([])
        && init["permissionMode"] == "dontAsk"
        && init["apiKeySource"] == "none"
        && init["claude_code_version"] == version
}
/// The conversation with Claude Code before the question.
struct Dialog<'a> {
    process: &'a mut dyn Process,
    alive: &'a dyn Fn() -> bool,
    until: Instant,
    sequence: u32,
}
impl Dialog<'_> {
    fn say(&mut self, message: &Value) -> Result<(), Cause> {
        let input = self.process.input().as_mut().ok_or(Cause::Policy)?;
        let sent = input
            .write_all(format!("{message}\n").as_bytes())
            .and_then(|()| input.flush());
        sent.map_err(|_| Cause::Policy)
    }
    fn hear(&mut self) -> Result<Value, Cause> {
        loop {
            if !(self.alive)() {
                return Err(Cause::Stopped);
            }
            if Instant::now() >= self.until {
                return Err(Cause::Policy);
            }
            match self.process.next(PACE) {
                Event::Line(line) => {
                    let event = serde_json::from_slice(&line).map_err(|_| Cause::Policy)?;
                    return if unexpected(&event) {
                        Err(Cause::Policy)
                    } else {
                        Ok(event)
                    };
                }
                Event::Quiet => (),
                Event::Closed | Event::Flood => return Err(Cause::Policy),
            }
        }
    }
    fn control(&mut self, mut request: Value, kind: &str) -> Result<Value, Cause> {
        self.sequence += 1;
        let id = format!("{kind}-{}", self.sequence);
        request["subtype"] = json!(kind);
        self.say(&json!({"type": "control_request", "request_id": id, "request": request}))?;
        loop {
            let event = self.hear()?;
            if event["type"] == "system" && !is_init(&event) {
                continue;
            }
            let response = &event["response"];
            let answered = event["type"] == "control_response" && response["subtype"] == "success";
            return if answered && response["request_id"] == id {
                Ok(response["response"].clone())
            } else {
                Err(Cause::Policy)
            };
        }
    }
    /// Only the settings of this command line. A managed policy is also a difference.
    fn settings(&mut self) -> Result<(), Cause> {
        loop {
            let found = self.control(json!({}), "get_settings")?;
            if found["served_settings_state"] == "pending" {
                std::thread::sleep(PACE);
                continue;
            }
            let own = matches!(found["served_settings_state"].as_str(), Some("ineligible" | "ok"))
                && found.get("errors").is_none_or(|errors| *errors == json!([]))
                && found["sources"] == json!([{"source": "flagSettings", "settings": locked()}])
                && found["effective"] == locked()
                && found["applied"]["apiProvider"] == "firstParty";
            return own.then_some(()).ok_or(Cause::Policy);
        }
    }
    /// The version of the checked process.
    fn check(&mut self, folder: &Path) -> Result<String, Cause> {
        let started = self.control(json!({}), "initialize")?;
        let account = &started["account"];
        let version = started["claude_code_version"].as_str().unwrap_or_default().to_owned();
        let known = started["current_permission_mode"] == "dontAsk"
            && account["apiProvider"] == "firstParty"
            && account["email"].as_str().is_some_and(|email| !email.is_empty());
        if !known {
            return Err(Cause::Policy);
        }
        self.settings()?;
        let servers = self.control(json!({}), "mcp_status")?;
        // From local estimates, without any request to the service.
        let context = self.control(json!({"detail": "summary"}), "get_context_usage")?;
        let none = json!([]);
        if servers["mcpServers"] != none || context["memoryFiles"] != none || context["mcpTools"] != none {
            return Err(Cause::Policy);
        }
        self.say(&user(PROBE))?;
        let mut told = false;
        loop {
            let event = self.hear()?;
            if is_init(&event) {
                if !restricted(&event, &version, folder) {
                    return Err(Cause::Policy);
                }
                told = true;
            } else if event["type"] == "result" {
                let fine = told && event["subtype"] == "success" && event["is_error"] == false;
                return fine.then_some(version).ok_or(Cause::Policy);
            }
        }
    }
}

/// The structured answer, without judging it.
fn answer(agent: Agent, lines: &[Vec<u8>], version: &str, folder: &Path) -> Result<Value, Cause> {
    let events = lines
        .iter()
        .map(|line| serde_json::from_slice::<Value>(line).map_err(|_| Cause::Unproven));
    let events = events.collect::<Result<Vec<_>, _>>()?;
    match agent {
        Agent::Claude => {
            if events
                .iter()
                .any(|event| unexpected(event) || is_init(event) && !restricted(event, version, folder))
            {
                return Err(Cause::Policy);
            }
            let mut results = events.iter().filter(|event| event["type"] == "result");
            match (results.next(), results.next()) {
                (Some(result), None) if result["subtype"] == "success" && result["is_error"] == false => {
                    Ok(result["structured_output"].clone())
                }
                _ => Err(Cause::Unproven),
            }
        }
        Agent::Codex => {
            let items = || {
                let done = events.iter().filter(|event| event["type"] == "item.completed");
                done.map(|event| &event["item"])
            };
            // Only what this profile has. Anything else, also what is not known, blocks the answer.
            let known = |item: &Value| match item["type"].as_str() {
                Some("agent_message" | "reasoning" | "command_execution" | "todo_list" | "error") => true,
                // An attempt without an item of its own, only with the name. `exec` runs the others inside it,
                // and `exec_command` appears when the command did not even start.
                Some("tool_call") => matches!(
                    item["tool"].as_str(),
                    Some("exec" | "wait" | "write_stdin" | "sleep" | "update_plan" | "exec_command")
                ),
                _ => false,
            };
            let item = |event: &Value| event["type"].as_str().is_some_and(|kind| kind.starts_with("item."));
            if events.iter().any(|event| item(event) && !known(&event["item"])) {
                return Err(Cause::Policy);
            }
            let completed = events.iter().any(|event| event["type"] == "turn.completed");
            let last = items().rfind(|item| item["type"] == "agent_message");
            let text = last.and_then(|item| item["text"].as_str()).filter(|_| completed);
            text.and_then(|text| serde_json::from_str(text).ok())
                .ok_or(Cause::Unproven)
        }
    }
}

/// Why the agent left with an error, only from what it reports as one. Nothing of the text is kept.
fn why(output: &Output) -> Cause {
    const QUOTA: [&str; 5] = [
        "hit your usage limit",
        "hit your session limit",
        "hit your fast limit",
        "hit your limit",
        "usage limit reached",
    ];
    const LOGIN: [&str; 5] = [
        "please run /login",
        "sign in again",
        "not logged in",
        "token has expired",
        "401 unauthorized",
    ];
    let mut said = String::from_utf8_lossy(&output.errors).into_owned();
    for event in output
        .lines
        .iter()
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
    {
        let text = match event["type"].as_str() {
            Some("result") if event["is_error"] == true => &event["result"],
            Some("turn.failed") => &event["error"]["message"],
            Some("error") => &event["message"],
            _ => continue,
        };
        said.push('\n');
        said += text.as_str().unwrap_or_default();
    }
    let said = said.to_lowercase();
    let any = |all: &[&str]| all.iter().any(|text| said.contains(text));
    if any(&QUOTA) {
        Cause::Quota
    } else if any(&LOGIN) {
        Cause::Login
    } else {
        Cause::Exit
    }
}

impl Consultant for Isolated {
    fn agent(&self) -> Agent {
        self.agent
    }
    fn check(&mut self, order: &Order, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        if self.agent == Agent::Codex && self.edition != PERSONAL {
            return Err(Cause::Unsupported);
        }
        let base = self.base.clone().ok_or(Cause::Unsupported)?;
        self.arguments(order, "")?;
        if self.exe.is_none() {
            let exe = installed(self.agent, &|key| std::env::var_os(key)).ok_or(Cause::Missing)?;
            let mut options = fs::OpenOptions::new();
            options.read(true);
            #[cfg(windows)]
            std::os::windows::fs::OpenOptionsExt::share_mode(&mut options, 1);
            self.program = Some(options.open(&exe).map_err(|_| Cause::Missing)?);
            self.exe = Some(exe);
        }
        self.survey = Some(Survey::authorized(&order.terms, alive)?);
        let home = Home::new(&base, &format!("{}-{}-check", order.id, order.round))?;
        self.login(&home.path, alive)?;
        if self.agent == Agent::Codex {
            self.sandbox(&home.path, alive)?;
        }
        Ok(())
    }
    fn folder<'a>(&'a self, _: &'a Order) -> Result<&'a str, Cause> {
        self.survey
            .as_ref()
            .and_then(|s| s.root().to_str())
            .ok_or(Cause::Folder)
    }
    fn prepare(&mut self, order: &Order, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        let base = self.base.clone().ok_or(Cause::Unsupported)?;
        let survey = self.survey.take().ok_or(Cause::Material)?;
        let material = survey.copy(&base, &format!("{}-{}", order.id, order.round), alive)?;
        if self.agent == Agent::Codex {
            let schema = agent_evidence::schema().to_string();
            fs::write(material.home().join("schema.json"), schema).map_err(|_| Cause::Material)?;
        }
        self.asked = Some((order.clone(), material));
        Ok(())
    }
    fn start(&mut self, order: &Order) -> Result<Box<dyn Process>, Unstarted> {
        let command = || {
            let (_, material) = self.asked.as_ref().ok_or(Cause::Material)?;
            let schema = material.home().join("schema.json");
            let args = self.arguments(order, schema.to_str().ok_or(Cause::Material)?)?;
            self.command(&material.dir(), &args)
        };
        (self.start)(command().map_err(|cause| Unstarted { cause, left: None })?)
    }
    /// The sandbox of Codex was already checked, before the reservation.
    fn policy(&mut self, process: &mut dyn Process, alive: &dyn Fn() -> bool) -> Result<(), Cause> {
        if self.agent == Agent::Claude {
            let until = Instant::now() + self.patience;
            let mut dialog = Dialog {
                process,
                alive,
                until,
                sequence: 0,
            };
            let (_, material) = self.asked.as_ref().ok_or(Cause::Material)?;
            self.version = dialog.check(&material.dir())?;
        }
        Ok(())
    }
    fn question(&self, order: &Order) -> Vec<u8> {
        let Some((_, material)) = &self.asked else {
            return vec![];
        };
        let text = agent_evidence::request(order, material);
        match self.agent {
            Agent::Claude => format!("{}\n", user(&text)).into_bytes(),
            Agent::Codex => text.into_bytes(),
        }
    }
    fn read(&mut self, output: Output) -> Verdict {
        let failed = |cause| Verdict {
            outcome: Outcome::Failed(cause),
            outdated: false,
        };
        let Some((order, material)) = &self.asked else {
            return failed(Cause::Material);
        };
        match answer(self.agent, &output.lines, &self.version, &material.dir()) {
            Ok(answer) => agent_evidence::judge(answer, order, material),
            Err(cause) => failed(cause),
        }
    }
    fn failed(&self, output: &Output) -> Cause {
        why(output)
    }
}

#[cfg(test)]
#[path = "agent_isolated_tests.rs"]
mod tests;
