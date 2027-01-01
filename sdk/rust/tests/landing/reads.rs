//! Spec 7.2 "Failed reads" and "Old answers", and a request that panics (7.3 "Blocking").

use std::time::Duration;

use sudoku_bounty_sdk::*;

use crate::chain::*;
use crate::env::*;
use crate::world::*;

fn gaps(times: &[u64]) -> Vec<u64> {
    times.windows(2).map(|w| w[1] - w[0]).collect()
}

fn network_failure(env: &Env, error: Error) -> ReadFailure {
    match error {
        Error::Network { source, .. } => source.failure,
        other => env.fail(format!("expected Error::Network, got {other:?}")),
    }
}

#[test]
fn a_failed_read_is_repeated_with_growing_pauses_of_at_most_ten_seconds() {
    let env = Env::commit_phase();
    let fault = env
        .world
        .fail(&[Method::GetAccounts], 12, Fail::Error(unavailable()));
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(fault.hits(), 12);
    let times = env.world.call_times(Method::GetAccounts);
    let pauses = gaps(&times[..13]);
    assert!(
        pauses.iter().all(|p| *p <= 10_000),
        "a pause is longer than 10 s: {pauses:?}"
    );
    assert!(
        pauses.windows(2).all(|w| w[0] <= w[1]),
        "the pauses do not grow: {pauses:?}"
    );
    assert!(
        pauses.last() > pauses.first(),
        "the last pause is not longer than the first: {pauses:?}"
    );
}

#[test]
fn every_kind_of_failed_read_is_repeated() {
    for failure in [
        rate_limited(None),
        behind(),
        unavailable(),
        ReadError::new(ReadFailure::Unavailable, "502 Bad Gateway"),
    ] {
        let env = Env::commit_phase();
        let fault = env.world.fail(READS, 3, Fail::Error(failure.clone()));
        let client = env.client();
        let result = env.commit(&client, &SOLUTION_A);
        assert!(
            result.is_ok(),
            "{failure:?}: {result:?}\n{}",
            env.world.log_text()
        );
        assert_eq!(fault.hits(), 3, "{failure:?}");
    }
}

#[test]
fn a_node_that_asks_for_a_pause_is_given_it() {
    let env = Env::commit_phase();
    env.world.fail(
        &[Method::GetAccounts],
        1,
        Fail::Error(rate_limited(Some(Duration::from_secs(7)))),
    );
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let times = env.world.call_times(Method::GetAccounts);
    assert_eq!(
        times[1] - times[0],
        7_000,
        "the repeat came {} ms after the failed read; the node asked for 7,000",
        times[1] - times[0]
    );
}

#[test]
fn a_refusal_that_a_repeat_cannot_change_ends_the_call_at_once() {
    let env = Env::commit_phase();
    env.world.fail_always(READS, Fail::Error(refused()));
    let client = env.client();
    let start = env.world.now_ms();
    let error = env.err(env.commit(&client, &SOLUTION_A));
    assert_eq!(network_failure(&env, error), ReadFailure::Refused);
    assert_eq!(env.world.now_ms(), start, "the call paused before it ended");
    assert_eq!(env.world.calls().len(), 1, "{:?}", env.world.calls());
    assert!(env.world.sent().is_empty());
    assert!(env.world.signatures().is_empty());
}

#[test]
fn a_refusal_after_a_send_ends_the_call_at_once_with_the_signature() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world
        .fail_always(&[Method::GetSignatureStatuses], Fail::Error(refused()));
    let start = env.world.now_ms();
    let error = env.err(run.go(ActionOptions::default()));
    let sent = env.world.sent();
    match error {
        Error::OutcomeUnknown(unknown) => {
            assert!(
                matches!(
                    &unknown.cause,
                    Error::Network { source, .. } if source.failure == ReadFailure::Refused
                ),
                "{:?}",
                unknown.cause
            );
            assert_eq!(unknown.attempts.len(), 1);
            assert_eq!(unknown.attempts[0].signature, sent[0].signature);
            assert_eq!(
                unknown.attempts[0].last_valid_block_height,
                sent[0].last_valid
            );
            assert!(unknown.created.is_none());
        }
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    }
    assert!(
        env.world.now_ms() - start < 30_000,
        "the call went on for {} ms after a refusal",
        env.world.now_ms() - start
    );
}

