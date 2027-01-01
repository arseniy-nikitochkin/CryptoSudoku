# sudoku-bounty-sdk

Rust SDK of Sudoku Bounty. It creates bounties, commits and reveals solutions, claims prizes and
closes bounties, and in proof mode proves a solution and is paid in one call, in the terms of the
task: a caller never names a program derived address, a token account or a token program. Landing, resending, signing again, failed reads and pending commits
follow `docs/spec.md` 7.2, as in the TypeScript SDK. It differs in that calls block, signers return
only a signature (checked, not compared), finalization is waited for through a handle, the program
address (`PROGRAM_ID`) cannot be overridden and there is no browser store.

## Terms

- **Bounty**: a sudoku with a prize pool. The first solvers to commit a valid solution, and reveal it in time, each get an equal prize.
- **Givens**: the digits printed on the board at creation; the other cells are empty.
- **Submission**: a solver's commit on a bounty, kept by the program: the commitment (a hash of the solution) and a sequence number. It is closed when paid or recovered.
- **Sequence number**: the order in which commits landed, from 0. Prizes go to the lowest numbers that reveal a valid solution.
- **Phases**: `Commit` (commits open), `Gap` (a minute after commits close), `Reveal`, `Settlement` (reveals closed: winners are paid, unwon prizes go back) and `Closed`. A proof-mode bounty is `Open` until its expiry or its last prize, then `Settlement` while unwon prizes can go back, and `Closed` once all are won.
- **Vault**: the token account that holds a token bounty's prizes. A SOL bounty has none.
- **Proof mode**: the other admission mode. A solver sends a zero-knowledge proof that they know a solution, bound to their wallet, and is paid in the same transaction. Nothing is committed or revealed, and the solution never leaves the machine. Whether a bounty is in proof mode is fixed at creation by its schedule.
- **Scheme**: the proof system a proof-mode bounty accepts, by id. `PROOF_SCHEMES` lists those this SDK knows.
- **Expiry**: the end of a proof-mode bounty's window for proofs, at least an hour after creation.
- **Winner record**: the account the program writes for each winner of a proof-mode bounty (75 bytes). It keeps a wallet from winning twice; its rent comes back with `recover_rent` once the bounty is closed.

## Install

In another crate of this workspace:

```toml
[dependencies]
sudoku-bounty-sdk = { path = "../sdk/rust" }
solana-keypair = "=3.1.2" # `Keypair`, a wallet for a script or a test
solana-signer = "=3.0.1"  # the `Signer` trait, to bring your own wallet
solana-address = "=2.8.0" # `Address`, for a mint or a bounty
```

The feature `arkworks` adds `ArkworksGroth16`, the prover of scheme 1, with its proving keys
compiled in (about 7 MB). The feature `plonky3` adds `Plonky3Stark`, the prover of scheme 5, which
needs no keys. Both are off by default: without a prover, everything but proving works.

## Example: create to payout

```rust
use std::sync::Arc;
use sudoku_bounty_sdk::{
    hours, minutes, Board, CreateBounty, FileSolutionStore, Prize, Schedule, SudokuBountyClient,
};

fn run(
    wallet: solana_keypair::Keypair,
    fee_payer: solana_keypair::Keypair,
) -> sudoku_bounty_sdk::Result<()> {
    let client = SudokuBountyClient::builder()
        .rpc_url("https://api.devnet.solana.com")
        .wallet(Arc::new(wallet))
        .fee_payer(Arc::new(fee_payer)) // optional
        // The solution must survive a restart: not the default memory store.
        .store(Arc::new(FileSolutionStore::new("./solutions")))
        .build()?;

    let bounty = client
        .create_bounty(CreateBounty {
            board: Board::parse("1200340021430321")?,
            prize: Prize::Sol { per_winner: 1_000_000_000 },
            winners: 1,
            schedule: Schedule::Relative { commit_for: minutes(30), reveal_for: hours(48) },
            id: None,
        })?
        .bounty;

    client.commit(&bounty, &[1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1])?;
    // Waits for reveals to open, then reveals and claims in one transaction.
    client.reveal(&bounty)?;
    // Refunds unwon prizes; the accounts close once every winner is paid.
    client.close_bounty(&bounty)?;
    Ok(())
}
```

