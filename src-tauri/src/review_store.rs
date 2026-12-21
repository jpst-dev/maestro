//! Conclusão local por versão. Não gravar a lista de MRs, autores ou conteúdo dos cards.
use crate::incoming::Batch;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

#[derive(Default, Serialize, Deserialize)]
struct Record {
    scope: String,
    revision: Option<String>,
    approved: Option<bool>,
    assigned: bool,
    #[serde(default)]
    pending_version: bool,
    done: bool,
    attention: Option<String>,
}

impl Record {
    fn accepts(&self, revision: &str) -> bool {
        self.assigned && !self.pending_version && self.revision.as_deref() == Some(revision)
    }

    fn see(&mut self, revision: Option<&str>, approval: &str) {
        let first = self.scope.is_empty() && self.revision.is_none() && !self.assigned;
        let changed = revision.is_some() && self.revision.is_some() && self.revision.as_deref() != revision;
        let approved = match approval {
            "present" => Some(true),
            "absent" => Some(false),
            _ => None,
        };
        let withdrawn = self.approved == Some(true) && approved == Some(false);
        if !first && !self.assigned {
            self.done = false;
            self.attention = Some("Reatribuído".into());
        } else if withdrawn {
            self.done = false;
            self.attention = Some("Aprovação retirada".into());
        } else if changed {
            self.done = false;
            self.attention = Some(
                if approved == Some(true) {
                    "Nova versão com aprovação anterior"
                } else {
                    "Nova versão"
                }
                .into(),
            );
        } else if approved == Some(true) && self.approved != Some(true) {
            self.done = true;
            self.attention = None;
        }
        self.assigned = true;
        self.pending_version = revision.is_none();
        if approved.is_some() {
            self.approved = approved;
        }
        if let Some(v) = revision {
            self.revision = Some(v.into());
        }
    }
}

#[derive(Serialize, Deserialize)]
struct History {
    version: u32,
    records: BTreeMap<String, Record>,
}
static WRITER: Mutex<()> = Mutex::new(());
const STORAGE_ERROR: &str = "Não foi possível ler ou salvar as conclusões locais. Tente novamente.";

