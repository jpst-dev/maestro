//! Modelos do primeiro pedido: `<dados do app>/modelos/<origem>.md`
//! (card, jira, issue, link e maestro, o coordenador de PDD).
//! Arquivo que não existe (ou em branco) deixa a origem no texto padrão do app.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Origens de tarefa comum e, à parte, o coordenador de PDD (`maestro`).
const ORIGINS: [&str; 5] = ["card", "jira", "issue", "link", "maestro"];

fn path_in(base: &Path, origin: &str) -> Result<PathBuf, String> {
    if !ORIGINS.contains(&origin) {
        return Err(format!("Origem de modelo desconhecida: {origin}"));
    }
    Ok(base.join("modelos").join(format!("{origin}.md")))
}

/// Versão de um arquivo que não existe.
pub const ABSENT: &str = "absent";

/// Modelo como está no disco. `text` é `None` sem arquivo ou com ele em branco
/// (vale o padrão do app). `version` muda sempre que o conteúdo muda: quem
/// grava ou restaura manda a versão que leu, para não passar por cima de uma
/// edição feita fora do app.
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct TemplateFile {
    pub text: Option<String>,
    pub version: String,
}

/// Estado de uma origem para a tela: o arquivo, ou o erro de leitura (que não é o mesmo que ausente).
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct TemplateState {
    pub text: Option<String>,
    pub version: String,
    pub error: Option<String>,
}

/// Resultado de gravar ou restaurar: feito, ou o arquivo mudou desde a leitura (nada foi alterado).
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Outcome {
    Done { version: String },
    /// `error`: o arquivo que está lá agora não pôde ser lido (não é o mesmo que apagado).
    Conflict { text: Option<String>, version: String, error: Option<String> },
}

fn version_of(bytes: &[u8]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{:016x}-{}", h.finish(), bytes.len())
}

/// Bytes do arquivo; `None` se ele não existe. Outros erros (permissão, arquivo em uso) sobem.
fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    use std::io::ErrorKind::{NotADirectory, NotFound};
    match std::fs::read(path) {
        Ok(b) => Ok(Some(b)),
        // Pasta `modelos` ausente ou ocupada por um arquivo: o modelo não existe (no Linux o erro é outro).
        Err(e) if matches!(e.kind(), NotFound | NotADirectory) => Ok(None),
        Err(e) => Err(format!("Não foi possível ler {}: {e}", path.display())),
    }
}

/// Lê o modelo de uma origem, sem a marca de BOM que alguns editores gravam e com fim de linha "\n".
pub fn load_in(base: &Path, origin: &str) -> Result<TemplateFile, String> {
    let path = path_in(base, origin)?;
    let Some(bytes) = read_bytes(&path)? else {
        return Ok(TemplateFile { text: None, version: ABSENT.into() });
    };
    let version = version_of(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| format!("{} não está em UTF-8. Abra no editor externo e salve como UTF-8, ou restaure o padrão.", path.display()))?;
    // Sem BOM e com "\n" no fim de linha: a tela conta as posições do cursor em "\n".
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text).replace("\r\n", "\n");
    Ok(TemplateFile { text: (!text.trim().is_empty()).then_some(text), version })
}

/// Versão atual no disco, mesmo quando o conteúdo não pode ser lido como texto.
fn current_version(path: &Path) -> String {
    match read_bytes(path) {
        Ok(Some(b)) => version_of(&b),
        Ok(None) => ABSENT.into(),
        Err(_) => "unreadable".into(),
    }
}

/// Estado de todas as origens, para a tela de Prompts.
pub fn state_in(base: &Path) -> HashMap<String, TemplateState> {
    ORIGINS
        .iter()
        .map(|o| {
            let state = match load_in(base, o) {
                Ok(f) => TemplateState { text: f.text, version: f.version, error: None },
                Err(e) => TemplateState { text: None, version: path_in(base, o).map(|p| current_version(&p)).unwrap_or_default(), error: Some(e) },
            };
            (o.to_string(), state)
        })
        .collect()
}

/// Modelos personalizados, por origem (só os que têm texto legível).
pub fn read_all_in(base: &Path) -> HashMap<String, String> {
    ORIGINS.iter().filter_map(|o| Some((o.to_string(), load_in(base, o).ok()?.text?))).collect()
}

/// O arquivo mudou desde a versão que a tela leu: devolve o que está lá agora.
fn conflict(base: &Path, origin: &str, path: &Path, expected: &str) -> Option<Outcome> {
    let now = current_version(path);
    (now != expected).then(|| match load_in(base, origin) {
        Ok(f) => Outcome::Conflict { text: f.text, version: now, error: None },
        Err(e) => Outcome::Conflict { text: None, version: now, error: Some(e) },
    })
}