`SudokuBountyClient::new(rpc_url, wallet)` is the shortcut for a client with the default memory
store: **the solution, and with it the prize, is lost when the process ends before the reveal.**
A board comes from `Board::parse` (one character per cell, `.` or `0` for empty) or `Board::from_cells`.

## Token prizes

`per_winner` is in base units: 1 token is `10^decimals` of them. The creator's associated token
account for the mint must exist and hold the whole pool, `per_winner` times `winners`. The SDK
does not create it for a create, and refuses with `Error::TokenAccount` when it is missing or short.

```rust
use solana_address::Address;
use sudoku_bounty_sdk::{hours, minutes, Board, CreateBounty, Prize, Schedule, SudokuBountyClient};

fn token_prize(client: &SudokuBountyClient, mint: Address) -> Result<(), Box<dyn std::error::Error>> {
    let decimals = client.describe_asset(&mint)?.decimals;
    // 5 whole tokens per winner, checked: the amount must fit a u64.
    let per_winner = 10u64
        .checked_pow(u32::from(decimals))
        .and_then(|unit| unit.checked_mul(5))
        .ok_or("the prize does not fit a u64")?;
    let schedule = Schedule::Relative { commit_for: minutes(30), reveal_for: hours(48) };
    let board = Board::parse("1200340021430321")?;
    let prize = Prize::Token { mint, per_winner };
    client.create_bounty(CreateBounty { board, prize, winners: 2, schedule, id: None })?;
    Ok(())
}
```

## Proof mode

```rust
use std::sync::Arc;
use sudoku_bounty_sdk::{
    hours, ArkworksGroth16, Board, CreateBounty, Prize, Schedule, SolveResult, SudokuBountyClient,
};

fn proof_mode(
    creator: solana_keypair::Keypair,
    solver: solana_keypair::Keypair,
) -> sudoku_bounty_sdk::Result<()> {
    let creator = SudokuBountyClient::new("https://api.devnet.solana.com", creator);
    let bounty = creator
        .create_bounty(CreateBounty {
            board: Board::parse("1200340021430321")?,
            prize: Prize::Sol { per_winner: 1_000_000_000 },
            winners: 1,
            schedule: Schedule::ProofRelative { scheme: 1, expires_in: hours(2) },
            id: None,
        })?
        .bounty;

    let solver = SudokuBountyClient::builder()
        .rpc_url("https://api.devnet.solana.com")
        .wallet(Arc::new(solver))
        .prover(Arc::new(ArkworksGroth16::new())) // feature `arkworks`
        .build()?;
    // Proves, submits and is paid in one call.
    let solution = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1];
    if let SolveResult::Proved(paid) = solver.solve(&bounty, &solution)? {
        println!("prize {}, proved in {:?}", paid.prize, paid.proving_time);
    }
    // After the close, the winner record's rent comes back.
    creator.close_bounty(&bounty)?;
    solver.recover_rent(&bounty)?;
    Ok(())
}
```

