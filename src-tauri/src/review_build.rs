//! Versões conferidas para a revisão privada. Os dados de versão do Windows
//! são informativos. Somente o hash e os controles do processo autorizam o envio.

use std::path::PathBuf;

pub(super) struct Build {
    pub version: &'static str,
    pub sha256: &'static str,
    pub tools: u64,
    pub prompt: u64,
    pub answer_tools: u64,
    pub answer_prompt: u64,
    pub routine_tools: u64,
    pub routine_prompt: u64,
}

// Para incluir outra compilação, conferir a assinatura, aferir o contexto
// com o schema do Maestro e executar o teste native_preflight sem diff.
pub(super) static VERIFIED: &[Build] = &[Build {
    version: "2.1.353",
    sha256: "133E0A0BCD1DA2CE0184474E050D8976E76B8697E499B46B537ADB4AF905C9DB",
    tools: 611,
    prompt: 101,
    answer_tools: 417,
    answer_prompt: 100,
    routine_tools: 497,
    routine_prompt: 138,
}];

pub(super) fn by_hash(output: &[u8]) -> Option<&'static Build> {
    String::from_utf8_lossy(output).lines().find_map(|line| {
        VERIFIED
            .iter()
            .find(|build| line.trim().eq_ignore_ascii_case(build.sha256))
    })
}

pub(super) fn executable() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let path = PathBuf::from(std::env::var_os("USERPROFILE")?).join(".local/bin/claude.exe");
    (path.is_absolute() && path.is_file() && !path.is_symlink()).then_some(path)
}

#[cfg(not(windows))]
pub(super) fn installed() -> Option<String> {
    None
}

#[cfg(windows)]
pub(super) fn installed() -> Option<String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "version")]
    unsafe extern "system" {
        fn GetFileVersionInfoSizeW(path: *const u16, handle: *mut u32) -> u32;
        fn GetFileVersionInfoW(path: *const u16, handle: u32, len: u32, data: *mut c_void) -> i32;
        fn VerQueryValueW(data: *const c_void, key: *const u16, value: *mut *mut c_void, len: *mut u32) -> i32;
    }
    let path: Vec<_> = executable()?.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: caminho e chave UTF-16 terminados em zero. O bloco tem o tamanho
    // solicitado pela API. Verificar os limites antes de ler VS_FIXEDFILEINFO.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), std::ptr::null_mut());
        if !(16..=1_048_576).contains(&size) {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0 {
            return None;
        }
        let mut ptr = std::ptr::null_mut();
        let mut len = 0;
        if VerQueryValueW(data.as_ptr().cast(), [92u16, 0].as_ptr(), &mut ptr, &mut len) == 0 || len < 16 {
            return None;
        }
        let offset = (ptr as usize).checked_sub(data.as_ptr() as usize)?;
        let [signature, _, high, low, ..] = data.get(offset..)?.as_chunks::<4>().0 else {
            return None;
        };
        if u32::from_le_bytes(*signature) != 0xfeef04bd {
            return None;
        }
        let major_minor = u32::from_le_bytes(*high);
        let patch = u32::from_le_bytes(*low) >> 16;
        Some(format!("{}.{}.{}", major_minor >> 16, major_minor & 0xffff, patch))
    }
}
