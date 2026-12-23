use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub version: u64,
    name: String,
    pub mode: String,
    pub trigger: String,
    pub action: String,
    pub project_ids: Vec<String>,
    pub remote_ids: Vec<u64>,
    #[serde(rename = "where")]
    pub filters: BTreeMap<String, String>,
    pub instructions: String,
    profile_id: String,
    compare_previous: bool,
    pub(crate) local_time: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) zone: String,
}

fn text(value: &str, limit: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= limit && !value.chars().any(char::is_control)
}

impl Rule {
    pub fn valid(&self, me: bool) -> bool {
        let (actions, fields): (&[&str], &[&str]) = match self.trigger.as_str() {
            "comment" | "ci" | "conflict" => (&["notify", "sessionRequest"], &["prefix", "pdd", "label"]),
            "qa" | "cardChanged" if me => (&["notify", "sessionRequest"], &["pdd", "status"]),
            "taskFlow" if me => (&["transition"], &["pdd", "status"]),
            "reviewRequested" | "newRevision" => (
                &["privateReview", "notify"],
                &["prefix", "label", "pdd", "status", "author"],
            ),
            "merged" => (&["suggestArchive", "notify"], &["pdd", "status"]),
            "base" => (&["notify", "sessionRequest"], &["target"]),
            "weekday" => (&["notify"], &[]),
            _ => return false,
        };
        if !(self.zone.is_empty() || self.trigger == "weekday" && text(&self.zone, 100)) {
            return false;
        }
        if self.trigger == "weekday" {
            let Some((h, m)) = self.local_time.split_once(':') else {
                return false;
            };
            if h.len() != 2
                || m.len() != 2
                || !h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit())
                || h > "23"
                || m > "59"
            {
                return false;
            }
        } else if !self.local_time.is_empty() {
            return false;
        }
        let request = self.action == "sessionRequest";
        let review = self.action == "privateReview";
        text(&self.name, 80)
            && (1..=50).contains(&self.project_ids.len())
            && self.project_ids.iter().all(|id| text(id, 128))
            && self.project_ids.iter().collect::<HashSet<_>>().len() == self.project_ids.len()
            && actions.contains(&self.action.as_str())
            && self.filters.iter().all(|(k, v)| {
                fields.contains(&k.as_str())
                    && (me || !matches!(k.as_str(), "pdd" | "status"))
                    && text(v, 120)
                    && v.trim() == v
            })
            && (review || (self.profile_id.is_empty() && !self.compare_previous))
            && self.profile_id.len() <= 128
            && self.instructions.chars().count() <= 4000
            && (review || request || self.instructions.is_empty())
            && (!request
                || (text(&self.instructions, 1000)
                    && !self.instructions.trim_start().starts_with(['/', '!'])
                    && !self.instructions.contains(['\u{2028}', '\u{2029}'])))
            && match self.mode.as_str() {
                "off" => self.remote_ids.is_empty(),
                "ask" | "auto" if self.trigger == "base" => {
                    self.action == "notify"
                        && self.remote_ids.len() == self.project_ids.len()
                        && self.remote_ids.iter().all(|id| *id > 0 && *id <= 9_007_199_254_740_991)
                }
                "auto" => {
                    review
                        && self.profile_id == "review"
                        && !self.compare_previous
                        && !self.instructions.contains('\0')
                        && self
                            .filters
                            .keys()
                            .all(|key| matches!(key.as_str(), "prefix" | "author"))
                        && self.remote_ids.len() == self.project_ids.len()
                        && self.remote_ids.iter().all(|id| *id > 0 && *id <= 9_007_199_254_740_991)
                }
                "ask" => {
                    self.remote_ids.len() == self.project_ids.len()
                        && self.remote_ids.iter().all(|id| *id > 0 && *id <= 9_007_199_254_740_991)
                        && match self.trigger.as_str() {
                            "weekday" => !self.zone.is_empty(),
                            "reviewRequested" => self.action == "notify" && self.filters.is_empty(),
                            "comment" | "ci" | "conflict" | "qa" | "taskFlow" | "merged" => {
                                !self.filters.contains_key("label")
                            }
                            _ => false,
                        }
                }
                _ => false,
            }
    }

    pub fn overlaps(&self, other: &Rule) -> bool {
        if self.trigger == "weekday" && other.trigger == "weekday" && self.local_time != other.local_time {
            return false;
        }
        let reviews = |r: &Rule| matches!(r.trigger.as_str(), "reviewRequested" | "newRevision");
        if (self.trigger != other.trigger && !(reviews(self) && reviews(other) && self.action != other.action))
            || !(self.project_ids.iter().any(|id| other.project_ids.contains(id))
                || self.remote_ids.iter().any(|id| other.remote_ids.contains(id)))
        {
            return false;
        }
        for field in ["prefix", "pdd", "status", "author", "target"] {
            if let (Some(a), Some(b)) = (self.filters.get(field), other.filters.get(field))
                && if field == "prefix" {
                    !a.starts_with(b) && !b.starts_with(a)
                } else {
                    a != b
                }
            {
                return false;
            }
        }
        true
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn draft() -> Rule {
        serde_json::from_value(serde_json::json!({
            "id":"", "name":"My rule", "version":0,"mode":"off","trigger":"comment","action":"sessionRequest",
            "projectIds":["p"],"remoteIds":[],"where":{},"instructions":"Check comments","profileId":"","comparePrevious":false,"localTime":""
        })).unwrap()
    }
    #[test]
    fn base_allows_only_bound_notifications_in_both_editions() {
        let mut rule = draft();
        rule.trigger = "base".into();
        assert!(rule.valid(false)); // Existing drafts remain editable.
        for mode in ["ask", "auto"] {
            rule.mode = mode.into();
            rule.remote_ids = vec![17];
            rule.action = "sessionRequest".into();
            rule.instructions = "Check".into();
            assert!(!rule.valid(true));
            rule.action = "notify".into();
            rule.instructions.clear();
            rule.filters.insert("target".into(), "develop".into());
            assert!(rule.valid(true) && rule.valid(false));
            rule.remote_ids.clear();
            assert!(!rule.valid(true));
        }
    }
    #[test]
    fn automation_disallows_automatic_requests_and_incompatible_actions() {
        let mut rule = draft();
        assert!(rule.valid(true));
        rule.instructions = " !git status".into();
        assert!(!rule.valid(true));
        rule.instructions = "Check comments".into();
        rule.mode = "auto".into();
        assert!(!rule.valid(true));
        rule.mode = "off".into();
        rule.action = "transition".into();
        assert!(!rule.valid(true));
        rule.trigger = "taskFlow".into();
        rule.instructions.clear();
        assert!(!rule.valid(false));
    }
    #[test]
    fn review_auto_requires_private_action_checked_profile_and_supported_filters() {
        let mut rule = draft();
        rule.mode = "auto".into();
        rule.remote_ids = vec![17];
        rule.trigger = "reviewRequested".into();
        rule.action = "privateReview".into();
        assert!(!rule.valid(true));
        rule.profile_id = "review".into();
        assert!(rule.valid(false));
        rule.filters.insert("prefix".into(), "feature/".into());
        assert!(rule.valid(true));
        rule.filters.insert("status".into(), "QA".into());
        assert!(!rule.valid(true));
        rule.filters.clear();
        rule.compare_previous = true;
        assert!(!rule.valid(true));
        rule.compare_previous = false;
        rule.action = "notify".into();
        assert!(!rule.valid(true));
    }
    #[test]
    fn automation_two_folders_same_remote_and_prefix_overlap() {
        let mut first = draft();
        first.remote_ids = vec![17];
        let mut other = first.clone();
        other.project_ids = vec!["alias".into()];
        assert!(first.overlaps(&other));
        first.filters.insert("prefix".into(), "fix/".into());
        other.filters.insert("prefix".into(), "feat/".into());
        assert!(!first.overlaps(&other));
        other.filters.insert("prefix".into(), "fix/login".into());
        assert!(first.overlaps(&other));
    }
}