- **Creating.** `Schedule::ProofRelative { scheme, expires_in }` or `ProofAbsolute { scheme, expires_at }` makes a proof-mode bounty. `expires_in` is at least an hour and 30 seconds; an absolute expiry is at least an hour away; both at most 365 days. A scheme that is not in `PROOF_SCHEMES`, or not for the board size, is refused with `Error::UnsupportedScheme` before anything is sent. Whether the deployed program accepts a scheme of the table is its own answer, `ProgramError::UnsupportedScheme`. A signed create is not sent again once the clock is less than an hour before the expiry.
- **Schemes.** `PROOF_SCHEMES` holds each scheme's id, name, board sizes and whether its keys come from a one-party setup. Schemes 1 to 3 use keys from such a setup: whoever ran it could forge proofs and take the prizes. Scheme 4 (PLONK over BLS12-381 with gnark, 4x4 and 9x9 boards) uses Ethereum's public ceremony, but its verifier is unaudited. Scheme 5 (a STARK with Plonky3, 4x4 boards) needs no setup; its security is 81 proven bits and its verifier is unaudited. All five are for devnet only. Scheme 1 (Groth16 over BLS12-381, arkworks) has a prover here, `ArkworksGroth16`, and so does scheme 5, `Plonky3Stark`. Schemes 2 and 3 (the same with gnark and with Circom) and scheme 4 are proved only in a browser or with the TypeScript SDK; `solve` on such a bounty ends with `ProverRequired`, which says so.
- **`solve`.** In commit-reveal it is `commit`, and returns `SolveResult::Committed`; go on with `reveal`. In proof mode it reads the clock, the bounty and the wallet's winner record together, and refuses before proving a wallet that has won it (`InvalidState` with `AlreadyWon`, also once the bounty is closed), a bounty that has expired (`WrongPhase` with `BountyExpired`) or is full (`BountyFull`), a wrong solution (`InvalidBoard`), a scheme without a registered prover for the board size (`ProverRequired`) and, for a token, a token account that cannot be paid. It then proves on a thread of its own, reports `Progress::ProvingStarted` and `Progress::Proved` (time and proof size), and sends `submit_proof_*`, creating the solver's associated token account when missing. Like a reveal it is signed again until the expiry. A win of this wallet that the call did not land itself, seen in the winner record before a signature or after a failure with `AlreadyWon` or `BountyFull`, is a success with `ProofOutcome::WonEarlier` and no signature. An abort while proving ends the call at once with `Aborted`: nothing was signed, and the prover's thread runs on until its proof is done and dropped. `ProofResult` carries the prize, the scheme, the proving time, the proof size and the winner record's address.
- **Proofs that are uploaded.** A proof of scheme 5 is about 47,000 bytes, too large for one transaction (`ProofScheme::uploaded`). `solve` then opens an upload account at an address of the bounty and the wallet, writes the proof in about 50 transactions, at most four at a time, and submits it and closes the upload in one transaction, so that the upload's rent returns with the prize. `Progress::Uploaded` reports the parts written. Only parts that the chain does not hold are sent again, each signed at most three times; then the call ends with `InvalidState` and `UploadIncomplete`. `UploadChanged` means that another client of the same wallet closed or resized the upload. A call that knows that it has not won and that nothing can still land closes the upload itself. After an abort, a lost connection, an unknown outcome, a refused signature or `UploadChanged` it stays: `list_proof_uploads(&solver)` finds it, `recover_rent` closes it, and a later `solve` writes over it. After an unknown outcome, wait until its `attempts` can no longer land before either: both change the upload, and a submission that is still on its way then fails. One client runs one such `solve` for a wallet and a bounty at a time; a second ends with `UploadInUse`. `instructions().solve` refuses the scheme with `UploadRequired`.
- **Provers.** A prover implements `SolutionProver`: `scheme()`, `supports(box_side)` and `prove(ProveInput) -> Result<Vec<u8>, ProverError>`, blocking its thread. `ProveInput` holds the board size, the givens, the solution, the wallet and the call's `AbortSignal`; its `Debug` leaves the solution out. Register provers with `ClientBuilder::prover`; the first that proves the scheme for the board size is used. `ArkworksGroth16` checks each proving key against the SHA-256 it carries and parses it once, on first use; its 32 bytes of randomness come from the operating system for each proof. A 16x16 proof takes seconds.
- **Status.** A proof-mode `BountyAccount` has `mode: AdmissionMode::Proof`, `scheme: Some(id)` and `winner_count`; its deadlines are 0, 0 and the expiry (`expires_at()`). The solver's side carries `winner_record`; its outcome is `WonPaid` once won, and its next action `SolverAction::Solve` while the bounty is open and the wallet has not won.
- **Winner records.** `list_winner_records(&WinnerRecordFilter::Bounty(bounty))` gives the winners of a proof-mode bounty's current instance. `WinnerRecordFilter::Solver(address)` gives the records whose rent can be recovered: those whose bounty instance no longer exists. `recover_rent` closes the wallet's Submission on a bounty or, once that bounty is closed, its winner record, and says which (`RecoverRentResult::account`). When the wallet holds one of each at a bounty's address, from two bounties of different modes, a call closes the Submission and the next one the record. A proof upload of the wallet on the bounty is closed before either, at any time, unless a `solve` of this client is using it (`UploadInUse`). A `solve` that another client is still running ends without a win when its upload is closed.
- **Mode.** `commit`, `reveal`, `claim` and their instruction forms refuse a proof-mode bounty with `Error::InvalidAccount` and `AccountReason::UnsupportedMode(1)` before anything is sent.

