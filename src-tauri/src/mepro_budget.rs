//! Uma janela por instância no processo inteiro. A API não dá um identificador
//! de pessoa estável antes da primeira leitura. Compartilhar a cota é conservador,
//! mas os resultados em voo são isolados pela credencial e geração da conexão.
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    hash::BuildHasher,
    sync::{Arc, Condvar, LazyLock, Mutex, OnceLock},
    time::{Duration, Instant},
};

type Reply = Result<Value, String>;
type Flight = Arc<OnceLock<(u16, Reply)>>;
pub const DEFERRED: &str = "MEPRO_READ_DEFERRED";

// A mesma chamada pode atender ao quadro e a um clique. Só o quadro recebe o sinal de adiamento.
fn reply(poll: bool, status: u16, answer: Reply) -> Reply {
    if poll && matches!(status, 429 | 504) {
        Err(DEFERRED.into())
    } else {
        answer
    }
}

#[derive(Default)]
struct Quota {
    reads: VecDeque<u64>,
    paused: u64,
    timeouts: HashMap<String, (u64, u64)>,
    flights: HashMap<String, Flight>,
    manual: usize,
}

impl Quota {
    fn reserve(&mut self, now: u64, poll: bool) -> bool {
        while self.reads.front().is_some_and(|t| now.saturating_sub(*t) >= 60_000) {
            self.reads.pop_front();
        }
        if now < self.paused || self.reads.len() >= 60 || poll && (self.manual > 0 || self.reads.len() >= 55) {
            return false;
        }
        self.reads.push_back(now);
        true
    }

    fn observe(&mut self, now: u64, status: u16, retry: Option<u64>, key: &str) {
        if status == 429 {
            let delay = retry.unwrap_or(60).max(1).saturating_mul(1000);
            self.paused = self.paused.max(now.saturating_add(delay));
        } else if status == 504 {
            self.timeouts
                .retain(|_, (until, _)| until.saturating_add(120_000) > now);
            let delay = self.timeouts.get(key).map_or(5000, |(_, d)| (2 * d).min(60_000));
            self.timeouts.insert(key.into(), (now + delay, delay));
        } else if status == 200 {
            self.timeouts.remove(key);
        }
    }

    fn delayed(&self, now: u64, key: &str) -> bool {
        self.timeouts.get(key).is_some_and(|(t, _)| *t > now)
    }
}

pub fn is_read(method: &str, path: &str) -> bool {
    method == "GET" || method == "POST" && matches!(path.split('?').next(), Some("/search" | "/count"))
}

pub fn operation(token: &str, connection: u64, method: &str, path: &str, body: &Option<Value>) -> String {
    static HASH: LazyLock<std::collections::hash_map::RandomState> = LazyLock::new(Default::default);
    serde_json::to_string(&(HASH.hash_one(token), connection, method, path, body)).unwrap()
}

#[derive(Default)]
struct Gate {
    state: Mutex<Quota>,
    changed: Condvar,
}
static GATES: LazyLock<Mutex<HashMap<String, Arc<Gate>>>> = LazyLock::new(Default::default);
static START: LazyLock<Instant> = LazyLock::new(Instant::now);
fn now() -> u64 {
    START.elapsed().as_millis() as u64
}

thread_local! {
    static DELIVERY_DEADLINE: std::cell::Cell<Option<Instant>> = const { std::cell::Cell::new(None) };
}

// Share one deadline across every page of a paid report's final check.
// Keep polling priority and never retry an HTTP request that has been sent.
pub(crate) fn with_delivery_wait<T>(duration: Duration, read: impl FnOnce() -> T) -> T {
    struct Reset(Option<Instant>);
    impl Drop for Reset {
        fn drop(&mut self) {
            DELIVERY_DEADLINE.set(self.0);
        }
    }
    let _reset = Reset(DELIVERY_DEADLINE.replace(Some(Instant::now() + duration)));
    read()
}

