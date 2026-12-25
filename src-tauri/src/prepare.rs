//! Preparo de worktree por projeto ("receita"): onde a pasta fica, o que
//! copiar ou ligar (junction/symlink) do checkout principal e comandos
//! para rodar. Roda em segundo plano depois que a worktree é criada.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// Resolve o modelo de pasta da worktree. Marcadores: `{tarefa}` (chave do
/// card ou nome da tarefa) e `{repo}` (nome da pasta do repositório). `~`
/// no começo vira a pasta do usuário. Com `n > 1`, a tarefa ganha `-n`.
///
/// Devolve a pasta da worktree e a "raiz" da tarefa: o caminho até o
/// segmento que tem `{tarefa}` (ex.: `C:/wt/PF-1` em `C:/wt/{tarefa}/s/meweb`),
/// que fica em `{raiz}` nas variáveis da receita.
pub fn resolve_path(template: &str, task: &str, repo: &str, home: Option<&Path>, n: u32) -> (PathBuf, PathBuf) {
    let task = if n > 1 { format!("{task}-{n}") } else { task.to_string() };
    let template = template.trim().replace('\\', "/");
    let (base, rest) = match (template.strip_prefix("~/"), home) {
        (Some(rest), Some(h)) => (h.to_path_buf(), rest.to_string()),
        _ => (PathBuf::new(), template.clone()),
    };
    let mut path = base.clone();
    let mut root: Option<PathBuf> = None;
    let mut first = true;
    for seg in rest.split('/') {
        if seg.is_empty() {
            // Mantém a barra inicial de caminhos absolutos no Unix.
            if first && rest.starts_with('/') {
                path.push("/");
            }
            first = false;
            continue;
        }
        first = false;
        let had_task = seg.contains("{tarefa}");
        let seg = seg.replace("{tarefa}", &task).replace("{repo}", repo);
        // Windows: "C:" sozinho vira "C:\".
        if path.as_os_str().is_empty() && seg.len() == 2 && seg.ends_with(':') {
            path.push(format!("{seg}\\"));
        } else {
            path.push(seg);
        }
        if had_task && root.is_none() {
            root = Some(path.clone());
        }
    }
    let root = root.unwrap_or_else(|| path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone()));
    (path, root)
}

/// Caminho relativo seguro (sem `..` nem absoluto) dentro do repositório.
fn safe_rel(rel: &str) -> Option<PathBuf> {
    let p = PathBuf::from(rel.trim().replace('\\', "/"));
    let ok = !rel.trim().is_empty() && p.components().all(|c| matches!(c, Component::Normal(_)));
    ok.then_some(p)
}

/// Pastas que nunca são copiadas: saída de build, pacotes (vão por link) e
/// arquivos de IDE.
const SKIP_DIRS: &[&str] = &["bin", "obj", "packages", "node_modules", ".vs", ".idea", ".git", "logs"];

/// Copia só o que falta na worktree. Arquivos versionados já vieram no
/// checkout da branch e não podem ser trocados pela versão do principal;
/// sobram os gerados e ignorados pelo git. Links do principal são pulados.
fn copy_recursive(src: &Path, dst: &Path) -> std::io::Result<u64> {
    let meta = std::fs::symlink_metadata(src)?;
    if meta.file_type().is_symlink() || is_link(src) {
        return Ok(0);
    }
    if meta.is_dir() {
        let mut n = 0;
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            let name = entry.file_name();
            let skip = entry.file_type().map(|t| t.is_dir()).unwrap_or(false)
                && SKIP_DIRS.iter().any(|d| name.to_string_lossy().eq_ignore_ascii_case(d));
            if !skip {
                n += copy_recursive(&entry.path(), &dst.join(&name))?;
            }
        }
        Ok(n)
    } else if dst.exists() || src.extension().is_some_and(|e| e == "cache") {
        Ok(0)
    } else {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(src, dst)?;
        Ok(1)
    }
}

/// `true` se o caminho é um link (symlink ou junction), sem segui-lo.
pub fn is_link(p: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(p) else { return false };
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    };
    #[cfg(not(windows))]
    let reparse = false;
    meta.file_type().is_symlink() || reparse
}