## Wallet and fee payer

Both are `solana_signer::Signer`s. The wallet is the actor, creator or solver: it deposits the prize
and pays the rent of the program's accounts. A separate fee payer pays the fees and the rent of a
token account that a claim or a close creates; it never acts, so without a wallet every action
ends with `Error::WalletRequired`. The SDK checks every signature against the message it built,
and nothing is sent when one does not fit. A wallet that can only sign and send by itself cannot
be used. A disconnected hardware wallet that cannot give its address is `WalletRequired`; one
that cannot sign is `SigningFailed`. Neither panics.

Reads need no wallet: `status`, `list_bounties`, `list_submissions`, `list_winner_records`,
`list_proof_uploads`, `describe_asset`. Without a wallet `status` leaves out the caller's Submission and winner record.
`list_bounties` lists both modes, or the one `BountyFilter::mode` names, and leaves out accounts of
other layout versions or of an unknown admission mode. By `solver` it finds the bounties on which
the address has a Submission or a winner record. A bounty whose scheme has no registered prover is
listed all the same. A solver can still enter a bounty only in the `Commit` or `Open` phase: filter
with `BountyFilter { phases: vec![BountyPhase::Commit, BountyPhase::Open], ..Default::default() }`.

## Options and forms

Each action has a form with `_with`, such as `commit_with(Commit, &ActionOptions)`. `ActionOptions`
holds `on_progress` (called in order, on the thread of the call), `abort`,
`max_priority_fee_lamports` and `wait_for_finalization`. `Commit` takes `replace` (`Replace::No`,
`Any` or `Commitment`) and `allow_memory_only` (the commit is still sent; a restart before the
reveal loses the prize). `Reveal` takes a solution, `claim` and `wait_for_opening`. `Claim` can
name another winner, whose prize is paid to them. `Solve` takes the same `replace` and
`allow_memory_only` as `Commit`, used only in commit-reveal.

An `AbortSignal` stays aborted: give each call that should be abortable on its own a new one.

`reveal` waits until reveals open by the finalized clock. It ends with `Error::WrongPhase` at the
reveal deadline, or with `Error::Aborted` when the abort signal fires. `claim` and `close_bounty`
do not wait: before their time they end with `WrongPhase` (a Submission that has not been revealed
gives `InvalidState`). A close before the reveal deadline is refused unless every prize is paid;
from the deadline it refunds the unwon prizes, and the accounts close once every winner is paid
(`CloseBountyResult::closed`, `unpaid_winners`).

`client.instructions()` has the forms that return instructions. They read the chain, check what
the actions check, and sign and send nothing, with one difference: `commit` does not look for an
earlier or a pending commit, and stores nothing, so keep the solution yourself. `solve` there gives
a commit's instructions in commit-reveal; in proof mode it proves with a registered prover and
gives the `submit_proof_*` instructions.