pub fn read(
    base: &str,
    key: String,
    poll: bool,
    current: impl Fn() -> bool,
    send: impl FnOnce() -> (u16, Option<u64>, Reply),
) -> Reply {
    let gate = GATES.lock().unwrap().entry(base.to_owned()).or_default().clone();
    let mut q = gate.state.lock().unwrap();
    let cancelled = || Err("A conexão com o ME.PRO mudou. Atualize o quadro.".into());
    let flight = loop {
        if !current() {
            return cancelled();
        }
        if let Some(flight) = q.flights.get(&key).cloned() {
            while flight.get().is_none() && current() {
                q = gate.changed.wait_timeout(q, Duration::from_millis(500)).unwrap().0;
            }
            return if current() {
                let (status, answer) = flight.get().unwrap();
                reply(poll, *status, answer.clone())
            } else {
                cancelled()
            };
        }
        let t = now();
        if !poll && t < q.paused {
            return Err(format!(
                "Limite de leituras do ME.PRO. Tente em {} s.",
                (q.paused - t).div_ceil(1000)
            ));
        }
        if !poll && q.delayed(t, &key) {
            return Err("A leitura do ME.PRO demorou demais. Aguarde antes de tentar novamente.".into());
        }
        if !q.delayed(t, &key) && q.reserve(t, poll) {
            let flight = Flight::default();
            q.flights.insert(key.clone(), flight.clone());
            break flight;
        }
        // A atualização periódica cede a vez e conserva o último retrato válido.
        if poll {
            let Some(wait) = DELIVERY_DEADLINE
                .get()
                .and_then(|end| end.checked_duration_since(Instant::now()))
            else {
                return Err(DEFERRED.into());
            };
            q = gate
                .changed
                .wait_timeout(q, wait.min(Duration::from_millis(500)))
                .unwrap()
                .0;
            continue;
        }
        q.manual += 1;
        q = gate.changed.wait_timeout(q, Duration::from_millis(500)).unwrap().0;
        q.manual -= 1;
    };
    drop(q);
    let (status, retry, answer) = if current() {
        send()
    } else {
        (0, None, Err("cancelled".into()))
    };
    let mut q = gate.state.lock().unwrap();
    q.observe(now(), status, retry, &key);
    // Depois de uma escrita, a mesma chave pode ser de outra leitura.
    if q.flights.get(&key).is_some_and(|f| Arc::ptr_eq(f, &flight)) {
        q.flights.remove(&key);
    }
    let _ = flight.set((status, answer.clone()));
    gate.changed.notify_all();
    if current() {
        reply(poll, status, answer)
    } else {
        cancelled()
    }
}