fn preserve_unreadable(dir: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // Se uma tentativa anterior não conseguiu substituir o original, a cópia já pode existir.
    for file in fs::read_dir(dir)? {
        let file = file?;
        if file
            .file_name()
            .to_string_lossy()
            .starts_with("review-history.json.ilegivel-")
            && file.file_type()?.is_file()
            && file.metadata()?.len() == data.len() as u64
            && fs::read(file.path())? == data
        {
            return Ok(());
        }
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut backup = fs::File::create_new(dir.join(format!("review-history.json.ilegivel-{stamp}")))?;
    backup.write_all(data)?;
    backup.sync_all()
}

fn update(
    dir: &Path,
    recover: bool,
    edit: impl FnOnce(&mut BTreeMap<String, Record>) -> Result<(), String>,
) -> Result<bool, String> {
    let _lock = WRITER.lock().map_err(|_| STORAGE_ERROR)?;
    let file = dir.join("review-history.json");
    let mut recovered = false;
    let empty = || History {
        version: 1,
        records: BTreeMap::new(),
    };
    let mut history: History = match fs::read(&file) {
        Ok(data) => match serde_json::from_slice(&data) {
            Ok(history) => history,
            Err(_) if recover => {
                // Nunca substituir o arquivo de uma versão mais nova ou um original sem cópia.
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&data)
                    && json.get("version").is_some_and(|v| v != 1)
                {
                    return Err(STORAGE_ERROR.into());
                }
                preserve_unreadable(dir, &data).map_err(|_| STORAGE_ERROR)?;
                recovered = true;
                empty()
            }
            Err(_) => return Err(STORAGE_ERROR.into()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => empty(),
        Err(_) => return Err(STORAGE_ERROR.into()),
    };
    if history.version != 1 {
        return Err(STORAGE_ERROR.into());
    }
    edit(&mut history.records)?;
    let tmp = dir.join("review-history.tmp");
    fs::write(&tmp, serde_json::to_vec(&history).map_err(|_| STORAGE_ERROR)?).map_err(|_| STORAGE_ERROR)?;
    fs::rename(tmp, file).map_err(|_| STORAGE_ERROR)?;
    Ok(recovered)
}

pub fn apply(dir: Option<&Path>, batches: &mut [Batch]) {
    if !batches.iter().any(|b| b.state == "complete") {
        return;
    }
    let mut read_history = false;
    let result = dir.ok_or_else(|| STORAGE_ERROR.to_owned()).and_then(|dir| {
        update(dir, true, |records| {
            read_history = true;
            for batch in batches.iter_mut().filter(|b| b.state == "complete") {
                let scope = serde_json::to_string(&batch.scope).unwrap();
                for (id, r) in records.iter_mut() {
                    if r.scope == scope && !batch.rows.iter().any(|m| &m.id == id) {
                        if batch.drafts.contains(id) {
                            r.pending_version = true;
                        } else {
                            r.assigned = false;
                        }
                    }
                }
                for mr in &mut batch.rows {
                    let r = records.entry(mr.id.clone()).or_default();
                    r.see(mr.revision.as_deref(), mr.my_approval);
                    r.scope = scope.clone();
                    mr.done = r.done && !r.pending_version;
                    mr.attention = r.attention.clone();
                }
            }
            Ok(())
        })
    });
    let warning = match result {
        Ok(false) => return,
        Ok(true) => "O histórico local estava ilegível. Guardei uma cópia e iniciei um novo histórico.",
        Err(_) => {
            "O histórico local está indisponível. Os pedidos continuam visíveis. Consulte de novo para recuperar as conclusões."
        }
    };
    for batch in batches.iter_mut().filter(|b| b.state == "complete") {
        if result.is_err() {
            batch.history_unavailable = true;
            for mr in &mut batch.rows {
                // Se a leitura falhou, só a janela atual pode reconhecer uma conclusão anterior.
                mr.completion_unconfirmed = read_history.then_some(mr.done);
                mr.done = false;
                mr.attention = None;
            }
        }
        batch.history_warning = Some(warning);
    }
}

#[tauri::command]
pub fn set_review_done(app: tauri::AppHandle, id: String, revision: String, done: bool) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|_| STORAGE_ERROR)?;
    update(&dir, false, |records| {
        let r = records
            .get_mut(&id)
            .filter(|r| r.accepts(&revision))
            .ok_or("A revisão mudou. Consulte os pedidos novamente.")?;
        r.done = done;
        r.attention = None;
        Ok(())
    })
    .map(|_| ())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn already_approved() {
        let mut r = Record::default();
        r.see(Some("v1"), "present");
        assert!(r.done);
        r.see(Some("v2"), "present");
        assert!(!r.done);
        assert!(r.attention.is_some());
        r.done = true;
        r.see(Some("v2"), "present");
        assert!(r.done);
        r.see(Some("v2"), "absent");
        assert!(!r.done);
    }
    #[test]
    fn same_version_reassigned() {
        let mut r = Record::default();
        r.see(Some("v1"), "absent");
        r.done = true;
        r.see(Some("v1"), "absent");
        assert!(r.done);
        r.assigned = false;
        r.see(Some("v1"), "absent");
        assert!(!r.done);
        assert!(r.attention.is_some());
    }
    #[test]
    fn pending_version_blocks_the_old_window_until_verified() {
        let mut r = Record::default();
        r.see(Some("v1"), "absent");
        r.done = true;
        r.see(None, "unknown");
        assert!(!r.accepts("v1"));
        r.see(Some("v1"), "absent");
        assert!(r.done && r.accepts("v1"));
        r.see(None, "unknown");
        r.see(Some("v2"), "absent");
        assert!(!r.done && !r.accepts("v1"));
    }

    #[test]
    fn approval_unknown() {
        let mut r = Record::default();
        r.see(Some("v1"), "unknown");
        assert!(!r.done);
        r.done = true;
        r.see(Some("v1"), "unknown");
        assert!(r.done);
        r.see(Some("v2"), "unknown");
        assert!(!r.done);
    }
}
