// Synthetic CLI for Windows ConPTY tests. Only uses its private working directory.
use std::fs;
use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
use std::time::{Duration, Instant};

fn main() {
    let worker = std::env::args().nth(1).as_deref() == Some("worker");
    let name = if worker { "worker.live" } else { "agent.live" };
    let _lock = fs::File::options().write(true).create_new(true).share_mode(0).open(name).unwrap();
    if !worker {
        let args = std::env::args().skip(1).collect::<Vec<_>>();
        fs::write("args", args.join("\n")).unwrap();
        std::process::Command::new(std::env::current_dir().unwrap().join("worker.exe"))
            .arg("worker")
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .unwrap();
    }
    let limit = Instant::now() + Duration::from_secs(25);
    while std::path::Path::new("run").exists() && Instant::now() < limit {
        std::thread::sleep(Duration::from_millis(25));
    }
}