/// Grava o modelo se o arquivo ainda está na versão `expected`. Escreve num
/// arquivo ao lado e troca de uma vez: se algo falhar, o original fica inteiro.
pub fn save_in(base: &Path, origin: &str, text: &str, expected: &str) -> Result<Outcome, String> {
    let path = path_in(base, origin)?;
    if text.trim().is_empty() {
        return Err("O modelo não pode ficar vazio. Para voltar ao texto do app, restaure o padrão.".into());
    }
    if let Some(c) = conflict(base, origin, &path, expected) {
        return Ok(c);
    }
    let dir = path.parent().expect("modelos/");
    std::fs::create_dir_all(dir).map_err(|e| format!("Não foi possível criar {}: {e}", dir.display()))?;
    let tmp = dir.join(format!("{origin}.md.tmp-{}", std::process::id()));
    let written = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Não foi possível gravar {}: {e}", path.display()));
    }
    Ok(Outcome::Done { version: version_of(text.as_bytes()) })
}

/// Cria o arquivo com `default` se ainda não existe e devolve o caminho.
pub fn ensure_in(base: &Path, origin: &str, default: &str) -> Result<PathBuf, String> {
    let path = path_in(base, origin)?;
    if !path.exists() {
        let dir = path.parent().expect("modelos/");
        std::fs::create_dir_all(dir).map_err(|e| format!("Não foi possível criar {}: {e}", dir.display()))?;
        std::fs::write(&path, default).map_err(|e| format!("Não foi possível gravar {}: {e}", path.display()))?;
    }
    Ok(path)
}

/// Apaga o arquivo: a origem volta ao padrão. Com `expected`, só se o arquivo
/// ainda está na versão que a tela leu.
pub fn reset_in(base: &Path, origin: &str, expected: Option<&str>) -> Result<Outcome, String> {
    let path = path_in(base, origin)?;
    if let Some(c) = expected.and_then(|v| conflict(base, origin, &path, v)) {
        return Ok(c);
    }
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Não foi possível apagar {}: {e}", path.display())),
        _ => Ok(Outcome::Done { version: ABSENT.into() }),
    }
}

