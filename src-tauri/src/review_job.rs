//! O último handle do Maestro encerra o processo de revisão e os filhos,
//! inclusive se o aplicativo cair. Nunca enviar stdin se a associação falhar.
use std::{
    ffi::c_void,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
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
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> RawHandle;
    fn SetInformationJobObject(job: RawHandle, class: i32, data: *const Limits, length: u32) -> i32;
    fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
}
pub(super) fn attach(child: &Child) -> Result<OwnedHandle, &'static str> {
    const EXTENDED_LIMITS: i32 = 9;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;
    let mut limits = Limits::default();
    limits.basic.flags = KILL_ON_JOB_CLOSE;
    // SAFETY: job anônimo, não herdável. O único handle válido é transferido ao
    // OwnedHandle. O SO copia a estrutura e os dois handles vivem durante a chamada.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(super::UNSAFE);
        }
        let job = OwnedHandle::from_raw_handle(raw);
        if SetInformationJobObject(raw, EXTENDED_LIMITS, &limits, size_of::<Limits>() as u32) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err(super::UNSAFE);
        }
        Ok(job)
    }
}
