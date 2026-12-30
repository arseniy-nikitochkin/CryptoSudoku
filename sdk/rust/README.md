# sudoku-bounty-sdk

Rust SDK of Sudoku Bounty. It creates bounties, commits and reveals solutions, claims prizes and
closes bounties in the terms of the task: a caller never names a program derived address, a token
account or a token program. Landing, resending, signing again, failed reads and pending commits
follow `docs/spec.md` 7.2, as in the TypeScript SDK. It differs in that calls block, signers return
only a signature (checked, not compared), finalization is waited for through a handle, the program
address (`PROGRAM_ID`) cannot be overridden and there is no browser store.

## Terms

- **Bounty**: a sudoku with a prize pool. The first solvers to commit a valid solution, and reveal it in time, each get an equal prize.
- **Givens**: the digits printed on the board at creation; the other cells are empty.
- **Submission**: a solver's commit on a bounty, kept by the program: the commitment (a hash of the solution) and a sequence number. It is closed when paid or recovered.
- **Sequence number**: the order in which commits landed, from 0. Prizes go to the lowest numbers that reveal a valid solution.
- **Phases**: `Commit` (commits open), `Gap` (a minute after commits close), `Reveal`, `Settlement` (reveals closed: winners are paid, unwon prizes go back) and `Closed`.
- **Vault**: the token account that holds a token bounty's prizes. A SOL bounty has none.

## Install

In another crate of this workspace:

```toml
[dependencies]
sudoku-bounty-sdk = { path = "../sdk/rust" }
solana-keypair = "=3.1.2" # `Keypair`, a wallet for a script or a test
solana-signer = "=3.0.1"  # the `Signer` trait, to bring your own wallet
solana-address = "=2.8.0" # `Address`, for a mint or a bounty
```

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

## Wallet and fee payer

Both are `solana_signer::Signer`s. The wallet is the actor, creator or solver: it deposits the prize
and pays the rent of the program's accounts. A separate fee payer pays the fees and the rent of a
token account that a claim or a close creates; it never acts, so without a wallet every action
ends with `Error::WalletRequired`. The SDK checks every signature against the message it built,
and nothing is sent when one does not fit. A wallet that can only sign and send by itself cannot
be used. A disconnected hardware wallet that cannot give its address is `WalletRequired`; one
that cannot sign is `SigningFailed`. Neither panics.

Reads need no wallet: `status`, `list_bounties`, `list_submissions`, `describe_asset`. Without a
wallet `status` leaves out the caller's Submission. `list_bounties` leaves out accounts of other
layout versions or admission modes. A solver can still enter a bounty only in the `Commit` phase:
filter with `BountyFilter { phases: vec![BountyPhase::Commit], ..Default::default() }`.

## Options and forms

Each action has a form with `_with`, such as `commit_with(Commit, &ActionOptions)`. `ActionOptions`
holds `on_progress` (called in order, on the thread of the call), `abort`,
`max_priority_fee_lamports` and `wait_for_finalization`. `Commit` takes `replace` (`Replace::No`,
`Any` or `Commitment`) and `allow_memory_only` (the commit is still sent; a restart before the
reveal loses the prize). `Reveal` takes a solution, `claim` and `wait_for_opening`. `Claim` can
name another winner, whose prize is paid to them.

An `AbortSignal` stays aborted: give each call that should be abortable on its own a new one.

`reveal` waits until reveals open by the finalized clock. It ends with `Error::WrongPhase` at the
reveal deadline, or with `Error::Aborted` when the abort signal fires. `claim` and `close_bounty`
do not wait: before their time they end with `WrongPhase` (a Submission that has not been revealed
gives `InvalidState`). A close before the reveal deadline is refused unless every prize is paid;
from the deadline it refunds the unwon prizes, and the accounts close once every winner is paid
(`CloseBountyResult::closed`, `unpaid_winners`).

`client.instructions()` has the forms that return instructions. They read the chain, check what
the actions check, and sign and send nothing, with one difference: `commit` does not look for an
earlier or a pending commit, and stores nothing, so keep the solution yourself.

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