#[test]
fn reads_that_keep_failing_end_a_call_after_about_two_minutes_with_a_network_error() {
    for action in [
        Limited::Claim,
        Limited::Close,
        Limited::RecoverRent,
        Limited::Create,
    ] {
        let run = action.setup();
        let env = &run.env;
        env.world.fail_always(READS, Fail::Error(unavailable()));
        let start = env.world.now_ms();
        let error = env.err(run.go(ActionOptions::default()));
        let elapsed = env.world.now_ms() - start;
        assert_eq!(
            network_failure(env, error),
            ReadFailure::Unavailable,
            "{action:?}"
        );
        assert!(
            (110_000..=135_000).contains(&elapsed),
            "{action:?}: the call ended after {elapsed} ms, not after about two minutes"
        );
        assert!(env.world.sent().is_empty(), "{action:?}");
    }
}

#[test]
fn the_time_for_failed_reads_is_configurable_and_counted_from_the_start() {
    let env = Env::claim_phase();
    let client = env
        .builder()
        .read_timeout(Duration::from_secs(30))
        .build()
        .expect("client");
    env.world.fail_always(READS, Fail::Error(unavailable()));
    let start = env.world.now_ms();
    let error = env.err(env.claim(&client));
    let elapsed = env.world.now_ms() - start;
    assert_eq!(network_failure(&env, error), ReadFailure::Unavailable);
    // The pauses are at most 10 s and jittered, so the call may end up to one pause early.
    assert!(
        (20_000..=45_000).contains(&elapsed),
        "ended after {elapsed} ms"
    );
}

#[test]
fn the_two_minutes_are_added_up_over_the_call_and_count_requests_without_an_answer() {
    // Each hung request costs its 30 seconds. Two on the accounts and three on the blockhash add
    // up to 150 seconds although neither read alone reaches 120.
    let env = Env::claim_phase();
    let accounts = env.world.fail(&[Method::GetAccounts], 2, Fail::Hang);
    let blockhash = env.world.fail(&[Method::GetLatestBlockhash], 3, Fail::Hang);
    let client = env.client();
    let start = env.world.now_ms();
    let error = env.err(env.claim(&client));
    let elapsed = env.world.now_ms() - start;
    assert!(
        matches!(error, Error::Network { .. }),
        "expected Error::Network, got {error:?}\n{}",
        env.world.log_text()
    );
    assert!(env.world.sent().is_empty());
    assert!(
        (120_000..=165_000).contains(&elapsed),
        "ended after {elapsed} ms (hits: accounts {}, blockhash {})",
        accounts.hits(),
        blockhash.hits()
    );
}

#[test]
fn a_request_without_an_answer_after_thirty_seconds_counts_as_failed() {
    let env = Env::commit_phase();
    env.world.fail(&[Method::GetAccounts], 1, Fail::Hang);
    let client = env.client();
    env.ok(env.commit(&client, &SOLUTION_A));
    let times = env.world.call_times(Method::GetAccounts);
    let gap = times[1] - times[0];
    assert!(
        (30_000..=40_000).contains(&gap),
        "the second request came {gap} ms after the first, which never answered"
    );
}

#[test]
fn an_answer_that_comes_after_the_wait_is_dropped() {
    // The first request fails 40 seconds late, after the SDK has given up on it at 30 seconds and
    // asked again. If that late failure counted, the call would end with it.
    let env = Env::commit_phase();
    env.world.fail(
        &[Method::GetAccounts],
        1,
        Fail::LateError(40_000, refused()),
    );
    let client = env.client();
    let result = env.commit(&client, &SOLUTION_A);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
}

