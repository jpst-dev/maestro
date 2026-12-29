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

pub(crate) fn still_pending(dir: &Path, id: &str, revision: &str) -> bool {
    let Ok(_guard) = WRITER.lock() else { return false };
    fs::read(dir.join("review-history.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<History>(&data).ok())
        .filter(|h| h.version == 1)
        .is_some_and(|h| {
            h.records.get(id).is_some_and(|r| {
                r.accepts(revision)
                    && !r.done
                    && r.approved == Some(false)
                    && !matches!(r.attention.as_deref(), Some("Reatribuído" | "Aprovação retirada"))
            })
        })
}

fn preserve_unreadable(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let prefix = format!("{name}.ilegivel-");
    // Se uma tentativa anterior não conseguiu substituir o original, a cópia já pode existir.
    for file in fs::read_dir(dir)? {
        let file = file?;
        if file.file_name().to_string_lossy().starts_with(&prefix)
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
    let mut backup = private_file(&dir.join(format!("{prefix}{stamp}")), true)?;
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
                preserve_unreadable(dir, "review-history.json", &data).map_err(|_| STORAGE_ERROR)?;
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
// Os achados têm arquivo e versão próprios. Uma falha aqui não afeta o histórico
// de conclusões do PR 1. O lock do sistema cobre a execução inteira entre instâncias.
use crate::review_context::{Grant, Target};
use crate::review_runner::Run;
#[derive(Serialize, Deserialize)]
struct Runs {
    version: u32,
    rows: Vec<Run>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    grants: Vec<Grant>,
}

impl Runs {
    fn grant(&self, target: &Target, id: &str, revision: &str, key: &str) -> Option<&Grant> {
        self.grants.iter().find(|grant| {
            grant.target == *target
                && grant
                    .only
                    .as_ref()
                    .is_none_or(|only| only[0] == id && only[1] == revision && only[2] == key)
        })
    }
}

// Only the current diff's coverage and count go to the board. Card-derived
// results still require fresh consent and content checks in the private review.
pub(crate) fn mark_ready(app: &tauri::AppHandle, dir: &Path, batches: &mut [Batch]) {
    let Ok(store) = RunStore::read_only(dir) else { return };
    let mut statuses = std::collections::HashMap::new();
    for run in &store.data.rows {
        if let Some(status) = run.automatic_status() {
            statuses.insert((&run.review_id, &run.revision), (status, run.card.as_ref()));
        }
    }
    for mr in batches
        .iter_mut()
        .filter(|b| b.state == "complete")
        .flat_map(|b| &mut b.rows)
    {
        mr.automatic = mr.revision.as_ref().and_then(|v| {
            let (status, card) = statuses.get(&(&mr.id, v))?;
            if let Some(usage) = card
                && !crate::review_context::still_linked(app, &store, &mr.id, v, &mr.title, usage)
            {
                return None;
            }
            Some(*status)
        });
    }
}
// Closing the file alone can leave the lock held by a copy of the descriptor.
struct WriterLock(fs::File);

impl Drop for WriterLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

pub(crate) struct RunStore {
    lock: Option<WriterLock>,
    dir: std::path::PathBuf,
    data: Runs,
    pub recovered: bool,
}

pub(crate) fn private_file(path: &Path, create: bool) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true);
    if create {
        options.create_new(true);
    } else {
        options.create(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

impl RunStore {
    // Readers may inspect the last atomically replaced file while a runner owns the writer.
    // Never perform repair, migration, key creation or crash recovery on that snapshot.
    pub(crate) fn snapshot(dir: &Path) -> Result<Self, String> {
        match Self::open(dir) {
            Err(e) if e == "busy" => Self::read_only(dir),
            result => result,
        }
    }
    fn read_only(dir: &Path) -> Result<Self, String> {
        let data = match fs::read(dir.join("review-runs.json")) {
            Ok(bytes) => serde_json::from_slice::<Runs>(&bytes).map_err(|_| "storage")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Runs {
                version: 2,
                rows: vec![],
                grants: vec![],
            },
            _ => return Err("storage".into()),
        };
        if !matches!(data.version, 1 | 2) {
            return Err("newer_history".into());
        }
        Ok(Self {
            data,
            dir: dir.into(),
            lock: None,
            recovered: false,
        })
    }
    pub(crate) fn release_writer(&mut self) {
        self.lock = None;
    }
    pub fn open(dir: &Path) -> Result<Self, String> {
        let lock = private_file(&dir.join("review-runs.lock"), false).map_err(|_| "storage")?;
        lock.try_lock().map_err(|error| match error {
            fs::TryLockError::WouldBlock => "busy",
            fs::TryLockError::Error(_) => "storage",
        })?;
        let lock = WriterLock(lock);
        let mut data = Runs {
            version: 2,
            rows: vec![],
            grants: vec![],
        };
        let mut recovered = false;
        match fs::read(dir.join("review-runs.json")) {
            Ok(bytes) => {
                let raw = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
                if let Some(value) = &raw {
                    if value.get("version").is_some_and(|v| v != 1 && v != 2) {
                        return Err("newer_history".into());
                    }
                    // Aproveitar as linhas compatíveis individualmente. O leitor do histórico
                    // aceita campos adicionais, sem flexibilizar o schema de saída do Claude.
                    if (value["version"] == 1 || value["version"] == 2)
                        && let Some(rows) = value["rows"].as_array()
                    {
                        if value["version"] == 1 {
                            data.version = 1;
                        } else if let Some(grants) = value["grants"].as_array() {
                            data.grants = grants
                                .iter()
                                .filter_map(|grant| serde_json::from_value(grant.clone()).ok())
                                .collect();
                        }
                        data.rows = rows
                            .iter()
                            .filter_map(|row| serde_json::from_value(row.clone()).ok())
                            .collect();
                    }
                }
                let canonical = serde_json::to_value(&data).map_err(|_| "storage")?;
                if raw.as_ref() != Some(&canonical) {
                    preserve_unreadable(dir, "review-runs.json", &bytes).map_err(|_| "storage")?;
                    recovered = true;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err("storage".into()),
        }
        // Só migrar na próxima gravação. O 2A preserva arquivos de versão 2
        // sem remover os campos de autorização e a origem dos achados.
        data.version = 2;
        let mut store = Self {
            lock: Some(lock),
            dir: dir.into(),
            data,
            recovered,
        };
        let mut rewrite = recovered;
        for r in &mut store.data.rows {
            if r.state == "running" {
                r.state = "interrupted".into();
                rewrite = true;
            }
        }
        if rewrite {
            store.write()?;
        }
        Ok(store)
    }
    // A chave só é necessária para o contexto do ME.PRO. O lock de RunStore
    // serializa a criação. Uma chave ilegível nunca é substituída.
    pub fn context_key(&self) -> Result<ring::hmac::Key, String> {
        use ring::rand::{SecureRandom, SystemRandom};
        use std::io::{Read, Write};

        const ERROR: &str = "context_key";
        let path = self.dir.join("review-context.key");
        let mut bytes = [0; 32];
        match fs::File::open(&path) {
            Ok(mut file) => {
                if file.metadata().map_err(|_| ERROR)?.len() != bytes.len() as u64 {
                    return Err(ERROR.into());
                }
                file.read_exact(&mut bytes).map_err(|_| ERROR)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && self.lock.is_some() => {
                SystemRandom::new().fill(&mut bytes).map_err(|_| ERROR)?;
                let mut file = private_file(&path, true).map_err(|_| ERROR)?;
                file.write_all(&bytes)
                    .and_then(|_| file.sync_all())
                    .map_err(|_| ERROR)?;
            }
            Err(_) => return Err(ERROR.into()),
        }
        Ok(ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &bytes))
    }

    fn write(&self) -> Result<(), String> {
        use std::io::Write;
        if self.lock.is_none() {
            return Err("busy".into());
        }
        let temp = self.dir.join(format!("review-runs-{}.tmp", std::process::id()));
        if temp.exists() {
            fs::remove_file(&temp).map_err(|_| "storage")?;
        }
        let mut file = private_file(&temp, true).map_err(|_| "storage")?;
        file.write_all(&serde_json::to_vec(&self.data).map_err(|_| "storage")?)
            .map_err(|_| "storage")?;
        file.sync_all().map_err(|_| "storage")?;
        drop(file);
        fs::rename(temp, self.dir.join("review-runs.json")).map_err(|_| "storage".into())
    }
    pub(crate) fn can_schedule(&self, id: &str, revision: &str, previous_required: bool) -> bool {
        !self.recovered
            && !self
                .data
                .rows
                .iter()
                .any(|r| r.review_id == id && r.revision == revision)
            && (!previous_required
                || self.data.rows.iter().any(|r| {
                    r.review_id == id && r.is_analysis() && matches!(r.state.as_str(), "complete" | "partial")
                }))
    }
    pub fn history(&self, id: &str, revision: &str) -> Vec<Run> {
        self.data
            .rows
            .iter()
            .rev()
            .filter(|r| r.review_id == id)
            .cloned()
            .map(|mut r| {
                if r.revision != revision {
                    r.state = "stale".into();
                }
                r
            })
            .collect()
    }
    pub fn grant(&self, target: &Target, id: &str, revision: &str, key: &str) -> Option<&Grant> {
        self.data.grant(target, id, revision, key)
    }
    pub fn authorize(&mut self, grant: Grant) -> Result<(), String> {
        // Ao ampliar para o projeto, migrar só a origem de resultados com
        // autorização ainda vigente. Uma revogação nunca é desfeita.
        if grant.only.is_none() {
            for g in self.data.grants.iter().filter(|g| g.target == grant.target) {
                for row in &mut self.data.rows {
                    if let Some(card) = &mut row.card
                        && card.grant == g.id
                    {
                        card.grant.clone_from(&grant.id);
                    }
                }
            }
        }
        self.data
            .grants
            .retain(|g| g.target != grant.target || (grant.only.is_some() && g.only != grant.only));
        self.data.grants.push(grant);
        self.write()
    }
    pub fn revoke(&mut self, grant_id: Option<&str>) -> Result<(), String> {
        self.data.grants.retain(|g| grant_id.is_some_and(|id| id != g.id));
        self.write()
    }
    pub fn forget(&mut self, id: &str, revision: &str, previous: bool) -> Result<(), String> {
        let remove = |mr: &str, version: &str| mr == id && (version != revision) == previous;
        self.data.rows.retain(|r| !remove(&r.review_id, &r.revision));
        self.data
            .grants
            .retain(|g| g.only.as_ref().is_none_or(|only| !remove(&only[0], &only[1])));
        self.write()
    }
    pub fn save(&mut self, run: &Run) -> Result<(), String> {
        self.data
            .rows
            .retain(|r| !(r.review_id == run.review_id && r.revision == run.revision && r.id == run.id));
        self.data.rows.push(run.clone());
        self.write()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn releasing_the_writer_unlocks_even_with_a_copied_descriptor() {
        let dir = std::env::temp_dir().join(format!(
            "maestro-writer-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let mut store = RunStore::open(&dir).unwrap();
        let copy = store.lock.as_ref().unwrap().0.try_clone().unwrap();
        assert_eq!(RunStore::open(&dir).err().as_deref(), Some("busy"));
        store.release_writer();
        let next = RunStore::open(&dir).unwrap();
        let other_copy = next.lock.as_ref().unwrap().0.try_clone().unwrap();
        assert_eq!(RunStore::open(&dir).err().as_deref(), Some("busy"));
        drop(next);
        let last = RunStore::open(&dir).unwrap();
        drop((last, other_copy, store, copy));
        fs::remove_file(dir.join("review-runs.lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn revoking_all_with_a_damaged_key_allows_manual_recovery() {
        let dir = std::env::temp_dir().join(format!(
            "maestro-recovery-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let key = dir.join("review-context.key");
        let backup = dir.join("review-context.key.damaged");
        let mut store = RunStore::open(&dir).unwrap();
        store.context_key().unwrap();
        let mut target = sample_target();
        store.authorize(Grant::new(target.clone(), None)).unwrap();
        target.scope.project_id += 1;
        let version = ["mr".into(), "v".into(), "PI-1".into()];
        store.authorize(Grant::new(target, Some(version))).unwrap();
        drop(store);

        fs::write(&key, b"truncated").unwrap();
        let mut store = RunStore::open(&dir).unwrap();
        assert_eq!(store.data.grants.len(), 2);
        assert_eq!(store.context_key().err().as_deref(), Some("context_key"));
        store.revoke(None).unwrap();
        drop(store);

        // Só a intervenção explícita tira a chave danificada do caminho.
        fs::rename(&key, &backup).unwrap();
        let store = RunStore::open(&dir).unwrap();
        assert!(store.data.grants.is_empty());
        assert!(!key.exists());
        store.context_key().unwrap();
        assert_eq!(fs::metadata(&key).unwrap().len(), 32);
        assert_eq!(fs::read(&backup).unwrap(), b"truncated");
        drop(store);
        for path in [key, backup, dir.join("review-runs.json"), dir.join("review-runs.lock")] {
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn damaged_grant_does_not_erase_or_widen_a_valid_permission() {
        let dir = std::env::temp_dir().join(format!(
            "maestro-grants-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("review-runs.json");
        let target = sample_target();
        let valid = Grant::new(target.clone(), Some(["mr".into(), "v".into(), "PI-1".into()]));
        // Ausência de "only" não pode virar uma autorização para todo o projeto.
        let original = serde_json::json!({"version":2,"rows":[],"grants":[
            {"id":"broken","target":target}, valid, {"only":false}
        ]})
        .to_string();
        fs::write(&path, &original).unwrap();
        let store = RunStore::open(&dir).unwrap();
        assert!(store.recovered);
        let backup = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .find(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("review-runs.json.ilegivel-")
            })
            .unwrap()
            .path();
        assert_eq!(fs::read_to_string(&backup).unwrap(), original);
        assert_eq!(store.data.grants.len(), 1);
        assert_eq!(store.grant(&target, "mr", "v", "PI-1").unwrap().id, valid.id);
        assert!(store.grant(&target, "other", "v", "PI-1").is_none());
        drop(store);
        let store = RunStore::open(&dir).unwrap();
        assert!(!store.recovered);
        assert_eq!(store.grant(&target, "mr", "v", "PI-1").unwrap().id, valid.id);
        drop(store);
        for file in [path, backup, dir.join("review-runs.lock")] {
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir(dir).unwrap();
    }

    fn sample_target() -> Target {
        let scope = crate::incoming::Scope {
            edition: "me".into(),
            instance: "https://git.example".into(),
            user_id: 7,
            project_id: 34,
        };
        Target {
            scope,
            source: "me".into(),
            provider: "firstParty".into(),
            fields: "descricao".into(),
        }
    }

    #[test]
    fn project_consent_revoked() {
        let mut target = sample_target();
        let mut runs = Runs {
            version: 1,
            rows: vec![],
            grants: vec![Grant::new(target.clone(), None)],
        };
        let first = runs.grant(&target, "mr", "v", "PI-1").unwrap().id.clone();
        for changed in ["provider", "fields", "user", "project", "source", "instance", "edition"] {
            let mut other = target.clone();
            match changed {
                "provider" => other.provider = "other".into(),
                "fields" => other.fields = "all".into(),
                "user" => other.scope.user_id += 1,
                "project" => other.scope.project_id += 1,
                "instance" => other.scope.instance.push('x'),
                "edition" => other.scope.edition = "personal".into(),
                _ => other.source = "new".into(),
            }
            assert!(runs.grant(&other, "mr", "v", "PI-1").is_none());
        }
        runs.grants.clear();
        assert!(runs.grant(&target, "mr", "v", "PI-1").is_none());
        runs.grants.push(Grant::new(
            target.clone(),
            Some(["mr".into(), "v".into(), "PI-1".into()]),
        ));
        assert_ne!(runs.grant(&target, "mr", "v", "PI-1").unwrap().id, first);
        for (id, v, k) in [("other", "v", "PI-1"), ("mr", "v2", "PI-1"), ("mr", "v", "PI-2")] {
            assert!(runs.grant(&target, id, v, k).is_none());
        }
        target.scope.user_id = 9;
        assert!(runs.grant(&target, "mr", "v", "PI-1").is_none());
    }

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
