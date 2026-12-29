//! In-memory capabilities. Only the public instance id goes to the webview.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::rand::{SecureRandom, SystemRandom};
use std::collections::HashMap;
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Agent { Claude, Codex }

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Purpose { Tools, Hooks, GithubHeaders }

#[derive(Clone)]
pub struct GithubBinding {
    pub epoch: u64,
    pub user: u64,
    pub cwd: String,
    pub repo: String,
}

#[derive(Clone)]
pub struct Scope {
    pub edition: String,
    pub window: String,
    pub launch: String,
    pub tab: String,
    pub agent: Agent,
    pub github: Option<GithubBinding>,
}

#[derive(Clone)]
pub struct Origin {
    pub instance: String,
    pub scope: Scope,
    live: Arc<AtomicBool>,
    github_live: Arc<AtomicBool>,
}

impl Origin {
    pub fn matches(&self, instance: &str, window: &str) -> bool {
        self.active() && self.instance == instance && self.scope.window == window
    }

    pub fn github_active(&self) -> bool {
        self.active() && self.github_live.load(Ordering::Acquire)
    }

    pub fn active(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
}

pub struct Lease {
    pub origin: Origin,
    pub tools: String,
    pub hooks: String,
    pub github: Option<String>,
}

#[derive(Debug)]
pub struct Denied;

/// Whether `random_code` made it, in any case. The number of an order, for example, does not pass.
pub fn is_code(text: &str) -> bool {
    if text.len() != CODE_LEN || !text.bytes().all(|c| LETTERS.contains(&c.to_ascii_uppercase())) {
        return false;
    }
    let text = text.to_ascii_uppercase();
    has_letter(&text[..CODE]) && text[CODE..] == check(&text[..CODE])
}

pub fn random_id() -> Result<String, Denied> {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| Denied)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Without letters that look like digits.
const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE: usize = 8;
/// The last letters come from the others, so that a code is recognized without being kept anywhere. They are
/// enough to look for one in any part of a text: another text has one in a billion chances of passing.
const CHECK: usize = 6;
pub const CODE_LEN: usize = CODE + CHECK;
fn letters(bytes: &[u8]) -> String {
    bytes.iter().map(|b| char::from(LETTERS[usize::from(b % 32)])).collect()
}
fn check(code: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, format!("maestro\0{code}").as_bytes());
    letters(&digest.as_ref()[..CHECK])
}
/// Without it, a code would look like a number, and a number like a code.
fn has_letter(code: &str) -> bool {
    code.bytes().any(|c| c.is_ascii_alphabetic() && c != b'E')
}
/// Short enough to be read on a screen. It never looks like a number.
pub fn random_code() -> Result<String, Denied> {
    loop {
        let mut bytes = [0u8; CODE];
        SystemRandom::new().fill(&mut bytes).map_err(|_| Denied)?;
        let code = letters(&bytes);
        if has_letter(&code) {
            return Ok(format!("{code}{}", check(&code)));
        }
    }
}

#[derive(Default)]
pub struct Registry {
    keys: HashMap<String, (Purpose, Origin)>,
}

impl Registry {
    pub fn issue(&mut self, scope: Scope) -> Result<Lease, Denied> {
        self.issue_with(scope, random_id)
    }

    fn issue_with(&mut self, mut scope: Scope, mut random: impl FnMut() -> Result<String, Denied>) -> Result<Lease, Denied> {
        if scope.agent == Agent::Codex { scope.github = None; }
        let instance = random()?;
        let tools = random()?;
        let hooks = random()?;
        let github = scope.github.as_ref().map(|_| random()).transpose()?;
        let keys = [Some(&instance), Some(&tools), Some(&hooks), github.as_ref()];
        for (i, key) in keys.iter().enumerate() {
            if let Some(key) = key
                && (key.is_empty() || keys[..i].contains(&Some(key)) || self.keys.contains_key(*key)
                    || self.keys.values().any(|(_, o)| o.instance == **key))
            {
                return Err(Denied);
            }
        }
        let origin = Origin {
            instance, scope, live: Arc::new(AtomicBool::new(true)),
            github_live: Arc::new(AtomicBool::new(github.is_some())),
        };
        self.keys.insert(tools.clone(), (Purpose::Tools, origin.clone()));
        self.keys.insert(hooks.clone(), (Purpose::Hooks, origin.clone()));
        if let Some(key) = &github {
            self.keys.insert(key.clone(), (Purpose::GithubHeaders, origin.clone()));
        }
        Ok(Lease { origin, tools, hooks, github })
    }

    pub fn resolve(&self, secret: &str, purpose: Purpose) -> Result<Origin, Denied> {
        self.keys.get(secret).filter(|(p, o)| *p == purpose && o.active()).map(|(_, o)| o.clone()).ok_or(Denied)
    }

    pub fn window_instances(&self, window: &str) -> std::collections::HashSet<String> {
        self.keys.values().filter(|(_, o)| o.scope.window == window)
            .map(|(_, o)| o.instance.clone()).collect()
    }