#[test]
fn an_abort_ends_the_wait_for_an_answer_at_once() {
    let env = Env::commit_phase();
    env.world.fail_always(&[Method::GetAccounts], Fail::Hang);
    let abort = AbortSignal::new();
    let trigger = abort.clone();
    env.world.after_ms(5_000, move |_| trigger.abort());
    let client = env.client();
    let options = ActionOptions {
        abort,
        ..ActionOptions::default()
    };
    let start = env.world.now_ms();
    let error = env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, options));
    assert!(matches!(error, Error::Aborted), "{error:?}");
    assert_eq!(
        env.world.now_ms() - start,
        5_000,
        "the call went on after the abort"
    );
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_call_aborted_before_it_starts_asks_the_chain_for_nothing() {
    let env = Env::commit_phase();
    let abort = AbortSignal::new();
    abort.abort();
    let client = env.client();
    let options = ActionOptions {
        abort,
        ..ActionOptions::default()
    };
    let error = env.err(env.commit_with(&client, &SOLUTION_A, Replace::No, options));
    assert!(matches!(error, Error::Aborted), "{error:?}");
    assert!(env.world.calls().is_empty(), "{:?}", env.world.calls());
    assert!(env.world.signatures().is_empty());
}

#[test]
fn a_request_that_panics_counts_as_a_failed_read() {
    for method in [
        Method::GetAccounts,
        Method::GetLatestBlockhash,
        Method::GetSignatureStatuses,
        Method::GetRecentFees,
    ] {
        let env = Env::commit_phase();
        let fault = env.world.fail(&[method], 2, Fail::Panic);
        let client = env.client();
        let result = env.commit(&client, &SOLUTION_A);
        assert!(
            result.is_ok(),
            "{method:?}: {result:?}\n{}",
            env.world.log_text()
        );
        assert_eq!(fault.hits(), 2, "{method:?} was not called twice");
    }
}

#[test]
fn a_transport_that_always_panics_ends_the_call_with_a_network_error_not_a_panic() {
    let env = Env::claim_phase();
    env.world.fail_always(READS, Fail::Panic);
    let client = env.client();
    let error = env.err(env.claim(&client));
    assert!(matches!(error, Error::Network { .. }), "{error:?}");
    assert!(env.world.sent().is_empty());
}

#[test]
fn a_send_that_panics_counts_as_sent_and_is_not_signed_again() {
    let env = Env::commit_phase();
    env.world.fail(&[Method::SendTransaction], 1, Fail::Panic);
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    assert_eq!(env.world.signatures().len(), 1, "{}", env.world.log_text());
    assert_eq!(
        result.transaction.map(|t| t.signatures.len()),
        Some(1),
        "{}",
        env.world.log_text()
    );
}

#[test]
fn every_request_runs_on_a_thread_of_its_own() {
    let env = Env::commit_phase();
    let client = env.client();
    let caller = std::sync::Arc::new(std::sync::Mutex::new(None));
    let seen = caller.clone();
    let bounty = env.bounty;
    env.ok(env.run(&client, move |c| {
        *seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(std::thread::current().id());
        c.commit(&bounty, &SOLUTION_A)
    }));
    let thread_of_call = caller
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    let calls = env.world.calls();
    assert!(!calls.is_empty());
    assert!(
        calls.iter().all(|c| Some(c.thread) != thread_of_call),
        "a request ran on the thread of the call"
    );
    let mut threads: Vec<_> = calls.iter().map(|c| format!("{:?}", c.thread)).collect();
    threads.sort();
    threads.dedup();
    assert_eq!(
        threads.len(),
        calls.len(),
        "two requests shared a thread: {calls:?}"
    );
}

// ------------------------------------------------------------------------- Old answers