/// Houve uma escrita: a leitura em andamento pode trazer o card antigo, e quem
/// chegar agora lê de novo em vez de esperar por ela.
pub fn written(base: &str) {
    if let Some(gate) = GATES.lock().unwrap().get(base) {
        gate.state.lock().unwrap().flights.clear();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    fn full() -> Quota {
        let mut q = Quota::default();
        for _ in 0..60 {
            assert!(q.reserve(0, false));
        }
        q
    }
    #[test]
    fn paid_delivery_waits_without_taking_manual_capacity() {
        let gate = Arc::new(Gate::default());
        *gate.state.lock().unwrap() = full();
        GATES.lock().unwrap().insert("paid-delivery".into(), gate.clone());
        let (ready, waiting) = std::sync::mpsc::channel();
        let task = std::thread::spawn(move || {
            with_delivery_wait(Duration::from_secs(3), || {
                read(
                    "paid-delivery",
                    "final".into(),
                    true,
                    || {
                        let _ = ready.send(());
                        true
                    },
                    || (200, None, Ok(Value::from(42))),
                )
            })
        });
        waiting.recv_timeout(Duration::from_secs(2)).unwrap();
        {
            let mut q = gate.state.lock().unwrap();
            assert_eq!(q.manual, 0);
            q.reads.clear();
        }
        gate.changed.notify_all();
        assert_eq!(task.join().unwrap(), Ok(Value::from(42)));
        assert_eq!(gate.state.lock().unwrap().reads.len(), 1);
    }
    #[test]
    fn delivery_respects_stop_deadline_and_server_pause() {
        let gate = Arc::new(Gate::default());
        gate.state.lock().unwrap().paused = now() + 60_000;
        GATES.lock().unwrap().insert("delivery-paused".into(), gate);
        let poll = || read("delivery-paused", "page".into(), true, || true, || panic!("paused"));
        assert_eq!(
            with_delivery_wait(Duration::from_millis(10), poll).unwrap_err(),
            DEFERRED
        );
        assert_eq!(poll().unwrap_err(), DEFERRED);
        let checks = AtomicUsize::new(0);
        let err = with_delivery_wait(Duration::from_secs(2), || {
            read(
                "delivery-paused",
                "page".into(),
                true,
                || checks.fetch_add(1, Ordering::Relaxed) == 0,
                || panic!("stopped"),
            )
        })
        .unwrap_err();
        assert!(err.contains("conexão"));
    }
    #[test]
    fn routine_cancellation_stops_waiting_for_quota() {
        use std::sync::atomic::AtomicBool;
        let stop = Arc::new(AtomicBool::new(false));
        let signal = stop.clone();
        let gate = Arc::new(Gate::default());
        *gate.state.lock().unwrap() = full();
        GATES.lock().unwrap().insert("routine-quota".into(), gate.clone());
        let task = std::thread::spawn(move || {
            crate::mepro::with_report_cancel(signal, || {
                read(
                    "routine-quota",
                    "key".into(),
                    false,
                    crate::mepro::report_active,
                    || panic!("cancelled request sent"),
                )
            })
        });
        let start = Instant::now();
        while gate.state.lock().unwrap().manual == 0 {
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::yield_now();
        }
        stop.store(true, Ordering::Relaxed);
        gate.changed.notify_all();
        assert!(task.join().unwrap().is_err());
        assert_eq!(gate.state.lock().unwrap().manual, 0);
    }
    #[test]
    fn sixtieth_read() {
        let mut q = full();
        assert_eq!(q.reads.len(), 60);
        assert!(!q.reserve(1, true));
    }
    #[test]
    fn sixty_first_waits() {
        let mut q = full();
        assert!(!q.reserve(59999, false));
        assert!(q.reserve(60000, false));
    }
    #[test]
    fn manual_before_poll() {
        let mut q = Quota::default();
        for _ in 0..55 {
            assert!(q.reserve(0, true));
        }
        assert!(!q.reserve(1, true));
        assert!(q.reserve(1, false));
    }
    #[test]
    fn retry_after_shared() {
        let mut q = Quota::default();
        q.observe(100, 429, Some(10), "a");
        assert!(!q.reserve(10099, false));
        assert!(q.reserve(10100, true));
        q.observe(10100, 429, None, "b");
        assert!(!q.reserve(70100 - 1, false));
    }
    #[test]
    fn timeout_no_spin() {
        let mut q = Quota::default();
        q.observe(0, 504, None, "a");
        assert!(q.delayed(10, "a"));
        assert!(!q.delayed(10, "b"));
        q.observe(5000, 504, None, "a");
        assert!(q.delayed(11000, "a"));
        assert!(!q.delayed(15000, "a"));
        q.observe(15000, 200, None, "a");
        assert!(!q.delayed(15000, "a"));
    }
    #[test]
    fn deferred_poll_is_distinct_from_manual_failure() {
        for status in [429, 504] {
            let base = format!("test-backoff-{status}");
            let poll = || {
                read(
                    &base,
                    "key".into(),
                    true,
                    || true,
                    || (status, None, Err("detail".into())),
                )
            };
            assert_eq!(poll().unwrap_err(), "MEPRO_READ_DEFERRED");
            assert_eq!(
                read(&base, "key".into(), true, || true, || panic!("backoff")).unwrap_err(),
                "MEPRO_READ_DEFERRED"
            );
            let manual = read(&base, "key".into(), false, || true, || panic!("backoff")).unwrap_err();
            assert!(manual.contains("ME.PRO"));
        }
        for _ in 0..55 {
            read(
                "test-limit",
                "key".into(),
                true,
                || true,
                || (200, None, Ok(Value::Null)),
            )
            .unwrap();
        }
        assert_eq!(
            read("test-limit", "key".into(), true, || true, || panic!("limit")).unwrap_err(),
            "MEPRO_READ_DEFERRED"
        );
    }

    #[test]
    fn cursor_counts_again() {
        assert!(is_read("POST", "/count"));
        assert!(is_read("POST", "/search"));
        assert!(!is_read("POST", "/issues/PF-1/transition"));
        assert!(!is_read("PATCH", "/issues/PF-1"));
        assert_ne!(
            operation("t", 1, "POST", "/search", &Some(serde_json::json!({"cursor":1}))),
            operation("t", 1, "POST", "/search", &Some(serde_json::json!({"cursor":2})))
        );
    }
    #[test]
    fn account_switch() {
        assert_ne!(
            operation("a", 1, "GET", "/me", &None),
            operation("a", 2, "GET", "/me", &None)
        );
        assert_ne!(
            operation("a", 1, "GET", "/me", &None),
            operation("b", 1, "GET", "/me", &None)
        );
        assert!(read("cancel", "key".into(), false, || false, || panic!("cancelled")).is_err());
    }
    // A leitura que começou antes de uma escrita traz o card antigo: quem lê depois dela não pega carona.
    #[test]
    fn a_read_after_a_write_does_not_join_an_older_one() {
        let run = |answer: i32, started: std::sync::mpsc::Sender<()>, hold: std::sync::mpsc::Receiver<()>| {
            read("after-write", "card".into(), false, || true, move || {
                started.send(()).unwrap();
                hold.recv().unwrap();
                (200, None, Ok(Value::from(answer)))
            })
        };
        let (go, hold) = std::sync::mpsc::channel();
        let (began, begins) = std::sync::mpsc::channel();
        let old = std::thread::spawn(move || run(1, began, hold));
        begins.recv().unwrap();
        written("after-write");
        let (go2, hold2) = std::sync::mpsc::channel();
        let (began2, begins2) = std::sync::mpsc::channel();
        let new = std::thread::spawn(move || run(2, began2, hold2));
        begins2.recv_timeout(Duration::from_secs(2)).expect("a leitura nova pegou carona na antiga");
        go.send(()).unwrap();
        assert_eq!(old.join().unwrap(), Ok(Value::from(1)));
        // O fim da antiga não derruba a nova, que segue valendo para quem chegar.
        assert!(GATES.lock().unwrap()["after-write"].state.lock().unwrap().flights.contains_key("card"));
        go2.send(()).unwrap();
        assert_eq!(new.join().unwrap(), Ok(Value::from(2)));
    }
    #[test]
    fn same_request_two_windows() {
        let calls = AtomicUsize::new(0);
        let gate = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            let run = || {
                gate.wait();
                read(
                    "windows",
                    "same".into(),
                    false,
                    || true,
                    || {
                        calls.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(60));
                        (200, None, Ok(Value::Bool(true)))
                    },
                )
                .unwrap()
            };
            let other = s.spawn(run);
            assert_eq!(run(), Value::Bool(true));
            assert_eq!(other.join().unwrap(), Value::Bool(true));
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
