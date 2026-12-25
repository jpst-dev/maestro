//! Os meus cards guardados em disco, para a lista aparecer assim que o app abre.
//! Só chave, título, status, sprint e pai, cifrados com uma chave que sai do
//! token: outra conta não consegue abrir. Serve para mostrar, nunca para gravar.
use crate::{mepro::Card, review_store::private_file};
use ring::{aead, hmac, rand::{SecureRandom, SystemRandom}};
use serde::{Deserialize, Serialize};
use std::{fs, io::{self, Write}, path::Path};

const FILE: &str = "meus-cards.bin";
const TEMP: &str = "meus-cards.tmp";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct KeptCard {
    key: String,
    titulo: Option<String>,
    status: Option<String>,
    sprint: Option<String>,
    #[serde(rename = "paiKey")]
    pai_key: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Kept {
    /// Quando o ME.PRO foi lido, em milissegundos.
    at: u64,
    cards: Vec<KeptCard>,
}

fn key(token: &str) -> Result<aead::LessSafeKey, String> {
    let bytes = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes()), b"maestro/meus-cards/1");
    aead::UnboundKey::new(&aead::AES_256_GCM, bytes.as_ref()).map(aead::LessSafeKey::new).map_err(|_| "chave".into())
}

/// Os abertos: os concluídos podem esperar a leitura.
pub(crate) fn save(dir: &Path, token: &str, at: u64, cards: &[Card]) -> Result<(), String> {
    let open = cards.iter().filter(|c| c.status_categoria.as_deref() != Some("done"));
    let cards = open.map(|c| KeptCard { key: c.key.clone(), titulo: c.titulo.clone(), status: c.status.clone(), sprint: c.sprint.clone(), pai_key: c.pai_key.clone() }).collect();
    let mut data = serde_json::to_vec(&Kept { at, cards }).map_err(|e| e.to_string())?;
    let mut nonce = [0; aead::NONCE_LEN];
    SystemRandom::new().fill(&mut nonce).map_err(|_| "aleatório")?;
    key(token)?.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut data).map_err(|_| "cifra")?;
    let write = || -> io::Result<()> {
        fs::create_dir_all(dir)?;
        let temp = dir.join(TEMP);
        remove(&temp)?;
        let mut file = private_file(&temp, true)?;
        file.write_all(&nonce)?;
        file.write_all(&data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(temp, dir.join(FILE))
    };
    write().map_err(|e| e.to_string())
}

/// `None` quando não há arquivo ou ele não é desta conta.
pub(crate) fn load(dir: &Path, token: &str) -> Option<Kept> {
    let mut data = fs::read(dir.join(FILE)).ok()?;
    let (nonce, sealed) = data.split_at_mut_checked(aead::NONCE_LEN)?;
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).ok()?;
    serde_json::from_slice(key(token).ok()?.open_in_place(nonce, aead::Aad::empty(), sealed).ok()?).ok()
}

fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// A conta mudou ou perdeu o acesso.
pub(crate) fn forget(dir: &Path) -> io::Result<()> {
    remove(&dir.join(TEMP)).and(remove(&dir.join(FILE)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("maestro-{}", crate::mepro::uuid_v4()));
        fs::create_dir(&dir).unwrap();
        dir
    }

    fn card(key: &str, category: &str) -> Card {
        Card {
            key: key.into(), titulo: Some("Frete".into()), status: Some("Code Review".into()), status_categoria: Some(category.into()), sprint: Some("Sprint 2".into()), pai_key: Some("PF-1".into()),
            responsavel_nome: Some("Ana Souza".into()), descricao: Some("Descrição reservada".into()), ..Default::default()
        }
    }

    #[test]
    fn keeps_only_what_the_list_needs() {
        let dir = dir();
        save(&dir, "tok", 7, &[card("PF-2", "in_progress"), card("PF-3", "done")]).unwrap();
        let kept = load(&dir, "tok").unwrap();
        assert_eq!(serde_json::to_value(&kept).unwrap(), serde_json::json!({"at":7,"cards":[{"key":"PF-2","titulo":"Frete","status":"Code Review","sprint":"Sprint 2","paiKey":"PF-1"}]}));
        // Uma leitura nova substitui a anterior inteira.
        save(&dir, "tok", 8, &[]).unwrap();
        assert_eq!(load(&dir, "tok"), Some(Kept { at: 8, cards: vec![] }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_file_is_unreadable_without_the_token() {
        let dir = dir();
        save(&dir, "tok", 7, &[card("PF-2", "todo")]).unwrap();
        let raw = fs::read(dir.join(FILE)).unwrap();
        for text in ["PF-2", "Frete", "tok", "Ana"] {
            assert!(!raw.windows(text.len()).any(|w| w == text.as_bytes()), "{text}");
        }
        assert_eq!(load(&dir, "outro"), None);
        fs::write(dir.join(FILE), &raw[..raw.len() - 1]).unwrap();
        assert_eq!(load(&dir, "tok"), None);
        fs::write(dir.join(FILE), b"x").unwrap();
        assert_eq!(load(&dir, "tok"), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn forgetting_leaves_nothing_behind() {
        let dir = dir();
        forget(&dir).unwrap();
        save(&dir, "tok", 7, &[card("PF-2", "todo")]).unwrap();
        // Sobra de uma gravação interrompida.
        fs::write(dir.join(TEMP), b"x").unwrap();
        forget(&dir).unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        assert_eq!(load(&dir, "tok"), None);
        fs::remove_dir_all(dir).unwrap();
    }
}