#[test]
fn a_later_commit_decides_on_reads_at_or_after_the_slot_in_which_the_first_one_landed() {
    let env = Env::commit_phase();
    let client = env.client();
    let first = env.ok(env.commit(&client, &SOLUTION_A));
    let landed = first.transaction.as_ref().map(|t| t.slot).unwrap_or(0);
    assert!(landed > 0);
    let reads_before = env.world.reads().len();
    // A node that lags by 8 seconds answers with an older slot instead of refusing. It still
    // shows no Submission, so that a commit decided on it would be sent a second time.
    env.world.knobs(|k| {
        k.honor_min_context = false;
        k.account_lag_blocks = 20;
    });
    env.world
        .after_ms(30_000, |w| w.knobs(|k| k.account_lag_blocks = 0));
    let second = env.ok(env.commit(&client, &SOLUTION_A));
    assert!(
        second.transaction.is_none(),
        "the same solution was committed again on an old answer\n{}",
        env.world.log_text()
    );
    assert_eq!(env.world.signatures().len(), 1);
    let reads = env.world.reads();
    let decisive: Vec<_> = reads[reads_before..]
        .iter()
        .filter(|r| r.addresses.contains(&env.submission))
        .collect();
    assert!(!decisive.is_empty());
    for r in decisive {
        assert!(
            r.min_context_slot.is_some_and(|m| m >= landed),
            "a read of the Submission asked for {:?}, not for the landing slot {landed}",
            r.min_context_slot
        );
    }
}

