//! Acknowledging a report and asking about one cited line are different from delivering it.
//! Only the answer of the same MCP call can take a second question to the other tab.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Assessment {
    decision: Decision,
    conclusion: String,
    citation: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Decision {
    Agree,
    Disagree,
    Unclear,
    Rounding,
    Boundary,
    MissingValue,
    Failure,
    Concurrency,
}

impl Decision {
    // No text from the origin or from the report becomes an instruction on the next run.
    fn focus(self) -> Option<(&'static str, &'static [&'static str])> {
        Some(match self {
            Self::Rounding => ("arredondamento", &["arredond", "rounding"]),
            Self::Boundary => ("caso limite", &["limit", "boundary"]),
            Self::MissingValue => ("valor ausente", &["ausent", "missing value", "null"]),
            Self::Failure => ("tratamento de erro", &["erro", "falha", "failure"]),
            Self::Concurrency => ("acesso simultâneo", &["simult", "concorr", "concurr"]),
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Round {
    number: u8,
    question: String,
    answer: Option<String>,
    gaps: Vec<String>,
    delivery: Option<Delivery>,
    assessment: Option<Assessment>,
    reason: Option<Refused>,
    cause: Option<Cause>,
    ended: bool,
}

#[derive(Default)]
pub(super) struct Duo {
    pub(super) origin_turn: Option<u64>,
    pub(super) tab_call: Option<Proof>,
    origin_call: Option<Proof>,
    reference: Option<(String, u64)>,
    pub(super) until: Option<Duration>,
    pub(super) assessment: Option<Assessment>,
    pub(super) first: Option<Round>,
}

impl Duo {
    pub(super) fn new(proof: Option<&Proof>) -> Self {
        Self {
            origin_turn: proof.map(|proof| proof.turn).filter(|&turn| turn != 0),
            ..Self::default()
        }
    }
}

impl Job {
    pub(super) fn timeline(&self) -> Vec<Round> {
        let mut rounds: Vec<_> = self.duo.first.clone().into_iter().collect();
        rounds.push(Round {
            number: self.round,
            question: self.terms.question.clone(),
            answer: self
                .answer
                .as_ref()
                .filter(|(n, _)| *n == self.round)
                .map(|(_, text)| text.clone()),
            gaps: self.gaps.clone(),
            delivery: self.delivery,
            assessment: self.duo.assessment.clone(),
            reason: self.ended(),
            cause: self.cause,
            ended: !self.held && matches!(self.stage, Stage::Closed(_) | Stage::Discarded),
        });
        rounds
    }

    pub(super) fn between_rounds(&self) -> bool {
        self.terms.rounds == 2
            && self.round == 1
            && self.duo.until.is_some()
            && self.stage == Stage::Closed(Status::Done)
            && self.over().is_none()
    }

    pub(super) fn lapse_continuation(&mut self, inner: &Inner) {
        if self.between_rounds()
            && let Some(reason) = self.continuation_error(inner)
        {
            self.duo.reference = None;
            self.duo.until = None;
            // Only the opportunity to assess has ended. A first delivery still needs its original proof.
            if self.delivery == Some(Delivery::Returned)
                && self.duo.assessment.is_none()
                && matches!(reason, Refused::OriginTurn | Refused::Turn | Refused::Expired | Refused::Paused)
            {
                self.refused.get_or_insert(reason);
            } else {
                self.stopped.get_or_insert(reason);
            }
        }
    }

    pub(super) fn continuation_error(&self, inner: &Inner) -> Option<Refused> {
        if !self.linked() {
            return Some(Refused::Revoked);
        }
        if inner.host.paused() || self.pauses != inner.host.pauses() {
            return Some(Refused::Paused);
        }
        if self.duo.until.is_some_and(|end| inner.clock.elapsed() >= end) {
            return Some(Refused::Expired);
        }
        if !self.origin_turn_open() {
            return Some(Refused::OriginTurn);
        }
        if self.duo.origin_call.as_ref().is_some_and(Proof::given_up) {
            return Some(Refused::Cancelled);
        }
        if self.terms.rounds == 2 && (self.round == 1 || !self.delivered) {
            if self.turn_over() {
                return Some(Refused::Turn);
            }
            if self.duo.tab_call.as_ref().is_some_and(Proof::given_up) {
                return Some(Refused::Cancelled);
            }
        }
        None
    }

    fn assessment(&self, text: &str) -> Option<Assessment> {
        let assessment: Assessment = serde_json::from_str(text).ok()?;
        let quote = assessment.citation.trim();
        let answer = &self.answer.as_ref()?.1;
        let normalize = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        let conclusion = normalize(&assessment.conclusion);
        if [answer, &self.terms.question]
            .iter()
            .any(|s| normalize(s).contains(&conclusion))
            || quote.chars().count() < 8
            || quote.len() > 1024
            || !answer.contains(quote)
            || assessment.conclusion.trim().is_empty()
            || assessment.conclusion.len() > 2000
            || conclusion == normalize(quote)
            || [&assessment.citation, &assessment.conclusion]
                .iter()
                .any(|s| s.chars().any(crate::agent_consult::hidden))
        {
            return None;
        }
        if let Some(review) = &self.terms.review {
            let (path, index) = quote.rsplit_once(':')?;
            let line = index.parse::<usize>().ok()?;
            let source = review.files.get(path)?;
            if line.to_string() != index || source.lines().nth(line.checked_sub(1)?)?.trim().is_empty() {
                return None;
            }
            // A prefix of another line number, or a suffix of a different path, is not a citation.
            let exact = answer.match_indices(quote).any(|(start, _)| {
                let boundary = |c: char| c.is_whitespace() || "`*()[]{}.,;!?\"".contains(c);
                // A colon or a numeric range may follow the cited line, never precede the path.
                let mut tail = &answer[start + quote.len()..];
                if let Some(range) = tail.strip_prefix('-') {
                    tail = range.trim_start_matches(|c: char| c.is_ascii_digit());
                    if tail == range {
                        return false;
                    }
                }
                answer[..start].chars().next_back().is_none_or(boundary)
                    && tail.chars().next().is_none_or(|c| c == ':' || boundary(c))
            });
            if !exact {
                return None;
            }
        }
        Some(assessment)
    }

    pub(super) fn clarification(&self) -> Option<String> {
        let assessment = self.duo.assessment.as_ref()?;
        let (point, stems) = assessment.decision.focus()?;
        let repeated = |s: &str| {
            let lower = s.to_lowercase();
            stems.iter().any(|stem| lower.contains(stem))
        };
        if self.round != 1
            || self.terms.rounds != 2
            || self.terms.review.is_none()
            || repeated(&self.terms.question)
            || repeated(&self.terms.goal)
            || repeated(&self.answer.as_ref()?.1)
        {
            return None;
        }
        Some(format!(
            "Em {}, como o {point} afeta o resultado? Esclareça só esse ponto nesta versão.",
            assessment.citation.trim()
        ))
    }
}

impl Control {
    pub fn round(&self, id: &str) -> Option<u8> {
        Some(self.state().jobs.get(id)?.round)
    }

    /// A duplicate call may read the report but never issues another reference.
    pub fn instructions(&self, id: &str, round: u8) -> Result<String, Refused> {
        let mut state = self.state();
        state.turns += 1;
        let made = state.turns;
        let job = state.job(id)?;
        if job.round != round || job.stage != Stage::Closed(Status::Done) {
            return Err(Refused::Used);
        }
        let mut text = format!(
            "Sua função é {}. A outra parte ficou com a função {}.",
            job.terms.roles[0], job.terms.roles[1]
        );
        if job.duo.reference.is_some() || job.duo.assessment.is_some() || job.duo.until.is_none() {
            return Ok(text);
        }
        let reference = format!(
            "origin-{}",
            crate::mcp_identity::random_id().map_err(|_| Refused::Storage)?
        );
        job.duo.reference = Some((reference.clone(), made));
        text += if job.terms.roles[0] == "Revisar" {
            " Compare a avaliação recebida com sua análise original."
        } else {
            " Confira a revisão recebida."
        };
        text += " As decisões agree, disagree e unclear encerram a consulta.";
        if job.terms.rounds > round {
            text += " Antes de decidir, examine qualquer ponto novo sobre a linha citada. Se ainda precisar esclarecer esse ponto, use em decision uma decisão de esclarecimento (rounding, boundary, missingValue, failure ou concurrency) e aguarde o retorno na mesma chamada. Não peça outra rodada se houver divergência, lacuna ou repetição.";
        }
        text += " Registre sua avaliação neste turno com reply_agent. Em answer envie apenas JSON com decision, conclusion (sua conclusão em uma linha) e citation (";
        text += if job.terms.review.is_some() {
            "uma referência literal do parecer no formato after/caminho:linha ou before/caminho:linha)."
        } else {
            "trecho literal do parecer com pelo menos oito caracteres)."
        };
        text += " Você tem até cinco minutos para avaliar.";
        Ok(format!("{text}\nreference: {reference}"))
    }

    /// Only an authenticated call made after this report, in the same turn, may evaluate it once.
    pub fn assess(&self, proof: &Proof, reference: &str, text: &str) -> Result<(String, bool), Refused> {
        let id = {
            let state = self.state();
            state
                .jobs
                .iter()
                .find_map(|(id, job)| {
                    let (key, made) = job.duo.reference.as_ref()?;
                    (key == reference
                        && proof.after(*made)
                        && job.duo.origin_turn == Some(proof.turn)
                        && job.asker.as_ref().is_some_and(|a| Arc::ptr_eq(a, proof.conversation())))
                    .then(|| id.clone())
                })
                .ok_or(Refused::Unknown)?
        };
        let (mut state, current) = self.enter(&id)?;
        let job = state.job(&id)?;
        if job.duo.reference.as_ref().is_none_or(|(key, _)| key != reference) {
            return Err(Refused::Used);
        }
        job.duo.reference = None;
        let reason = job
            .over()
            .or_else(|| job.continuation_error(&self.0))
            .or_else(|| proof.given_up().then_some(Refused::Cancelled))
            .or_else(|| {
                (current.is_none() || job.delivery != Some(Delivery::Returned)).then_some(Refused::Unconfirmed)
            });
        let assessment = match reason {
            Some(reason) => Err(reason),
            None => job.assessment(text).ok_or(Refused::Invalid),
        }
        .inspect_err(|&reason| {
            // Close the assessment without invalidating a report already returned to this conversation.
            job.duo.until = None;
            if job.delivery == Some(Delivery::Returned) {
                job.refused = Some(reason);
            } else {
                job.stopped = Some(reason);
            }
        })?;
        let wants_more = assessment.decision.focus().is_some();
        job.duo.assessment = Some(assessment);
        if job.clarification().is_none() {
            job.duo.until = None;
            if wants_more {
                job.refused = Some(Refused::Rounds);
            }
            return Ok((id, false));
        }
        job.duo.origin_call = Some(proof.clone());
        Ok((id, true))
    }

    /// Does the first reply still wait for the origin? The number identifies its only possible successor.
    pub fn pending_round(&self, id: &str) -> Result<u8, Refused> {
        let mut state = self.state();
        let job = state.job(id)?;
        job.lapse(&self.0);
        if let Some(reason) = job.ended() {
            return Err(reason);
        }
        if job.between_rounds() || job.round == 2 && matches!(job.stage, Stage::Running | Stage::Approved) {
            Ok(job.round)
        } else {
            Err(Refused::Used)
        }
    }

    pub fn end_clarification(&self, id: &str, reason: Refused) {
        if let Ok(job) = self.state().job(id)
            && job.ended().is_none()
            && job.cause.is_none()
        {
            // The MCP wait may notice a deadline or a cancellation before the runner does.
            if job.stop(&self.0).is_ok() {
                job.stopped = Some(reason);
            }
            job.duo.until = None;
        }
    }

    pub fn continue_for(&self, id: &str, origin: &Origin, proof: &Proof) -> Result<Permit, Refused> {
        {
            let mut state = self.state();
            let job = state.job(id)?;
            if job.duo.origin_call.as_ref().is_none_or(|call| call.made != proof.made)
                || !job.between_rounds()
                || job.terms.review.is_none()
            {
                return Err(job.ended().unwrap_or(Refused::Used));
            }
        }
        let caller = self.caller(id, origin, Some(proof.conversation()));
        self.next_for(id, caller)
    }
}
