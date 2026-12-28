use super::*;
use crate::review_runner::job;
use std::{fs, path::Path, time::Instant};

const PROMPT: &str = r#"Confira "ação" e o preço d'água"#;

// The fixture holds a Windows share lock until exit. A Job may look empty even
// though an untracked process is still running.
fn in_use(path: &Path) -> bool {
    match fs::File::open(path) {
        Ok(_) => false,
        Err(error) if error.raw_os_error() == Some(32) => true, // ERROR_SHARING_VIOLATION
        Err(error) => panic!("fixture lock: {error}"),
    }
}

// ConPTY may briefly retain its working directory after the process exits.
fn clean_fixture(dir: &Path) {
    let limit = Instant::now() + Duration::from_secs(5);
    while let Err(error) = fs::remove_dir_all(dir) {
        if !dir.exists() { return; }
        assert!(Instant::now() < limit, "fixture cleanup: {error}");
        thread::sleep(Duration::from_millis(25));
    }
}

fn start_tab(session: &mut Session, mut argv: Vec<String>, cli: Option<&str>) {
    let dir = &session.lifetime.dir;
    let mut cmd = CommandBuilder::new(&argv[0]);
    cmd.cwd(dir);
    cmd.arg("-NoProfile");
    let body = if let Some(name) = cli {
        let line = argv.pop().unwrap();
        // Restrict discovery inside the shell, even if a real CLI is installed.
        format!(
            "$env:PATH = (Get-Location).Path; \
             if ((Get-Command {name} -CommandType Application -ErrorAction Stop).Source -ne (Join-Path $pwd '{name}.exe')) {{ exit 2 }}; \
             {line}"
        )
    } else {
        argv.extend(["-NoExit".into(), "-Command".into()]);
        "Write-Output 'shell-ready'".into()
    };
    cmd.args(&argv[1..]);
    cmd.arg(format!(
        "while (![IO.File]::Exists('ready')) {{ Start-Sleep -Milliseconds 20 }}; \
         [IO.File]::WriteAllText('version', $PSVersionTable.PSVersion.ToString()); {body}"
    ));
    let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 120, pixel_width: 0, pixel_height: 0 }).unwrap();
    let mut reader = pair.master.try_clone_reader().unwrap();
    let mut writer = pair.master.take_writer().unwrap();
    let mut interactive = cli.is_none();
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 { break; }
            let chunk = String::from_utf8_lossy(&buf[..n]);
            if chunk.contains("\x1b[6n") {
                let _ = writer.write_all(b"\x1b[1;1R");
            }
            if interactive && chunk.contains("shell-ready") {
                interactive = false;
                let command = format!("[IO.File]::WriteAllText('args', {})\r", ps_quote(PROMPT));
                let _ = writer.write_all(command.as_bytes());
            }
        }
    });
    session.master = pair.master;
    session.child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    // SAFETY: the session owns the shell handle throughout assignment.
    let group = unsafe { job::attach_handle(session.child.as_raw_handle().unwrap()) }.unwrap();
    session.job = Some(group);
    session.agent = cli.is_some();
    session.ready = true;
    assert!(!session.automatic_ready(), "the shell alone must not accept input");
    open_gate(&dir.join("ready"), session.agent, session.job.is_some()).unwrap();
}