#[test]
fn an_older_answer_counts_as_a_failed_read_and_is_asked_for_again() {
    // The node answers from 20 seconds (50 blocks) behind and does not refuse. The lag is tied to
    // the number of the read, not to a time, so that the outcome does not depend on the random
    // share `pause_for` adds to each pause. The account reads of the call are, in order:
    //   0      the Bounty, before anything: no floor, so nothing it could be older than; fresh;
    //   1 to 3 the same read, asked again with the floor of read 0; older, older, older;
    //   4      fresh;
    //   5, 6   the read of the Submission before the commit; older, older;
    //   7      fresh; the commit is signed and lands;
    //   8, 9   the read-back of the Submission, with the landing slot as its floor; older, older;
    //   10     fresh.
    // At most about 10 seconds pass in all (a random share of up to 50 % on pauses of 0.5, 1 and
    // 2 seconds, three failed reads at most in a row), far from the 20 seconds that would make the
    // node's answer as new as a floor, and inside the 15 seconds the read-back may take.
    const OLD: [usize; 7] = [1, 2, 3, 5, 6, 8, 9];
    let env = Env::commit_phase();
    env.world.knobs(|k| {
        k.honor_min_context = false;
        k.account_lag_fn = Some(std::sync::Arc::new(
            |n| {
                if OLD.contains(&n) {
                    50
                } else {
                    0
                }
            },
        ));
    });
    let client = env.client();
    let result = env.ok(env.commit(&client, &SOLUTION_A));
    // The Submission is read back for its sequence number. An old answer shows none.
    assert_eq!(result.seq, Some(0), "{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1);
    let reads = env.world.reads();
    let accounts: Vec<_> = reads
        .iter()
        .filter(|r| r.method == Method::GetAccounts)
        .collect();
    // Each old answer was really given: the answer is older than the floor the read asked for.
    let old: Vec<usize> = accounts
        .iter()
        .enumerate()
        .filter(|(_, r)| r.min_context_slot.is_some_and(|m| r.context_slot < m))
        .map(|(n, _)| n)
        .collect();
    assert_eq!(
        old,
        OLD.to_vec(),
        "the older answers the node gave\n{}",
        env.world.log_text()
    );
    // And each was asked for again, with the same floor and for the same account, until a read
    // that was not older: the reads 1 to 4, 5 to 7 and 8 to 10 are three requests.
    assert_eq!(accounts.len(), 11, "{}", env.world.log_text());
    for (first, last) in [(1usize, 4usize), (5, 7), (8, 10)] {
        for n in first..=last {
            assert_eq!(accounts[n].addresses, accounts[first].addresses, "read {n}");
            assert_eq!(
                accounts[n].min_context_slot, accounts[first].min_context_slot,
                "read {n}"
            );
        }
        let m = accounts[last].min_context_slot.expect("a floor");
        assert!(accounts[last].context_slot >= m, "read {last} is not older");
    }
    assert!(accounts[5].addresses.contains(&env.submission));
    assert!(accounts[8].addresses.contains(&env.submission));
    assert!(!accounts[1].addresses.contains(&env.submission));
    assert!(
        accounts[8].min_context_slot > accounts[5].min_context_slot,
        "the read-back asks for the slot of the landing"
    );
    assert_eq!(accounts[0].min_context_slot, None);
}

#[test]
fn a_read_of_no_accounts_sends_no_request() {
    let env = Env::commit_phase();
    let client = env.client();
    let pruned = env.run(&client, |c| c.prune_solutions(&SolutionFilter::default()));
    assert!(pruned.is_ok(), "{pruned:?}");
    assert!(env.world.calls().is_empty(), "{:?}", env.world.calls());
}

#[test]
fn a_pause_the_node_asks_for_is_kept_up_to_sixty_seconds() {
    for (asked, slept) in [(45u64, 45_000u64), (60, 60_000), (3_600, 60_000)] {
        let env = Env::commit_phase();
        env.world.fail(
            &[Method::GetAccounts],
            1,
            Fail::Error(rate_limited(Some(Duration::from_secs(asked)))),
        );
        let client = env.client();
        env.ok(env.commit(&client, &SOLUTION_A));
        let times = env.world.call_times(Method::GetAccounts);
        assert_eq!(
            times[1] - times[0],
            slept,
            "asked for {asked} s: the repeat came {} ms later",
            times[1] - times[0]
        );
    }
}

// ----------------------------------------------- a transport of the caller's own that miscounts

#[derive(Clone, Copy, Debug)]
enum Miscount {
    FewerAccounts,
    MoreAccounts,
    NoStatuses,
}

/// Passes everything to the world, and answers the first `times` reads of one kind with the wrong
/// number of entries.
struct Miscounting {
    inner: std::sync::Arc<dyn Transport>,
    mode: Miscount,
    left: std::sync::atomic::AtomicI64,
}

impl Miscounting {
    fn new(env: &Env, mode: Miscount, times: i64) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self {
            inner: env.world.transport(),
            mode,
            left: std::sync::atomic::AtomicI64::new(times),
        })
    }

    fn take(&self) -> bool {
        self.left.fetch_sub(1, std::sync::atomic::Ordering::SeqCst) > 0
    }
}

impl Transport for Miscounting {
    fn get_accounts(
        &self,
        addresses: &[solana_address::Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let mut answer = self.inner.get_accounts(addresses, options)?;
        match self.mode {
            Miscount::FewerAccounts if self.take() => {
                answer.value.pop();
            }
            Miscount::MoreAccounts if self.take() => answer.value.push(None),
            _ => {}
        }
        Ok(answer)
    }
    fn get_program_accounts(
        &self,
        program: &solana_address::Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        self.inner.get_program_accounts(program, filters, options)
    }
    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        self.inner.get_latest_blockhash(commitment)
    }
    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        self.inner.get_finalized_block()
    }
    fn send_transaction(
        &self,
        transaction: &solana_transaction::Transaction,
        options: SendOptions,
    ) -> Result<(), SendError> {
        self.inner.send_transaction(transaction, options)
    }
    fn get_signature_statuses(
        &self,
        signatures: &[solana_signature::Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        let mut answer = self.inner.get_signature_statuses(signatures)?;
        if matches!(self.mode, Miscount::NoStatuses) && self.take() {
            answer.statuses.clear();
        }
        Ok(answer)
    }
    fn get_recent_prioritization_fees(
        &self,
        accounts: &[solana_address::Address],
    ) -> Result<Vec<u64>, ReadError> {
        self.inner.get_recent_prioritization_fees(accounts)
    }
}

