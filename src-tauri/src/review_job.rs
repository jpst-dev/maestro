//! O último handle do Maestro encerra o processo de revisão e os filhos,
//! inclusive se o aplicativo cair. Nunca enviar stdin se a associação falhar.
use std::{
    ffi::c_void,
    os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
    process::Child,
};

// Layout Win32 de JOBOBJECT_EXTENDED_LIMIT_INFORMATION. Usamos somente LimitFlags.
// https://learn.microsoft.com/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information
#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    times: [i64; 2],
    flags: u32,
    working_set: [usize; 2],
    processes: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct Limits {
    basic: BasicLimits,
    io_counters: [u64; 6],
    memory: [usize; 4],
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn TerminateJobObject(job: RawHandle, code: u32) -> i32;
    fn TerminateProcess(process: RawHandle, code: u32) -> i32;
    fn OpenProcess(access: u32, inherit: i32, id: u32) -> RawHandle;
    fn IsProcessInJob(process: RawHandle, job: RawHandle, result: *mut i32) -> i32;
    fn QueryFullProcessImageNameW(process: RawHandle, flags: u32, name: *mut u16, len: *mut u32) -> i32;
    fn QueryInformationJobObject(job: RawHandle, class: i32, data: *mut c_void, len: u32, used: *mut u32) -> i32;
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> RawHandle;
    fn SetInformationJobObject(job: RawHandle, class: i32, data: *const Limits, length: u32) -> i32;
    fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
}
pub(crate) fn attach(child: &Child) -> Result<OwnedHandle, &'static str> {
    // SAFETY: the process handle remains borrowed from the live Child.
    unsafe { assign(child.as_raw_handle(), true) }
}

#[repr(C)]
#[derive(Default)]
struct Accounting {
    times: [i64; 4],
    faults: u32,
    total: u32,
    active: u32,
    terminated: u32,
}