/// Liga `dst` a `src`: junction no Windows (não precisa de administrador),
/// symlink no macOS/Linux.
fn make_link(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if std::fs::symlink_metadata(dst).is_ok() {
        if is_link(dst) {
            return Ok(());
        }
        // Pasta vazia que o git criou: troca pelo link. Com conteúdo, não mexe.
        if std::fs::remove_dir(dst).is_err() {
            return Err(format!("{} já existe e não está vazia", dst.display()));
        }
    }
    #[cfg(windows)]
    {
        let out = crate::hidden_command("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dst)
            .arg(src)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    std::os::unix::fs::symlink(src, dst).map_err(|e| e.to_string())
}

/// Desfaz os links antes de apagar a worktree, para que nada siga a
/// junction e apague a pasta do checkout principal.
pub fn remove_links(worktree: &Path, links: &[String]) {
    for rel in links {
        let Some(rel) = safe_rel(rel) else { continue };
        let p = worktree.join(rel);
        if is_link(&p) {
            // Em junction/symlink de pasta, remove_dir apaga só o link.
            if std::fs::remove_dir(&p).is_err() {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
}

/// Comando de preparo no shell do sistema, com as variáveis da receita.
fn run_command(line: &str, cwd: &Path, env: &HashMap<String, String>) -> Result<(), String> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = crate::hidden_command("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-Command", line]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = crate::hidden_command("sh");
        c.args(["-c", line]);
        c
    };
    let out = crate::worktree_close::script_output(cmd.current_dir(cwd).envs(env), cwd).map_err(|e| format!("{line}: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let tail: Vec<&str> = text.lines().rev().take(6).collect();
    Err(format!("`{line}` falhou:\n{}", tail.into_iter().rev().collect::<Vec<_>>().join("\n")))
}

#[derive(Deserialize, Clone, Default)]
pub struct Recipe {
    #[serde(default)]
    pub copy: Vec<String>,
    #[serde(default)]
    pub link: Vec<String>,
    #[serde(default)]
    pub setup: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// `.worktreeinclude` do Orca: ignorados copiados (só os que o git ignora).
    #[serde(default)]
    pub include: Vec<String>,
    /// `worktree.sharedDirectories` do `orca.yaml`: pastas ignoradas ligadas.
    #[serde(default)]
    pub shared: Vec<String>,
    /// `scripts.setup` do `orca.yaml`, rodado como no Orca depois do resto.
    #[serde(default)]
    pub script: Option<String>,
    /// Avisos de antes do preparo (ex.: `orca.yaml` inválido).
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Progress {
    pub id: String,
    /// O que está fazendo agora; vazio quando terminou.
    pub step: String,
    pub done: bool,
    /// Avisos e erros (o preparo continua nos passos seguintes).
    pub problems: Vec<String>,
}

/// Aplica a receita e devolve os problemas encontrados. `report` recebe
/// a descrição de cada passo.
pub fn apply(main: &Path, worktree: &Path, recipe: &Recipe, mut report: impl FnMut(&str)) -> Vec<String> {
    let mut problems = recipe.notes.clone();
    for rel in &recipe.copy {
        let Some(r) = safe_rel(rel) else {
            problems.push(format!("Caminho inválido: {rel}"));
            continue;
        };
        report(&format!("Copiando {rel}"));
        let src = main.join(&r);
        if !src.exists() {
            problems.push(format!("{rel} não existe no checkout principal"));
            continue;
        }
        if let Err(e) = copy_recursive(&src, &worktree.join(&r)) {
            problems.push(format!("Erro ao copiar {rel}: {e}"));
        }
    }
    for rel in &recipe.link {
        let Some(r) = safe_rel(rel) else {
            problems.push(format!("Caminho inválido: {rel}"));
            continue;
        };
        report(&format!("Ligando {rel}"));
        let src = main.join(&r);
        if !src.exists() {
            problems.push(format!("{rel} não existe no checkout principal"));
            continue;
        }
        if let Err(e) = make_link(&src, &worktree.join(&r)) {
            problems.push(format!("Erro ao ligar {rel}: {e}"));
        }
    }
    // Regras do Orca: só entra o que existe e o git ignora; o que já está na
    // worktree (por exemplo, ligado acima) não é tocado.
    for rel in &recipe.shared {
        let src = main.join(rel);
        let dst = worktree.join(rel);
        if !src.is_dir() || std::fs::symlink_metadata(&dst).is_ok_and(|_| is_link(&dst)) {
            continue;
        }
        if !crate::orca::is_ignored(main, rel) {
            problems.push(format!("orca.yaml: {rel} não é ignorado pelo git; não foi compartilhado"));
            continue;
        }
        report(&format!("Compartilhando {rel}"));
        if let Err(e) = make_link(&src, &dst) {
            problems.push(format!("Erro ao compartilhar {rel}: {e}"));
        }
    }
    for rel in &recipe.include {
        let src = main.join(rel);
        if !src.exists() || is_link(&worktree.join(rel)) {
            continue;
        }
        if !crate::orca::is_ignored(main, rel) {
            problems.push(format!(".worktreeinclude: {rel} não é ignorado pelo git; não foi copiado"));
            continue;
        }
        report(&format!("Copiando {rel}"));
        if let Err(e) = copy_recursive(&src, &worktree.join(rel)) {
            problems.push(format!("Erro ao copiar {rel}: {e}"));
        }
    }
    for line in &recipe.setup {
        report(&format!("Rodando {line}"));
        if let Err(e) = run_command(line, worktree, &recipe.env) {
            problems.push(e);
            return problems; // comandos costumam depender dos anteriores
        }
    }
    if let Some(script) = recipe.script.as_deref().filter(|s| !s.trim().is_empty()) {
        report("Rodando o setup do orca.yaml");
        let mut env = recipe.env.clone();
        env.extend(crate::orca::script_env(main, worktree));
        if let Err(e) = crate::orca::run_script("O setup do orca.yaml", script, worktree, &env) {
            problems.push(e);
        }
    }
    problems
}

/// Prepara a worktree em segundo plano, avisando o progresso em
/// `worktree://prepare`.
#[tauri::command]
pub fn worktree_prepare(app: AppHandle, id: String, main: String, worktree: String, recipe: Recipe) {
    let usage = crate::worktree_close::enter(&worktree, &id, "prepare");
    std::thread::spawn(move || {
        let emit = |step: &str, done: bool, problems: Vec<String>| {
            let _ = app.emit("worktree://prepare", Progress { id: id.clone(), step: step.into(), done, problems });
        };
        let usage = match usage {
            Ok(usage) => usage,
            Err(e) => return emit("", true, vec![e]),
        };
        let problems = apply(Path::new(&main), Path::new(&worktree), &recipe, |s| emit(s, false, vec![]));
        drop(usage);
        emit("", true, problems);
    });
}

/// Arquivo versionado com a receita, na raiz do repositório. O time
/// compartilha pelo git e o Claude da sessão pode ler e editar.
pub const REPO_FILE: &str = ".claude-workspace.json";

/// Conteúdo de `.claude-workspace.json` do projeto, se existir.
#[tauri::command]
pub fn repo_config_read(repo: String) -> Result<Option<serde_json::Value>, String> {
    let file = Path::new(&repo).join(REPO_FILE);
    match std::fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|e| format!("{REPO_FILE} inválido: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Grava `.claude-workspace.json` (formatado, com quebra de linha no fim).
#[tauri::command]
pub fn repo_config_write(repo: String, config: serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())? + "\n";
    std::fs::write(Path::new(&repo).join(REPO_FILE), text).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn modelo_de_pasta() {
        let (p, root) = resolve_path("C:/wt/{tarefa}/{repo}", "PF-1", "meweb", None, 1);
        assert_eq!(p, PathBuf::from("C:\\").join("wt").join("PF-1").join("meweb"));
        assert_eq!(root, PathBuf::from("C:\\").join("wt").join("PF-1"));
        let (p, root) = resolve_path(r"C:\wt\{tarefa}\s\meweb", "PF-1", "meweb", None, 2);
        assert!(p.ends_with(Path::new("wt").join("PF-1-2").join("s").join("meweb")), "{p:?}");
        assert!(root.ends_with(Path::new("wt").join("PF-1-2")), "{root:?}");
        let (p, root) = resolve_path("~/wt/{tarefa}/{repo}", "x", "api", Some(Path::new("/home/j")), 1);
        assert_eq!(p, PathBuf::from("/home/j/wt/x/api"));
        assert_eq!(root, PathBuf::from("/home/j/wt/x"));
        assert_eq!(resolve_path("/srv/{repo}-{tarefa}", "x", "api", None, 1).0, PathBuf::from("/srv/api-x"));
    }

    #[test]
    fn caminhos_seguros() {
        assert!(safe_rel("../fora").is_none());
        assert!(safe_rel("/abs").is_none());
        assert!(safe_rel("dotNET/packages").is_some());
    }

    #[test]
    fn aplica_receita_e_remove_links_sem_apagar_o_principal() {
        let base = std::env::temp_dir().join(format!("cw-prep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (main, wt) = (base.join("main"), base.join("wt"));
        std::fs::create_dir_all(main.join("gen/Model")).unwrap();
        std::fs::write(main.join("gen/Model/a.cs"), "gerado").unwrap();
        // Versionado: já existe na worktree com o conteúdo da branch.
        std::fs::write(main.join("gen/Data.csproj"), "do principal").unwrap();
        std::fs::create_dir_all(wt.join("gen")).unwrap();
        std::fs::write(wt.join("gen/Data.csproj"), "da branch").unwrap();
        // Saída de build não vem junto.
        std::fs::create_dir_all(main.join("gen/bin/Debug")).unwrap();
        std::fs::write(main.join("gen/bin/Debug/x.dll"), "build").unwrap();
        std::fs::create_dir_all(main.join("packages/lib")).unwrap();
        std::fs::write(main.join("packages/lib/x.dll"), "pacote").unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        let recipe = Recipe {
            copy: vec!["gen".into(), "nao-existe".into()],
            link: vec!["packages".into()],
            setup: vec![if cfg!(windows) {
                "Set-Content -NoNewline -Path home.txt -Value $env:ME_HOME".into()
            } else {
                "printf \"$ME_HOME\" > home.txt".into()
            }],
            env: HashMap::from([("ME_HOME".into(), "/raiz".into())]),
            ..Default::default()
        };
        let mut steps = vec![];
        let problems = apply(&main, &wt, &recipe, |s| steps.push(s.to_string()));
        assert_eq!(problems, ["nao-existe não existe no checkout principal"]);
        assert_eq!(steps.len(), 4);
        assert_eq!(std::fs::read_to_string(wt.join("gen/Model/a.cs")).unwrap(), "gerado");
        assert_eq!(std::fs::read_to_string(wt.join("gen/Data.csproj")).unwrap(), "da branch");
        assert!(!wt.join("gen/bin").exists());
        assert!(is_link(&wt.join("packages")));
        assert_eq!(std::fs::read_to_string(wt.join("packages/lib/x.dll")).unwrap(), "pacote");
        assert_eq!(std::fs::read_to_string(wt.join("home.txt")).unwrap(), "/raiz");

        // Comando com erro aparece nos problemas, com a saída.
        let bad = Recipe { setup: vec!["echo quebrou; exit 3".into()], ..Default::default() }; // vale no sh e no PowerShell
        let p = apply(&main, &wt, &bad, |_| {});
        assert!(p[0].contains("quebrou"), "{p:?}");

        remove_links(&wt, &recipe.link);
        assert!(!wt.join("packages").exists());
        assert!(main.join("packages/lib/x.dll").exists(), "o checkout principal não pode perder nada");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn orca_copia_e_compartilha_so_ignorados() {
        let base = std::env::temp_dir().join(format!("cw-prep-orca-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (main, wt) = (base.join("main"), base.join("wt"));
        std::fs::create_dir_all(main.join(".cache/x")).unwrap();
        std::fs::create_dir_all(main.join("src")).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(main.join(".gitignore"), ".env\n.cache/\n").unwrap();
        std::fs::write(main.join(".env"), "A=1").unwrap();
        std::fs::write(main.join(".cache/x/c"), "cache").unwrap();
        std::fs::write(main.join("src/a.ts"), "versionado").unwrap();
        Command::new("git").args(["init", "-q"]).current_dir(&main).status().unwrap();
        let recipe = Recipe {
            include: vec![".env".into(), "src".into(), "nao-existe".into()],
            shared: vec![".cache".into(), "src".into()],
            notes: vec!["orca.yaml inválido: x".into()],
            ..Default::default()
        };
        let problems = apply(&main, &wt, &recipe, |_| {});
        assert_eq!(std::fs::read_to_string(wt.join(".env")).unwrap(), "A=1");
        assert!(is_link(&wt.join(".cache")));
        assert!(!wt.join("src").exists(), "não ignorado fica de fora, como no Orca");
        assert_eq!(problems.len(), 3, "{problems:?}");
        assert!(problems[0].contains("inválido"));
        remove_links(&wt, &recipe.shared);
        assert!(main.join(".cache/x/c").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn arquivo_do_repo_ida_e_volta() {
        let dir = std::env::temp_dir().join(format!("cw-repocfg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let repo = dir.to_string_lossy().into_owned();
        assert_eq!(repo_config_read(repo.clone()).unwrap(), None);
        let cfg = serde_json::json!({"worktree": {"path": "C:/wt/{tarefa}/{repo}", "link": ["packages"]}});
        repo_config_write(repo.clone(), cfg.clone()).unwrap();
        assert_eq!(repo_config_read(repo.clone()).unwrap(), Some(cfg));
        std::fs::write(dir.join(REPO_FILE), "{ quebrado").unwrap();
        assert!(repo_config_read(repo).unwrap_err().contains("inválido"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