fn run_agent(cli: &[String], argv: Vec<String>) {
    let legacy = is_windows_powershell(&argv[0]);
    let manager = PtyManager::default();
    let _observed = tests::observe_kill(&manager);
    let mut session = manager.sessions.lock().unwrap().remove("main:tab").unwrap();
    let dir = session.lifetime.dir.clone();
    let exe = dir.join(format!("{}.exe", cli[0]));
    let build = crate::hidden_command("rustc")
        .args(["--edition=2024", "dev/fixtures/pty-agent.rs", "-o"])
        .arg(&exe)
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .output().unwrap();
    assert!(build.status.success(), "{}", String::from_utf8_lossy(&build.stderr));
    fs::copy(&exe, dir.join("worker.exe")).unwrap();
    fs::write(dir.join("run"), "").unwrap();
    start_tab(&mut session, argv, Some(&cli[0]));
    let group = session.job.as_ref().unwrap().try_clone().unwrap();
    let agent = dir.join("agent.live");
    let worker = dir.join("worker.live");
    let limit = Instant::now() + Duration::from_secs(15);
    while !worker.exists() && Instant::now() < limit { thread::sleep(Duration::from_millis(25)); }
    let started = worker.exists() && in_use(&agent) && in_use(&worker);
    let found = job::has_agent(&group);
    let ready = session.automatic_ready();
    let tracked = job::names(&group).iter().any(|n| n.starts_with("worker.exe "));
    manager.sessions.lock().unwrap().insert("main:tab".into(), session);
    let closed = manager.kill("main:tab", "one", false);
    let remaining = job::active(&group);
    let agent_alive = started && in_use(&agent);
    let worker_alive = started && in_use(&worker);
    // Measure before cleanup, even when the process escaped the Job.
    fs::remove_file(dir.join("run")).unwrap();
    job::finish(&group);
    let args = fs::read_to_string(dir.join("args")).unwrap_or_default();
    let version = fs::read_to_string(dir.join("version")).unwrap_or_default();
    clean_fixture(&dir);
    assert!(started, "synthetic CLI did not start");
    closed.unwrap();
    if legacy { assert!(version.starts_with("5.1."), "{version}"); }
    assert_eq!(args, cli[1..].join("\n"));
    // Only Claude is eligible for automatic input. Both agents must close with the tab.
    let claude = cli[0] == "claude";
    assert_eq!((found, ready, tracked, agent_alive, worker_alive, remaining), (claude, claude, true, false, false, Some(0)),
        "has_agent, automatic_ready, worker tracked, agent and worker alive after tab close, active Job members");
}

fn run_claude(shell: &str) {
    let cli = claude_argv("", "ação com espaço.json", None, Some(PROMPT));
    run_agent(&cli, session_argv(&cli, true, "", shell));
}

#[test]
fn conpty_selected_shell_keeps_claude_and_worker_in_tab_job() {
    run_claude(&find_powershell());
}

#[test]
fn conpty_legacy_powershell_keeps_claude_and_worker_in_tab_job() {
    run_claude("powershell.exe");
}

#[test]
fn conpty_legacy_powershell_preserves_codex_arguments_and_closes_workers() {
    let shell = "powershell.exe";
    let launch = crate::codex::Launch { effort: Some("low"), ..Default::default() };
    let (cli, sticky) = crate::codex::codex_argv(&launch, None, None, Some(PROMPT));
    run_agent(&cli, agent_session_argv(&cli, &sticky, "missing", true, "", shell));
}

#[test]
fn conpty_legacy_powershell_accepts_input_in_a_plain_terminal() {
    let manager = PtyManager::default();
    let _observed = tests::observe_kill(&manager);
    let mut session = manager.sessions.lock().unwrap().remove("main:tab").unwrap();
    let dir = session.lifetime.dir.clone();
    start_tab(&mut session, shell_argv(true, "", "powershell.exe"), None);
    let limit = Instant::now() + Duration::from_secs(15);
    while Instant::now() < limit {
        if fs::read_to_string(dir.join("args")).is_ok_and(|line| !line.is_empty()) { break; }
        thread::sleep(Duration::from_millis(25));
    }
    manager.sessions.lock().unwrap().insert("main:tab".into(), session);
    assert!(manager.kill("main:tab", "one", false).unwrap());
    let args = fs::read_to_string(dir.join("args"));
    let version = fs::read_to_string(dir.join("version"));
    clean_fixture(&dir);
    assert!(version.unwrap().starts_with("5.1."));
    assert_eq!(args.unwrap(), PROMPT);
}

#[test]
fn skips_store_package_and_alias_but_keeps_the_first_desktop_pwsh() {
    let root = std::env::temp_dir().join(format!("cw shell {}", crate::mcp_identity::random_id().unwrap()));
    let package = root.join(r"Program Files\WindowsApps\Microsoft.PowerShell_7\pwsh");
    let alias = root.join(r"Microsoft\wInDoWsApPs");
    let desktop = root.join(r"Program Files\PowerShell\7");
    let other = root.join("WindowsApps-test");
    for dir in [&package, &alias, &desktop, &other] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("pwsh.exe"), []).unwrap();
    }
    let pick = |dirs: &[&Path]| powershell_from_path(&std::env::join_paths(dirs).unwrap());
    let store_only = pick(&[&package, &alias]);
    let mixed = pick(&[&alias, &package, &desktop, &other]);
    let desktop_first = pick(&[&other, &desktop]);
    let absent = pick(&[&root]);
    fs::remove_dir_all(&root).unwrap();
    assert!(is_windows_powershell(&store_only));
    assert!(is_windows_powershell(&absent));
    assert_eq!(Path::new(&mixed), desktop.join("pwsh.exe"));
    assert_eq!(Path::new(&desktop_first), other.join("pwsh.exe"));
}
