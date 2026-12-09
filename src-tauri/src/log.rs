//! Log em arquivo para suporte: quando algo falha na máquina de alguém do
//! time, dá para pedir o arquivo (ou o "Copiar diagnóstico" das
//! Configurações) em vez de reproduzir o problema por conversa.
//!
//! - Fica na pasta de log do app (`%LOCALAPPDATA%\<identificador>\logs` no
//!   Windows, `~/Library/Logs/<identificador>` no macOS).
//! - Um arquivo `maestro.log` de até 2 MB; ao passar disso vira
//!   `maestro.1.log` (o anterior é apagado). Nunca passa de ~4 MB.
//! - Tokens conhecidos (GitLab, GitHub, ME.PRO, cabeçalhos de autorização)
//!   são mascarados antes de gravar.
//!
//! Entram: comandos do app que falharam (o frontend registra pelo nome do
//! comando, sem os argumentos), erros da interface, `panic` do backend e as
//! linhas que os módulos gravam com [`warn`]/[`info`].

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const FILE: &str = "maestro.log";
const OLD: &str = "maestro.1.log";
const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Uma linha não passa disso (um stack trace inteiro não ajuda e enche o arquivo).
const MAX_LINE: usize = 4000;

static LOG: OnceLock<Mutex<PathBuf>> = OnceLock::new();

/// Começa o log na pasta dada. Chamado uma vez no `setup` do app.
pub fn init(dir: &Path) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let _ = LOG.set(Mutex::new(dir.join(FILE)));
    // Um panic no backend fecha o app (panic = "abort" no release): grava
    // antes, para sobrar alguma pista.
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write("ERROR", "panic", &info.to_string());
        previous(info);
    }));
}

pub fn info(source: &str, message: &str) {
    write("INFO", source, message);
}

pub fn warn(source: &str, message: &str) {
    write("WARN", source, message);
}

/// Grava uma linha. Sem `init` (testes, prévia), não faz nada.
pub fn write(level: &str, source: &str, message: &str) {
    let Some(lock) = LOG.get() else { return };
    let Ok(path) = lock.lock() else { return };
    rotate(&path, MAX_BYTES);
    let line = format_line(now_secs(), level, source, message);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&*path) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// Últimas `n` linhas (do arquivo antigo também, se o atual for curto).
pub fn tail(n: usize) -> Vec<String> {
    let Some(lock) = LOG.get() else { return Vec::new() };
    let Ok(path) = lock.lock() else { return Vec::new() };
    let read = |p: &Path| fs::read_to_string(p).unwrap_or_default();
    let old = path.with_file_name(OLD);
    let text = format!("{}{}", read(&old), read(&path));
    last_lines(&text, n)
}

pub fn file() -> Option<PathBuf> {
    let lock = LOG.get()?;
    let path = lock.lock().ok()?;
    Some(path.clone())
}

fn rotate(path: &Path, max: u64) {
    if fs::metadata(path).map(|m| m.len() >= max).unwrap_or(false) {
        let _ = fs::rename(path, path.with_file_name(OLD));
    }
}

fn last_lines(text: &str, n: usize) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].iter().map(|s| s.to_string()).collect()
}