    pub fn disable(&mut self, instance: Option<&str>, purposes: &[Purpose]) {
        self.keys.retain(|_, (purpose, origin)| {
            if instance.is_some_and(|id| id != origin.instance) || !purposes.contains(purpose) {
                return true;
            }
            if *purpose == Purpose::GithubHeaders {
                origin.github_live.store(false, Ordering::Release);
            }
            false
        });
    }

    pub fn revoke(&mut self, instance: &str) {
        self.keys.retain(|_, (_, origin)| {
            if origin.instance != instance {
                return true;
            }
            origin.live.store(false, Ordering::Release);
            false
        });
    }
}

#[cfg(test)]
pub(crate) fn fake_scope(tab: &str) -> Scope {
    Scope {
        edition: "com.claudeworkspace.app".into(),
        window: "main".into(),
        launch: "open-1".into(),
        tab: tab.into(),
        agent: Agent::Claude,
        github: Some(GithubBinding { epoch: 1, user: 12, cwd: "sample".into(), repo: "sample/project".into() }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_is_scoped_to_instance_and_purpose() {
        let mut reg = Registry::default();
        let a = reg.issue(fake_scope("tab-a")).unwrap();
        let b = reg.issue(fake_scope("tab-b")).unwrap();
        let purposes = [Purpose::Tools, Purpose::Hooks, Purpose::GithubHeaders];
        let mut distinct = std::collections::HashSet::new();
        for lease in [&a, &b] {
            for (secret, purpose) in [
                (&lease.tools, Purpose::Tools),
                (&lease.hooks, Purpose::Hooks),
                (lease.github.as_ref().unwrap(), Purpose::GithubHeaders),
            ] {
                assert!(distinct.insert(secret));
                for requested in purposes {
                    let result = reg.resolve(secret, requested);
                    if purpose == requested {
                        let origin = result.unwrap();
                        assert_eq!(origin.instance, lease.origin.instance);
                        assert_eq!(origin.scope.tab, lease.origin.scope.tab);
                    } else {
                        assert!(result.is_err());
                    }
                }
            }
        }
        reg.revoke(&a.origin.instance);
        for purpose in purposes {
            for key in [&a.tools, &a.hooks, a.github.as_ref().unwrap()] {
                assert!(reg.resolve(key, purpose).is_err());
            }
        }
        assert!(reg.resolve(&b.tools, Purpose::Tools).is_ok());
    }

    #[test]
    fn a_code_proves_that_maestro_made_it() {
        let codes: std::collections::HashSet<_> = (0..500).map(|_| random_code().unwrap()).collect();
        assert_eq!(codes.len(), 500);
        for code in &codes {
            assert!(code.len() == 14 && is_code(code) && is_code(&code.to_lowercase()), "{code}");
            // It never reads as a number.
            assert!(code.parse::<f64>().is_err(), "{code}");
            for other in [&code[1..], &code[..13], &format!("{code}0"), &code.replace(|c: char| c.is_ascii_alphabetic(), "7")] {
                assert!(!is_code(other), "{other}");
            }
        }
        // The number of a company or a date has as many digits, and is never one, whatever the last ones are.
        for number in ["12345678", "20261228", "123456E9"] {
            assert!(!is_code(&format!("{number}{}", check(number))), "{number}");
        }
        // One letter that changed is enough.
        let code = codes.iter().next().unwrap();
        for at in 0..code.len() {
            let other = if &code[at..=at] == "Z" { "Y" } else { "Z" };
            assert!(!is_code(&format!("{}{other}{}", &code[..at], &code[at + 1..])), "{code} {at}");
        }
    }

    #[test]
    fn old_exit_preserves_new_instance() {
        let mut reg = Registry::default();
        let old = reg.issue(fake_scope("tab")).unwrap();
        reg.revoke(&old.origin.instance);
        let new = reg.issue(fake_scope("tab")).unwrap();
        assert_ne!(new.origin.instance, old.origin.instance);
        assert!(new.tools != old.tools && new.hooks != old.hooks && new.github != old.github);
        reg.revoke(&old.origin.instance);
        assert!(reg.resolve(&old.tools, Purpose::Tools).is_err());
        assert!(reg.resolve(&new.tools, Purpose::Tools).is_ok());
        assert!(!old.origin.active());
        assert!(new.origin.active());
    }

    #[test]
    fn helper_is_never_issued_for_codex() {
        let mut scope = fake_scope("tab");
        scope.agent = Agent::Codex;
        let mut reg = Registry::default();
        let lease = reg.issue(scope).unwrap();
        assert!(lease.github.is_none());
        assert!(reg.resolve(&lease.tools, Purpose::Tools).is_ok());
    }

    #[test]
    fn failed_issue_leaves_no_partial_registration() {
        let mut reg = Registry::default();
        let mut n = 0;
        let result = reg.issue_with(fake_scope("tab"), || {
            n += 1;
            if n == 3 { Err(Denied) } else { Ok(format!("fake-{n}")) }
        });
        assert!(result.is_err());
        assert!(reg.resolve("fake-2", Purpose::Tools).is_err());
        let mut disabled = fake_scope("tab");
        disabled.github = None;
        assert!(reg.issue(disabled).unwrap().github.is_none());
    }
}