pub(crate) fn active(job: &OwnedHandle) -> Option<u32> {
    let mut info = Accounting::default();
    // SAFETY: JobObjectBasicAccountingInformation writes to an aligned, live buffer.
    let ok = unsafe {
        QueryInformationJobObject(
            job.as_raw_handle(),
            1,
            std::ptr::from_mut(&mut info).cast(),
            size_of::<Accounting>() as u32,
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(info.active)
}

// JOBOBJECT_BASIC_PROCESS_ID_LIST consists of two DWORDs and a variable
// number of ULONG_PTRs. The job can grow between the two queries.
const HEADER: usize = 8 / size_of::<usize>();

fn process_ids(job: &OwnedHandle) -> Option<Vec<u32>> {
    let mut count = active(job)? as usize;
    for _ in 0..5 {
        if count > 65536 {
            return None;
        }
        let mut data = vec![0usize; HEADER + count.max(1)];
        // SAFETY: usize alignment covers both the DWORD header and the IDs.
        let ok = unsafe {
            QueryInformationJobObject(
                job.as_raw_handle(),
                3,
                data.as_mut_ptr().cast(),
                (data.len() * size_of::<usize>()) as u32,
                std::ptr::null_mut(),
            )
        };
        if ok != 0
            && let Some(ids) = decode_ids(&data)
        {
            return Some(ids);
        }
        count = (count * 2).max(active(job)? as usize).max(8);
    }
    None
}

fn decode_ids(data: &[usize]) -> Option<Vec<u32>> {
    let header = data.get(..HEADER)?;
    // SAFETY: the header has exactly eight initialized bytes, aligned to at least four.
    let [assigned, returned] = unsafe { *header.as_ptr().cast::<[u32; 2]>() };
    if assigned != returned {
        return None;
    }
    data.get(HEADER..HEADER + returned as usize)?
        .iter()
        .map(|&id| u32::try_from(id).ok())
        .collect()
}

#[test]
fn process_buffer_covers_large_jobs() {
    let mut data = vec![0usize; HEADER];
    // SAFETY: same header layout as the Windows result.
    unsafe {
        *data.as_mut_ptr().cast::<[u32; 2]>() = [257, 257];
    }
    data.extend(1..=257);
    assert_eq!(decode_ids(&data).unwrap().last(), Some(&257));
    data.pop();
    assert!(decode_ids(&data).is_none());
}

struct Member {
    pid: u32,
    name: String,
    handle: OwnedHandle,
}

fn member(job: &OwnedHandle, pid: u32, access: u32) -> Option<Member> {
    // SAFETY: keep the same handle through membership, identification and any stop.
    unsafe {
        let raw = OpenProcess(0x1000 | access, 0, pid);
        if raw.is_null() {
            return None;
        }
        let handle = OwnedHandle::from_raw_handle(raw);
        let mut belongs = 0;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        if IsProcessInJob(raw, job.as_raw_handle(), &mut belongs) == 0
            || belongs == 0
            || QueryFullProcessImageNameW(raw, 0, buf.as_mut_ptr(), &mut len) == 0
        {
            return None;
        }
        let name = String::from_utf16_lossy(&buf[..len as usize]).rsplit('\\').next()?.to_owned();
        Some(Member { pid, name, handle })
    }
}

pub(crate) fn has_agent(job: &OwnedHandle) -> bool {
    process_ids(job).is_some_and(|ids| {
        ids.into_iter()
            .any(|pid| member(job, pid, 0).is_some_and(|m| m.name.eq_ignore_ascii_case("claude.exe")))
    })
}

pub(crate) fn names(job: &OwnedHandle) -> Vec<String> {
    process_ids(job)
        .unwrap_or_default()
        .into_iter()
        .map(|pid| {
            let name = member(job, pid, 0).map_or_else(|| "processo".into(), |m| m.name);
            format!("{name} (PID {pid})")
        })
        .collect()
}

#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(callback: unsafe extern "system" fn(RawHandle, isize) -> i32, param: isize) -> i32;
    fn GetWindowThreadProcessId(window: RawHandle, pid: *mut u32) -> u32;
    fn GetClassNameW(window: RawHandle, class: *mut u16, n: i32) -> i32;
    fn IsWindowVisible(window: RawHandle) -> i32;
    fn GetWindowLongW(window: RawHandle, index: i32) -> i32;
}

fn has_window(pid: u32) -> bool {
    unsafe extern "system" fn inspect(window: RawHandle, wanted: isize) -> i32 {
        let mut owner = 0;
        // SAFETY: EnumWindows supplies the handle, owner is writable for this call.
        unsafe {
            GetWindowThreadProcessId(window, &mut owner);
            if owner == wanted as u32 {
                if IsWindowVisible(window) != 0 {
                    return 0;
                }
                let mut buf = [0u16; 256];
                let count = GetClassNameW(window, buf.as_mut_ptr(), 256);
                let class = String::from_utf16_lossy(&buf[..count as usize]);
                // A hidden console also has WS_CAPTION, including on Windows PowerShell.
                if count == 0
                    || (!matches!(class.as_str(), "ConsoleWindowClass" | "PseudoConsoleWindow")
                        && GetWindowLongW(window, -16) & 0x00c00000 != 0)
                {
                    return 0;
                }
            }
        }
        1
    }
    // Failure to enumerate also protects the process.
    unsafe { EnumWindows(inspect, pid as isize) == 0 }
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationProcess(process: RawHandle, class: u32, info: *mut c_void, length: u32, used: *mut u32) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetProcessTimes(process: RawHandle, created: *mut u64, exit: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    fn GetProcessId(process: RawHandle) -> u32;
}

fn created(handle: std::os::windows::io::BorrowedHandle<'_>) -> Option<u64> {
    let (mut start, mut exit, mut kernel, mut user) = (0, 0, 0, 0);
    // SAFETY: FILETIME is eight bytes, and all four outputs are distinct.
    let ok = unsafe { GetProcessTimes(handle.as_raw_handle(), &mut start, &mut exit, &mut kernel, &mut user) };
    (ok != 0 && start != 0).then_some(start)
}

#[derive(Clone, Copy)]
struct Branch {
    parent: u32,
    start: u64,
    window: bool,
}

fn branch(process: &Member) -> Option<Branch> {
    // PROCESS_BASIC_INFORMATION has six pointer-sized slots. The final two
    // identify the process and its creator. Query the verified handle, not a PID.
    let mut info = [0usize; 6];
    let mut size = 0;
    // SAFETY: aligned, initialized output with a separate length word.
    let status = unsafe {
        NtQueryInformationProcess(
            process.handle.as_raw_handle(),
            0,
            info.as_mut_ptr().cast(),
            size_of_val(&info) as u32,
            &mut size,
        )
    };
    if status != 0 || size as usize != size_of_val(&info) || info[4] != process.pid as usize {
        return None;
    }
    Some(Branch {
        parent: u32::try_from(info[5]).ok()?,
        start: created(process.handle.as_handle())?,
        window: has_window(process.pid),
    })
}

type Tree = std::collections::HashMap<u32, Branch>;

// Some(true) requires an unbroken chain to the still-open shell handle.
// A window protects its whole branch. Missing or reused parents confer no ownership.
fn owned_worker(tree: &Tree, root: (u32, u64), mut pid: u32) -> Option<bool> {
    let mut latest = u64::MAX;
    for _ in 0..=tree.len() {
        if pid == root.0 {
            return (root.1 <= latest).then_some(true);
        }
        let node = tree.get(&pid)?;
        if node.start > latest {
            return None;
        }
        if node.window {
            return Some(false);
        }
        latest = node.start;
        pid = node.parent;
    }
    None
}

#[test]
fn process_tree_protects_editors_and_rejects_reused_parent_ids() {
    let mut tree = Tree::from([
        (
            2,
            Branch {
                parent: 1,
                start: 2,
                window: true,
            },
        ),
        (
            3,
            Branch {
                parent: 2,
                start: 3,
                window: false,
            },
        ),
        (
            4,
            Branch {
                parent: 3,
                start: 4,
                window: false,
            },
        ),
    ]);
    assert_eq!(owned_worker(&tree, (1, 1), 4), Some(false));
    assert_eq!(owned_worker(&tree, (1, 1), 2), Some(false));
    tree.get_mut(&2).unwrap().window = false;
    assert_eq!(owned_worker(&tree, (1, 1), 4), Some(true));
    tree.get_mut(&2).unwrap().start = 5;
    assert_eq!(owned_worker(&tree, (1, 1), 4), None);
    tree.remove(&2);
    assert_eq!(owned_worker(&tree, (1, 1), 4), None);
}

// Only the agent's terminal owns workers. Never apply this to a manual shell,
// preparation, archive or isolated review. The caller holds the exited shell.
pub(crate) fn stop_workers(job: &OwnedHandle, shell: std::os::windows::io::BorrowedHandle<'_>, keep: bool) -> Result<(), String> {
    stop_workers_with(job, shell, std::time::Duration::from_secs(10), keep, |pid| member(job, pid, 0))
}

fn stop_workers_with(
    job: &OwnedHandle,
    shell: std::os::windows::io::BorrowedHandle<'_>,
    limit: std::time::Duration,
    keep: bool,
    inspect: impl Fn(u32) -> Option<Member>,
) -> Result<(), String> {
    use std::time::{Duration, Instant};
    // SAFETY: the PTY retains the process handle through the entire wait.
    let root = (
        unsafe { GetProcessId(shell.as_raw_handle()) },
        created(shell).ok_or("Não foi possível identificar o terminal.")?,
    );
    if root.0 == 0 {
        return Err("Não foi possível identificar o terminal.".into());
    }
    let start = Instant::now();
    let mut stopping = std::collections::HashSet::new();
    loop {
        if active(job) == Some(0) {
            return Ok(());
        }
        let expired = start.elapsed() >= limit;
        if let Some(ids) = process_ids(job) {
            // Keep every handle alive through classification and stopping. A parent
            // exiting during this snapshot must not make its PID reusable.
            let members: Vec<_> = ids.iter().filter_map(|&pid| inspect(pid)).collect();
            let tree: Tree = members.iter().filter_map(|m| Some((m.pid, branch(m)?))).collect();
            let incomplete = tree.len() != ids.len();
            // Losing access to a worker we tried to stop is not proof it exited.
            let mut pending = incomplete && stopping.iter().any(|(pid, _)| ids.contains(pid) && !tree.contains_key(pid));
            for process in &members {
                let pid = process.pid;
                if pid == root.0 {
                    continue;
                }
                let Some(node) = tree.get(&pid) else {
                    pending |= matches!(process.name.to_ascii_lowercase().as_str(), "claude.exe" | "codex.exe");
                    continue;
                };
                let owned = owned_worker(&tree, root, pid);
                if owned != Some(true) {
                    // Never kill an unverifiable branch or wait for a GUI-owned CLI.
                    pending |= stopping.contains(&(pid, node.start))
                        || (owned.is_none() && matches!(process.name.to_ascii_lowercase().as_str(), "claude.exe" | "codex.exe"));
                    continue;
                }
                pending = true;
                if start.elapsed() >= Duration::from_millis(250)
                    && let Some(target) = member(job, pid, 1)
                    && created(target.handle.as_handle()) == Some(node.start)
                    && !has_window(pid)
                {
                    // SAFETY: target is the same process in this Job. The next
                    // snapshot, never this return value, must confirm termination.
                    unsafe {
                        TerminateProcess(target.handle.as_raw_handle(), 1);
                    }
                    stopping.insert((pid, node.start));
                }
            }
            // Only a final close that keeps the folder may leave an unreadable
            // member behind. The caller retains this Job for the removal guard.
            // Relaunch and cleanup still require a complete observation.
            if !pending && (!incomplete || (keep && expired)) {
                return Ok(());
            }
        }
        if expired {
            return Err(format!(
                "Não foi possível confirmar a saída do agente. Confira os processos: {}",
                names(job).join(", ")
            ));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
pub(crate) fn simulate_unreadable_member(job: &OwnedHandle, keep: bool) -> Result<(), String> {
    use std::os::windows::io::AsHandle;
    let mut shell = crate::hidden_command("cmd.exe").args(["/d", "/c", "exit"]).spawn().unwrap();
    shell.wait().unwrap();
    stop_workers_with(job, shell.as_handle(), std::time::Duration::ZERO, keep, |_| None)
}

/// Only for an isolated group. `true` only when the group was seen empty.
pub(crate) fn finish(job: &OwnedHandle) -> bool {
    if active(job) == Some(0) {
        return true;
    }
    // SAFETY: the handle belongs to this anonymous, non-inheritable job only.
    if unsafe { TerminateJobObject(job.as_raw_handle(), 1) } == 0 {
        return false;
    }
    for _ in 0..100 {
        if active(job) == Some(0) {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    false
}

/// # Safety
/// The caller keeps the process handle alive through assignment.
pub(crate) unsafe fn attach_handle(process: RawHandle) -> Result<OwnedHandle, &'static str> {
    // Interactive sessions can launch independent editors. Never kill the whole group.
    unsafe { assign(process, false) }
}

unsafe fn assign(process: RawHandle, isolated: bool) -> Result<OwnedHandle, &'static str> {
    const EXTENDED_LIMITS: i32 = 9;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;
    let mut limits = Limits::default();
    if isolated {
        limits.basic.flags = KILL_ON_JOB_CLOSE;
    }
    // SAFETY: job anônimo, não herdável. O único handle válido é transferido ao
    // OwnedHandle. O SO copia a estrutura e os dois handles vivem durante a chamada.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(super::UNSAFE);
        }
        let job = OwnedHandle::from_raw_handle(raw);
        if SetInformationJobObject(raw, EXTENDED_LIMITS, &limits, size_of::<Limits>() as u32) == 0
            || AssignProcessToJobObject(raw, process) == 0
        {
            return Err(super::UNSAFE);
        }
        Ok(job)
    }
}