An action returns at confirmed commitment and calls the callback no more after that. Each `Landed`
carries a `Finalization` handle: `wait()` polls until the transaction is finalized, reports it to
the callback once, and returns the slot, or `None` after about two minutes, an abort or failed
reads. `wait_for_finalization: true` makes the action wait itself. `ClientBuilder` also takes
`poll_interval` (a second by default) and `read_timeout` (two minutes, for failed reads).

## Solution store

The store holds the solution between commit and reveal. `MemorySolutionStore` is the default, lost
when the process ends. `FileSolutionStore::new(directory)` writes one JSON file per entry, mode
0600, in directories it creates with mode 0700, with the same names and fields as the TypeScript
SDK's file store, so a solution committed through one SDK can be revealed through the other. A
store that refuses the solution stops the commit, unless `allow_memory_only` is set.
`prune_solutions` deletes entries only when finalized state shows they are no longer needed.

Give each cluster a store of its own, because the SDK does not check it: a bounty of another
cluster does not exist on the one the client is connected to, so `prune_solutions` would delete
its entries. A stored solution is used only when it gives the Submission's commitment. `Debug` and
error text never show a solution.

The RPC endpoint is trusted (spec 14.1): one that lies about the clock or the bounty can have a
solution revealed while commits are open. Use an endpoint you trust.

## Errors

`Error` is one `#[non_exhaustive]` enum: input and state errors (`InvalidBoard`, `WrongPhase`,
`TokenAccount`, `ReplaceRequired`, `InvalidState` and others: the action did not take effect),
`TransactionFailed` (with `stage`, `failure` and `program_error()`), `OutcomeUnknown`, `Aborted` and `Network`.
Proof mode adds `UnsupportedScheme` (not in the table, or not for the board size), `ProverRequired`
(no registered prover for the scheme and board size) and `Prover`, whose `ProverError` says why
proving failed: a key whose SHA-256 is not the one carried (`KeyMismatch`), an unreadable key, a
board size without a key, a wrong solution, an abort or another failure. Nothing was sent for any
of them.

`Aborted` and `Network` as the result of a call mean that nothing it signed can still land. After
a signature that may still land, the result is `OutcomeUnknown`, which holds one of them as its
`cause`. Match `OutcomeUnknown` first, and never send again on its `cause`: look its signatures up.

## After a crash or an unknown outcome

- A create that ends with `OutcomeUnknown` carries `created`: the bounty's address and `id`. Read the bounty with `status`. To try again, call `create_bounty` with the same `id`: while that bounty exists nothing is sent and the call fails with `BountyExists`. Without the `id` a new bounty is funded.
- Build the client again with the same store directory and wallet.
- `status` says what the solver can do next (`SolverStatus::next_action`), and whether the solution is stored.
- `commit` with the same solution is safe to repeat: it first settles the commits recorded in the store, and sends nothing when one landed.
- `reveal` finds the stored solution by the Submission's commitment.
- `Error::CommitPending` means another call of this client is committing for the same bounty and solver right now: wait, then call again.
- To look a signature up, take it from `OutcomeUnknown::attempts` and ask a node or an explorer, for example `solana confirm -v <signature>`. Until every attempt has landed or expired, do not send the action again by other means.

## Testing

`Transport` and `Scheduler` are public traits: pass your own through the builder to drop, delay
and land transactions as a test needs. A test that must not wait in real time replaces
`Scheduler::sleep` and `wait`; `spawn` only to control the order of requests. The `litesvm` feature
gives a ready pair:

```rust
use std::sync::{Arc, Mutex};

use litesvm::LiteSVM;
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_sdk::litesvm::{LiteSvmScheduler, LiteSvmTransport};
use sudoku_bounty_sdk::{SudokuBountyClient, PROGRAM_ID};

fn client() -> Result<SudokuBountyClient, Box<dyn std::error::Error>> {
    let wallet = Keypair::new();
    let mut svm = LiteSVM::new();
    let err = |e| format!("{e:?}");
    svm.add_program_from_file(PROGRAM_ID, "target/deploy/sudoku_bounty.so").map_err(err)?;
    svm.airdrop(&wallet.pubkey(), 10_000_000_000).map_err(|e| format!("{e:?}"))?;
    let mut clock = svm.get_sysvar::<Clock>(); // set the unix time to open a later phase
    clock.unix_timestamp = 1_000_000;
    svm.set_sysvar(&clock);

    let svm = Arc::new(Mutex::new(svm));
    Ok(SudokuBountyClient::builder()
        .transport(Arc::new(LiteSvmTransport::new(svm.clone())))
        .scheduler(Arc::new(LiteSvmScheduler::new(svm.clone())))
        .wallet(Arc::new(wallet))
        .build()?)
}
```

The LiteSVM scheduler moves the slot by one per sleep and leaves the unix time alone, so a `reveal`
before its time does not end by itself: set the clock first, or use `wait_for_opening: false`.

## What costs SOL

- Every transaction: the base fee (5,000 lamports per signature) plus a priority fee. The priority fee of one transaction is capped (`max_priority_fee_lamports` replaces the default): a SOL bounty, a hundredth of the prize per winner, at least 5,000 and at most 10,000,000 lamports; a token bounty, 10,000,000; `recover_rent`, a tenth of the rent it returns.
- `create_bounty`: the prize, and rent for the Bounty account (and for the vault token account of a token prize).
- `commit`: rent for the Submission account (112 bytes), returned by `recover_rent` or at payout.
- `solve` in proof mode: rent for the winner record (75 bytes), returned by `recover_rent` once the creator has closed the bounty, and for a token prize the rent of the solver's associated token account when it is missing. With scheme 5 also the rent of the proof upload, about 0.126 SOL, returned in the transaction that pays the prize, and the fees of about 50 transactions, about 0.00025 SOL.
- `reveal` and `claim` for a token prize: rent for the winner's associated token account when it is missing.
- `close_bounty` for a token prize: rent for the creator's associated token account when it is missing and tokens come back.

## Limitations a caller must know (`docs/spec.md` 14.1)

- One person with several wallets can take several prizes. A creator who knows the solution can win.
- A prize is paid when the winner reveals, not when the puzzle is solved: at once, in the reveal, when the sequence number is below the number of winners; otherwise by a `claim` from the reveal deadline (`RevealResult::claim_due` says whether one is still to be made). A solver who misses the reveal phase or loses the solution gets nothing.
- Someone willing to pay can crowd a reveal phase. Re-committing from one wallet can delay every winner until `reveal_deadline`.
- The program does not check that a puzzle is solvable or unique.
- A frozen or memo-required associated token account blocks payouts through this SDK, which always pays the associated token account. A frozen vault or an issuer freeze can lock a token prize.
- Token-2022 mints with fee, hook, delegate, pause, non-transferable, default-state or confidential extensions are rejected.
- A commit first sent within about 90 seconds of `commit_deadline` gets one signature; its fee cannot be raised.
- Stored solutions live in one directory. Losing them loses the prize.
- `list_bounties` relies on `getProgramAccounts`.
- Bounty accounts stay open, with their rent, until every winner is paid.
- In proof mode, one solution gives one person with N wallets all N prizes within seconds, and a pool is only as safe as its scheme. Keys from a one-party setup let whoever ran it take every pool that accepts the scheme: devnet only.
- In proof mode, anyone who can crowd the bounty until the expiry keeps proofs from landing. A scheme that is revoked leaves its pools locked until their expiry.
- A winner record keeps its rent locked until the creator closes the bounty; a creator who never closes a fully won bounty keeps it locked for good.