fn format_line(secs: u64, level: &str, source: &str, message: &str) -> String {
    let mut msg = mask(message).replace(['\r', '\n'], " ⏎ ");
    if msg.len() > MAX_LINE {
        let mut cut = MAX_LINE;
        while !msg.is_char_boundary(cut) {
            cut -= 1;
        }
        msg.truncate(cut);
        msg.push('…');
    }
    format!("{} {level:<5} {source}: {msg}\n", timestamp(secs))
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// `2026-12-09T01:02:03Z` (UTC), sem depender de crate de datas.
fn timestamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Algoritmo "civil from days" (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Prefixos de token que nunca devem ir para o log.
const TOKEN_PREFIXES: [&str; 8] = ["glpat-", "gloas-", "ghp_", "gho_", "ghu_", "ghs_", "github_pat_", "mepro_pat_"];
/// Depois destas palavras vem um segredo (cabeçalho ou parâmetro).
const SECRET_AFTER: [&str; 5] = ["Bearer ", "Basic ", "PRIVATE-TOKEN: ", "token=", "access_token="];

/// Troca tokens conhecidos por `***`, mantendo o prefixo para dar pista do tipo.
pub fn mask(text: &str) -> String {
    let mut out = text.to_string();
    for prefix in TOKEN_PREFIXES.iter().chain(SECRET_AFTER.iter()) {
        out = mask_after(&out, prefix);
    }
    out
}

fn mask_after(text: &str, prefix: &str) -> String {
    let is_secret = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '=' | '+' | '/');
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find(prefix) {
        let after = &rest[i + prefix.len()..];
        let len = after.find(|c: char| !is_secret(c)).unwrap_or(after.len());
        out.push_str(&rest[..i + prefix.len()]);
        if len > 0 {
            out.push_str("***");
        }
        rest = &after[len..];
    }
    out.push_str(rest);
    out
}

// --- Comandos ---------------------------------------------------------------

/// Uma linha vinda da interface (erro de comando, erro de JavaScript).
#[tauri::command]
pub fn log_write(level: String, source: String, message: String) {
    let level = match level.as_str() {
        "error" => "ERROR",
        "warn" => "WARN",
        _ => "INFO",
    };
    write(level, &format!("ui:{source}"), &message);
}

#[tauri::command]
pub fn log_tail(lines: Option<usize>) -> Vec<String> {
    tail(lines.unwrap_or(200).min(2000))
}

/// Caminho do arquivo de log, para "Abrir pasta de logs" (mostra o arquivo
/// selecionado no Explorer/Finder).
#[tauri::command]
pub fn log_path() -> Result<String, String> {
    let path = file().ok_or("O log não está ativo.")?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mascara_tokens_conhecidos() {
        assert_eq!(mask("token glpat-AbC_123-x9 recusado"), "token glpat-*** recusado");
        assert_eq!(mask("ghp_abc e github_pat_11AA_bb"), "ghp_*** e github_pat_***");
        assert_eq!(mask("Authorization: Bearer eyJ.a-b_c=="), "Authorization: Bearer ***");
        assert_eq!(mask("PRIVATE-TOKEN: xyz, ok"), "PRIVATE-TOKEN: ***, ok");
        assert_eq!(mask("mepro_pat_123\nfim"), "mepro_pat_***\nfim");
        assert_eq!(mask("https://h/api?access_token=abc&x=1"), "https://h/api?access_token=***&x=1");
        assert_eq!(mask("nada aqui"), "nada aqui");
    }

    #[test]
    fn data_em_utc() {
        assert_eq!(timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(timestamp(1_796_778_123), "2026-12-09T01:02:03Z");
        assert_eq!(timestamp(951_782_400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn linha_numa_so_linha_e_cortada() {
        let line = format_line(0, "WARN", "git", "falhou\r\ncom glpat-abc");
        assert_eq!(line, "1970-01-01T00:00:00Z WARN  git: falhou ⏎  ⏎ com glpat-***\n");
        let long = format_line(0, "INFO", "x", &"á".repeat(5000));
        assert!(long.len() < MAX_LINE + 100);
        assert!(long.ends_with("…\n"));
    }

    #[test]
    fn ultimas_linhas() {
        assert_eq!(last_lines("a\nb\nc\n", 2), vec!["b", "c"]);
        assert_eq!(last_lines("a\n", 5), vec!["a"]);
    }

    #[test]
    fn roda_o_arquivo_ao_passar_do_limite() {
        let dir = std::env::temp_dir().join(format!("maestro-log-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE);
        fs::write(&path, "x".repeat(10)).unwrap();
        rotate(&path, 100);
        assert!(path.exists());
        rotate(&path, 10);
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(dir.join(OLD)).unwrap(), "x".repeat(10));
        let _ = fs::remove_dir_all(&dir);
    }
}