fn base(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn templates_read(app: AppHandle) -> Result<HashMap<String, String>, String> {
    Ok(read_all_in(&base(&app)?))
}

/// Abre o modelo no editor padrão (criando com o texto padrão, se preciso).
#[tauri::command]
pub fn template_edit(app: AppHandle, origin: String, default: String) -> Result<(), String> {
    let path = ensure_in(&base(&app)?, &origin, &default)?;
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Não foi possível abrir {}: {e}", path.display()))
}

/// Estado de cada origem para a tela de Prompts: texto, versão e erro de leitura.
#[tauri::command]
pub fn templates_state(app: AppHandle) -> Result<HashMap<String, TemplateState>, String> {
    Ok(state_in(&base(&app)?))
}

/// Grava o modelo de uma origem, se o arquivo não mudou desde `expected`.
#[tauri::command]
pub fn template_save(app: AppHandle, origin: String, text: String, expected: String) -> Result<Outcome, String> {
    save_in(&base(&app)?, &origin, &text, &expected)
}

/// Volta a origem ao padrão, se o arquivo não mudou desde `expected`.
#[tauri::command]
pub fn template_reset(app: AppHandle, origin: String, expected: Option<String>) -> Result<Outcome, String> {
    reset_in(&base(&app)?, &origin, expected.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cria_le_e_restaura_o_modelo() {
        let base = std::env::temp_dir().join(format!("cw-modelos-{}", std::process::id()));
        assert!(read_all_in(&base).is_empty());
        let path = ensure_in(&base, "card", "Card {chave}").unwrap();
        // Abrir de novo não sobrescreve o que a pessoa editou.
        std::fs::write(&path, "Meu card {chave}").unwrap();
        ensure_in(&base, "card", "Card {chave}").unwrap();
        assert_eq!(read_all_in(&base).get("card").map(String::as_str), Some("Meu card {chave}"));
        // Em branco vale como padrão.
        std::fs::write(ensure_in(&base, "link", "x").unwrap(), "  \n").unwrap();
        assert!(!read_all_in(&base).contains_key("link"));
        reset_in(&base, "card", None).unwrap();
        reset_in(&base, "card", None).unwrap();
        assert!(!read_all_in(&base).contains_key("card"));
        for bad in ["../x", "pdd", ""] {
            assert!(ensure_in(&base, bad, "").is_err(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(base);
    }

    fn temp(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("cw-modelos-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        base
    }
    fn done(o: Outcome) -> String {
        match o {
            Outcome::Done { version } => version,
            Outcome::Conflict { .. } => panic!("conflito inesperado: {o:?}"),
        }
    }

    #[test]
    fn grava_cria_atualiza_e_le_em_utf8() {
        let base = temp("grava");
        // Arquivo ausente: sem texto, versão "absent".
        assert_eq!(load_in(&base, "jira").unwrap(), TemplateFile { text: None, version: ABSENT.into() });
        let v1 = done(save_in(&base, "jira", "Olá {chave}: ação nº 1 ✓\nsegunda linha\n", ABSENT).unwrap());
        assert_ne!(v1, ABSENT);
        let read = load_in(&base, "jira").unwrap();
        assert_eq!(read.text.as_deref(), Some("Olá {chave}: ação nº 1 ✓\nsegunda linha\n"));
        assert_eq!(read.version, v1);
        // Atualização com a versão lida.
        let v2 = done(save_in(&base, "jira", "Novo {chave}", &v1).unwrap());
        assert_ne!(v2, v1);
        assert_eq!(read_all_in(&base).get("jira").map(String::as_str), Some("Novo {chave}"));
        // Nenhum arquivo temporário sobra na pasta.
        let left: Vec<_> = std::fs::read_dir(base.join("modelos")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["jira.md"]);
        // Arquivo salvo pelo Bloco de Notas com BOM: a marca não vai para o pedido.
        std::fs::write(base.join("modelos").join("link.md"), "\u{feff}Leia {url}").unwrap();
        assert_eq!(load_in(&base, "link").unwrap().text.as_deref(), Some("Leia {url}"));
        assert_eq!(read_all_in(&base).get("link").map(String::as_str), Some("Leia {url}"));
        // Arquivo com fim de linha do Windows: a tela e o pedido recebem só "\n".
        std::fs::write(base.join("modelos").join("issue.md"), "Issue #{numero}\r\nsegunda linha\r\n").unwrap();
        assert_eq!(load_in(&base, "issue").unwrap().text.as_deref(), Some("Issue #{numero}\nsegunda linha\n"));
        // Em branco existe (tem versão própria), mas vale como padrão.
        std::fs::write(base.join("modelos").join("card.md"), " \n").unwrap();
        let blank = load_in(&base, "card").unwrap();
        assert_eq!(blank.text, None);
        assert_ne!(blank.version, ABSENT);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn recusa_texto_vazio_e_origem_invalida() {
        let base = temp("recusa");
        assert!(save_in(&base, "card", "  \n ", ABSENT).is_err());
        assert!(!base.join("modelos").join("card.md").exists());
        // O coordenador de PDD tem o seu modelo, no mesmo lugar das origens de tarefa.
        let v = done(save_in(&base, "maestro", "Coordene {pdd}. {foco}", ABSENT).unwrap());
        assert_eq!(load_in(&base, "maestro").unwrap(), TemplateFile { text: Some("Coordene {pdd}. {foco}".into()), version: v.clone() });
        assert!(base.join("modelos").join("maestro.md").exists());
        assert_eq!(state_in(&base)["maestro"].text.as_deref(), Some("Coordene {pdd}. {foco}"));
        assert_eq!(done(reset_in(&base, "maestro", Some(&v)).unwrap()), ABSENT);
        for bad in ["../x", "pdd", "", "card.md", "CARD", "Maestro"] {
            assert!(save_in(&base, bad, "x", ABSENT).is_err(), "{bad}");
            assert!(load_in(&base, bad).is_err(), "{bad}");
            assert!(reset_in(&base, bad, Some(ABSENT)).is_err(), "{bad}");
        }
        assert!(!base.join("x.md").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn alteracao_externa_vira_conflito_sem_perder_nada() {
        let base = temp("conflito");
        let v1 = done(save_in(&base, "card", "Do app", ABSENT).unwrap());
        // A pessoa edita o arquivo no editor externo com a tela aberta.
        std::fs::write(base.join("modelos").join("card.md"), "De fora").unwrap();
        let out = save_in(&base, "card", "Rascunho da tela", &v1).unwrap();
        let Outcome::Conflict { text, version, error } = out else { panic!("devia ser conflito") };
        assert_eq!(text.as_deref(), Some("De fora"));
        assert_eq!(error, None);
        assert_ne!(version, v1);
        assert_eq!(std::fs::read_to_string(base.join("modelos").join("card.md")).unwrap(), "De fora");
        // Restaurar com a versão antiga também não apaga a edição externa.
        assert!(matches!(reset_in(&base, "card", Some(&v1)).unwrap(), Outcome::Conflict { .. }));
        assert!(base.join("modelos").join("card.md").exists());
        // Arquivo criado por fora quando a tela achava que não existia.
        std::fs::write(base.join("modelos").join("issue.md"), "Issue de fora").unwrap();
        assert!(matches!(save_in(&base, "issue", "Minha", ABSENT).unwrap(), Outcome::Conflict { .. }));
        // Arquivo apagado por fora: a versão lida não vale mais.
        std::fs::remove_file(base.join("modelos").join("card.md")).unwrap();
        let gone = save_in(&base, "card", "Rascunho", &version).unwrap();
        assert_eq!(gone, Outcome::Conflict { text: None, version: ABSENT.into(), error: None });
        // Arquivo trocado por um que não dá para ler: o conflito diz isso, em vez de parecer apagado.
        std::fs::write(base.join("modelos").join("jira.md"), [0xff, 0xfe, 0x00]).unwrap();
        let Outcome::Conflict { text, error, .. } = save_in(&base, "jira", "Rascunho", ABSENT).unwrap() else { panic!("devia ser conflito") };
        assert_eq!(text, None);
        assert!(error.is_some_and(|e| e.contains("UTF-8")));
        // Com a versão atual, salva.
        let saved = done(save_in(&base, "card", "Rascunho", ABSENT).unwrap());
        assert_eq!(load_in(&base, "card").unwrap(), TemplateFile { text: Some("Rascunho".into()), version: saved });
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn restaura_uma_origem_sem_tocar_nas_outras() {
        let base = temp("restaura");
        let card = done(save_in(&base, "card", "Meu card", ABSENT).unwrap());
        done(save_in(&base, "jira", "Meu jira", ABSENT).unwrap());
        assert_eq!(done(reset_in(&base, "card", Some(&card)).unwrap()), ABSENT);
        assert_eq!(load_in(&base, "card").unwrap(), TemplateFile { text: None, version: ABSENT.into() });
        assert_eq!(load_in(&base, "jira").unwrap().text.as_deref(), Some("Meu jira"));
        // Restaurar o que já é padrão não é erro.
        assert_eq!(done(reset_in(&base, "card", Some(ABSENT)).unwrap()), ABSENT);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn falha_de_gravacao_e_erro_de_leitura_nao_viram_padrao() {
        let base = temp("falha");
        // `modelos` é um arquivo: não dá para criar a pasta. O modelo conta como ausente e a gravação falha, sem mexer nele.
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("modelos"), "não sou pasta").unwrap();
        assert_eq!(load_in(&base, "card").unwrap(), TemplateFile { text: None, version: ABSENT.into() });
        assert!(save_in(&base, "card", "x", ABSENT).is_err());
        assert_eq!(std::fs::read_to_string(base.join("modelos")).unwrap(), "não sou pasta");
        std::fs::remove_file(base.join("modelos")).unwrap();
        // Arquivo que não é UTF-8: erro de leitura, diferente de ausente.
        std::fs::create_dir_all(base.join("modelos")).unwrap();
        std::fs::write(base.join("modelos").join("link.md"), [0xff, 0xfe, 0x00, 0x41]).unwrap();
        let err = load_in(&base, "link").unwrap_err();
        assert!(err.contains("UTF-8"), "{err}");
        let state = state_in(&base);
        assert!(state["link"].error.as_deref().is_some_and(|e| e.contains("UTF-8")));
        assert_eq!(state["link"].text, None);
        assert_eq!(state["card"], TemplateState { text: None, version: ABSENT.into(), error: None });
        // E não some da lista que a Nova tarefa lê por engano com texto quebrado.
        assert!(!read_all_in(&base).contains_key("link"));
        let _ = std::fs::remove_dir_all(base);
    }

    /// Outro programa segura o arquivo aberto: a gravação falha e o original fica inteiro.
    #[cfg(windows)]
    #[test]
    fn falha_ao_substituir_nao_trunca_o_original() {
        use std::os::windows::fs::OpenOptionsExt;
        let base = temp("trava");
        let v1 = done(save_in(&base, "card", "Original inteiro", ABSENT).unwrap());
        let path = base.join("modelos").join("card.md");
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(&path).unwrap(); // só leitura compartilhada
        assert!(save_in(&base, "card", "Novo texto", &v1).is_err());
        drop(lock);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Original inteiro");
        let left: Vec<_> = std::fs::read_dir(base.join("modelos")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["card.md"]);
        let _ = std::fs::remove_dir_all(base);
    }
}