/// A claim without the per-call check of old answers: the wrapper throws answers away that the
/// world counts as served.
fn claim_unchecked(env: &Env, client: &SudokuBountyClient) -> Result<ClaimResult> {
    let bounty = env.bounty;
    env.start(client, move |c| c.claim(&bounty)).join(env)
}

fn miscounted_client(env: &Env, transport: std::sync::Arc<Miscounting>) -> SudokuBountyClient {
    env.builder()
        .transport(transport)
        .build()
        .expect("the client builds")
}

#[test]
fn an_account_answer_of_the_wrong_length_is_a_failed_read_not_a_missing_account() {
    for mode in [Miscount::FewerAccounts, Miscount::MoreAccounts] {
        // Always wrong: the call ends with a network error, and nothing is read as missing.
        let env = Env::claim_phase();
        let client = miscounted_client(&env, Miscounting::new(&env, mode, i64::MAX));
        let error = env.err(claim_unchecked(&env, &client));
        assert!(
            matches!(error, Error::Network { .. }),
            "{mode:?}: expected Network, got {error:?}\n{}",
            env.world.log_text()
        );
        assert!(env.world.sent().is_empty(), "{mode:?}");

        // Wrong twice, then right: the read is repeated and the claim lands.
        let env = Env::claim_phase();
        let client = miscounted_client(&env, Miscounting::new(&env, mode, 2));
        let result = claim_unchecked(&env, &client);
        assert!(
            result.is_ok(),
            "{mode:?}: {result:?}\n{}",
            env.world.log_text()
        );
    }
}

#[test]
fn an_empty_list_of_statuses_is_a_failed_read_not_no_status() {
    // The claim lands, but every status answer is empty. Taken for "no status", the empty answers
    // would end in a proof of expiry and a second signature. A failed read proves nothing.
    let env = Env::claim_phase();
    let client = miscounted_client(&env, Miscounting::new(&env, Miscount::NoStatuses, i64::MAX));
    let error = env.err(claim_unchecked(&env, &client));
    match error {
        Error::OutcomeUnknown(unknown) => {
            assert_eq!(unknown.attempts.len(), 1, "{unknown:?}");
            assert!(
                matches!(unknown.cause, Error::Network { .. }),
                "{:?}",
                unknown.cause
            );
        }
        other => env.fail(format!("expected OutcomeUnknown, got {other:?}")),
    }
    assert_eq!(
        env.world.signatures().len(),
        1,
        "a second version was signed"
    );
}

#[test]
fn an_empty_list_of_statuses_that_goes_away_lets_the_claim_land() {
    let env = Env::claim_phase();
    let client = miscounted_client(&env, Miscounting::new(&env, Miscount::NoStatuses, 2));
    let result = claim_unchecked(&env, &client);
    assert!(result.is_ok(), "{result:?}\n{}", env.world.log_text());
    assert_eq!(env.world.signatures().len(), 1);
}

#[test]
fn a_pause_of_zero_asked_for_still_leaves_a_pause_between_repeats_and_the_two_minutes_stand() {
    let run = Limited::Claim.setup();
    let env = &run.env;
    env.world.fail_always(
        READS,
        Fail::Error(rate_limited(Some(Duration::from_secs(0)))),
    );
    let start = env.world.now_ms();
    let error = env.err(run.go(ActionOptions::default()));
    let elapsed = env.world.now_ms() - start;
    assert_eq!(network_failure(env, error), ReadFailure::RateLimited);
    let times = env.world.call_times(Method::GetAccounts);
    let pauses = gaps(&times);
    assert!(
        pauses.iter().all(|p| *p >= 500),
        "a repeat came less than 500 ms after the failed read: {pauses:?}"
    );
    assert!(
        (110_000..=135_000).contains(&elapsed),
        "the call ended after {elapsed} ms, not after about two minutes ({} requests)",
        times.len()
    );
}
