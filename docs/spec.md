# Sudoku Bounty: requirements and design

- Status: accepted as the basis for the build on 2026-12-14. Team review continues, and its results are folded in ([plan.md](plan.md), section 6)
- Date: 2026-12-04, revised 2026-12-14
- Answers: [intent.md](intent.md)
- Next: [plan.md](plan.md) (files, modules, order of work, risks, proof)

## 1. Summary

Sudoku Bounty is a Solana program where a creator posts a sudoku with a prize pool, and the first N solvers each receive an equal share. It ships with a TypeScript SDK, a Rust SDK, a CLI and a web app on devnet.

The design turns on one fact: everything sent to the chain is public. A program that verifies a solution and pays on the spot pays whoever copies fastest. This spec therefore uses a two-phase commit-reveal protocol:

1. **Commit phase.** A solver posts a hash of their solution and gets a sequence number. The solution stays private.
2. **Reveal phase.** After the commit deadline, solvers post the solution. The program checks it against the hash and the sudoku rules.
3. **Payout.** The N verified solvers with the lowest sequence numbers win.

This departs from the brief's wording in two places, both flagged in [section 12](#12-areas-of-concern):

- A winner is paid when they reveal, not when they first submit.
- A bounty closes right after the Nth winner only when the first N committers all reveal and are paid. Otherwise it stays open until the reveal deadline, and after that until every winner is paid.

The program has no admin, no cancel and no fee. Prize money leaves a bounty only to a verified winner, or back to the creator for prizes nobody won. Rent deposits return to whoever paid them.

The work is in two phases:

- **Phase 1, this spec.** Commit-reveal, as described above.
- **Phase 2, [section 15](#15-phase-2-pluggable-proof-schemes).** A solver sends a zero-knowledge proof and is paid in that same transaction, which meets the brief's wording literally. Proof mode and its schemes are designed there.

So that phase 2 builds on phase 1, the program keeps two concerns apart: settlement, which holds and pays the pool, and admission, which decides who wins. Commit-reveal is the first admission method. What phase 2 reuses and what it changes is listed in 15.2.

## 2. Requirements

### 2.1 From the brief

| ID | Requirement | Where addressed |
| --- | --- | --- |
| R1 | A creator posts a board, a prize pool and a winner count N | 5.3 `create_bounty_*` |
| R2 | The pool is deposited at creation in SOL, an SPL token or a Token-2022 token | 5.6 |
| R3 | The pool is split equally among N winners | 5.6 "Amounts" |
| R4 | Anyone can submit; the program verifies the solution | 5.3 `commit`, `reveal`; 5.5 |
| R5 | The first N correct solvers are paid | 5.4. Departure: see 12.1. Proof mode meets it literally (15) |
| R6 | The bounty closes after the Nth winner | 5.4. Partly met: see 12.1. In proof mode nothing more can be won after the Nth winner, and the creator can close the accounts at once (15.10) |
| R7 | At least two board sizes | 5.5: 4x4, 9x9, 16x16 |
| R8 | Assume mainnet, real money, self-interested participants | 6 |
| R9 | TypeScript and Rust SDKs in task terms | 7 |
| R10 | Web app on devnet with a real wallet, creator and solver modes, built on the TypeScript SDK | 8 |
| R11 | Script or CLI that runs the full scenario on devnet per prize type | 7.4 |
| R12 | README, devnet deployment, limitations list, updated design doc | 10, 14 |

### 2.2 What the brief asks the design doc to cover

| Topic | Section |
| --- | --- |
| Accounts, instructions, bounty lifecycle | 5.1 to 5.4 |
| Token handling | 5.6 |
| What can go wrong | 6 |
| Alternatives considered | 11 |
| Testing and deployment | 9, 10 |
| What the SDK looks like | 7 |
| How the interface is built and where it gets data | 8 |
| What is still unclear | 13 |

## 3. The core problem

Transaction data on Solana is public in three ways:

- **After landing.** The first winner's transaction contains the solution in its instruction data, forever. Winners 2 to N can copy it.
- **In flight.** A validator, or anyone it shares its transaction stream with, sees a transaction before it lands. They can submit the same solution from their own wallet, ahead of the real solver.
- **On failure.** A transaction that the program rejects is still recorded with its data.

So "verify and pay on submit" rewards copying. Any safe design must make sure that seeing a solution is useless to someone who did not already have it. Two families of design do that:

- **Hide the solution until it no longer helps.** This is commit-reveal, used here.
- **Never show the solution.** This is a zero-knowledge proof. It is deferred to phase 2: [11.4](#114-zero-knowledge-proof-deferred-to-phase-2) gives the reasons and [section 15](#15-phase-2-pluggable-proof-schemes) the design.

## 4. Architecture

```mermaid
flowchart LR
  APP[Web app] --> TSSDK[TypeScript SDK]
  CLI[CLI] --> RSSDK[Rust SDK]
  TSSDK --> TSGEN[Generated TS client]
  RSSDK --> RSGEN[Generated Rust client]
  IDL[IDL] -. generates .-> TSGEN
  IDL -. generates .-> RSGEN
  APP -. signs with .-> WALLET[Browser wallet]
  TSGEN --> RPC[(Solana RPC)]
  RSGEN --> RPC
  RPC --> PROG[Sudoku Bounty program]
  PROG --> SYS[System Program]
  PROG --> TOK[SPL Token and Token-2022]
  PROG --> ATA[Associated Token Account program]
```

There is no backend. All state lives in the program's accounts, and both clients read it over RPC. The web app's Worker renders pages and holds no state (8).

**Settlement and admission.** The program's code is split in two:

- **Settlement** is a set of internal routines: hold the pool, pay one prize, refund unwon prizes, close the accounts. `create_bounty_*` and `close_bounty_*` are built on them, and every admission method shares them.
- **Admission** decides which solvers hold the N winner slots and when each is paid. In phase 1 this is commit-reveal: `commit`, `reveal`, `claim_*` and `close_submission`, plus the schedule checks in `create_bounty_*`. `claim_*` checks commit-reveal's rules and then calls the routine that pays one prize.

A Bounty records its admission method in a `mode` field, fixed at creation (5.1). Phase 1 accepts only commit-reveal. Phase 2 adds a second mode beside it. It reuses the settlement routines, adds its own instructions and changes the creation checks for its own mode (15.2). The modules, their interfaces and the steps for swapping one are drawn in [plan.md](plan.md), section 2.

### 4.1 Repository layout

```
program/              Pinocchio program, with Shank annotations for the IDL
  src/settlement/     pool custody, payout, refund and close
  src/admission/      commit_reveal, and proof: the proof schemes of phase 2
  tests/              Mollusk instruction tests, LiteSVM flow and attack tests
crates/sudoku-core/   no_std board and solution checks, shared by the program and the Rust SDK
circuits/arkworks/    the first proof scheme's circuit, prover, key converter and test-key setup (15.12)
circuits/arkworks-wasm/ the same prover compiled for the browser (7.5)
circuits/plonky3-wasm/ the fifth scheme's prover compiled for the browser (15.17)
circuits/gnark/       the second scheme's circuit, prover, key converter and test-key setup, in Go (15.14)
circuits/circom/      the third scheme's circuit and its keys (15.15)
circuits/vectors/     test vectors of the public inputs, shared by the program and every circuit (15.13)
prototypes/           the measured prototypes behind section 15; not part of the product
idl/                  generated IDL, committed
clients/js/           generated TypeScript client (Solana Kit)
clients/rust/         generated Rust client
sdk/ts/               hand-written TypeScript SDK
sdk/ts-prover-circom/ the third scheme's prover, key converter and test-key setup, under GPL-3.0 (15.15)
sdk/rust/             hand-written Rust SDK
cli/                  Rust CLI built on the Rust SDK
app/                  web app, rendered by a Cloudflare Worker (8)
docs/                 intent.md, spec.md, plan.md, compute.md (5.8), coverage.md (9)
```

### 4.2 Toolchain

Versions are the latest stable ones seen on 2026-12-04 on crates.io, the npm registry, docs.rs and GitHub releases, except where a note says otherwise. They are pinned in lockfiles. Agave stays at 4.4.2, with SBF platform tools v1.57, because later releases publish no build for Intel Macs, and one is the development machine ([plan.md](plan.md), section 7).

| Layer | Choice | Version seen |
| --- | --- | --- |
| Program library | `pinocchio` | 0.12.0 |
| Cross-program call helpers | `pinocchio-system`, `pinocchio-token`, `pinocchio-token-2022`, `pinocchio-associated-token-account` | 0.7.1, 0.8.0, 0.5.1, 0.5.0 |
| CLI and build | Agave (`solana`, `cargo build-sbf`) | 4.4.2 |
| IDL | `shank`, converted with `@codama/nodes-from-anchor` | 0.4.9, 1.5.6 |
| Publishing the IDL | `@solana-program/program-metadata` | 0.11.2, seen on 2026-12-29. A development dependency of the workspace, so that the lockfile fixes everything that runs beside the upgrade authority's key |
| Client generation | `codama`, `@codama/renderers-js`, `@codama/renderers-rust` | 1.11.0, 2.9.1, 3.2.0 |
| Rust client | `borsh`, `solana-address`, `solana-instruction`, `solana-account-info`, `solana-cpi`, `solana-program-error`, `num-derive`, `num-traits`, `thiserror` | 1.9.0, 2.8.0, 3.5.1, 3.2.0, 3.1.0, 3.0.1, 0.4.2, 0.2.19, 2.0.21. These are the versions the workspace resolves to already; the renderer's own ranges are not used, because those for `solana-address` and `solana-instruction` cannot share the workspace with LiteSVM and the program tests (16) |
| Program tests | `mollusk-svm`, `litesvm` | 0.16.4, 0.18.4. Mollusk 0.18.1 cannot share a workspace with LiteSVM 0.18.4: they need different versions of the Solana runtime crates (16) |
| First proof scheme | `ark-groth16`, `ark-bls12-381`, `ark-r1cs-std`, `ark-relations`, `ark-ff`, `ark-ec`, `ark-serialize`, `ark-snark`, `ark-std` | 0.6.0, seen on 2026-12-29. Used by the circuit crate and by tests, never by the program |
| Its browser prover | `wasm-bindgen` and its command-line tool | 0.2.130, seen on 2026-12-30 |
| Second proof scheme | Go, `gnark`, `gnark-crypto` | 1.27.4, 0.16.5, and the commit of `gnark-crypto` that this gnark names; seen on 2026-12-30. Pinned in `circuits/gnark/go.mod` and `go.sum`. Needed only to change the circuit or to build its browser prover |
| Fifth proof scheme | Plonky3's crates (`p3-*`) | 0.8.0, seen on 2027-01-01. Used by the prover and by tests, never by the program (15.17) |
| Program on the host | `solana-bls12-381-syscall`, `solana-define-syscall` | 0.1.1, 5.4.0. The first is the runtime's own implementation of the BLS12-381 syscalls: a host build of the program calls it where the deployed program calls the syscall, so the verifier is tested as plain Rust. The second names the curves and operations. Both are versions the workspace resolves to already |
| TypeScript client | `@solana/kit`, `@solana/kit-plugin-rpc`, `@solana/kit-plugin-wallet`, `@solana/kit-plugin-litesvm` | 8.6.0, 0.23.0, 0.23.0, 0.23.0 |
| TypeScript SDK | `@solana/kit-plugin-signer`, `@solana-program/token`, `@solana-program/compute-budget`; `litesvm` for its tests | 0.23.0, 0.19.0, 0.20.0; 1.6.5. Seen on 2026-12-28 |
| Rust SDK | `ureq` with its `rustls` feature, `serde_json`, `base64`, `getrandom`, `thiserror`, `num-traits`; `solana-message`, `solana-transaction`, `solana-transaction-error`, `solana-signature`, `solana-signer`, `solana-hash`, `solana-compute-budget-interface`, `solana-address`, `solana-instruction`, `solana-sha256-hasher`; `litesvm` behind a feature; for tests `solana-account`, `solana-clock`, `solana-keypair` | 3.6.1 (seen on 2026-12-29), 1.0.157, 0.22.1, 0.4.4, 2.0.21, 0.2.19; 4.6.0, 4.3.0, 3.4.0, 3.6.0, 3.0.1, 4.6.0, 3.1.0, 2.8.0, 3.5.1, 3.1.0; 0.18.4; 4.7.0, 3.2.1, 3.1.2. The first group is HTTP, JSON, account data, random pauses, the error type and the program's error codes; the second builds, signs and reads transactions. All but `ureq` are versions the workspace resolves to already; `ureq` brings `rustls` with `aws-lc-rs`, which compiles C code, and the root certificates of `webpki-roots`. `solana-rpc-client` is not used: it repeats a rate-limited request by itself, which 7.2 leaves to the SDK |
| `sudoku-bounty` CLI | `clap` with its derive macros; `solana-keypair`, `solana-system-interface`, `solana-message`, `solana-transaction`, `solana-instruction`, `solana-address`, `solana-signature`, `solana-signer`; `ureq`, `serde_json`, `getrandom`; for tests `litesvm`, `solana-account`, `solana-clock` | 4.6.10, seen on 2026-12-29; 3.1.2, 3.3.0, 4.6.0, 4.3.0, 3.5.1, 2.8.0, 3.6.0, 3.0.1; 3.6.1, 1.0.157, 0.4.4; 0.18.4, 4.7.0, 3.2.1. All but `clap` are versions the workspace resolves to already. `clap` parses the arguments and writes the help; the second group reads key files and builds the transactions that are not the SDK's, whose few token instructions the CLI encodes by hand; `ureq` asks for the genesis hash, which the SDK's transport does not, and `getrandom` picks a bounty's `id` |
| Web app | `react`, `@tanstack/react-start`, `vite`, `@cloudflare/vite-plugin`, `wrangler`, `tailwindcss` | 19.3.1, 1.170.2, 8.4.5, 1.72.4, 4.177.0, 4.3.5, seen on 2026-12-23. The plugin's 2.x line, 2.2.3, needs the `cf` CLI's own configuration, and Wrangler refuses to deploy what it builds (16) |
| Web app checks | `typescript`, `vitest`, `@biomejs/biome` | 7.1.2, 5.1.2, 2.6.12, seen on 2026-12-23 |

## 5. On-chain program

### 5.1 Accounts

The program owns four account types: the two below and, in proof mode, the winner record and the proof upload of 15.10. All are program derived addresses (PDAs), so nobody holds a key for them and their addresses can be computed from known inputs.

- **Layout.** All multi-byte integers are little-endian and stored as byte arrays, so every struct has alignment 1 and no padding.
- **Access.** Accounts are read in place, without deserialization, through Pinocchio's borrow-checked accessors. The data length is checked before any cast. Each `unsafe` block carries a written argument for why it is sound.

#### Bounty

Seeds: `["bounty", creator, id]`, where `id` is a `u64` chosen by the client (the SDK picks it at random).

| Field | Size | Meaning |
| --- | --- | --- |
| `discriminator` | 1 | `1` for a Bounty |
| `version` | 1 | layout version, `1` |
| `bump` | 1 | canonical PDA bump, stored so later checks are cheap |
| `asset` | 1 | `0` SOL, `1` SPL Token, `2` Token-2022 |
| `box_side` | 1 | 2, 3 or 4; the board side is `box_side` squared |
| `max_winners` | 1 | N, from 1 to 32 |
| `winners_len` | 1 | entries used in `winners` |
| `claimed` | 1 | prizes paid so far |
| `refunded` | 1 | `1` once the unwon prizes have gone back to the creator |
| `mode` | 1 | admission method: `0` commit-reveal, `1` proof mode (15). Other values are reserved |
| `scheme` | 2 | `u16`, the id of the one proof scheme a proof-mode bounty accepts (15.2); `0` in commit-reveal mode |
| `creator` | 32 | who funded it and who gets unwon prizes back |
| `mint` | 32 | token mint; all zeros for SOL |
| `vault` | 32 | token account holding the pool; all zeros for SOL |
| `id` | 8 | the seed value |
| `prize_per_winner` | 8 | `u64`, in base units of the asset |
| `created_slot` | 8 | slot of creation; ties submissions to this bounty instance |
| `commit_deadline` | 8 | `i64` Unix time; commits are accepted before it; `0` in proof mode |
| `reveal_deadline` | 8 | `i64` Unix time; reveals are accepted before it; in proof mode the expiry, before which proofs are accepted |
| `commit_count` | 4 | next sequence number to hand out; stays `0` in proof mode |
| `winners` | 128 | up to 32 sequence numbers (`u32`), sorted ascending; all zero in proof mode, where each winner has a record (15.10) |
| `cells` | 256 | the givens in row-major order, `0` for empty; unused tail is zero |

Total: 536 bytes, the same for every bounty.

- **Rent.** The creator pays the rent deposit and gets it back when the bounty closes.
- **SOL custody.** For a SOL bounty the prize lamports sit in this account, on top of the rent deposit.

#### Submission

Seeds: `["submission", bounty, solver]`. One per solver per bounty.

| Field | Size | Meaning |
| --- | --- | --- |
| `discriminator` | 1 | `2` for a Submission |
| `version` | 1 | layout version, `1` |
| `bump` | 1 | canonical PDA bump |
| `state` | 1 | `1` Committed, `2` Verified |
| `bounty` | 32 | the bounty it belongs to |
| `solver` | 32 | who committed |
| `commitment` | 32 | the hash defined in 5.5 |
| `seq` | 4 | sequence number assigned at commit |
| `bounty_created_slot` | 8 | copy of the bounty's `created_slot` at commit time |

Total: 112 bytes.

- **Rent.** The solver pays the rent deposit and gets it back when the submission closes, which happens automatically on claim.

#### Token vault

For a token bounty the pool sits in the associated token account of the Bounty PDA for that mint. Its authority is the Bounty PDA, so only the program can move the tokens. Its address is stored in the Bounty at creation and compared on every later use. The creator pays its rent and gets it back at close.

### 5.2 Constants

| Constant | Value | Purpose |
| --- | --- | --- |
| `MAX_WINNERS` | 32 | bounds the winners list |
| `MIN_COMMIT_WINDOW` | 60 s | `commit_deadline` is at least this far after creation |
| `REVEAL_GAP` | 60 s | reveals open this long after `commit_deadline` |
| `MIN_REVEAL_WINDOW` | 1 hour | reveals stay open at least this long |
| `MIN_PROOF_WINDOW` | 1 hour | in proof mode, `reveal_deadline` is at least this far after creation (15.10) |
| `MAX_SCHEDULE` | 365 days | `reveal_deadline` is at most this far after creation, in both modes |

- **Why a gap.** Commits must be firmly closed before any solution can usefully be sent (6, row 3).
- **Why an hour.** Solvers have to come back to reveal, and a short window is easy to crowd out (6, row 20).
- **Devnet runs stay short.** A bounty whose first N committers all reveal and are paid can close at once, so the devnet scenario takes a few minutes. The slower paths are tested with a moved clock.

The values are an open question (13.6).

### 5.3 Instructions

Each instruction starts with a 1-byte discriminator. Arguments follow in a fixed little-endian layout. A variable-length byte argument carries a `u32` length prefix, so the IDL can describe it as `bytes`. Bytes after the last argument are an error.

| Discriminator | Instruction |
| --- | --- |
| 0 | `create_bounty_sol` |
| 1 | `create_bounty_token` |
| 2 | `commit` |
| 3 | `reveal` |
| 4 | `claim_sol` |
| 5 | `claim_token` |
| 6 | `close_bounty_sol` |
| 7 | `close_bounty_token` |
| 8 | `close_submission` |
| 9 | `submit_proof_sol` (15.10) |
| 10 | `submit_proof_token` (15.10) |
| 11 | `close_winner_record` (15.10) |
| 12 | `resize_proof_upload` (15.10) |
| 13 | `write_proof_upload` (15.10) |
| 14 | `close_proof_upload` (15.10) |
| 15 | `submit_uploaded_proof_sol` (15.10) |
| 16 | `submit_uploaded_proof_token` (15.10) |

#### Rules for every instruction

- **Existence.** A Bounty, Submission, WinnerRecord or ProofUpload "exists" when the account is owned by this program and has the expected discriminator. Lamports sitting at an address do not make an account exist. An existing account whose `version` is not 1 is an error, never treated as absent.
- **Accounts that may be absent.** The bounty and the vault in `create_bounty_*`; the submission in `commit`; the bounty in `close_submission` and in `close_winner_record`; the winner record in `submit_proof_*` and `submit_uploaded_proof_*`; the bounty and the upload in `resize_proof_upload`. Everywhere else the account must exist.
- **PDA checks.**
  - A Bounty address is checked against `(creator, id)`.
  - A Submission address is checked against `(bounty, solver)`. The solver is the signer in `commit`, `reveal` and `close_submission`, and the payee account in `claim`. It is never taken from the fields stored in the account.
  - A WinnerRecord address is checked against `(bounty, solver)`, where the solver is always the signer (15.10).
  - A ProofUpload address is checked against `(bounty, solver)` in the same way (15.10).
  - The program computes the canonical bump at creation and stores it. A bump is never accepted from the client.
- **Flags.** Signer and writable flags are checked on every account that needs them.
- **Program ids.** The System, token and Associated Token Account program ids are checked before any cross-program call.
- **Asset.** The `*_sol` instructions require `asset == 0`. The `*_token` instructions require the token program passed in to match `asset`, the mint to equal `bounty.mint`, and the vault to equal `bounty.vault`.
- **Mode.** `commit`, `reveal` and `claim_*` require `bounty.mode == 0`. So does the last case of `close_submission`, the only one that reads the Bounty's winners list. `submit_proof_*` and `submit_uploaded_proof_*` require `mode == 1`. The three instructions of a proof upload do not read a Bounty. `close_bounty_*` asks the bounty's admission method whether its winners list is final. A mode that an instruction does not serve, or that the program does not know, fails with `UnsupportedMode`, so an instruction of one mode can never act on a bounty of the other.
- **Distinct accounts.** Where an instruction takes two accounts of the same kind they must differ. A destination token account is never the vault.
- **Arithmetic.** All arithmetic is checked, except the field arithmetic inside the PLONK and STARK verifiers, where the check costs too much and a bound shows that no product or sum overflows: for PLONK's scalars it is beside the code, in `scalar.rs`, and for the STARK in 15.17.

Below, **s** marks a signer and **w** a writable account. "Now" is `Clock.unix_timestamp`.

#### `create_bounty_sol` and `create_bounty_token`

Arguments: `id`, `box_side`, `max_winners`, `mode`, `scheme`, `prize_per_winner`, `commit_deadline`, `reveal_deadline`, `cells` (bytes).

| Variant | Accounts |
| --- | --- |
| `create_bounty_sol` | creator (s, w), bounty (w), System Program |
| `create_bounty_token` | creator (s, w), bounty (w), mint, creator token account (w), vault (w), token program, Associated Token Account program, System Program |

Checks:

- `mode` is 0 or 1, and with `mode` 0 `scheme` is zero. Any other value fails with `UnsupportedMode`. With `mode` 1 the checks on the scheme and the schedule are those of 15.10; all other checks and all effects are the same in both modes.
- `box_side` is 2, 3 or 4, and `cells` has exactly `box_side^4` bytes.
- The givens are well-formed (5.5).
- `max_winners` is between 1 and 32, and `prize_per_winner` is above zero.
- `prize_per_winner * max_winners` does not overflow.
- With `mode` 0, the schedule respects 5.2: `commit_deadline >= now + MIN_COMMIT_WINDOW`, `reveal_deadline >= commit_deadline + REVEAL_GAP + MIN_REVEAL_WINDOW`, and `reveal_deadline <= now + MAX_SCHEDULE`.
- The bounty address is the PDA for `(creator, id)`, and no Bounty exists there.
- Token variant: the token program is SPL Token or Token-2022, it owns the mint, and the mint passes the rules in 5.6.

Effects, in this order, within one atomic instruction:

- Create the Bounty account. If lamports already sit at the address, top up to the rent deposit, then allocate and assign.
- Write the state, with `created_slot` set to the current slot, so that the deposit routines can check the bounty's asset.
- SOL variant: transfer `prize_per_winner * max_winners` lamports from the creator into the Bounty account.
- Token variant: create the vault with the idempotent create instruction; its address is the one stored in the state. Transfer the total from the creator's token account with `TransferChecked`. The vault balance must have grown by exactly the total.

#### `commit`

Arguments: `commitment` (32 bytes).

Accounts: solver (s, w), bounty (w), submission (w), System Program.

Checks:

- Now is before `commit_deadline`.
- The submission address is the PDA for `(bounty, signer)`.

Effects:

- If no Submission exists at the address, create it the same way as the Bounty, tolerating lamports already there. Otherwise overwrite it.
- Set `commitment`, `state = Committed`, `seq = bounty.commit_count`, and `bounty_created_slot`.
- Increment `bounty.commit_count`.

Committing again replaces the earlier commitment and takes a new, later sequence number.

#### `reveal`

Arguments: `solution` (bytes).

Accounts: solver (s), bounty (w), submission (w).

Checks, cheapest first:

- Now is at or after `commit_deadline + REVEAL_GAP` and before `reveal_deadline`, and the unwon prizes have not been refunded (`RevealClosed`). The refund runs only from `reveal_deadline`, so the second condition matters only if the clock ever went back (6, Clock).
- The submission is the PDA for `(bounty, signer)`, is `Committed`, and its `bounty_created_slot` equals the bounty's `created_slot`.
- The submission can still win: the winners list is not full, or its `seq` is lower than the highest one in the list.
- The solution has exactly `n * n` bytes.
- The hash of the solution equals the stored commitment (5.5).
- The solution is valid for the board (5.5).

Effects:

- Set `state = Verified`.
- Insert `seq` into `winners`, keeping the list sorted. If the list then holds more than `max_winners` entries, drop the highest.

`reveal` moves no funds, so it is the same for every asset.

#### `claim_sol` and `claim_token`

No arguments. Anyone may send a claim; the prize can only go to the submission's solver.

| Variant | Accounts |
| --- | --- |
| `claim_sol` | solver (w), bounty (w), submission (w) |
| `claim_token` | solver (w), bounty (w), submission (w), mint, vault (w), solver token account (w), token program |

Checks:

- The submission is the PDA for `(bounty, solver account)`, is `Verified`, and matches the bounty's `created_slot`.
- Its `seq` is in `winners`.
- Either now is at or after `reveal_deadline`, or `seq < max_winners`. The second case is explained in 5.4.
- Token variant: the destination token account's authority is the solver. If the solver did not sign the transaction, the destination must also be the solver's associated token account for the mint. Either one failing gives `DestinationNotOwned`. `TransferChecked` itself enforces that the destination holds the same mint.

Effects:

- Pay `prize_per_winner` to the solver. SOL moves by debiting the Bounty account directly. Tokens move with `TransferChecked`, signed with the Bounty PDA's seeds.
- Increment `bounty.claimed`.
- Close the Submission account and return its rent to the solver. This is what prevents a second claim.

#### `close_bounty_sol` and `close_bounty_token`

No arguments.

| Variant | Accounts |
| --- | --- |
| `close_bounty_sol` | creator (s, w), bounty (w) |
| `close_bounty_token` | creator (s, w), bounty (w), mint, vault (w), creator token account (w), token program |

Checks:

- The signer is `bounty.creator`.
- The winners list is final, in both modes: either now is at or after `reveal_deadline`, or `claimed == max_winners`.
- Token variant: the destination token account is not the vault. When a transfer to it is made, it must also be a token account of the bounty's token program whose authority is the creator. That part is checked only then, like the mint read below.

Effects, in two stages:

1. **Refund.** If `refunded` is not set, pay `(max_winners - winners_len) * prize_per_winner` to the creator and set `refunded`.
2. **Close.** If `claimed == winners_len`, send any token balance left in the vault to the creator (skipped when it is zero), close the vault, and close the Bounty account, returning all lamports to the creator. Otherwise leave the accounts open.

A transfer of zero is skipped in both stages, and the vault balance is read after the refund, never before. The token variant reads the mint account, for its decimals, only when a transfer is made; otherwise it only compares the mint's address with `bounty.mint`. So when nothing is left to transfer, the close works even after the issuer has closed the mint and the creator has closed their token account, when no associated token account can be created for that mint any more.

Prizes that have been won never return to the creator. If winners are still unpaid, the creator can pay them with `claim` and call `close_bounty` again.

#### `close_submission`

No arguments.

Accounts: solver (s, w), submission (w), bounty.

Lets a solver recover the rent of a submission that will never be paid.

Checks:

- The submission is the PDA for `(submission.bounty, signer)`.
- The bounty account passed in is at the address stored in `submission.bounty`.
- One of these holds:
  - the submission is `Committed`;
  - no Bounty exists at that address, or its `created_slot` differs from the submission's;
  - the submission is `Verified`, the Bounty's `mode` is 0, its `created_slot` matches, and `seq` is not in `winners`.

A submission that is in `winners` leaves only through `claim`.

### 5.4 Lifecycle

This section describes commit-reveal. The lifecycle of a proof-mode bounty is in 15.10.

```mermaid
stateDiagram-v2
  [*] --> CommitPhase: create_bounty
  CommitPhase --> RevealPhase: commit_deadline plus gap
  RevealPhase --> Closed: all N prizes paid
  RevealPhase --> Settlement: reveal_deadline
  Settlement --> Closed: unwon prizes refunded and every winner paid
  Closed --> [*]
```

Phases are derived from the clock and the two deadlines; no instruction moves a bounty between them.

| Action | When it is allowed |
| --- | --- |
| `commit` | before `commit_deadline` |
| `reveal` | from `commit_deadline + REVEAL_GAP` until `reveal_deadline` |
| `claim`, sequence number below N | any time after that submission's reveal |
| `claim`, other winners | from `reveal_deadline` |
| `close_bounty`, refund of unwon prizes | from `reveal_deadline`, or as soon as all N prizes are paid |
| `close_bounty`, closing the accounts | under the same time condition as the refund, and only once every winner is paid |

```mermaid
sequenceDiagram
  participant S as Solver
  participant P as Program
  Note over S,P: Commit phase
  S->>P: commit(hash of bounty, solver, solution)
  P-->>S: sequence number
  Note over S,P: Reveal phase
  S->>P: reveal(solution)
  P->>P: check hash, check sudoku rules, update winners
  S->>P: claim
  P-->>S: prize, plus submission rent
```

**Who wins.** The winners are the N verified submissions with the lowest sequence numbers. A sequence number is the order in which commit transactions landed. This is how the spec reads "the first N solvers".

**Why some winners can be paid at once.** A submission with `seq < N` has at most `seq` submissions ahead of it, which is fewer than N. It can never be pushed out of the winners list, so paying it right after its reveal is safe. The SDK sends `reveal` and `claim` in one transaction in that case. Any other winner might still be displaced by a lower sequence number until reveals stop, so it waits for `reveal_deadline`.

**Closing after the Nth winner.** If all N prizes are paid before `reveal_deadline`, every one of them went to a sequence number below N. No other submission can enter the list, so the bounty can close at that point.

**No winners, or fewer than N.** From `reveal_deadline` the creator takes back the prizes nobody won. Prizes that were won stay until they are paid.

### 5.5 Board, verification and commitment

- **Sizes.** 4x4, 9x9 and 16x16. The board side is `n = box_side^2`.
- **Encoding.** One byte per cell, row by row. In the givens, `0` means empty. In a solution every cell is from 1 to n.
- **Solution check.** The solution has `n * n` cells; it equals the givens wherever they are filled; every row, every column and every box contains each value from 1 to n exactly once. The check uses one bitmask per row, column and box.
- **Givens check at creation.** Every value is from 0 to n, and no filled value repeats in a row, column or box.
- **No solvability check.** The program does not check that a puzzle can be solved or has only one solution. That would mean solving it on-chain. Any valid solution wins. An unsolvable puzzle locks only the creator's own money until `reveal_deadline`.
- **Commitment.** `SHA-256("sudoku-bounty/commit/v1" || bounty address || solver address || solution bytes)`.
  - The solver address stops anyone from reusing another solver's commitment.
  - The bounty address stops reuse across bounties.
  - There is no salt. Guessing a solution from a commitment is the same work as solving the puzzle.

`sudoku-core` holds these checks as plain `no_std` Rust, shared by the program and the Rust SDK. The TypeScript SDK has its own port, tested against the same vectors.

### 5.6 Token handling

**Three assets, two paths.**

- **SOL** is held as lamports in the Bounty account and paid by direct debit. No token program is involved.
- **SPL Token and Token-2022** share one code path, generic over the token program. Every transfer uses `TransferChecked` with the mint's decimals.

**Amounts.** The instruction takes `prize_per_winner` and `max_winners`, and the deposit is their product. An equal split is exact by construction and there is no remainder to assign. The SDKs also accept a total and report how it rounds.

**Mint rules.**

- The mint is owned by SPL Token or Token-2022.
- A Token-2022 mint may carry only extensions on the allowlist below. The program checks the account-type byte, reads the extension list to its end, and rejects any entry it does not recognize. Extensions added to Token-2022 in the future are therefore rejected until someone reviews them.
- An extension is judged by its presence, not its settings. A mint with a zero fee or an unset hook program is still rejected (13.4).
- The vault, whether created now or found already at its address, must look like a fresh associated token account: exactly 165 bytes under SPL Token; under Token-2022 no account extension other than `ImmutableOwner`. Otherwise creation fails with `InvalidVault`. This stops a vault created for an earlier mint at the same address, for example one marked non-transferable, from being reused.
- After the deposit, the vault balance must have grown by exactly the total.
- Extensions are checked at creation only. This relies on Token-2022 refusing to add a rejected extension to a mint that is already initialized. Token-2022 is upgradeable, so this is reviewed with each Token-2022 upgrade (14.2).

The escrow makes three promises: the vault holds exactly the deposited amount, only the program can move it, and transfers out of it work. An extension is rejected if it lets someone break one of them.

| Mint extension | What it does | Decision |
| --- | --- | --- |
| `TransferFeeConfig` | Takes a cut of every transfer; the rate can change | Rejected: winners would receive less than the stated prize |
| `TransferHook` | Calls an issuer-chosen program on every transfer | Rejected: outside code in the payout path can block claims |
| `PermanentDelegate` | An address that can move or burn tokens in any account | Rejected: it can empty the vault |
| `NonTransferable` | Tokens cannot be transferred | Rejected: nothing can be deposited or paid |
| `DefaultAccountState` | New token accounts can start frozen | Rejected: a winner's new account may be unable to receive |
| `Pausable` | The issuer can pause all transfers | Rejected: a pause can hold up every payout |
| `ConfidentialTransferMint`, `ConfidentialTransferFeeConfig`, `ConfidentialMintBurn` | Encrypted balances and amounts | Rejected in v1: not a theft risk, but they add balance states this design does not handle |
| `PermissionedBurn` | Burning needs an authority's approval | Rejected until reviewed (13.10) |
| `MintCloseAuthority` | The mint can be closed when supply is zero | Allowed: supply is not zero while the vault holds tokens. The mint can be closed while the vault is empty, before the deposit or after the last payout. The vault check above covers the first case; for the second, the final close reads the mint and checks the creator's token account only when it transfers tokens. A mint closed after the last payout can be re-created at the same address with other settings, such as a freeze authority, and then block the final close (14.1). The SDK and the app flag a mint with a close authority |
| `InterestBearingConfig`, `ScaledUiAmount` | Change the displayed amount only | Allowed: raw amounts are unchanged |
| `MetadataPointer`, `TokenMetadata`, `GroupPointer`, `TokenGroup`, `GroupMemberPointer`, `TokenGroupMember` | Descriptive data | Allowed: no effect on transfers |

**Freeze authority.** This is not an extension; any mint under either program can have one, and it can freeze the vault or a winner's account. Mints with a freeze authority are accepted, because USDC and USDT have one. The SDK and the app flag it. Where this line sits is an open question (13.3).

**Destination accounts.** A prize goes only to a token account whose authority is the solver. When someone else sends the claim, it must be the solver's associated token account, so a third party cannot pick an account the solver does not watch. A refund goes only to a token account whose authority is the creator. The SDK creates the associated token account first if it is missing. The one case where it cannot is a final close after the mint has been closed; that close transfers nothing and does not check the account (5.3).

### 5.7 Errors

The program returns distinct error codes, mapped to typed errors in both SDKs. The main ones:

| Group | Errors |
| --- | --- |
| Accounts | `UnsupportedVersion`, `UnsupportedMode` |
| Creation | `InvalidBoard`, `InvalidGivens`, `InvalidWinnerCount`, `InvalidPrize`, `InvalidSchedule`, `AmountOverflow` |
| Tokens | `WrongAsset`, `UnsupportedTokenProgram`, `UnsupportedMintExtension`, `VaultMismatch`, `InvalidVault`, `DepositMismatch`, `DestinationNotOwned` |
| Phase | `CommitClosed`, `RevealNotOpen`, `RevealClosed`, `ClaimNotOpen`, `CloseNotAllowed` |
| Submission | `CommitmentMismatch`, `InvalidSolution`, `AlreadyVerified`, `StaleSubmission`, `NotAWinner` |
| Proof mode (15.10, 15.11) | `UnsupportedScheme`, `BountyExpired`, `BountyFull`, `AlreadyWon`, `InvalidProofLength`, `InvalidProofPoint`, `InvalidProof`, `InvalidVerifyingKey`, `UploadOutOfBounds` |
| Checks without a specific standard error | `AccountNotWritable`, `InvalidAccountSize`, `InvalidSolutionLength`, `NotVerified`, `BountyMismatch`, `DuplicateAccounts`, `MintMismatch` |

Custom error codes start at 6000, so they cannot be confused with the custom codes of the System and token programs, which surface through cross-program calls in the same form. The codes, which never change meaning once deployed:

| Code | Error | Code | Error | Code | Error |
| --- | --- | --- | --- | --- | --- |
| 6000 | `UnsupportedVersion` | 6011 | `VaultMismatch` | 6022 | `StaleSubmission` |
| 6001 | `UnsupportedMode` | 6012 | `DepositMismatch` | 6023 | `NotAWinner` |
| 6002 | `InvalidBoard` | 6013 | `DestinationNotOwned` | 6024 | `AccountNotWritable` |
| 6003 | `InvalidGivens` | 6014 | `CommitClosed` | 6025 | `InvalidAccountSize` |
| 6004 | `InvalidWinnerCount` | 6015 | `RevealNotOpen` | 6026 | `InvalidSolutionLength` |
| 6005 | `InvalidPrize` | 6016 | `RevealClosed` | 6027 | `NotVerified` |
| 6006 | `InvalidSchedule` | 6017 | `ClaimNotOpen` | 6028 | `BountyMismatch` |
| 6007 | `AmountOverflow` | 6018 | `CloseNotAllowed` | 6029 | `DuplicateAccounts` |
| 6008 | `WrongAsset` | 6019 | `CommitmentMismatch` | 6030 | `MintMismatch` |
| 6009 | `UnsupportedTokenProgram` | 6020 | `InvalidSolution` | | |
| 6010 | `UnsupportedMintExtension` | 6021 | `AlreadyVerified` | 6031 | `InvalidVault` |
| 6032 | `UnsupportedScheme` | 6033 | `BountyExpired` | 6034 | `BountyFull` |
| 6035 | `AlreadyWon` | 6036 | `InvalidProofLength` | 6037 | `InvalidProofPoint` |
| 6038 | `InvalidProof` | 6039 | `InvalidVerifyingKey` | 6040 | `UploadOutOfBounds` |

Checks that a standard error describes exactly use it, for example a missing signature (`MissingRequiredSignature`) or a wrong program id (`IncorrectProgramId`).

### 5.8 Compute and transaction size

Both are measured, with Mollusk's compute-unit bencher and with tests on the largest transactions, and the results are recorded in the repo.

- **Compute.** The costs are measured for each board size, with an empty and with a full winners list, and for token instructions with SPL Token, with Token-2022, and with a Token-2022 mint that carries every allowed extension. The target is that every instruction, including `reveal` on a 16x16 board, stays well under the default 200,000 units per instruction. The same target holds for `submit_proof_*` with a Groth16 scheme: from about 90,000 units for a 4x4 board paid in SOL to 137,000 for a 16x16 board paid in a Token-2022 mint with every allowed extension. It does not hold for the PLONK scheme, whose instruction costs up to about 417,000 (15.16), nor for the STARK scheme, whose verifier alone costs about 358,000 in the prototype (15.17). The SDK still sets an explicit limit and a priority fee (7.2).
- **Size.** Every transaction must fit the 1,232-byte limit. The largest are creating a 16x16 token bounty, and `reveal` with `claim_token` and token-account creation on a 16x16 board. Each carries 256 bytes of board data and is estimated to fit. The transactions that write a proof upload are filled up to the limit by the client (15.17).

## 6. Threat model

The assumption from the brief: mainnet, real money, every participant acts in their own interest. Each row gets at least one test that attempts the attack, except rows 29, 30, 32 and 38. Row 32 is accepted and listed in 14.1. Row 31 is tested in the SDKs. Of the others, row 29 is checked by review of the CI configuration and by an app test of the response headers, and row 30 by app tests that the demo key cannot be exported and is offered only on devnet (9). Row 38 is checked by the test that looks for test keys in a build (15.6). Rows 33 to 47 are about proof mode.

| # | Attack | Defense |
| --- | --- | --- |
| 1 | Copy a solution from a landed reveal | Commits close at `commit_deadline`; reveals open only after the gap |
| 2 | Front-run a reveal that is still in flight | Same: a copied solution has no commitment to match |
| 3 | Catch a solution from a reveal sent too early, then commit | The gap means a reveal sent after `commit_deadline` by the chain's clock is harmless even if rejected. The SDK sends a reveal only once the chain's own clock, read at finalized commitment, has passed the opening time. A solver who reveals before commits close with another client has published the solution; the program cannot undo that |
| 4 | Reuse another solver's commitment | The commitment includes the solver's address |
| 5 | Reuse a commitment on another bounty | The commitment includes the bounty's address |
| 6 | Post junk commits to take low sequence numbers | Only verified submissions are ranked. Honest winners with higher numbers are paid from `reveal_deadline` on; won prizes never return to the creator. Re-committing is cheap: one transaction of about 24 `commit` instructions moves the counter by 24 for one signature fee, so anyone can push later solvers past N for a few thousand lamports and make every winner wait for `reveal_deadline` (14.1) |
| 7 | Outbid others at reveal time to win | Ranking uses commit order, so reveal order earns nothing |
| 8 | Claim twice | The submission is closed on claim, and commits are closed by then |
| 9 | Close another solver's submission to remove a rival | The submission must be the PDA of the signer |
| 10 | Pass a fake bounty, someone else's submission, a fake mint or a fake token program | Owner, discriminator, PDA, mint and program-id checks on every account |
| 11 | Pass a different token account as the vault | The vault must equal the address stored at creation |
| 12 | Use the SOL instructions on a token bounty, or the reverse | The `asset` check |
| 13 | Pass a Submission where a Bounty is expected, or the reverse | Discriminator byte |
| 14 | Re-initialize a live bounty | Creation requires that no Bounty exists at the address |
| 15 | Close a bounty, re-create it at the same address, and use a leftover submission | `bounty_created_slot` must equal the bounty's `created_slot`. Two instances cannot share a slot: commits end before `commit_deadline`, closing starts after it, and the clock is constant within a slot |
| 16 | Block creation or a commit by sending lamports to the address first, or by pre-creating the vault | Bounty and Submission creation tolerate a pre-funded address; the vault uses the idempotent create. A pre-created vault that carries a stale account extension is refused (5.6) |
| 17 | Use a mint that taxes, hooks, seizes or blocks transfers | Extension allowlist and the deposit-delta check |
| 18 | Overflow the total, a counter or the winners list | Checked arithmetic; fixed bounds on N and the list |
| 19 | Creator withdraws early, cancels, or takes back prizes that were won | No cancel exists. The refund covers only unwon prizes and only once the winners list is final |
| 20 | Crowd the Bounty account during the reveal phase so reveals do not land. Solana caps the compute spent on one writable account per block, and any transaction can name the account | Reveal window of at least an hour. The SDK sets a tight compute limit and a priority fee, resends, and signs again with a higher fee, up to the cap of 7.2, until the deadline. Payouts carry no deadline. A residual risk remains (12.4). In proof mode the same attack runs until the expiry, and the creator gains from it, because a win and its payout are one transaction: the expiry is at least an hour away, and the SDKs send `submit_proof_*` by the same rules of 7.2 |
| 21 | A malicious front end redirects a payout | The destination's authority must be the solver, or the creator for a refund |
| 22 | Drain the SOL bounty below its rent deposit | Payouts and the refund are exact multiples of the prize, at most N in total; only the final close takes the rest |
| 23 | Whoever holds the upgrade authority replaces the program | Devnet: one developer key, stated openly. Mainnet: multisig or no authority (14.2) |
| 24 | Take the refund of unwon prizes twice | The `refunded` flag |
| 25 | Take the refund before the winners list is final | The refund runs only from `reveal_deadline`, or once all N prizes are paid, when the list can no longer change |
| 26 | Send someone else's claim into a token account they do not watch | A claim not signed by the solver pays only their associated token account |
| 27 | Create a bounty in an admission mode the program does not implement, or use an instruction of one mode on a bounty of the other | Creation rejects an unknown `mode`, and a non-zero `scheme` with `mode` 0. `commit`, `reveal`, `claim_*` and the last case of `close_submission` require `mode == 0`, `submit_proof_*` and `submit_uploaded_proof_*` require `mode == 1`, and `close_bounty_*` fails for any mode the program does not implement |
| 28 | A winner makes their associated token account unpayable by others: required memos on Token-2022, or a new owner set on an SPL Token account, so that the bounty's accounts stay open | Not a theft: the winner can still claim with their own signature to another account they own, and the refund of unwon prizes is unaffected. Only the rent of the Bounty and the vault stays locked (14.1). An account with required memos cannot receive any payout from this program, signed or not, because the program sends no memo; the SDK checks the destination before sending |
| 29 | Serve a malicious web app, through a leaked Cloudflare token, a malicious push to a deploying branch or a compromised dependency. It reads a solution during the commit phase and commits it first from another wallet, or reveals it early | The token is limited to editing Workers on one account, and is a secret of a GitHub environment that only the deploying branches can use. The app is deployed only by CI, after every check. Dependencies are pinned in the lockfile. A content security policy limits where the page loads scripts from and what it connects to (8); it does not stop a compromised dependency, which is served as the app's own file. A user who types a solution into a web app trusts that app (14.1) |
| 30 | A script in the page signs with the devnet demo key, or SOL is sent to its address on another cluster | The app offers the key only when the RPC endpoint's genesis hash is devnet's, and the banner and the wallet menu say to fund it only from the devnet faucet. The app checks each transaction before its own signer uses the key (8), which catches the app's own mistakes and not a script in the origin: that can take the key from IndexedDB and sign directly. The key is non-extractable, so its secret cannot be copied out, but any script running in the app's origin, including a compromised dependency or an extension with page access, can sign with it. The content security policy limits injected scripts (8). A script that runs once can also put a key of its own in the stored key's place, and then controls that address from anywhere; the app cannot tell the two apart. What is at stake is what its address holds, on any cluster (14.1) |
| 31 | A wallet, or a script posing as one, adds an instruction that spends the SOL of a separate fee payer | The SDK has the wallet sign first and compares what it returns. If anything but the wallet's signature changed, the fee payer does not sign and nothing is sent (7.2). In the Rust SDK a signer cannot change the transaction: its signature is checked against the message that was built, the wallet's before the fee payer is asked (7.3) |
| 32 | An RPC endpoint lies about the clock or the bounty, so that a client reveals while commits are open. The endpoint commits the solution first and withholds the solver's own transactions | Accepted. The clients trust their endpoint for the clock, the accounts and the statuses (14.1). Where a payout goes does not depend on it: the clients derive the destinations and the program checks them |
| 33 | Copy a proof from another solver's transaction and send it first from another wallet | The wallet is a public input that the program takes from the signer (15.3), so the copy does not verify. Proofs of one solution that share their randomness would let anyone compute one for a further wallet, so the prover never repeats it across statements (15.12) |
| 34 | Use a proof made for other givens, such as an easier puzzle | The givens are public inputs that the program takes from the Bounty (15.3). On another bounty with the same givens, only the same wallet can use the proof again, and that wallet does know the solution |
| 35 | Take several slots with one wallet, by sending a proof twice or a re-randomized copy of it | The winner record, one per wallet and bounty instance (15.10) |
| 36 | Remove the winner record and win again | `close_winner_record` refuses while the bounty instance of the record exists |
| 37 | Prove a false statement through a rule missing from the circuit | One adversarial-witness test per rule and board size, and a cross-check with `sudoku-core` (15.13). An audit before mainnet (14.2) |
| 38 | Forge proofs with the secrets of the setup | Keys from a one-party setup are compiled only into the devnet build and carry a marker that a test looks for (15.6). A build without them accepts no scheme. Before mainnet, a ceremony (14.2) |
| 39 | Send points that are off the curve, outside the subgroup, at infinity or written in two ways | Each case is refused before the pairing check (15.11, 15.16) |
| 40 | Create a bounty whose scheme or key accepts anything, and win it back | Verifiers and keys are compiled in, and creation accepts only a scheme this build verifies for the board size (15.2) |
| 41 | Submit after expiry, after the refund or after the Nth winner | `BountyExpired` and `BountyFull`, checked before anything else about the solver (15.10) |
| 42 | Close a proof-mode bounty after its Nth winner, re-create it at the same address, and use a leftover winner record | The record holds `bounty_created_slot`. All of it within one slot is possible for a creator who has N winners at hand; the record then keeps its own wallet from winning the second instance, and nothing else changes |
| 43 | Forge a PLONK proof through a value that a challenge does not cover, the two opening proofs in the last one above all | The list of what each challenge hashes (15.16). Once the scheme is built: every challenge that gnark has compared with gnark's, and a forgery that works when `W` or `W'` is left out |
| 44 | Write into another solver's proof upload, shrink or close it, or have it paid out to oneself | Every instruction that takes an upload derives its address from the signer (15.10). A proof read from one's own upload is still bound to the signer's wallet (row 33) |
| 45 | Change an uploaded proof between its check and the payout | There is no such moment: one instruction verifies and pays (15.10) |
| 46 | Block an upload by sending lamports to its address first | Its creation tolerates them, as that of the other accounts does (row 16) |
| 47 | Forge a STARK proof: invent the values opened at the random point, commit to columns of a degree that is too high, choose values after the challenges are known, or open rows that were never committed | The checks and the transcript of 15.17. A prover that cheats tries each of these, and each has a test in which the check that stops it is removed and the forgery is accepted |

**Clock.** Deadlines use `Clock.unix_timestamp`, a stake-weighted median of validator vote times, bounded against drift. Treat deadlines as accurate to seconds, not exact. The design assumes this value never decreases from one block to the next (12.7).

**Not defended.** These are stated as limitations in 14.1:

- One person with N wallets can take all N prizes. In proof mode one solution is enough for N proofs, sent at once.
- A creator who knows the solution can win their own bounty.
- A proof that is uploaded can be seen coming, and overtaken by anyone who already knows the solution.
- Solvers can share a solution off-chain during the commit phase.
- The same puzzle can be posted in two bounties. A reveal in the one that opens first publishes the solution while the other still accepts commits.
- A token issuer with a freeze authority can freeze the vault or a winner's account.

## 7. SDKs

### 7.1 Layers

1. **IDL.** Extracted from the program's Shank annotations and converted to a Codama IDL.
2. **Generated clients.** Codama renders a TypeScript client for Solana Kit and a Rust client. They are committed, and CI fails if regeneration changes them. The Rust client has no Anchor traits, because the program does not use Anchor. The renderer also writes RPC fetch functions behind a `fetch` feature. The crate does not declare that feature, so they are never compiled: the Rust SDK reads accounts through its own transport (7.3). Decoding an account checks nothing but that enough bytes are there, so the SDK checks the owner, the length, the discriminator, the version and the mode.
3. **Domain SDKs.** Hand-written, one per language, built on the generated clients. This is what the web app, the CLI and outside developers use.

### 7.2 Principles

- **Task terms.** Callers say "create a bounty", "commit a solution", "get the status". They never name a PDA, an associated token account or a token program.
- **Asset detection.** The caller passes `SOL` or a mint address. The SDK reads the mint, picks the token program, derives the vault and creates missing token accounts.
- **Early failure.** The SDK validates the board, the schedule and the mint's extensions before sending, so a mistake costs no fee. It also detects a source token account with `CpiGuard` enabled, which would make the deposit fail.
- **Schedule.** A relative schedule is computed before each signature from the chain's clock at confirmed commitment: `commit_deadline = clock + commitFor`, and `reveal_deadline = commit_deadline + REVEAL_GAP + revealFor`. Both SDKs refuse a `commitFor` below 90 seconds, which is `MIN_COMMIT_WINDOW` plus 30 seconds to land, and a `revealFor` below `MIN_REVEAL_WINDOW`. A signed create is no longer resent once the clock is less than `MIN_COMMIT_WINDOW` before its `commit_deadline`. Signing it again recomputes a relative schedule and keeps the bounty's `id`, so a second version could only fail because the Bounty exists.
- **Chain time, not local time.** Phase and countdowns come from the chain's clock. A reveal is sent only after that clock, read at finalized commitment, has passed the opening time. A reveal waiting for that time goes on waiting when reads fail, until it is aborted. A Bounty that exists at confirmed commitment and not yet at finalized is younger than the finalized clock, so by that clock its reveals cannot be open. A reveal that waits reads it again at finalized commitment, for up to the two minutes of Failed reads, because no deadline is known at finalized commitment yet. When it is still not finalized then, and at once when the reveal does not wait, the call fails with `RevealNotOpen`, never as if the Bounty did not exist.
- **Failed reads.** A read that fails, or that a node refuses because of its rate limit or because it has not reached the slot asked for, is repeated with growing pauses of at most 10 seconds, or after the pause the node asks for, at most 60 seconds. For `commit` and `reveal` this goes on until their deadline, judged by the last clock read plus the time since, or an abort. For every other call, and for these two while they have not read the deadline yet, it goes on for up to two minutes. Only then does the call end: with a network error when it sent nothing or everything it sent is known not to have landed, otherwise with `OutcomeUnknown`. A refusal that a repeat cannot change, such as a malformed request, ends it at once. The two minutes count the time spent on failed reads, the wait for an answer that does not come included, added up over the call. A request without an answer after 30 seconds counts as failed, and an abort ends the wait for an answer at once; a transaction whose send got no answer counts as sent.
- **Old answers.** Nodes lag each other. Within a call, every account read and every simulation asks for an answer at or after the highest slot the call has already seen at that commitment or a stronger one, and an older answer counts as a failed read. This holds for the whole call: the reads of a reveal that waited are at or after the slot of the finalized clock that opened reveals, and a claim that follows a reveal starts from the slots the reveal has seen. The slot in which a commit landed is recorded with the stored solution, and a later `commit` decides on a Bounty and a Submission read at or after that slot too. A read of no accounts sends no request, and its empty answer is never old.
- **Landing transactions.** A transaction has landed when its signature reaches confirmed commitment, with or without an error.
  - **Resending.** A signed transaction is resent unchanged until it lands or can no longer land. It can no longer land once the finalized block height is past its last valid block height, and a status query with `searchTransactionHistory`, answered at or after the slot of the first finalized block seen past it, finds no status for it. A failed query proves nothing. This is looked for as long as the transaction is not confirmed, also while a node shows it as processed. Once only the answer to that query is missing, an answer that neither finds nothing at or after that slot nor shows the transaction confirmed or finalized counts as a failed read. When to look for this is judged by the slots of the answers, not by the pauses planned: the finalized block is read again as soon as those slots have moved by the blocks that were left at its last read, or the planned pauses add up to that time, whichever comes first. So pauses for a rate limit, slow requests and late timers are not added to the wait. Resends keep their own schedule while an earlier send is unanswered.
  - **Signing again.** Only then is the action signed again, with a new blockhash and a higher fee. So within one call two versions of an action never both land. For a commit this matters most: a second landing would move the solver to a later sequence number. A commit and a reveal are signed again until their deadline, any other action at most three times in all.
  - **How a call ends.** It resolves at confirmed commitment and still reports finalization. A landed error ends it with that error, and so does a refused signature or a failed simulation, except as said here. A call that stops before the outcome is known, on an abort or a network error, fails with an `OutcomeUnknown` error that carries every signature and its last valid block height. For a create it also carries the bounty's address and its `id`. Calling again without that `id` picks a new one and can fund a second bounty. Calling again with it, while that bounty exists, sends nothing and fails with a typed error that says so and carries the address. If that bounty appears only after the repeated create was signed, the call fails with the same error, which then also carries the signature, the error of the failed transaction and whether it landed.
  - **Simulation.** Only the first send of a signed transaction is simulated; a resend skips it. The first send is waited for up to 5 seconds, and nothing is resent before it has answered or that time is over. From then on it counts as sent, and a failed simulation that arrives later changes nothing, because the transaction may have reached the chain through a resend: only its status or its expiry decides. A node that does not know the blockhash yet, or has not reached the slot asked for, says nothing about the transaction: it is sent again. An answer that the transaction was already processed means that it landed, and its status is looked up.
  - **A claim that fails.** When a reveal sent together with a claim fails in any instruction after the reveal, in the simulation or after landing, the reveal is signed again alone, at once: a second reveal can only fail, so no two versions can both take effect. The call then ends with the outcome of the reveal, a landed `AlreadyVerified` of the other version is not an error, and the result says that the claim is still due.
  - **A limit that is too low.** A transaction that ran out of compute, in the simulation or after landing, is signed again once with twice the limit. The runtime reports this as `ComputationalBudgetExceeded`, or as `ProgramFailedToComplete` when a program's own code runs out, also a token program called by this one; both count. This is one of the transaction's signatures. When a reveal is sent together with a claim and compute runs out after the reveal instruction, the rule above applies instead: the reveal goes alone, and the claim is still due. The two are signed again together only when the reveal instruction itself ran out.
  - **Pending commits.** While a commit for a bounty and solver is pending, the client refuses another one for that pair. The stored solution (below) also records the signature and last valid block height of each commit sent for it, before it is sent. A later `commit`, also after a restart and also of another solution, first waits until every commit recorded for that bounty and solver has landed or can no longer land. Once the outcome of a recorded commit is known, its record is removed from the entry, also when the call that sent it fails, and only the slot of one that landed without error stays.
  - **Revealing again.** Before each signature, `reveal` also reads the Submission at confirmed commitment, at or after the slot of the finalized read that opened reveals; no commit can land after that slot. If it is `Verified` on this bounty instance, an earlier reveal has landed: nothing is revealed again, and the call goes on to a claim that is due. If it is gone, nothing can be revealed any more: nothing is sent, and the result says that the Submission no longer exists because it was paid or closed. This is also the answer when a finalized read at or after the slot of the clock that opened reveals finds no Submission, but the stored solution records a commit that landed without error on this bounty instance. Without such a record, which goes when the solution is deleted (8), the call fails with an error that names both possibilities: no commit was made, or the Submission was paid or closed. After any failure of the reveal instruction itself, in the simulation or after landing, the Submission is read again, and if it is `Verified` on this bounty instance or gone, the call answers in the same way.
  - **Compute limit.** The measured cost (5.8) for the board size, the token program, the mint's extensions and the length of the winners list, plus the search for each address the program derives and any token account created, plus 10%. The winners list can grow between the read and the landing, so the figure is always the one for a list of `max_winners` entries.
  - **Priority fee.** The price per compute unit starts 10% above the 75th percentile of the recent fees for the Bounty account, at least 1,000 micro-lamports, and doubles each time a version has expired. The total is capped at `min(max(prize_per_winner / 100, 5,000), 10,000,000)` lamports on a SOL bounty, at 10,000,000 lamports on a token bounty, because the SDK knows no price, and at a tenth of the returned rent for `recoverRent`. When the cap binds, the transaction is sent at the cap. The caller can set another cap.
  - **What the wallet changed.** The SDK signs through the wallet and sends the result itself. With a separate fee payer, the wallet signs first and alone, also when the fee payer pays for a token account in the same transaction, and if the wallet changed anything but its own signature the fee payer does not sign: nothing is sent, and the call fails with a typed error. Otherwise the wallet's holder could spend the fee payer's SOL (6, row 31). If the wallet replaced the blockhash, the SDK sends nothing and fails with a typed error, because it could not tell when that transaction expires. A fee payer is separate only when the caller has given one: a claim for another solver, which needs no signature but the payer's, is signed by the wallet as payer. Without a separate fee payer, any other change is sent as returned, and the reported fee is that of the returned transaction.
- **Status computed for the caller.** Status includes the phase, the deadlines, commits so far, winners so far, and the caller's own submission and next allowed action. The submission carries its stored commitment and whether it belongs to this instance of the bounty (`bounty_created_slot`). The commitment function of 5.5 is exported. The clock, the Bounty and the caller's Submission of one status come from one request, so that they describe one moment. The status carries the slot of that answer, and a caller can ask for an answer at or after a slot.
- **Committing again.** When the caller already has a Submission in state `Committed` on this bounty instance, a commit of the same solution stores the solution, sends nothing and says so. A commit of a different solution is refused with a typed error unless the caller asks to replace the earlier one, because it takes a later sequence number. The caller asks either for any earlier commit to be replaced, or for one named by its commitment; when the Submission holds another commitment than the one named, the commit is refused with the same error, which carries the commitment held. A client that asked its user first names it, because the call may wait for an earlier commit to land before it reads the Submission (Pending commits). The Submission is read at confirmed commitment, and at or after the slot of any commit known to have landed (Old answers). The instruction-level `commit` applies neither this guard nor the one on pending commits.
- **Recovering rent.** The program closes a `Committed` Submission at any time (5.3). The SDK refuses to close one that can still be revealed or paid, in the action and in the instruction-level function, because that gives up the solver's place.
- **Solution storage.** Between commit and reveal the solver must still have the solution. The SDK stores it through a small interface with memory, file and browser-storage implementations. Each entry is identified by its commitment and the bounty's `created_slot` at commit; a commit never replaces an entry with another identity; `reveal` uses the entry matching the Submission, once the solution in it is found to give its commitment; an entry where it does not is not used; a store that cannot be read does not hide a match that is kept in memory; deletion follows the web app's rules (8, Stored solutions), except that an entry with a recorded commit whose outcome is not yet known is kept. A commit that fails leaves its entry in place: the same solution may have been committed through another client that shares the store, and the deletion rules remove the entry once no commit can land any more. The caller gives each cluster a store of its own, and the SDKs do not check this: the deletion rules read the cluster the client is connected to, where a bounty of another cluster does not exist, so one store for two clusters loses solutions. The TypeScript SDK's default browser store is the same one for every cluster, and a browser store also lists the entries of a store whose prefix begins with its own. The CLI and the web app keep one per cluster. The file store creates its directories and files readable and writable by their owner only. It creates a temporary file exclusively and under a name with a random part, so that a link placed there by another user is not followed.
- **Saving at the same time.** A save never changes an entry that exists: of several saves of one identity, one creates the entry and the others find it with its records as they are. An update puts a whole entry in place of the old one. The browser store keeps this within one tab, and across tabs when the caller keeps commits apart, as the app does (8, Order). In the file store, saves and updates of all stores of one process run one after another. Between processes it keeps this too, with two limits. Of two updates at the same moment one can be lost (14.1). And on a file system without hard links the entry's file is visible while it is being written, so a file that is not an entry is read again for up to half a second before it is taken for a damaged one. A damaged file is renamed aside, its bytes kept and never deleted, and the entry is created.
- **Progress.** The send-and-confirm functions take an optional progress callback. For each transaction it reports the signature, each stage (signed, sent, processed, confirmed, finalized) with its slot where it has one, its blockhash and last valid block height, each resend, its expiry, each new signature with its fee, and the error of a failure. It ends with the outcome of the action: landed, failed or unknown. The instruction-level functions report nothing. The web app builds its view of chain activity from these reports and sends no transaction outside these functions (8).
- **Typed errors.** Program error codes map to named errors.
- **Mode-aware.** The SDK reads a bounty's `mode` before acting on it. It knows commit-reveal and proof mode (7.5). It leaves a bounty of any other mode out of its listings and refuses to act on it with a typed error. An action of one mode on a bounty of the other is refused with the same error before anything is sent. Each admission method sits behind one internal interface, so adding a mode does not touch the others.

### 7.3 Shape

The names below are a sketch to review, not a frozen API.

TypeScript. Most callers create the client with one call:

```ts
const client = await createSudokuBountyClient({ wallet, cluster: "devnet" }); // or { wallet, rpcUrl }
```

`wallet` is a Kit `TransactionPartialSigner` or `TransactionModifyingSigner`: a generated key, or the signer of a connected browser wallet. A wallet that can only sign and send by itself is refused with a typed error when an action is about to sign, because the SDK could not resend its transactions (7.2). Reading needs no wallet: `listBounties`, `listSubmissions` and `getStatus` work while none is connected, and `getStatus` then leaves out the caller's submission. A separate fee payer can be given with `feePayer`. It pays the transaction fees and the rent of a token account that a claim or a close has to create; that rent goes to the token account's owner if they close it. The wallet deposits the prize and pays the rent of the program's accounts. It never acts as creator or solver: while no wallet is connected, an action fails as it does without a fee payer. In a client composed by hand the actor is `client.identity` and the fee payer is `client.payer`, as in Kit's signer plugins; without an identity an action fails.

That call is a shortcut. The SDK is a Solana Kit plugin, and the same client can be composed by hand. A browser app composes it with `@solana/kit-plugin-wallet`:

```ts
const client = createClient()
  .use(walletSigner({ chain: "solana:devnet" }))
  .use(solanaDevnetRpc())
  .use(sudokuBounty());
```

Tests use the same form with a generated key, and LiteSVM in place of the devnet connection. Everything the SDK needs from the network goes through one small transport interface, with an RPC and a LiteSVM implementation, as in the Rust SDK.

Either way the client is used the same:

```ts
const { bounty } = await client.sudokuBounty.createBounty({
  board: Board.parse("53..7....6..195..."),
  prize: { asset: "SOL", perWinner: lamports(100_000_000n) }, // or { mint, perWinner }
  winners: 5,
  schedule: { commitFor: hours(1), revealFor: hours(2) },
  // id: optional; keep one to call again safely after an unknown outcome (7.2)
});

const open = await client.sudokuBounty.listBounties({ phase: "commit" });
const status = await client.sudokuBounty.getStatus(bounty);

await client.sudokuBounty.commit({ bounty, solution });
await client.sudokuBounty.reveal({ bounty });       // also claims when it can
await client.sudokuBounty.claim({ bounty });        // for the caller, or for a named solver
await client.sudokuBounty.closeBounty({ bounty });  // refunds unwon prizes; closes once winners are paid
await client.sudokuBounty.recoverRent({ bounty });  // closes a submission that will never be paid
```

Each of these has a form that returns instructions, under `client.sudokuBounty.instructions`. `listBounties` also filters by creator and by solver, and `listSubmissions({ bounty })` finds the winners that are still unpaid (8).

Rust:

```rust
let client = SudokuBountyClient::new(rpc_url, wallet);

let bounty = client.create_bounty(CreateBounty {
    board: Board::parse("53..7....6..195...")?,
    prize: Prize::Sol { per_winner: 100_000_000 }, // or Prize::Token { mint, per_winner }
    winners: 5,
    schedule: Schedule::Relative { commit_for: hours(1), reveal_for: hours(2) },
    id: None, // keep one to call again safely after an unknown outcome (7.2)
})?.bounty;

let status = client.status(&bounty)?;
client.commit(&bounty, &solution)?;
client.reveal(&bounty)?;        // also claims when it can
client.claim(&bounty)?;
client.close_bounty(&bounty)?;
client.recover_rent(&bounty)?;
```

`new` is a shortcut here too. A builder takes a transport, a scheduler, a store and a separate fee payer, and tests use it to build the same client over LiteSVM. Each action has a second form, such as `commit_with`, that takes its optional inputs and the options common to all actions: the progress callback, an abort signal, the cap on the priority fee, and waiting for finalization. `client.instructions()` has the forms that return instructions.

The rules of 7.2 hold for both SDKs. The Rust SDK differs in these points:

- **Blocking.** A call blocks its thread until it ends. Each request runs on a thread of its own, so that an abort ends the wait for its answer at once, a request without an answer is left behind after its time, and resends go on while an earlier send is unanswered. A request whose thread ends without an answer is one that got no answer: a failed read, or a send that counts as sent. The client can be shared between threads, and its guard on pending commits covers all of them.
- **Wallet.** The wallet and the fee payer are `solana_signer::Signer`s. A `Signer` receives the message and returns only a signature, so it cannot change the transaction, and "What the wallet changed" has nothing to compare. Instead the SDK checks every signature against the message it built. One that does not fit ends the call as a refusal to sign does, and nothing is sent. With a separate fee payer the wallet still signs first, and the fee payer is asked only once the wallet's signature fits.
- **Finalization.** An action returns at confirmed commitment, and the progress callback is not called after that. Its result carries a handle that waits for finalization and reports it to the callback. An option makes the action itself wait.
- **Storage.** There is a memory store, the default, and a file store. The rules of 7.2 that hold after a restart need the file store. It reads and writes the same files as the one of the TypeScript SDK, so a solution committed through one SDK can be revealed through the other. The text that Rust's `Debug` prints for a stored solution, or for an input that holds one, leaves the solution out.
- **Program address.** The generated Rust client fixes it, so it cannot be overridden as in the TypeScript SDK. A test runtime or a local validator has to load the program at that address.

### 7.4 CLI

A Rust binary, `sudoku-bounty`, on the Rust SDK. It has one subcommand per action, three around them, and `e2e`. For the SDK's actions it adds no rule of its own: what is checked, sent, repeated and reported follows 7.2.

| Subcommand | What it does |
| --- | --- |
| `create` | Creates a bounty from a board, a prize per winner, a number of winners and a relative schedule. `--scheme` with `--expires-in`, in place of `--commit-for` and `--reveal-for`, makes it a proof-mode bounty (7.5). `--mint` makes it a token bounty; `--id` repeats a create that was interrupted or whose outcome is unknown (7.2) |
| `commit`, `reveal`, `claim`, `close`, `recover-rent` | The action on one bounty. `recover-rent` says when what it closed was a winner record or a proof upload (7.5). A `solve` that ends without a win of its own and leaves a proof upload open names it on standard error, with its rent, when it can be read within ten seconds. `commit --replace` names the commitment to replace, in hex as `status` prints it. `reveal` waits for reveals to open unless `--no-wait` is given, claims in the same transaction when the prize can be paid at once (5.4) unless `--no-claim` is given, and takes the solution when none is stored. `claim --solver` pays another winner |
| `status`, `list` | The state of one bounty, with the winners not paid yet, and with the solver's side when a solver or a key file is given; the bounties, by phase, by creator and by solver |
| `solve` | Solves one bounty (7.5): in proof mode it proves, submits and is paid; in commit-reveal it is `commit` |
| `prune` | Deletes stored solutions that are no longer needed (8, Stored solutions) |
| `e2e` | The whole scenario, below |

- **Cluster.** `--url` takes an RPC endpoint, `devnet` (`https://api.devnet.solana.com`, the default) or `localhost` (`http://127.0.0.1:8899`). Without it, `SUDOKU_BOUNTY_RPC_URL` is read, which keeps an endpoint with an access key out of the shell's history. Output shows at most an endpoint's host. The CLI never reads the Solana CLI's configuration, which may name another cluster. Before a subcommand signs or deletes anything, it reads the endpoint's genesis hash. When that is mainnet-beta's (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`), for which the program is not ready (14.2), or cannot be read, the subcommand ends there.
- **Wallet.** `--keypair` names the key file of the actor, who also pays the fees. It is required by every subcommand that signs and has no default. Reading needs none.
- **Amounts** are decimal numbers in SOL or in tokens, not in base units, converted exactly with the mint's decimals; one with more decimal places than the asset has, or that does not fit, is refused. Durations are a whole number with a unit: `90s`, `30m`, `2h`, `7d`.
- **Solutions** are read from a file, or from standard input with `-`, in the forms the SDK's board parser accepts. They are not accepted as an argument, which would stay in the shell's history and show in the process list, and they are never printed.
- **Store.** Solutions are kept in the SDK's file store, in `~/.sudoku-bounty/<genesis hash>/solutions`, or in `<genesis hash>/solutions` under the directory given with `--store`. One directory per cluster keeps `prune` on one cluster from deleting what another still needs. A commit whose solution cannot be stored there is not sent.
- **Creating.** Before it signs, `create` prints the whole deposit, the prize times the number of winners, and the bounty's `id`, so that a create that is interrupted can be repeated with `--id` and never makes a second deposit. It also says that whether the board can be solved is not checked, that a bounty cannot be cancelled, and when unwon prizes can be returned, and names the freeze and close authority of the mint when it has them (5.6). `status` prints both, and `commit` names them before it signs, because they concern the solver's prize as well. When they cannot be read, each says so and goes on. `commit` gives this read ten seconds in all, also when the node does not answer, so that a warning takes no more than that from the time left to commit.
- **Output.** Results go to standard output as `name: value` lines, with the signature of each transaction that landed; `list` prints one line per bounty, starting with its address, and with `--solver` one more for each proof upload of the address, which starts with the address of the upload's bounty. The transactions that open a proof's upload, write it or close it after a failure are no result: progress shows each signature and failure, and the number of parts written. Progress and errors go to standard error. Control characters in a text that comes from outside, such as a node's error message, are replaced, so that it cannot move the cursor, change what is on the screen or reach the clipboard. The exit code is 0 for success, 1 for a failure after which nothing that was signed can still land, 2 for wrong usage, which includes a value that the SDK refuses before it reads the chain, and 3 when the outcome is unknown. In that case the message lists each signature, and for a create the bounty's address and `id`. When the results cannot be written, for a reason other than a closed pipe, a command that would have ended with 0 ends with 3 if it signed something and with 1 if it did not: a script that repeats a create after code 1 must not fund a second bounty.

**`e2e`** runs the whole scenario on devnet for one asset, `sol`, `spl-token` or `token-2022`. It runs only where the genesis hash is devnet's (8), or, mainnet-beta still excepted, on an endpoint of the same computer (`localhost` or a loopback address). The key file given is the creator's. The board is a fixed 4x4 one, the prize 0.001 SOL or 1 token, the reveal window the shortest, one hour.

1. Check, before anything is sent, that the creator holds enough SOL for the run, and say how much is missing. Enough is what the steps below take from the creator: the pool, the rent of the Bounty, and of the mint, the creator's token account and the vault for a token, the solvers' amounts of step 2, the fees, and the rent-exempt minimum of an empty account, below which no account may fall. The rents come from the cluster's Rent sysvar, and `e2e` caps the priority fee of each transaction at 50,000 lamports.
2. Create two solver wallets, write their key files to a new directory and only then send each its SOL: the rent of a Submission, for a token the rent of a token account, for a scheme whose proof is uploaded the rent of the largest upload, the fees of its transactions, and that same minimum. The directory is made under `~/.sudoku-bounty/e2e`, or under the one given with `--dir`, and also holds the run's stored solutions. Only its owner can read it and the key files.
3. For a token, create a test mint with 6 decimals, the creator as its authority and no freeze authority, then the creator's associated token account with enough tokens for the pool.
4. Create a bounty with N = 2 and the shortest commit window the SDK allows, 90 seconds (7.2), or the longer one given with `--commit-for`.
5. Commit from both wallets at the same time.
6. Wait for reveals to open, then reveal and claim from both, and claim separately where a reveal leaves an open claim due.
7. Close the bounty. Check that the Bounty and the vault are gone, that each solver was paid one prize, and for a token that each solver's token account holds it.
8. Send the SOL left in the solver wallets back to the creator.
9. Print every transaction signature with what it was for, on devnet with a link to an explorer.

Each step reads the chain at or after the slot in which the steps before it landed, because the nodes behind one endpoint lag each other. The directory, the bounty's `id` and address, and each signature are printed as soon as they are known.

When a step fails, `e2e` stops, still prints the signatures so far, and gives the commands that finish the run: the subcommands that are left, and a transfer with the Solana CLI for the SOL in the solver wallets. After a create whose outcome is unknown the first of them is `status`, since the others need the bounty. The lines between the commands are comments that hold no character a shell acts on, so that the block can be pasted into a shell that does not know comments. If someone else's commit takes a place before a solver's, the prizes and the close wait for the reveal deadline; `e2e` then stops after the reveals and says from when to go on.

With `--scheme` it runs the scenario of proof mode instead: steps 1 to 3, then a bounty of that scheme with N = 2 and the shortest expiry, `solve` from both wallets at the same time, the close, the recovery of both winner records, and steps 7 to 9. Nothing in it waits for a deadline. A wallet that loses its slot to a stranger ends the run as a failed step.

It is run once each for SOL, SPL Token and Token-2022 in both modes, and takes a few minutes per asset in commit-reveal. What a run costs is the fees and, for a token, the rent of the test mint and of the creator's and the solvers' token accounts. The transactions that are not the SDK's (steps 2, 3 and 8) are signed once, resent unchanged until they land or can no longer land (7.2, Resending), and are not signed again.

### 7.5 Proof mode in the SDKs

What 7.2 says holds in proof mode as well, with the additions here. Both SDKs have the same actions, under the same names but for the language's own style.

**Creating.** The schedule of a proof-mode bounty names its scheme and its expiry, and that form of the schedule is what makes the bounty a proof-mode one: `schedule: { scheme: 1, expiresIn: hours(2) }`, or `expiresAt` for a fixed time. `expiresIn` is at least `MIN_PROOF_WINDOW` plus 30 seconds to land. A signed create is no longer resent once the clock is less than `MIN_PROOF_WINDOW` before the expiry. Each SDK holds a table of the schemes it knows: id, name, board sizes, and whether the keys come from a one-party setup. A scheme that is not in the table, or not for the board size, is refused before anything is sent. Whether the deployed program accepts it is the program's answer, `UnsupportedScheme`.

**`solve`** takes a bounty and a solution, and reads the mode:

- In commit-reveal it is `commit`, and the caller goes on with `reveal`. The result says which of the two it was.
- In proof mode it proves, submits and is paid, in one call:
  1. It reads the clock, the Bounty and the caller's winner record in one request. Before proving, it refuses, in this order, a wallet that has won this instance, a bounty that has expired or is full, a solution that is wrong (5.5), and a scheme without a registered prover for the board size, each with a typed error. The win comes first because a caller whose earlier call ended with an unknown outcome learns here that it was paid, also when that win took the last slot or the bounty has expired since. When no Bounty exists at the address but the wallet's winner record does, the answer is that the wallet has won a bounty at this address. For a token bounty it also checks the solver's token account as a claim does.
  2. It proves. The progress callback reports when proving starts, and when it ends with the time it took and the size of the proof. An abort ends the call at once. No transaction exists yet, so nothing is unknown.
  3. It sends `submit_proof_*`, with the creation of the solver's associated token account when it is missing. The proof is bound to the wallet, not to the transaction, so every version carries the same one. Like a reveal, it is signed again until the deadline, here the expiry.
  4. Before each signature after the first it reads the Bounty and the winner record again. If the wallet has won this instance, an earlier version has landed: nothing more is sent, and the call succeeds. If the last slot went to someone else, or the bounty is gone, the call ends with a typed error. After a failure with `AlreadyWon` or `BountyFull` it reads the record in the same way: the program looks for a full bounty first, so a win of this wallet that took the last slot shows as `BountyFull`. A call that succeeds because of a win it did not land itself says so and names no signature for it. The versions it signed are in the progress reports, and what they cost in fees is not known to the call. A read that keeps failing ends the call after two minutes.
- The result carries the prize, the scheme, the proving time and the proof's size, and what every action's result carries.
- The compute limit is the measured cost for the proof system, the board size and the token (5.8), plus the address searches, plus 10%. The fee follows 7.2 as for a reveal.
- The SDK keeps no reference to the solution after the call, and never stores, sends or reports it. A prover that is kept for the next proof does not wipe its WebAssembly memory, so copies can stay there until they are overwritten or the page closes; only code of the same page can read them. A proof cannot be stopped halfway in Node or in Rust: after an abort the prover runs on with its copy of the solution until it is done, and its proof is dropped.

**Provers.** A prover turns a statement into the bytes of a proof:

```ts
interface SolutionProver {
  readonly scheme: number;
  supports(boxSide: 2 | 3 | 4): boolean;
  prove(input: {
    boxSide: 2 | 3 | 4; givens: Uint8Array; solution: Uint8Array; wallet: Address; signal?: AbortSignal;
  }): Promise<Uint8Array>;
}
```

- `@sudoku-bounty/sdk/provers/gnark` is the prover of the second scheme (15.14), and the package `@sudoku-bounty/prover-circom` that of the third (15.15), in the same form. `@sudoku-bounty/sdk/provers/gnark-plonk` is that of the fourth (15.16), and `@sudoku-bounty/sdk/provers/plonky3` that of the fifth (15.17), which needs no key. What is said below of the module and the randomness is about the first; theirs is in those sections.
- The caller registers the provers it wants: `sudokuBounty({ provers: [arkworksGroth16()] })`, or `.prover(...)` on the Rust builder. Without one, everything but proving works.
- A prover comes from its own entry point, `@sudoku-bounty/sdk/provers/arkworks`, so that an app that does not use it does not ship it. In Rust it is behind a crate feature, `arkworks`. The Rust prover blocks its thread like every other call.
- The TypeScript prover is the circuit crate compiled to WebAssembly, committed with its loader and built by `pnpm build:prover`. In a browser it runs in a worker, because a 16x16 proof takes seconds (15.12), and an abort ends the worker. In Node it runs in the calling thread. The module and the key of a board size are fetched on first use and kept.
- It refuses a proving key whose SHA-256 is not the one it carries for the scheme and board size.
- Its 32 bytes of randomness come from `crypto.getRandomValues`, in Rust from the operating system, fresh for each proof.

**Proofs that are uploaded.** The table of schemes also says whether a scheme's proof travels in the submitting transaction or is uploaded (15.10). The prover's interface is the same for both. For an uploaded one, step 3 of `solve` becomes:

  1. **Open.** One transaction brings the upload to the size of the proof, with as many `resize_proof_upload` instructions as that takes.
  2. **Write.** The SDK reads the upload, compares it with the proof, and sends a `write_proof_upload` for every part that differs. It repeats this until none does. A round ends when each of its transactions has landed or can no longer land (7.2), and the next read is at or after the slot of the last one that landed. So a transaction that was lost is the only one signed again. Each part is signed at most three times in all, with the fee rule of 7.2. When that is not enough, the call ends with a typed error. When a write fails or the signer refuses, nothing more is signed, the round still ends as above, and then the call ends with that error. A write that ran out of compute stops nothing: it is signed again in the next round with twice the limit, once. These transactions touch no account that others use, so their price per compute unit starts at the minimum of 7.2, and they are sent side by side: at most four sends, resends included, between two looks at their statuses, because public endpoints limit how often one address may send.
  3. **Submit.** One transaction carries the creation of the solver's associated token account when it is missing, `submit_uploaded_proof_*` and then `close_proof_upload`, so that the rent of the upload returns with the prize. It is signed again until the expiry, by the rules of step 4. When it fails with `InvalidProof` or `InvalidProofLength`, the SDK compares the upload with the proof once more: a write of an earlier call that was stopped can land late. If they differ, it goes back to step 2, with the signatures that are left to each part; if not, the failure stands.

  - Before it opens the upload and before each round of writing, the SDK reads the clock, the Bounty, the winner record and the upload in one request. If the bounty has expired, is full or is gone, or the wallet has won it, it stops, with the answers of step 4. An upload that is gone, or has another length than the one it was brought to, has been changed by another client, and ends the call with a typed error.
  - A proof longer than 48,660 bytes, the longest of 15.17, is an error of the prover. Nothing is sent.
  - A call whose own submission did not win, also when a win from elsewhere is found, and that knows that no submission can still land, closes the upload. After an abort, a lost connection, an unknown outcome, a signature that was refused or a wallet that cannot be used, the upload stays. It also stays when another client of the wallet has closed or resized it during the call, because that client may still be writing it. A submission that fails because the upload is gone or has another length is looked into the same way: the SDK reads the upload again before it ends. `recoverRent` closes what stays. Closing is an attempt: when it fails, the call still ends with its own result, and the upload stays.
  - One client runs at most one `solve` with an upload for a wallet and a bounty at a time. A second one is refused before it proves.
  - The form of `solve` that returns instructions refuses a scheme whose proof is uploaded, before it proves, because the upload takes many transactions.
  - The proof is kept in memory for the length of the call only. A later call makes a new one and writes it over the old one.
  - The progress callback reports the parts written and their number.
  - In TypeScript the transactions of one round are handed to the wallet together; in Rust each is signed when it is sent. Kit's signer for a Wallet Standard account passes them to the wallet in one `signTransaction` call (`@solana/wallet-account-signer` 8.7.0, read in its source on 2027-01-01). Whether the wallet then asks its user once or for each transaction is the wallet's choice, and a proof takes about 50 of them.

**Status.** The status of a proof-mode bounty has the phase `open` until the expiry or the last slot, then `settlement` while prizes can be returned, and `closed` once all N are won. It carries the scheme and the expiry. Its commit deadline is 0, and it has no commits and no list of sequence numbers. The solver's side carries the winner record. Its next action is `solve` while the bounty is open and the wallet has not won.

**Winner records.** `listWinnerRecords` finds them by bounty, which gives the winners, or by solver, which gives the records whose rent can be recovered: those whose bounty instance no longer exists. `recoverRent` closes the caller's Submission on a bounty, or its winner record once the bounty is closed. It says which it was, and refuses a record that the program would still keep (15.10). When the address holds one of each, from two bounties of different modes, a call closes the Submission and the next one the record. A proof upload of the caller on the bounty is closed before either, at any time, unless a `solve` of this client is using it. `listProofUploads` finds a solver's uploads, so that forgotten ones can be closed. A client cannot see that another one, on another device, is still writing an upload. Closing it ends that call without a win, and no more is lost than its fees; the caller is told so. In the CLI, `list` names a solver's uploads and `recover-rent` closes them.

**Listings.** `listBounties` lists both modes, and filters by mode. By solver it finds the bounties on which the wallet has a Submission or a winner record. A client without a prover for a bounty's scheme lists it all the same.

## 8. Web app

- **Stack.** TypeScript and React, built with TanStack Start on Vite. Pages are rendered on the server for the first paint and hydrated in the browser. Routes and heavy parts are split into chunks that load on first use, and are fetched ahead while the browser is idle or when the pointer or focus reaches the control that needs them. Prover modules and their keys are the exception: because of their size they are fetched only when the solver starts a proof, never while idle and never on hover or focus (15.2). The app talks to the chain through one interface, `ChainGateway`. On devnet an adapter over the TypeScript SDK implements it; the simulation below is its other implementation.
- **Wallet.** Wallet Standard discovery and signing through `@solana/kit-plugin-wallet`. A wallet remembered from an earlier visit is shown as disconnected, and nothing is read or shown for it, until the user reconnects it. The app also offers a demo key, on the simulation and on devnet only. On the simulation it is an identity in the simulated world (below). On devnet it is an Ed25519 key that the app generates in the browser with WebCrypto as non-extractable and keeps in IndexedDB. No script, the app's own included, can read its secret, but any script running in the app's origin can sign with it while a page is open. The app treats the endpoint as devnet, for every read and action on devnet, the demo key, the no-SOL banner, the wallet menu's devnet block and the account button's devnet balance, only when its genesis hash is devnet's, `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`; otherwise it offers none of them and says why. It generates one only when none is stored, and never replaces a stored key; when IndexedDB is refused or the browser's WebCrypto has no Ed25519, it offers none. The app signs with it only transactions its own send functions build for this program (7.2), and never signs a message with it. Before each signature it checks the transaction itself: an action of the app is running for this key, the key is the fee payer, no address lookup table is used, and every instruction is one of this program's, one of the compute-budget program's, or the creation of an associated token account. Anything else is refused. Clearing the site's data, or the browser removing it, loses the key and what its address holds. On devnet the wallet menu shows at any balance the address of the connected wallet or of the devnet demo key, its SOL balance, and the no-SOL warning's threshold as what a commit needs, from the same reads as that warning (Warnings the app shows, below), with a button that copies the full address, that warning's faucet link, and a line to fund the address only from the devnet faucet. The header's account button opens the wallet menu and, once an account is chosen, shows a status dot and the short address, its first and last four characters; on narrow screens the same button is in the menu, at full width. On devnet, once the endpoint's genesis hash is confirmed as devnet's, and while a wallet is connected or the devnet demo key is in use, the button also shows that SOL balance beside the short address, from the same reads and with no read of its own, cut, never rounded, to at most 4 decimal places, trailing zeros dropped, in SOL. It shows a placeholder from each time the account is connected, made or changed, or devnet is selected, until a read for that account then succeeds. The balance and the dot take the no-SOL banner's warning colour only while the no-SOL warning shows for that account. When devnet is selected, until the endpoint's genesis hash is confirmed, and when it is not devnet's, the button shows the address alone. On the simulation, once this tab has loaded the simulated world, the button shows the account's simulated SOL balance beside the short address, cut, never rounded, to at most 4 decimal places, trailing zeros dropped, in SOL, with no warning colour. The button never loads or creates the world itself; a screen that shows chain data, or the wallet menu, does. Until then it shows the address alone, even when another tab or an earlier visit has saved a world. From then, and from each time the account is chosen or changed, it shows a placeholder until a read for that account succeeds. After a simulated operation finishes, the simulated clock moves or another tab changes the world, it reads the balance again; events close together may share one read, and a failed read changes nothing until a read succeeds. In the header the button has a minimum width, the width it has with no account and the one the server renders; above it, the button grows to fit its content, and no part of it is truncated to fit.
- **Hosting.** A Cloudflare Worker on a `workers.dev` subdomain, deployed only by CI, once every check passes (10).
- **Network.** The chain is devnet, through the public RPC endpoint unless another is configured at build time. A network switch offers devnet and the simulation described below, in that order; both run the whole of phase 1. A first visit opens devnet, on the server and in the browser alike, and the network a visitor chose, either one, is remembered in this browser.
- **After a deploy.** A page opened before a deploy can ask for a file that is no longer served. It then reloads once by itself, unless a board holds digits that would be lost, an action of the user is running, whose resends a reload would stop, or this page has kept a solution or the record of a create in its memory only (Stored solutions, One deposit per create). In these cases, when it reloaded less than 30 seconds ago, and when the browser refuses session storage, where the time of the last reload is kept, the screen says that a newer version is out and offers the reload. The same holds when a prover's files cannot be loaded, and the screen then also says that the reload clears the digits.

**What runs where.** There is still no backend in the sense of 4: the Worker renders pages and serves files, and holds no state.

| Part | Where | Why |
| --- | --- | --- |
| Rendering each page's HTML, serving static files | Worker | Fast first paint. Chain data is not rendered on the server: the page shows placeholders until the browser has read it |
| Reading the chain, building and sending transactions | Browser, through the TypeScript SDK. The app itself reads only the balance, the clock, the genesis hash, the rent-exempt minimum and, for the compute a proof used, its landed transaction, through Solana Kit's RPC client | No server sits between the user and the program |
| Signing | Browser wallet, or the devnet demo key. On the simulation nothing is signed | Wallet keys never leave the wallet. The devnet demo key's secret cannot be read out of the browser |
| The solution, its commitment, and the stored solution between commit and reveal (7.2, 8) | Browser | A server that saw the solution could claim the prize |
| Board checks before sending, puzzle generation and solving | Browser | On devnet the SDK's port of 5.5 and its commitment decide what is sent. The app has its own port of both, for the simulation and for pointing at cells on the board; tests hold the two to the same answers |
| Proving | Browser, in a worker of its own (7.5) | No server sees the solution (15.1) |

The Worker holds no Solana key and signs nothing. It exposes no server functions and no API routes, only pages and files. No solution, witness, proof, commitment or stored solution is ever put in a URL, a cookie or a request to it. Every page carries a content security policy: scripts only from the app's origin, inline scripts only with a per-response nonce, connections only to the app's origin and the configured RPC endpoint, no framing. If an RPC provider that needs a private API key is chosen (13.8), a read-only proxy route in the same Worker is where that key would live. It is not built. If it is, sections 6 and 8 are revised first, because the Worker would then sit in the path of the listings and of the chain's clock (6, row 3).

**The simulation.** The app also runs against a simulation of the program inside the browser. It lets a visitor try every step without a wallet or SOL, move the clock past the deadlines, and see proof mode with the schemes that are not built yet (Proof mode, below). The simulation never touches a network, and every screen marks it as simulated.

- It evaluates the checks of 5.3 that depend on the instruction's arguments, the accounts' state, the clock and balances, in their order, with the errors of 5.7 and the timing of 5.4.
- The account checks (signer, owner, writable, PDA, program ids, distinct accounts) cannot fail from the app's own inputs. They are shown as not simulated.
- It acts for the connected wallet's address without asking the wallet to sign, or for a key made in the browser. Its clock can be moved forward for testing.
- Several tabs of one browser share one simulated world, its clock included. A tab runs each transaction on the latest saved world and saves the result in the same step, under a lock the other tabs wait for, so transactions apply one at a time and none is lost or reuses a sequence number.
- Simulated creators and solvers act now and then, through the same actions as the user, the user's bounties included, so that lists and races are not empty. One tab runs them, and a control in the view of on-chain activity (Showing what happens on-chain, below) can turn them off.
- It stays as a demo mode beside devnet (13.18).

**Devnet.** When devnet is selected, the app reads and acts on the deployed program through the SDK (7), at the SDK's program address. Every screen marks it as devnet, where SOL and tokens have no value. The clock controls and the simulated creators and solvers are not offered.

- **Genesis hash.** Nothing is read from the program and nothing is signed or sent until the endpoint's genesis hash is confirmed as devnet's (Wallet, above). When it is another cluster's or cannot be read, every list, page and action says so.
- **Who acts.** The chosen account is the SDK's `identity` and `payer`. An action uses the account it was started with, also when another is chosen while it runs. A wallet that can only sign and send by itself is refused with the reason (7.3).
- **An unknown outcome is not a failure.** When the SDK reports that an outcome is unknown (7.2), the app says so, shows the signatures, and never says that nothing was sent.
- **One deposit per create.** The app chooses the `id` of a create and records it in this browser, with the creator and the bounty's address, before the wallet is asked to sign. The record goes only when the person is told that a Bounty is at that address: the create succeeded, or a later create found the Bounty there and says so. A read or a listing that shows the Bounty does not remove it: it runs in the background, and a person who has not been told would press Create again and make a second deposit. No failure removes it, because a failure of one create says nothing about an earlier one with the same `id`. While a record is left, every create of that creator uses its `id`, so that at most one of them can hold a deposit (7.2); an `id` whose creates all failed is as good as a new one. Before a create with a recorded `id`, the app looks at the address: when a Bounty is there, it sends nothing, removes the record, says that the earlier create landed, links to the bounty and says that pressing Create again makes another one with another deposit; when the address cannot be read, it sends nothing. When the browser refuses storage, the record is kept in the page's memory, and the app says before the wallet is asked that closing or reloading the page, or another tab, loses this protection. An unknown create shows the bounty's address. A create started while another runs for the same creator, in any tab of this browser, is refused with the reason, never queued.
- **Order.** Other actions of one account on one bounty run one at a time, in any tab of this browser: a later one waits. A second commit is refused instead (A guard on committing again, below).
- **Refreshing.** Lists and pages are read again when an action of this tab ends, when the chain's clock crosses a deadline they depend on, and every 20 seconds while the page is visible. Screens shown together share one read, and a refresh does not start while another runs. After an answer that limits the request rate, no refresh is started before the time it names, or for 10 seconds when it names none. A failed refresh keeps what is shown and says that it is not up to date. A screen that has nothing to show yet says why the read failed, that this concerns reading and not an action the person took, and that it is read again by itself; it never says there that nothing was sent. A read that failed, first or not, runs again by itself 20 seconds later while the page is visible, whether or not anything changed on the chain.
- **What a closed account no longer tells.** A claim closes the winner's Submission, so the solver of a paid winner is shown as not known, except the chosen account's own win (below), which is shown as theirs when it is known to belong to the bounty instance on screen. The app records in this browser the sequence number of each Submission it reads or makes for the chosen account, with the bounty's `created_slot` and the latest slot at which it was seen. That the Submission is gone is decided only on one answer that holds the Bounty and the Submission's address and was given at or after that slot; until there is one, the app shows what it last knew. When the Submission is gone and its number is in the winners list of the same bounty instance, the result is won and paid; so it is when a claim sent from this browser landed. When it is gone and its number is not in the list, or the bounty is closed, the app says that the submission is closed and does not guess the result. When the bounty is closed and the Submission is still there, it did not win, since a bounty closes only once every winner is paid and paying closes the winner's Submission: the app says so and offers to recover its rent.
- **A bounty that is gone.** When a bounty's page has shown the Bounty and an answer given at or after the slot at which it was shown finds none, the page says that the bounty is closed, and that its rent and any prize nobody won went back to its creator, since only a close removes a Bounty (5.3). A change of network forgets that slot, and with it that the Bounty was shown. When the page has not shown it, it says that no bounty is there: it may have been closed, or, if it was created a moment ago, it can take some seconds to appear.
- **A fully paid bounty** settles before its reveal deadline (5.4). Its page then says that all prizes are paid, in place of a countdown to that deadline.
- **An account that cannot pay.** When a node refuses a transaction because its fee payer does not exist, cannot pay the fee, or would be left below the rent-exempt minimum, the app says that this account needs SOL. A node has several names for this: `AccountNotFound`, `InvalidAccountForFee`, `InsufficientFundsForFee`, and `InsufficientFundsForRent` for the fee payer's account. The last can also land, and then the app says that the fee was paid.
- **Tokens.** A creator can choose SOL, a token on the app's list of well-known devnet mints, which is empty so far, or a mint address. Only a mint on that list is shown by a name and symbol. Any other is shown by its address, because anyone can give a mint any name. A shortened address can be imitated, so the bounty's page and the warning about such a mint show the address in full, the page has a button that copies it, and the prize on that page is marked as being in a token that is not well known.

**Showing what happens on-chain.** Each action is shown while it runs: the transactions it sends, each one's stage (signed, sent, processed, confirmed, finalized), slot and resends, and the checks of 5.3 that each instruction makes. A narrator describes every step in plain words. On a real network the stages come from the SDK's progress reports (7.2), and the checks are shown from the result: all of them, marked as inferred from success, for a transaction that landed; for a failed one, the check or checks its error code (5.7) maps to, or the raw error when it maps to none.

On devnet every transaction shown there gives its signature with a button that copies it in full and, from when it is sent, a link to its page in the Solana explorer, https://explorer.solana.com, with the cluster set to devnet. The same stands beside the note of a finished commit, reveal, claim, proof or close, for the transaction that landed last (for "Pay the unpaid winners", for each claim and the close), and beside the solver's result when the app knows the signature of the payment. The signatures an error names have the link too. A bounty's page has a button that copies the bounty's address and a link to the address in the explorer, where its transactions can be found after a reload; so does the page of a bounty that is no longer there. When the clipboard is refused, the full text is shown to copy by hand. Each link opens a new tab with `rel="noopener noreferrer"`. The simulation shows none of these links: its transactions exist in this browser only.

**Proof mode.** Both networks offer it. On devnet it runs through the SDK (7.5) with real provers and the program's own verifier; on the simulation through stub provers.

- **Creating.** The form has the switch for the admission mode and, in proof mode, one expiry in place of the two deadlines, and the choice of one scheme: one group of radio buttons under a heading per proof system, so that exactly one is chosen. On devnet it offers the schemes for which the SDK knows the board size and the app has a prover: ids 1 to 5. The simulation offers the same schemes for the same board sizes, so the STARK scheme for 4x4 only.
- **A one-party setup.** Where a scheme's keys come from one (15.6), the form beside the choice and the bounty's page say in plain words that whoever made the keys could forge a proof and take the prizes, so that the scheme is for devnet only.
- **A program without the scheme.** When the deployed program refuses a creation with `UnsupportedScheme` or `UnsupportedMode`, the app says that the program on this network does not accept this kind of bounty yet, and that nothing was deposited.
- **Solving.** The solver's page shows the "Prove with" menu with the bounty's scheme. The board is checked before proving starts (5.5). While the proof is made, the page shows that it runs in this browser, the time so far beside the time measured for this board size, and a button that cancels it; cancelling sends nothing. Leaving the page or choosing another account cancels it too, but only until the proof is made: from then on the transaction is sent, and signed again when needed, like that of any other action (Who acts). A proof that is uploaded (7.5) takes about 50 transactions: before the start, the page says how many, and that the deposit for the upload comes back with the prize; while they are sent, it shows how many parts are written. When the action ends, the page shows the proving time and the proof's size, and once the transaction is read, the compute it used. There is no commit, reveal or claim, and no countdown to one.
- **The solution is not stored.** A proof can be made again until the expiry, so the app keeps no copy beyond the board on the page.
- **Winners.** A bounty's page lists the wallets that won it, from their winner records. A wallet that has won sees that it was paid, and is not offered another proof.
- **The solver's list** holds the bounties on which the account has a winner record. Once such a bounty is closed, its record's rent can be recovered there. It also lists the account's proof uploads that are still open, each with its deposit and a button that closes it and returns the deposit; the button waits while an action of the account on that bounty runs.
- **A scheme without a prover in this app** is shown with its id. Its bounty can be read, and closed by its creator, and the page says that it cannot be solved here.
- **Figures.** The app shows for a scheme what is measured (15.4, 15.12, `docs/compute.md`), marked as measured and on what, and otherwise the estimates of 15.4 and 15.7, marked as estimates. Where the spec gives none, it shows a placeholder marked as such.
- **Content security policy.** Only the policy of the files under `/assets/`, which is the one that workers run under, allows WebAssembly and connections to the app's own origin. The policy of the pages allows no WebAssembly.

The simulation follows the program: the ids of 15.2, one `scheme` per bounty, the checks of creation, `submit_proof_*`, `submit_uploaded_proof_*`, the three instructions of an upload and `close_winner_record` in the order of 15.10, and their errors. It differs in these points:

- Its stub provers wait and return random bytes that carry a tag of the statement, and its verifier checks the tag. Its check order ends where the program's verifier begins.
- A STARK proof is uploaded with the program's own instructions (15.10) and the steps of 7.5: one transaction opens the upload, one writes each part of at most 967 bytes, a few of them at a time, and one verifies the proof, pays and closes the upload. The stub's proof has 47,092 bytes, the size measured in the prototype. An upload that an ended run left behind is used again by the next one, and `recover-rent` closes it. The simulation stores which parts are written and the tag, not the bytes.
- A world saved by a version of the app from before this section is replaced by a new one.

**Under the hood.** For each of the three proof systems of 15.4, the app shows what the prover and the verifier do, stage by stage. Every stage has its own animated drawing, in SVG drawn by the app. Beside it, a few short sentences of plain words, six at most, say what the drawing shows and what the stage does. They are written for a reader who sees the stage for the first time and knows little about zero-knowledge proofs: the stage keeps its usual name as its title, and a term of the field is explained in everyday words where the proof system's stages first use it, counted in the order of the stages across their words, notes, labels and hints, so a reader who jumps ahead may meet a term that an earlier stage explained. Where this section or section 9 asks the words to name a check or a part, they keep that name, and so does any word drawn inside a drawing that names it. The stage's notes and labels are written in the same plain language, and each label still opens with its mark: "toy parameters", "drawn, not computed", "simplified constraints", "stub", "fixed seed", a spec estimate with its section, or "placeholder". Every word drawn inside a drawing, such as a heading, a caption, a legend or the name of a part, is written in the same plain language. A drawing uses a term of the field only where the words, notes, labels or hints of its stage or of an earlier one explain it, or where a caption of the same drawing does, and this holds in every view that shows the drawing: the Proof lab, each of its variations and a live run. A drawn heading may repeat the stage's title, and is held to these rules like any other drawn word. A term of the field, in this section and in section 9, is a technical term of zero-knowledge proofs, of the cryptography and mathematics they use, or of Solana, an abbreviation of one, or the name of a method or a tool; the names of the three proof systems and the words "prover" and "verifier" are not terms of the field and need no explanation. A symbol, a value or a formula in a drawing is not a drawn word for these rules, which neither ask for a change to it nor forbid one. A symbol is a letter, or a short name that stands for a value in a formula, with any index, prime or brackets, such as `A`, `ζ`, `[a]`, `vk_x` or `h(x)`; an everyday word or a term of the field, such as `root` or `hash`, is a drawn word wherever it is drawn outside a formula, and so is a unit written after a value. The plain words, those drawn inside a drawing included, keep every mark and qualifier that the stage or this specification attaches to what it shows, and claim nothing about the program, its figures, its stubs or how a proof system is used here that this specification does not. The drawing is never replaced by text alone. Each drawing has a text equivalent for screen readers. In every stage's drawing, the parts that hold a value or stand for a step respond to the pointer: pointing at one, or tapping it on a touch screen, brings it forward with the parts linked to it, such as a value and the cells it comes from, or a leaf and its path to the root, fades the rest, and shows a hint with the part's name and, in one or two short sentences in the same plain language, what it holds or does. Only a part already drawn responds, and pointing at one does not pause the run. A hint adds no value or figure the stage does not show, and a value or figure in it carries the same mark as in the stage: computed with toy parameters, drawn, not computed, a spec estimate or a placeholder. A hint does not cover its part and stays while the pointer is on its part or on the hint. Pointing away from every part, leaving the drawing, a second tap on the part, a tap outside its parts, Escape, a change of stage, or the drawing starting again from its beginning clears the highlight. Hints are an aid for the pointer and add nothing the drawing's text equivalent does not say: the text equivalent names each part that has a hint and gives what its hint says. Each drawing is one image to assistive technology, so hints are hidden from screen readers, and its parts are not controls: the keyboard does not reach them. With reduced motion the highlight changes without transition. The stages are:

- **The statement** (15.3), shared by all three: the givens and the solver's wallet are public inputs, and the solution is the private input. The solution stays in the browser; only the proof leaves it.
- **Groth16.**
  - Prover: the witness, every value of the circuit: the inputs and each value computed from them. The constraints, as rank-1 constraints `a · b = c`, for the cell values, the rows, columns and boxes, the givens and the wallet. The constraints turned into polynomials, and the quotient `h`.
  - Proof: three curve points, `A` and `C` in G1 and `B` in G2, with their sizes compressed and not, and the randomness that hides the solution.
  - On-chain, two stages. First, the proof's three points are checked to lie on their curves and in their subgroups, and the public inputs are folded into one point with the verifying key. Second, one pairing check of four pairs, `e(A, B) = e(α, β) · e(vk_x, γ) · e(C, δ)`.
  - These are the stages of plain Groth16 over BLS12-381 as the program's own verifier checks it (15.4).
- **PLONK.**
  - Prover: the gate table and its copy constraints. Five prover rounds. Each adds its output to a Fiat–Shamir transcript, which draws the next challenges: KZG commitments to the blinded wire polynomials, to the permutation's grand product and to the quotient; the evaluations at a random point `ζ`; and the KZG opening proofs.
  - Proof: its commitments and evaluations, with their sizes.
  - On-chain: the transcript replayed to get the same challenges, with the public inputs absorbed into it and evaluated at `ζ`; the commitments combined; and a check of two pairings.
- **STARK.**
  - Prover: the execution trace, a table with one row per step. Its low-degree extension onto a larger domain, with the randomness of the hiding mode (15.7). Merkle commitments to the extended trace and to the quotient, with the hiding mode's salted leaves. Evaluations at a random point outside the domain. FRI: the openings at that point combined into one polynomial, which is folded round after round, each round committed and folded with a new challenge, down to a small final polynomial. The drawing folds in half and leaves out the tree of the random polynomial; the scheme folds by 8, 8 and 2 (15.17). Grinding, then the query positions, each opened with Merkle paths into the trace, the quotient and every FRI round.
  - Proof: its commitments, evaluations, final polynomial and query openings, with their sizes.
  - On-chain: the upload of the proof in parts. Then one transaction that verifies the proof, records the winner and pays. Its checks, in this order (15.17): the transcript, with the public inputs absorbed into it, and the check at the out-of-domain point; the grinding; the queries, folded to the final polynomial; the Merkle paths.
- **The verdict:** accepted, or the check that failed. A live run can also end without either: the verdict then says what ended it, such as a transaction that was not signed, a cancelled run or a transaction that expired. It shows this as a failure of the run, not of a check, and never says that the verifier rejected the proof. A run whose outcome is not known is not shown as a failure (below).

In a live run, the solver page's proof run from the "Prove with" menu and the How it works page (`/how`), which runs on its own simulated world, show these stages as the run progresses:

- In a live run the stages are drawn, not computed. On the simulation the view says that the stub prover and verifier perform none of them, and that the shares below are placeholders. On devnet it says that the proof is really made in this browser and checked by the program, and that the drawings illustrate the stages without showing its values.
- On devnet the prover reports only its start and its end (7.5). The prover stages follow placeholder shares of the time measured for the board size, marked as such, and the last of them ends when the proof is there.
- On the simulation, the stub's loading and witness stages drive the first prover stage. Its proving stage is divided among the other prover stages in fixed placeholder shares. Its serialising stage drives the proof's stage.
- For an inline proof, the verifier's stages play once the transaction is sent, at a pace a person can follow, and the verdict waits for the transaction's result. The view says that on-chain they all happen inside that one transaction. When the result names a check made before the verifier (plan.md 2.3, checks 1 to 7), the verifier's stages are marked as not reached.
- For a STARK, the upload follows its transactions, on devnet by the offsets that its `write_proof_upload` instructions name. The verifier's stages then play as for an inline proof, inside the one transaction that verifies and pays.
- When a run ends and it is not known whether a transaction it signed landed (`OutcomeUnknown`, 7.2), also when no send was reported for it, the verdict says so, and shows the run neither as accepted nor as a failure. When the transaction that records the winner and pays was signed, the verdict says that it is not known whether the winner was recorded and paid, which happen together. When it was never signed, the verdict says that neither happened. A signed transaction that the app cannot name, as when no send was reported for it, counts as the one that pays, so that a solver who may have been paid is never told otherwise. A stage that happens partly or wholly in the transaction in question is marked as not known, for an inline proof every stage of the verifier, and a stage whose transactions were all never signed as not reached. When the app cannot name the transaction in question, it can belong to any on-chain stage that is not done, so each of them is marked as not known. Other stages keep their state. The simulation never ends a run this way. A part of an upload without an answer does not make a run's outcome unknown, because only the transaction that submits the proof can win. Such a run is shown as ended by the network, or as cancelled when it was stopped, with the proof not submitted. Whatever a run with an upload fails with, unless it won, the app says whether the deposit came back or may still be in the upload, and where to close it. While the submission can still land, it says to wait about a minute first, because closing the upload or proving again makes the submission fail (14.1).
- Once the run ends, its stages can be stepped through again, with the controls and shortcuts of the Proof lab (below), in the same bar, which stays in view as in the lab. From the start of the run, the bar shows a line that the run is in progress and can be stepped through once it ends or, for an inline proof, that it waits for the transaction's result. The view's name, or the current stage while the bar is held under the header, stays at the left of the bar beside that line. The controls replace that line when the run ends, and the bar is at least one row of controls tall, so the stages do not move. The shortcuts act only while focus is in the view, its bar included, because the board on the same page takes the same keys; a click or tap in the view outside a control puts focus on the view.
- A proof operation's entry in the view of on-chain activity keeps its compact view, with a link to the Proof lab for its proof system.

**Proof lab.** A page, `/lab`, plays the stages of each proof system on a fixed sample 4x4 board. It uses no connected wallet, no simulated world and no RPC request; the copied-proof variation uses two fixed sample addresses.

- It has play, pause, a step forward and back, a speed control of ¼×, ½×, 1× and 2×, a restart, a list of the stages to jump to, and a control of the current stage, named for what it does: Pause stage, Play stage or Replay stage. Where the four speeds do not fit on one row of the bar, as on a phone, the speed control is one button that names the current speed and the next one; each press moves to the next speed, and from 2× back to ¼×. In this form it is a button for the shortcut rules below. The controls, apart from the list of stages, sit in a bar at the top of the stages, which stays in view while the stages are on screen. At the left of the bar the view is named: the proof system and "Under the hood", with the scheme in a live run. While the bar is held under the site's header, because the top of the stages has scrolled above it, that name slides out and the current stage's number, the number of stages and the stage's name slide in, and follow the stage as it changes, so the stage stays named while its name above the drawing is out of view; once the bar is back at the top of the stages, the view's name returns. The change of name never changes the bar's height or moves a control: a name too long for the bar is cut with an ellipsis, and the stage's full name stays above its drawing and in the list of stages. Where the bar has room for less than the whole name, the view is named by its proof system alone and the stage by its numbers alone; where it has no room for a name beside its controls, as on a phone, the view's name stays on a line of its own above the bar and does not change. Screen readers get the view's name in the bar in both states. With reduced motion the names change places without sliding. The controls' tooltips open below the bar, so they never cover the site's header. The proof system can be chosen on the page and in its address, which carries the proof system and nothing from the board or the proof.
- The run plays or is paused. While it plays, each stage's drawing plays to its end, rests, and the next stage begins. Pause stops the drawing where it is. Play continues from there, or from the first stage once the last has ended. Restart plays the run from the first stage, even when it was paused. The play control shows the run's state, not the drawing's.
- A step starts the stage it lands on from its beginning. While the run plays, it goes on from there. While it is paused, the drawing plays to its end and stops. A jump from the list of stages pauses the run and plays the chosen stage in a loop: from its beginning to its end, a rest, and again, until the run is played or restarted or another stage is stepped or jumped to. A jump to the stage that is looping starts its loop again from its beginning. There is no step back from the first stage and no step forward from the last.
- The stage control acts on the current stage only and never moves to another. While the run plays, it pauses the run and stops the drawing where it is. While the run is paused, it stops a moving drawing, continues a stopped one to its end, and plays one that has reached its end again from its beginning. While a stage loops, the stage control is Pause stage, during the rest too, and stops the drawing where it is. Continued or replayed, the stage goes on looping.
- In the bar, the playback controls (restart, the steps, play and pause, and the stage control) are centred in the bar, with the speed control at their right and, where the bar has room for it, the view's name at their left. Value chips, the small boxes holding a value in the drawings, are rounded.
- The keyboard reaches every control. Shortcuts: Space plays or pauses the run, the left and right arrows step back and forward, Home restarts, and R acts as the stage control. Each control with a shortcut names it in its tooltip and in `aria-keyshortcuts`. In the lab, Space, the arrows and Home act with focus anywhere on the page, and Space and Home then do not scroll it; R acts only while focus is in the view. A shortcut does what its control does, and nothing while that control is disabled or absent.
- A shortcut takes the key alone: with Ctrl, Alt, Meta or Shift held, during text composition, or when Space, Home or R repeats from being held down, the key keeps its usual action. R is matched by its character or, on other keyboard layouts, by its physical key, as on the board. The key is also left to the focused element when it is a text field, the board, a button or link (Space), or a radio group such as the speed, the proof system or the variation (the arrows, Home and Space). No shortcut acts while a menu, dialog or sheet is open.
- Two variations show a failure. A wrong solution has no valid witness, so no valid proof can exist: the prover stops at the first constraint it breaks, in the witness (Groth16), the gate table (PLONK) or the trace (STARK). A proof made for one wallet and sent from another fails, because the public inputs differ: at the pairing check (Groth16, PLONK) or at the out-of-domain check (STARK).
- Where the lab computes a value, it uses toy parameters and says so. The Merkle tree hashes the rows of the extended trace with SHA-256, and its hiding randomness comes from a fixed seed, which the page states. FRI folds over a small prime field, with challenges drawn from a hash of the transcript. The scheme's own field, hash and folding are those of 15.17. Elliptic-curve points and pairings are drawn, not computed, and say so.
- Nothing in the lab proves or verifies anything (15). Every size, time and compute figure in it is marked as a measurement, a spec estimate or a placeholder.

With reduced motion, the stages change without movement: whatever brings a stage on screen shows it whole at once. A jump pauses the run and shows the chosen stage whole, without a loop. The stage control and R are not offered, and each stage can still be stepped through or jumped to.

**Board input.** A board is filled with the keyboard, the mouse or touch, the same way when a creator enters a puzzle and when a solver enters a solution. The creator form can generate a puzzle whose givens pass 5.5 and have exactly one solution; for 16x16 it says when uniqueness was not proved. The solver page can fill in a solution found by a solver in the browser, and says so when the puzzle has none or the solver gives up after 10 seconds. Both work on the simulation and on devnet, so that the chain actions can be tested without typing a board each time. They add nothing the program does not already allow (14.1).

**Where the data comes from.** On devnet the app lists accounts with `getProgramAccounts`, filtered by account size, discriminator and the `mode` byte, plus the creator or solver address for the "mine" views. A bounty of a mode the SDK does not know is left out. Winner records are listed the same way, by bounty and by solver. Phase is computed from the deadlines and the chain's clock. This needs no infrastructure and is enough for devnet. It does not scale (12.6).

**Creator mode.**

- A form for the board, the asset, the prize per winner, the winner count and the schedule. The board can be typed or pasted.
- A check when the creator presses Create, before the wallet is asked to sign, or, on the simulation, before the action runs. A board that fails the givens check (5.5) is refused. Otherwise the in-browser solver solves it; a board the form generated and the creator did not edit counts as solved. If the board has no solution, the no-solution warning below is shown, and Create stays disabled until the creator ticks a box stating that nobody can win this bounty. With the box ticked, Create proceeds for that board; any edit to the board clears the box. If the solver stops after 10 seconds without a result, the warning says that this was not checked, and Create stays available.
- The cancellation warning below, visible in the form whenever it is open, beside the total the creator will deposit.
- A list of the creator's bounties with phase, commits so far, winners so far and time left.
- A close action: it refunds unwon prizes after the reveal deadline and closes the bounty once every winner is paid. Unpaid winners can be paid from here.

**Solver mode.**

- A list of bounties in the commit phase, with prize, board size, time left and number of commits already made.
- A board to fill in, checked in the browser before anything is sent.
- A guard on committing again. It applies when the connected wallet already has a Submission on this bounty in state `Committed` whose `bounty_created_slot` equals the bounty's `created_slot`; a Submission left from an earlier bounty at the same address counts as none. If the board gives the same commitment as that Submission, the app sends nothing, stores the solution in this browser as for a commit (Stored solutions, below), and says that this solution is already committed. Otherwise, before the wallet is asked to sign, or, on the simulation, before the action runs, it shows the repeat-commit warning below and asks the solver to confirm; if they cancel, nothing is sent. The confirmation covers the commitment the Submission held when the warning was shown: when the SDK's read before it signs shows another, or shows one where no warning was shown, nothing is sent and the app asks again, for the commitment it holds now. While a commit from this wallet on this bounty is pending, from the first signature until the SDK's commit call ends with the outcome known, or, if it is unknown, until no transaction sent for it can still land (7.2), the app sends no other from any tab of this browser.
- A list of the solver's submissions, each with its next action and when it opens: reveal, claim, or recover rent.
- Stored solutions. The app keeps each commit's solution in `localStorage`, or in the page's memory when the browser refuses storage, and asks the browser to keep its storage (`navigator.storage.persist()`). Each entry records the solution, its commitment, the bounty and solver addresses and the bounty's `created_slot` at the commit; the commitment and that slot identify it. An entry on devnet also carries what 7.2 records with it: the pending commits and the slot of a landed one. An entry is written before the wallet is asked to sign, or, on the simulation, before the action runs. A commit never overwrites an entry with another identity, and a refused write leaves an earlier copy in place. The reveal uses the entry that matches the Submission's commitment and `bounty_created_slot`, read at finalized commitment. When none matches, the solver can enter the solution on the board, and the app sends the reveal only if that solution gives the Submission's commitment. The app deletes an entry only on the clock, the Bounty and the Submission read together, in one request at finalized commitment that is answered at or after the entry's `created_slot`: separate reads can come from nodes that lag each other, and a finalized answer from before the bounty's creation shows no Bounty. Without such an answer nothing is deleted. It deletes the entry only when one of these holds: no Bounty exists at the entry's bounty address, or its `created_slot` differs from the entry's; the Bounty's `refunded` is set; the finalized clock is at or after `reveal_deadline`; or the finalized clock is at or after `commit_deadline` and the solver's Submission is not in state `Committed` with the entry's commitment and slot. On devnet a failed commit leaves its entry (7.2). On the simulation, where commits hold one lock across tabs, a commit that is known to have had no effect removes the entry it wrote: the signature was refused, it was refused before sending, it was included with an error, or it can no longer land. An entry with the same identity that existed before that commit is kept, and so is one whose commitment the chain holds.
- The result: won and paid, verified but not a winner, or missed; on devnet also closed, with the result not known (Devnet, above).

**Warnings the app shows.**

- The mint has a freeze authority or a close authority, or is not a well-known token.
- N or more commits already exist. Commits cost nothing to make and may be junk; only verified reveals count.
- The solution is stored only in this browser until reveal, and the browser may remove it.
- The browser refused storage, so the solution is kept only in this page's memory, and closing or reloading the page loses it. A commit says so and asks before the wallet is asked to sign, or, on the simulation, before the action runs, and the message after the commit says it again. While the question is open it holds up no other action, in this tab or another, and it ends as if answered with no when a commit is no longer possible, or when the account, the bounty or the page changes. If the browser refuses the solution only after it was not asked about, nothing is signed.
- No solution stored in this browser matches the commitment on-chain.
- The same board is still in its commit phase in another bounty, so revealing here publishes the solution there. Two boards of one size count as the same when every filled cell of one is filled with the same digit in the other. The solution of the fuller one always solves the other, and that of the sparser one does when it has only one. A bounty whose own board has no filled cells is warned only about others like it, because its solution is one of many. Boards that share a solution in another way are not noticed (14.1).
- On a token bounty, paying another winner creates their associated token account when it is missing, and the payer pays its rent.
- The board has no solution, so nobody can win and the deposit stays locked until `reveal_deadline` (5.5); or the in-browser solver stopped after 10 seconds, so whether it has one was not checked.
- A bounty cannot be cancelled. Prizes nobody wins return to the creator from `reveal_deadline`, through the close action (5.4). The warning shows, as a date and time, the `reveal_deadline` the transaction would carry, estimated from the chain's clock (7.2).
- Committing again replaces the earlier commitment and takes the next sequence number, behind every commit made since (5.3). The new commit can rank below solvers the earlier one would have beaten, it can lose immediate payment (5.4: a number below N is paid at reveal, and the new number may be N or above), and a solution stored for the earlier commit, in this browser or another, no longer reveals.
- On devnet, the balance of the connected wallet or of the devnet demo key, read at confirmed commitment, is below 5,000 lamports plus the rent-exempt minimum for 112 bytes, the size of a Submission account (5.1), read with `getMinimumBalanceForRentExemption`. A balance equal to that sum shows no banner. The priority fee (7.2) is left out. This warning is a banner on every page, not only beside an action, framed and coloured as a warning. It shows the balance and the address, with a button that copies the address, says to fund it only from the devnet faucet, and links to the Solana Foundation's devnet faucet, https://faucet.solana.com, opened in a new tab with `rel="noopener noreferrer"`. Beside that link a second button switches to the simulation, which needs no SOL. A click, tap or Enter on the faucet link, in the banner or in the wallet menu (Wallet, above), also copies the full address to the clipboard, because the faucet page takes no address from a link. The copy is requested in the click, and the click is not stopped, so the faucet opens either way. Before it is followed, the link or a line beside it says that clicking it copies the address. A line beside it then says that the address was copied and to paste it on the faucet page and choose devnet; that line stays until the page has been visible for 10 seconds in a row after the click. When the browser refuses the copy or has no clipboard, the line instead shows the full address, selectable, and says to copy it, paste it on the faucet page and choose devnet; that line stays while its banner or menu is shown. Either line goes with the banner or menu that holds it. The balance is read when the account is connected or made, every 15 seconds while the page is visible, and when the page becomes visible or regains focus. A failed read changes nothing until a read succeeds. The banner goes after the first read that shows enough.

## 9. Testing

| Level | Tool | What it covers |
| --- | --- | --- |
| Unit | `cargo test`, property tests | `sudoku-core`: valid boards pass, any single-cell change fails, malformed givens fail |
| Instruction | Mollusk | Each instruction alone: the success path, and one test per check that makes it fail |
| Flow | LiteSVM | Whole lifecycles with real SPL Token, Token-2022 and Associated Token Account programs; clock moved across deadlines |
| Attack | LiteSVM | Every row of the threat model except 29, 30, 32 and 38, and 31, which the SDK tests cover |
| Circuit and verifier | `cargo test`, Mollusk, LiteSVM | The levels of 15.13 |
| Compute | Mollusk bencher | Compute units per instruction and board size, with the variants of 5.8, committed as a report |
| SDK | LiteSVM through the Kit plugin, and the Rust crate; for landing, a fake transport that drops, delays and lands transactions and reports block heights and statuses | Each SDK action end to end, `solve` in both modes included; the uploads of 7.5: a proof opened, written and submitted, a lost part signed again and no other, the limit of three signatures for a part, the stop when the bounty expires or fills up, the upload closed after a call without a win and left after an unknown outcome, `recoverRent` and `listProofUploads`; both SDKs produce the same commitment for shared vectors. Landing: no new signature while the old transaction can still land, while a status exists or while a status query fails; a higher fee after expiry, within the cap; the limit of three signatures; an unknown outcome; a wallet that changes the blockhash or can only sign and send. Committing: a repeated solution sends nothing and is stored, a different one is refused unless replacing is asked for, and refused when the commitment named for replacing is not the one held, also when an earlier commit lands while the call waits, a Submission of an earlier bounty instance does not count, a pending commit blocks another, also after a restart. The reveal gate, the reveal sent alone when its claim fails, and the schedule limits of 7.2. Reads: repeated with growing pauses, until the deadline for a commit and a reveal and for two minutes otherwise, and not after a malformed request; a lagging node's answer is never used, for a repeated commit, a repeated reveal or a simulation; a list for a solver with no Submission is empty at once, on a transport that gives an empty read the slot 0. A blockhash the node does not know, a transaction already processed, a limit that is too low. Compute limits with a full winners list and with Token-2022, with and without every allowed extension. A fee payer never acts, and does not sign what the wallet changed. A stored solution is not deleted on separate reads or on an answer older than its `created_slot`. A failed commit keeps its entry and removes its own records, also when the same solution was committed through another client and that commit is pending or has landed. Several saves of one entry at once, also while the first is still writing, and in the TypeScript SDK without hard links; a later save keeps the entry's records; updates at once in one process lose no record; a damaged file is renamed aside and the entry created. A stored solution that does not give its commitment is not revealed, and one kept in memory is found when the configured store cannot be read. A reveal started before its Bounty is finalized waits for it, or fails with `RevealNotOpen` when told not to wait. `recoverRent` refuses a Submission that can still win, also at the instruction level. The modes of the store's directories and files, and a link placed under a temporary name. Expiry noticed by the slots of answers, under rate limits, slow answers and late timers. A request without an answer: the 30 seconds, an abort, a send that counts as sent while resends go on, and a failed simulation that arrives after a resend: no second version is signed while the first can land. Running out of compute under both of its names, over RPC and LiteSVM, in the reveal and after it. A missing Submission with and without a record of a landed commit, and from a lagging node; the Submission read again after a failed reveal. An unknown create carries the address and the `id`, and the same `id` funds no second bounty. The wallet signs alone before a separate fee payer that pays for a token account; a claim for another solver without a fee payer. In the Rust SDK, in place of the wallets that change a transaction or can only sign and send: a signature that does not fit the message, from the wallet and from a separate fee payer. Also in the Rust SDK: a request whose thread ends without an answer; one client used from two threads; the text of the TypeScript file store, read and written; the finalization handle; and that `Debug` shows no solution. Its RPC transport against a local HTTP server: the requests it sends, a rate limit with and without the pause asked for, a refused request, a node that is behind, a failed simulation, and a list of more than 100 accounts |
| App | Vitest, Testing Library | The app's port of 5.5 and of the commitment; the simulation against the checks of 5.3, the timing of 5.4 and the errors of 5.7; puzzle generation and the uniqueness it reports; board input by keyboard and pointer; that the Worker serves no server function or API route, that no request to it carries a solution, and the security headers of every page and of the static files; the creator's solvability check and its confirmation; that an identical repeat commit on the same bounty instance sends no transaction and stores the solution, and that one on a re-created bounty does; that a cancelled repeat-commit warning sends nothing; that no second commit is sent while one is pending; that a commit never overwrites another commitment's stored solution and that the reveal uses the entry the Submission holds; each deletion condition for stored solutions, and that none deletes an entry whose Submission still holds it in state `Committed` before `reveal_deadline`; that on the simulation a failed commit removes its entry only when known to have had no effect, and keeps an earlier entry with the same identity; that a transaction landed in one tab survives a save in another, and that two tabs never hand out one sequence number; the memory-only and mismatch warnings; that a commit asks first when the solution can be kept in memory only, and that a reveal does not wait behind that question, nor the question outlive the commit phase; that a board with one more or one fewer filled cell counts as the same board, and another board does not; that a page does not reload itself while an action runs, nor when it keeps a solution or a create's record in its memory only; devnet, through the SDK against the real program on LiteSVM and against a transport that fails, delays and limits the rate: create, commit, reveal with its claim, a claim for another solver, close and recover rent, for SOL and a token, from the screens' own actions; each rule of Devnet in 8, among them that nothing is read from the program or signed before the genesis hash is devnet's, that an unknown outcome is never shown as a failure, that a second create after an unknown one cannot make a second deposit, also after a reload after a create in between that the user cancelled in the wallet or that failed before it was sent, and after a refresh in this or another tab that showed the bounty, that a create started while another runs is refused, that a first visit opens devnet and hydrates without a mismatch, that a confirmation to replace a commit does not cover another commitment, and that a mint outside the app's list is never shown by its own name; that its full address is on the bounty's page and in the warning; that the create form shows the warnings about a mint; that each kind of SDK error and each progress report reaches the screen; that the app's and the SDK's board checks and commitments give the same answers on the shared vectors; on every network, that a remembered wallet is shown as disconnected and nothing is read for it before it reconnects; that the simulated creators and solvers run in one tab only and stop when turned off; that the demo key signs no message and no transaction built outside the app's send functions, nor one with another fee payer, an address lookup table or an instruction outside the list of 8, nor any while no action runs, and is not offered when IndexedDB is refused or Ed25519 is missing; that storage persistence is requested; that a chosen network is remembered, the simulation as well as devnet; that the devnet demo key is non-extractable, kept across reloads, never replaced, and offered only when the endpoint's genesis hash is devnet's; the no-SOL banner below, at and above its threshold, on every page, its refresh on its interval and on focus, its faucet link, its copy button and its switch to the simulation; the wallet menu's devnet balance, what a commit needs, copy button and faucet link, above the banner's threshold too; that the banner and the wallet menu say to fund the address only from the devnet faucet, and that before a click the link or a line beside it says that clicking it copies the address; that a click on the faucet link, in the banner and in the wallet menu, writes the full address to the clipboard and says to paste it on the faucet page and choose devnet, and that this line stays until the page has been visible for 10 seconds in a row after the click; that when the write is refused or the clipboard is missing it shows the full address to copy and says to paste it on the faucet page and choose devnet, and keeps that line while its banner or menu is shown; and that in every case the click's default action stands, with the link's address, new tab and `rel` unchanged; that on devnet, once the genesis hash is devnet's, the account button shows the balance from the same reads and makes no balance read of its own, cut, never rounded, to at most 4 decimal places with trailing zeros dropped, in SOL; a placeholder before a read for that account succeeds, including after switching to another account and back; the warning colour only while the no-SOL warning shows for that account; no balance with no account; no devnet balance on the simulation; on devnet, the address alone while the genesis hash is unread, unreadable or not devnet's; that on the simulation, once this tab has loaded the world, it shows the simulated balance cut the same way, with a placeholder before a read for that account succeeds, including after switching account or network and back, follows a change to the account's SOL made in this tab or in another tab, never takes the warning colour and makes no devnet read; that it never loads or creates the world itself, showing the address alone until a screen or the wallet menu loads it, even when a world is saved; and that in the header its width style in every state is the minimum width it has with no account, with no fixed or maximum width, and nothing in it is truncated to fit; that every scheme's stub verification fits one transaction, the STARK's after its upload; in proof mode, that the creator's schemes form one radio group, so exactly one is chosen, and that devnet offers only those the SDK knows and the app can prove; that the warning about a one-party setup is on the form and on the bounty's page; that the simulation's creation and submission make the checks of 15.10 in their order and with their errors, and refuse no scheme, an unknown scheme and one the board size lacks with `UnsupportedScheme`; that the solver's "Prove with" menu shows only the bounty's scheme; on devnet, through the SDK with the real prover against the devnet build of the program on LiteSVM: create, prove and be paid, for SOL and a token, the winners on the bounty's page, close and recover the record's rent; that a cancelled proof sends nothing, that a program without the scheme is reported as such, that no prover module or key is fetched before a proof starts, that no solution of a proof-mode bounty is stored, and that a bounty with an unknown scheme is shown and not offered for solving; the policy that allows WebAssembly on `/assets/` and on no page; for each proof system, the stages of Under the hood in order, each with its drawing, its plain words and a text equivalent; that the first Groth16 on-chain stage's plain words and text equivalent name the point check before the folding of the public inputs; in a live run, on the solver page and on the How it works page, that the stages are labelled as drawn, not computed, with placeholder shares, that the prover's stages follow the stub's stages, that an inline proof's verdict waits for the transaction's result and the view says its verifier stages happen in one transaction, that a refusal by a check before the verifier marks the verifier's stages as not reached, that the verdict of a run that ended without a failed check names what ended it and is never shown as rejected by the verifier, that a run whose outcome is not known is shown neither as accepted nor as a failure, says that the winner and the prize are not known when the transaction that pays, or one that the app cannot name, was signed and that neither happened when it was not, and marks the stages of the transaction in question as not known and those never signed as not reached, the endings that the simulation does not produce tested with a run given to the view directly, that the STARK's upload follows its transactions and its verifier's stages the one that verifies and pays, that each of these stages names what it checks, and that the stages can be stepped through after the run; the link from a proof operation's entry in the view of on-chain activity to the lab for its proof system; that the lab makes no RPC request and uses no connected wallet or simulated world, that it opens on the proof system its address names and its address carries nothing else, that the keyboard reaches every control, and that play, pause, step, speed, restart and the jump list work; that a jump from the list pauses a playing run and loops the chosen stage, from its beginning to its end, a rest and again, until the run is played or restarted or another stage is stepped or jumped to; that the stage control stops a looping stage, in its rest too, and that the stage goes on looping when continued or replayed; that the bar puts the view's name, the playback controls and the speed control in that DOM order, in the lab and in a live run's view after the run; that the bar's tooltips are set to open below it; that the bar, in the lab and in a live run, while it shows the run's line and after, names the view at its left, with the scheme in a live run, names the current stage with its number and the number of stages while it is held under the header, follows the current stage as it changes, and names the view again once it is back in place, with the view's name kept for screen readers; that for each proof system every stage's drawing has parts that respond, and that its text equivalent gives each part's hint; that pointing at a part, or tapping it, brings it and its linked parts forward, fades the rest and shows its hint, hidden from screen readers, with no part of a drawing focusable; that pointing away, leaving the drawing, a second tap, a tap outside its parts, Escape, a change of stage or the drawing starting again clears it; that where the bar is too narrow for the four speeds the speed control is one button naming the current and the next speed, and that presses go ¼×, ½×, 1×, 2× and back to ¼×; that the controls, apart from the list of stages, sit in a bar before the stages, the stage control among them; that a step starts the stage it lands on from its beginning, goes on through the run while it plays, and while paused, a looping stage included, plays that stage to its end and stops; that pause stops the drawing where it is; that the stage control stops a moving drawing, continues a stopped one, replays one that has ended, and pauses a playing run; each shortcut in the lab, Space, the arrows and Home with focus anywhere on the page and R with focus in the view, and none with Ctrl, Alt, Meta or Shift held, with focus in a text field, on a button (Space) or on the speed, proof-system or variation choice (the arrows, Home and Space), while a dialog or sheet is open, or for a disabled control; in a live run, the bar with the run's line from the start, replaced by the controls when the run ends, and the shortcuts only with focus in the view; that the wrong-solution and copied-proof variations fail at their stage for each proof system; the toy-parameter, fixed-seed and "drawn, not computed" labels; that its Merkle root and FRI folding equal values the test computes on its own; and that with reduced motion whatever brings a stage on screen shows it whole at once, the stage control is not offered, each stage can still be stepped through, and a jump pauses the run and shows its stage whole without looping, the bar's names change without sliding, and the highlight changes without transition; on devnet, each name a node has for a fee payer that cannot pay gives a message that asks for SOL; a landed one says that the fee was paid; a screen whose first read fails does not say that nothing was sent, and a failed read runs again by itself after 20 seconds, only while the page is visible; a bounty seen and then gone is shown as closed, and one never seen, or seen before a change of network, is not; the reader's own paid win is shown as theirs; a fully paid bounty shows no countdown to its reveal deadline; the submissions of an account that has none are shown as none; that a transaction in the view of on-chain activity, the note of a finished action, an error that names signatures and a bounty's page link to the explorer on devnet, with the full signature or address, the devnet cluster, a new tab and `rel`, that no link shows before the transaction is sent, that the copy buttons write it in full and show it in full when the clipboard is refused, and that the simulation shows no such link |
| CLI | LiteSVM through the Rust SDK's transport, with the genesis hash given by the test; the built binary for usage and exit codes | Each subcommand end to end, and `e2e` for SOL, SPL Token and Token-2022 with a clock that moves as it waits; that nothing is signed or deleted on mainnet-beta or when the genesis hash cannot be read, that `e2e` refuses any other cluster but devnet and the same computer, and that it sends nothing when the creator holds too little; that a create's `id` is printed before it signs; that a node that lags behind the step before does not stop `e2e`; that a commit whose solution cannot be stored is not sent; that each cluster has its own store, also under `--store`; that `create` prints the whole deposit before it signs, and `status` and `commit` a mint's authorities; that no control character of a node's text reaches the terminal; amounts and durations at their limits; that a solution or an endpoint's access key appears in no output; the modes of the key files; the exit code of each kind of failure, with every signature of an unknown outcome; that the commands a failed `e2e` gives finish the run |
| Devnet | CLI `e2e` | The full scenario for SOL, SPL Token and Token-2022, in both modes (7.4) |
| Manual | Web app | Creator and solver walkthroughs with a real wallet on devnet, and a pass on the simulation, proof mode with each scheme included, and on the Proof lab, including that the bar of controls stays in view on a tall drawing, on a desktop and on a phone, and that the bar's tooltips open below it and do not cover the header; that the bar's name gives way to the current stage when the bar is held under the header and returns when scrolled back, on a desktop and on a phone; that the playback controls sit centred in the bar, with the view's name at their left where it fits and the speed control at their right, and that value chips are rounded, on a desktop and on a phone; that a mouse and a phone tap highlight a drawing's parts and show their hints, and that a hint of two sentences does not cover its part on a phone; and a read of each stage's words, notes, labels and hints, and of the words in its drawing in the Proof lab, in each of its variations and in a live run of each proof system, for a term of the field left unexplained, a mark or qualifier dropped, or a claim that this specification does not make |

**Coverage rule.** Each item of the manual security checklist maps to at least one failing test that asserts the specific error (5.7): wrong signer, wrong owner, not writable, wrong PDA, wrong account type, re-initialization, duplicate accounts, wrong program id in a cross-program call, overflow, incorrect close. Each `unsafe` block has a test at its length boundary.

**Token matrix.** Flow tests run on an SPL Token mint, a plain Token-2022 mint, a Token-2022 mint with allowed extensions, and one mint per rejected extension.

**Mode.** Creation fails for an unknown `mode` and, with `mode` 0, for a non-zero `scheme`. `commit`, `reveal`, `claim_*` and the last case of `close_submission` fail on a proof-mode bounty, `submit_proof_*` and `submit_uploaded_proof_*` fail on a commit-reveal bounty, and all of them and `close_bounty_*` fail on a Bounty account built by the test with an unknown `mode`. Both SDKs leave a bounty of a mode they do not know out of their listings.

**Verifier.** Each check of 15.11 and 15.16, and of 15.17 once it is built, has a test that makes it fail and asserts its error (15.13).

## 10. Deployment

- **Build.** There are two builds of one source, and they go to different directories so that neither is taken for the other.
  - `cargo build-sbf` writes `target/deploy/sudoku_bounty.so`. It verifies no proof scheme (15.6).
  - `cargo build-sbf --features devnet-test-keys --sbf-out-dir target/deploy-devnet` writes `target/deploy-devnet/sudoku_bounty.so`, the only one deployed to devnet. Deploying the other one over it would leave funded proof-mode bounties unwinnable until they expire.
  - Both files have the same name, and leaving out `--sbf-out-dir` puts the devnet build where the other belongs. So before a deploy the file itself is searched for the marker of 15.6: a build for devnet has it, and a build that has it is never deployed anywhere else.
  - The tests need both, and the test program of 15.13 in `target/deploy-harness`. A missing one fails them. CI builds all three.
- **Deploy.** `solana program deploy` to devnet, run by the developer. The program id comes from a keypair kept outside the repo.
- **Upgrade authority.** The developer's devnet key for the duration of the project. This is stated in the README.
- **IDL on-chain.** Published with the Program Metadata program, so explorers can decode the program's instructions and accounts.
- **CI.** Format, lint, build, all test levels except devnet and manual, and the generated-code drift check. For the web app: lint, type check, tests and build.
- **Web app.** On a push to a deploy branch named in the workflow, once every other CI job has passed, CI deploys the app to its Cloudflare Worker with Wrangler, if the commit is still the head of its branch. The Worker is not the program: deploying it changes nothing on-chain.
  - While the app is built on its own branch, that branch deploys too, and the developer accepts that its unmerged work is public. Both branches deploy to one Worker, so a commit of that branch that does not contain the head of `main` is not deployed, and its run fails so that it is noticed: it would put an older app, without the fixes on `main`, in place of a newer one. A commit of `main` that `main` has moved past is no longer its head, and is skipped like any other such commit. Deploys run one at a time. GitHub keeps one waiting run and cancels it when another queues behind it, so the developer runs a deploy of `main` that shows as cancelled again.
  - The developer creates the Cloudflare API token, limited to editing Workers on one account, and stores it with the account id as secrets of a GitHub environment that only the deploy branches can use. Agents never read, print or use the token, and never run a deploy.
  - Agents push to a deploy branch only when the developer asks.
- **Keys.** Automated agents hold only a throwaway devnet key. Program deploys and anything touching the upgrade authority are done by the developer.

## 11. Alternatives considered

All were rejected except 11.4, which is deferred to phase 2.

### 11.1 Plaintext submit

The solver sends the solution; the program checks it and pays at once.

- **For.** One instruction, one transaction, instant payout. Matches the brief's wording literally. Least code.
- **Against.** Winners 2 to N can copy the first winner's transaction. A validator can copy a solution in flight and land first.
- **Why rejected.** The prize goes to the fastest copier, which fails the brief's threat assumption.

### 11.2 Creator-supplied solution hash

The creator stores a hash of the answer; the program compares hashes and skips the sudoku rules.

- **For.** The cheapest possible check. Works for any puzzle type.
- **Against.** The creator can post a hash of junk, so a bounty can look real and be unwinnable. A puzzle with several valid solutions accepts only one. Copying is not addressed.
- **Why rejected.** It adds trust in the creator and solves nothing. Checking sudoku rules on-chain is cheap.

### 11.3 Rolling commit-reveal with a per-solver delay

A solver commits at any time and may reveal once the commitment is older than a fixed delay. Commits made after the first reveal, or within the delay before it, are void.

- **For.** The first solver is paid within a minute or two. No schedule. The bounty can close right after the Nth winner, as the brief says.
- **Against.** The first reveal publishes the solution, so later commits must be refused. A solver who finishes a minute after the first one gets nothing, even with N = 5. The delay must outlast a transaction's lifetime, so safety rests on network timing details.
- **Why rejected.** It breaks the multi-winner requirement for honest solvers. This was the closest call: its payout speed is a real advantage that the chosen design gives up.

### 11.4 Zero-knowledge proof (deferred to phase 2)

The solver proves "I know a valid solution, and this proof is bound to my wallet" without revealing the solution, and the program verifies the proof. The points below are written for Groth16, the proof system that is cheapest to verify on Solana. Section 15 compares it with others.

- **For.**
  - The only design that meets the brief literally under its threat assumption: one transaction, instant payout, close after the Nth winner.
  - The solution never becomes public, and a proof cannot be reused by another wallet. There is no reveal phase, so no waiting for a commit deadline, no missed reveals (12.3) and no leak between bounties that share a puzzle.
  - On-chain verification is affordable: about 91,000 compute units for a 4x4 board over BLS12-381, measured, and more for the larger ones (15.4).
- **Against.**
  - **Setup secret.** Groth16 needs a setup per circuit, and the setup uses secret random values. Whoever keeps them can forge a proof without a solution and drain every bounty of that board size. Nobody can verify that the values were destroyed. Unlike an upgrade authority, this power cannot be revoked or seen on-chain. The defence is a ceremony with several independent participants, repeated after every circuit change.
  - **Missing constraint.** The sudoku rules must be restated as equations, and a proof covers only what the equations pin down. One missing equation lets a non-solution pass. For example, checking that a row sums to 45 and multiplies to 362,880 accepts `1,2,4,4,4,5,7,9,9`. Tests with honest inputs still pass, so the flaw stays silent until someone exploits it. Finding such flaws is specialist review work.
  - **Own verifier.** No Solana crate verifying Groth16 over BLS12-381 was found, so the program carries its own (15.4). A check missing from it is as silent as a missing constraint.
  - **A circuit per board size.** A circuit has a fixed size, so 4x4, 9x9 and 16x16 each need their own setup and verifying key, even when one source describes all three (15.12).
  - **Proving in two places.** Both SDKs submit solutions, so proofs are made in the browser and in Rust with identical encodings. Depending on the toolchain that is one prover or two (15.5). Each client ships circuit files and proving keys.
  - **A second kind of code.** The circuits sit next to the program, whether written in a circuit language or with a Rust library. Review effort moves from account security, which the brief's review focuses on, to cryptography.
- **Does not fix.** One person using several wallets, or a creator who solves their own puzzle (12.2).
- **Why not first.** The weaknesses left in commit-reveal are bounded and testable: a payout is delayed, or a solver loses their own prize by missing the reveal window or being crowded out of it (12.3, 12.4). The failures this design adds are total and silent: a leaked setup secret, a missing constraint or a missing check in the verifier lets an outsider take every pool, and ordinary tests show neither. That is the wrong trade for a first version. It follows as phase 2, once commit-reveal has shipped (15).

**Variant: zkVM, rejected.** The check is written as ordinary Rust, and a zero-knowledge virtual machine proves that it ran. That removes the hand-written circuits and the missing-constraint risk. Verifiers for such proofs exist on Solana (`sp1-solana`). It is rejected on one requirement: solvers submit from the browser (R10), and a proof small enough for a Solana transaction has to be produced on a server-class machine. For SP1, published figures for that step range from about 32 GB to 128 GB of memory, depending on the version. The app has no backend (11.9), and handing the solution to an outside proving service means trusting it not to claim the prize itself. Proving time, service cost and the verifier's compute cost were not checked.

### 11.5 Wrapped SOL only

Treat SOL as a token, so the program has one custody path.

- **For.** Less program code and fewer tests. Uniform accounting.
- **Against.** The brief names native SOL as a prize type. Every SOL user needs a wrapped-SOL token account, with extra steps to wrap, create and unwrap.
- **Why rejected.** The brief's wording, and the user experience. A close call: the native path is small, but it is a second path to secure.

### 11.6 Anchor, native `solana-program`, Quasar

| Option | For | Against |
| --- | --- | --- |
| Anchor | Most widely used. Generates account checks, serialization and the IDL | More compute and a larger binary. Checks are generated by macros, so a reviewer must know what they expand to |
| Native `solana-program` | No generated code. Long track record | Copies and deserializes account data. Being displaced by Pinocchio for new programs |
| Quasar | Anchor-style ergonomics without copying | Beta and unaudited |

**Why rejected.** The team's direction is Pinocchio, and writing every check by hand is part of the purpose of this project.

### 11.7 Global bounty counter

One program-wide account hands out sequential ids; a bounty's address is derived from its id alone.

- **For.** Ids are never reused, which removes threat 15 outright. Bounties can be listed by counting. Ids are short.
- **Against.** Every creation writes the same account, so creations cannot run in parallel. It needs an initialize instruction and a singleton to protect.
- **Why rejected.** A shared write-locked account is the pattern Solana's execution model penalizes, and the chosen design gets the same safety from one stored slot number. At this project's scale the contention would not be noticeable.

### 11.8 One instruction with optional accounts

A single `create_bounty`, `claim` and `close_bounty`, where the token accounts are present only for token bounties.

- **For.** Six instructions in place of nine. A smaller IDL.
- **Against.** The handler branches on which accounts are present, which is a common source of validation bugs. Each path is harder to read and to test exhaustively.
- **Why rejected.** A fixed account list per instruction is easier to verify by hand, and the SDKs hide the instruction count from users.

### 11.9 Backend indexer

A server follows the chain and serves bounties from a database.

- **For.** Fast filtering, sorting and history. No reliance on `getProgramAccounts`.
- **Against.** A service to build, host and keep in sync. If it is down or wrong, so is the app.
- **Why rejected.** Direct RPC reads are enough on devnet. It is on the pre-mainnet list (14.2).

### 11.10 Smaller decisions

| Decision | Chosen | Alternative | Reason |
| --- | --- | --- | --- |
| Ranking | Commit order | Reveal order | Reveal order starts a fee auction when reveals open |
| Unclaimed prizes | Stay in the bounty until paid | Return to the creator after a claim deadline | A creator could set a short deadline, fill the low sequence numbers with junk commits, and take back prizes that were won |
| Who may send a claim | Anyone; the payee is fixed | Only the solver | The payee cannot be changed, and a creator can pay winners to close the bounty |
| Bounty account size | Fixed 536 bytes | Sized to the board and N | One layout, a simple size filter and a plain IDL type; the extra rent is refunded |
| Cell encoding | One byte per cell | Packed nibbles | Half the bytes is not worth the bit handling |
| Vault | Associated token account, address stored | Custom PDA token account | Standard address, and the ATA program sizes Token-2022 accounts correctly |
| Deadlines | Unix time | Slots | Creators think in wall-clock time; slot length is not a constant |
| Starting the reveal phase | Fixed deadline | When N commits exist | N junk commits would start it at once; fixing that needs a bond per commit |
| IDL source | Shank annotations | Codama's Rust macros | Shank is documented and stable; see 13.7 |

## 12. Areas of concern

The build proceeds on the choices made in this spec. A reviewer's decision on any point below may change it, and each change is recorded in the change log (16) first.

1. **Departure from the brief.** The brief says the program pays the first N correct solutions and closes after the Nth winner. This design pays at reveal, so a solver who solves in an hour may wait days for a long commit phase to end. It closes after the Nth winner only when the first N committers all reveal. The only design that avoids both is the zero-knowledge one, which is deferred to phase 2 (11.4, 15).
2. **"N winners" cannot be enforced against one determined person.** One solver can commit from N wallets. A creator who knows the solution can do the same and take the pool back. No on-chain rule distinguishes wallets from people.
3. **A missed reveal is a lost prize.** Solvers must come back after `commit_deadline` and must still have their solution. The SDK and app reduce the risk; they cannot remove it.
4. **The reveal phase can be crowded.** Every commit, reveal and claim writes the one Bounty account, and anyone can spend that account's per-block compute allowance. Someone who gains when reveals fail, such as a creator or a lower-ranked solver, can pay to do it. A longer window and priority fees raise the cost; they do not remove the attack.
5. **Issuer risk is accepted for freeze authority and `MintCloseAuthority`, and refused for `Pausable` and `DefaultAccountState`.** The line is drawn by practicality, not principle (13.3).
6. **Listing through `getProgramAccounts` does not scale**, and public RPC endpoints rate-limit it.
7. **Some facts are unconfirmed.** Versions in 4.2 are a snapshot of a toolchain that moves quickly. solana.com was rate-limiting requests while this was written, so these were not checked against primary documentation:
   - the wallet-connection approach the official docs currently recommend;
   - the Rust toolchain version the install guide names;
   - that `Clock.unix_timestamp` never decreases between blocks;
   - the current per-account compute cap per block.
8. **The devnet program is upgradeable by a single developer key.**
9. **Two fields of the Bounty serve only proof mode.** `mode` and `scheme` cost three bytes per bounty, two instruction arguments with a check at creation, a mode check in the other instructions, one error and their tests. In return both modes share one account layout with no version change or migration, and the commit-reveal instructions refused other modes from the first deployment.

## 13. Open questions

1. Is commit-reveal as phase 1, with proof-based admission as phase 2, an acceptable order? Or is the zero-knowledge design expected first?
2. Is resistance to one person using many wallets in scope? If so, what identity source is acceptable?
3. Where should the line on issuer control sit? Today a freeze authority and `MintCloseAuthority` are accepted, and `Pausable` and `DefaultAccountState` are rejected. Rejecting `MintCloseAuthority` would remove the re-created mint case of 14.1.
4. Should a mint be accepted when a rejected extension is present but inert, such as a zero fee or an unset hook program? Is `TransferFeeConfig` worth supporting by treating the amount received as the pool?
5. Should the creator be able to end the commit phase early?
6. Are the bounds right: 60 s minimum commit window, 60 s gap, 1 hour minimum reveal window, 365 days maximum?
7. Shank or Codama's Rust macros for the IDL? The `codama` crate reached 1.0.0 in November 2026, but its documentation is still thin.
8. Which host and which RPC provider for the public app? The host is a Cloudflare Worker on `workers.dev`, chosen on 2026-12-23 (8). The RPC provider is still open.
9. Is a single-key upgrade authority acceptable on devnet?
10. Should `PermissionedBurn` be allowed? From its description it does not affect transfers.
11. Should `claim` stay open to any sender, or be limited to the solver and the creator?

Questions 12 to 17 are about phase 2 (15). All six are answered.

12. Which toolchain comes first? Answered on 2026-12-30: arkworks. One prover, in the program's own language, serves both SDKs (15.5), and the prototype proved in a browser in about 0.1 s.
13. How are the givens and the wallet address encoded as public inputs? Is the bounty address bound into the proof as well? Answered on 2026-12-30: in chunks of 31 bytes (15.3). The bounty address is not bound: a proof can be used again only by its own wallet and only for the same givens, and that wallet knows the solution.
14. May one bounty accept several proof schemes, given that it is then as safe as the weakest? Answered by the developer on 2026-12-28: no, a bounty accepts exactly one scheme (15.2).
15. Which board sizes get a circuit first? Answered on 2026-12-30: all three at once for the first scheme, because one circuit written for any board side serves them all. Each has its own key and its own tests.
16. When does a proof-mode bounty expire, so that the creator can take back unwon prizes, and which schedule arguments does its creation take? Answered on 2026-12-30: at `reveal_deadline`, from one hour to 365 days after creation, with `commit_deadline` zero (15.10).
17. How is a scheme that turns out to be broken switched off, and what happens to funded bounties that accept it? Answered on 2026-12-30: an upgrade removes its keys. Its funded bounties can then no longer be won, and their creators take the unwon prizes back at expiry (15.2).

Questions 18 and 19 are about the clients, and question 20 about phase 2. 18 and 20 are answered; 19 is open.

18. Does the app's simulation of the program stay as a demo mode once the SDK is wired (8)? Answered by the developer on 2026-12-28: yes. A first visit opens devnet.
19. Is it right that both SDKs refuse a commit that would replace the caller's earlier one, unless the caller asks for it (7.2, Committing again)? The alternative is to leave the guard to the app (8) and the CLI.
20. Which curve does PLONK (step 2 of 15.4) use, now that the Ethereum Foundation says to treat BN254 as insecure? Answered by the developer on 2026-12-30: BLS12-381, with gnark and a verifier written for this program. BN254 is not used anywhere in phase 2.

## 14. Limitations and pre-mainnet work

This list is updated during the build and delivered with the project.

### 14.1 Known limitations

- One person with several wallets can take several prizes, up to all N.
- A creator who knows the solution can win their own bounty. A bounty is only as credible as its creator.
- Prizes are paid once reveals open at the earliest, not at the moment of solving.
- A solver who misses the reveal phase, or loses the solution, gets nothing.
- Someone willing to pay can crowd a bounty's reveal phase and keep reveals from landing.
- The same puzzle posted in two bounties with different schedules leaks its solution from one to the other. The web app warns when the filled cells of one board contain the other's (8). It does not notice boards that share a solution in another way, such as other cells of the same solved board, or a board that was relabelled, rotated or mirrored.
- The program does not check that a puzzle is solvable or has one solution.
- A token issuer with a freeze authority can freeze the vault or a winner's account. A winner whose associated token account is frozen can still claim to another account they own, but nobody else can pay them. The same holds for a winner who turns on required memos for that account, or who gives an SPL Token account a new owner (6, row 28). An account with required memos cannot receive any payout from this program, even one its owner signs, and that includes the creator's refund: the payee has to name another account.
- A bounty's accounts stay open, with their rent, until every winner is paid. A winner who never claims, or cannot be paid, keeps that rent locked. The creator's refund of unwon prizes is not affected.
- An issuer whose mint has a close authority can, once the mint's supply is zero, close the mint, re-create it at the same address with a freeze authority, put one unit into the vault and freeze it. The final close then fails, and the rent of the Bounty and the vault stays locked. No prize or refund is at risk: a zero supply means the vault is empty, which happens only once every prize and refund has been paid. Closing the bounty promptly after the last payout avoids it.
- Token-2022 mints with fee, hook, delegate, pause, non-transferable, default-state or confidential extensions are not accepted, even when the extension is configured to do nothing. This excludes any stablecoin issued with them.
- Anyone can make every winner of a bounty wait for `reveal_deadline`, for a few signature fees, by re-committing from one wallet until the sequence counter passes N (6, row 6). Exhausting the `u32` counter, which would close commits for good, costs on the order of hundreds of SOL in fees.
- If the cluster's rent rate per byte rises while a SOL bounty is live, the last payouts fail until someone tops the Bounty account up to the new minimum. The top-up goes back to the creator at the final close. A fall in the rate has no effect.
- At most 32 winners. Three board sizes.
- In proof mode, one solution gives one person with N wallets all N prizes within seconds, and a bounty's pool is only as safe as its scheme (15.8).
- In proof mode, anyone who can crowd the Bounty account until the expiry keeps proofs from landing, and the creator gains from it (6, row 20).
- On devnet, whoever ran the setup of a Groth16 scheme and kept its secrets can take every pool that accepts it (15.6).
- A scheme that is revoked leaves the pools that accept it locked until their expiry (15.2).
- A proof that is uploaded takes about 50 transactions before the one that wins. A solver with a faster connection can take the last slot meanwhile, and anyone who watches the chain sees that a proof is on its way. A creator who knows the solution can use that warning to take the remaining slots first.
- A proof upload keeps about 0.13 SOL of the solver's rent locked until they submit or close it (15.17).
- After a `solve` of an uploaded proof with an unknown outcome, its submission can still land for about a minute. A second `solve` or a `recoverRent` in that time changes or closes the upload, and the submission then fails. The SDKs and the CLI say so, and do not prevent it.
- A solver's winner record keeps its rent locked until the creator closes the bounty (15.10). A creator who never closes a fully won bounty keeps it locked for good. The record could be released once every slot is taken, but the rule would then have a second case for the rent of 75 bytes.
- Deadlines are accurate to seconds, not exact.
- The web app's bounty list relies on `getProgramAccounts`.
- A commit first sent within about 90 seconds of `commit_deadline` gets one signature, so its fee cannot be raised if it does not land.
- A commit repeated from a device that has no record of the earlier one can rest on a lagging node's answer and land as a second commit, with a later sequence number. The same holds for two tabs or processes that commit at the same moment, for a commit from another device that lands while this one is being signed again after its blockhash expired, and after a reload when the solution was kept in memory only. Two processes that update one entry of the file store at the same moment can lose one of the two records, never the solution: a later commit may then not wait for the one whose record was lost. On a file system without hard links, a process that needs more than half a second to write a new entry, or finishes at the very moment another gives up on its file, can have that file renamed aside: both saves then count as having created the entry, and a record made in between stays in the renamed file.
- The SDKs, the CLI and the web app trust their RPC endpoint. One that lies about the clock or the bounty can have a solution revealed while commits are open, commit it first and keep the solver's own transactions from landing (6, row 32). One that lies about accounts or statuses can have a commit signed again, which takes a later sequence number, make a reveal look landed, or have a stored solution deleted. One that lets transactions land and reports them as expired has a commit or a reveal signed again until its deadline, and each version pays its fee, up to the cap (7.2). A check against the computer's own clock would stop only one of these lies. Use an endpoint you trust.
- A wallet that can only sign and send by itself cannot be used with the SDKs (7.3).
- The devnet demo key lives in one browser. Clearing the site's data, or the browser removing it, loses it and its test SOL. Anything sent to its address on another cluster is exposed in the same way (6, row 30). A script that runs once in the app's origin can replace the stored key with one whose secret it kept. Stored solutions live in one browser too, and the browser may remove them.
- In a browser that refuses storage, or once the site's data is cleared, the web app no longer knows of a create whose outcome was unknown. A create started then can make a second bounty with a second deposit; the unwon prizes of both return after their `reveal_deadline` (8).
- Once a bounty is closed, the web app's list of a solver's submissions shows a losing Submission left on it only in a browser that recorded it. From another browser its rent is recovered with the SDK only.
- The web app is trusted with the solution its user types in. A compromised app can read it during the commit phase and commit it first (6, row 29). The content security policy stops scripts from other origins and injected inline scripts. It does not stop a compromised dependency, nor a script already in the page from sending data out through a navigation, a new window, WebRTC or the RPC endpoint.
- Leaving devnet in the web app while an action runs ends that action after at most two minutes. What was signed is resent until then, about as long as a transaction lives, but nothing is signed again, and the simulation's screens do not show the outcome. The action can be started again on devnet.
- A solver program solves these boards far faster than a person, so a bounty tends to go to whoever commits first with one. The web app's auto-fill is such a program.

### 14.2 Before mainnet

- Decide the upgrade authority: a multisig, or none. With phase 2, "none" also means that no scheme can be added and a broken one cannot be switched off.
- External audit.
- Verified build, so anyone can check the deployed code against the source.
- `security.txt` with a disclosure contact.
- An indexer, or an RPC provider that supports the listing queries at scale.
- A second, independent RPC endpoint that has to agree on the clock and the bounty before a client reveals (6, row 32).
- The web app's list of well-known mints, each confirmed from its issuer's documentation. It is empty on devnet.
- Review the schedule bounds against real usage.
- Re-check the mint rules of 5.6 against each Token-2022 upgrade, in particular that no rejected extension can be added to an initialized mint.
- Rent and compute costs calculated per bounty and per solver.
- A decision on each open question in section 13.
- If the STARK scheme ships: an audit of its verifier and constraints, and parameters with at least 100 proven bits of security, which make the proof several times larger (15.17).
- If phase 2 ships: the BLS12-381 syscalls active on mainnet; a powers-of-tau phase over BLS12-381, since those made for BN254 do not serve; a setup ceremony with several independent participants for each Groth16 circuit, an audit of every circuit and verifier, and a build that contains no test-setup key, checked in the file that is deployed (10).

## 15. Phase 2: pluggable proof schemes

Sections 15.1 to 15.3, 15.6 and 15.10 to 15.13 are the design of proof mode and of its first scheme, Groth16 with arkworks. They follow the prototype in `prototypes/groth16-4x4/`, whose measurements they cite. The later schemes each got a section of their own before their code: 15.14 to 15.17.

### 15.1 Goal and requirements

A solver sends one transaction with a zero-knowledge proof of a valid solution, which it carries or, when it is too large, names in an account filled before. The program verifies the proof, gives the solver the next free winner slot and pays. There is no commit, no reveal and no waiting. After the Nth winner nothing more can be won, and the creator can close the bounty at once (R5, R6).

Requirements:

- Every scheme that the web app offers on devnet has a prover for the browser, on an ordinary laptop or phone. The STARK scheme gets its native prover first (15.17). The Rust SDK makes proofs for the schemes that have a native prover (15.2).
- No server sees the solution.
- The proof is verified on-chain within Solana's limits: 1.4 million compute units and 1,232 bytes per transaction. The proofs of steps 1 and 2 in 15.4 fit the transaction that verifies them. That of step 3 is uploaded first, and one transaction then verifies it and pays (15.17).
- The proof hides the solution and is bound to the solver's wallet, so a copied proof can pay only the original solver.
- One wallet wins at most one slot per bounty, however many times it sends a proof.
- Phase 1 bounties and phase 1 code keep working unchanged.

### 15.2 How it plugs in

| Where | Commit-reveal | Proof mode |
| --- | --- | --- |
| Program | `mode = 0`, `scheme = 0` | `mode = 1`, and `scheme` names the one scheme the bounty accepts. `submit_proof_sol` and `submit_proof_token` take a proof, verify it with the bounty's scheme, record the winner and pay, in one transaction. `submit_uploaded_proof_*` do the same with a proof from an upload, which has three instructions of its own. `close_winner_record` returns the record's rent (15.10) |
| Shared statement | Not needed | One written statement that every circuit implements (15.3) |
| SDKs | `commit`, then `reveal` | `solve` reads the bounty's mode. In proof mode it loads the prover for the bounty's scheme, makes the proof and submits it (7.5). When none is registered, as in the Rust SDK for a browser-only scheme, `solve` refuses with a typed error before proving. Each prover is a separate module behind a `SolutionProver` interface, fetched only when used |
| Web app | No choice to make | The creator picks the mode and one scheme. The solver proves with the bounty's scheme and sees its proving time, proof size and compute used |

What proof mode does to the program of commit-reveal:

- **Reused as built.** The settlement routines (4), the size and layout of the Bounty, the token rules (5.6) and `close_bounty_*`.
- **Added.** The two submit instructions, one per asset kind for the reason in 11.8, the winner record and the instruction that closes it, the verifiers and their keys. With the STARK scheme, the proof upload with its three instructions, and the two that submit from it.
- **Changed.** The creation checks for `mode = 1` (15.10), and the name of one field: `schemes` became `scheme`.
- **Not used in proof mode.** `commit`, `reveal`, `claim_*` and the ranking by sequence number. A verified proof takes the next free slot and is paid at once, so `winners_len` and `claimed` rise together.

Rules:

- **A scheme is a pair:** a proof system and the toolchain that makes its proofs. The program has one verifier per proof system and one verifying key per scheme and board size.
- **Scheme ids.** `scheme` is a number from 1 to 65,535, and `0` names no scheme. The ids are a table in the program:

  | Id | Scheme | Keys | Built |
  | --- | --- | --- | --- |
  | 1 | Groth16 over BLS12-381, arkworks | the one-party test setup of 15.6, for 4x4, 9x9 and 16x16 | only with `devnet-test-keys` |
  | 2 | Groth16 over BLS12-381, gnark (15.14) | a one-party test setup of its own, for 4x4, 9x9 and 16x16 | only with `devnet-test-keys` |
  | 3 | Groth16 over BLS12-381, Circom (15.15) | a one-party test setup of its own, for 4x4, 9x9 and 16x16 | only with `devnet-test-keys` |
  | 4 | PLONK over BLS12-381, gnark (15.16) | from Ethereum's KZG ceremony, for 4x4 and 9x9 | only with `devnet-test-keys` |
  | 5 | Hash-based STARK, Plonky3 (15.17) | none; fixed parameters, for 4x4 | only with `devnet-test-keys` |

- **Verifiers and keys are compiled into the program.** A creator chooses among them and cannot supply one. A verifier that accepts anything would let a creator take the pool back, which is the cancel this design refuses (6, row 19). A verifier in a separate program is allowed only if that program has no upgrade authority and its address is fixed in this one. Otherwise its upgrade authority could change what counts as a valid proof.
- **One slot per wallet.** A submit instruction creates a winner record at an address derived from the bounty and the wallet, and fails if one exists for this bounty instance. Duplicates are caught by wallet, never by proof bytes, because a valid Groth16 proof can be re-randomized into a different valid proof of the same statement. Without this rule one wallet could take every slot with one proof, and an action signed twice whose versions both land would be paid twice.
- **Expiry and full bounties.** A submit instruction fails at or after the bounty's expiry, once `refunded` is set, and once all N winner slots are taken. The refund of unwon prizes then still runs only when the list of winners can no longer change (6, row 25).
- **A scheme id never changes meaning.** A changed circuit or key gets a new id. Replacing the key behind an existing id would change the rules of bounties that are already funded.
- **Retiring a scheme.** An upgrade makes creation refuse its id. Bounties that already accept it keep it.
- **Revoking a broken scheme.** An upgrade removes its keys. Creation, `submit_proof_*` and `submit_uploaded_proof_*` then all fail with `UnsupportedScheme`. A funded bounty that accepts it can no longer be won, and its creator takes the unwon prizes back at expiry. There is no earlier way out, because an instruction that returns a pool early is a cancel.
- **No test key in a mainnet build.** Keys from a one-person setup (15.6) are compiled in only under a devnet build feature, and a test checks that the build without it has none.
- **One mode per bounty.** A bounty is commit-reveal or proof mode, never both.
- **One scheme per bounty.** A bounty accepts exactly one scheme, which its creator chooses (13.14), so its pool rests on that scheme alone. The submit instructions take no scheme argument: the Bounty names it. A bounty that accepted several would be as safe as the least safe of them. Schemes are compared side by side on separate bounties.
- **Board sizes.** Which board sizes a scheme supports is a table in the program. The first scheme has all three; later ones start with the 4x4 board (13.15).
- **Rust SDK.** It supports commit-reveal and the schemes whose prover runs natively in Rust. Other schemes are browser-only, and the SDK says so. The CLI's `e2e` run (7.4) covers only the native ones; browser-only schemes are tested through the TypeScript SDK.
- **Large proofs.** A proof that does not fit in one transaction is uploaded to a temporary account that belongs to the solver, and `submit_uploaded_proof_*` reads it from there (15.10). It is still verified and paid in one transaction. A proof system whose verification does not fit one is not supported.

### 15.3 Statement v1

Every scheme proves the same statement:

> I know a grid that satisfies the sudoku rules for this board size and equals the givens wherever they are filled, and this proof was made for this wallet.

- **Public inputs.** The givens and the solver's wallet address. The program derives both itself, from the Bounty account and from the signer. They are never read from instruction data.
- **Private input.** The solution.
- **Encoding.** For a field that holds every 31-byte number, as the scalar fields of BLS12-381 and BN254 both do:
  1. Cut the wallet's 32 bytes into chunks of 31 bytes: one of 31, then one of 1.
  2. Cut the `n * n` givens, one byte per cell in row-major order, into chunks of 31 bytes. The last chunk is shorter.
  3. Read each chunk as a little-endian number. The public inputs are the wallet's chunks, then the givens' chunks.

  | Board | Wallet | Givens | Public inputs |
  | --- | --- | --- | --- |
  | 4x4 | 2 | 1 | 3 |
  | 9x9 | 2 | 3 | 5 |
  | 16x16 | 2 | 9 | 11 |

  A field too small for 31 bytes, as in a STARK, has an encoding of its own (15.17). The encoding has test vectors shared by the program, the circuits and, once they have proof mode, both SDKs.
- **One-to-one.** Two different sets of givens for one board size, or two different addresses, never give the same public inputs: a chunk of 31 bytes is below the field's modulus, so no two chunks of one length are the same field element. Board sizes cannot be confused either, because each has its own key or, for a STARK, its own parameters.
- **The circuit unpacks the givens.** It takes each given as a private value and requires their packed sum to equal the public input. That determines the givens only if each of them is known to be a byte. The rule for givens provides it: `given * (cell - given) = 0` makes a given 0 or its cell, and a cell is from 1 to n.
- **Every public input is constrained.** This rule and the one above are about circuits. A STARK takes the givens as they are and binds all its public inputs through its transcript (15.17). In a circuit, each one appears in at least one constraint of the circuit. In some toolchains an input that no constraint uses is not bound by the proof, and a copied proof would then pay the copier. The sudoku rules do not use the wallet, so the circuit squares its two inputs.
- **Negative tests, per scheme and board size.** A proof made for one wallet fails when another wallet sends it. A proof made for one set of givens fails on a bounty whose givens differ in a single cell.

### 15.4 Three proof systems, tried in order

| | Groth16 | PLONK | Hash-based STARK |
| --- | --- | --- | --- |
| Security rests on | Elliptic-curve pairings | Elliptic-curve pairings | Hash functions |
| Setup | A secret per circuit, generated by whoever runs the setup | One public ceremony, reused by every circuit | None |
| Proof size | 192 bytes compressed, 384 not, over BLS12-381 | 624 bytes compressed over BLS12-381, in the form of 15.16; gnark writes 664 | About 47 KB for a 4x4 board, in the form of 15.17 |
| Verifying on Solana | 91,131 compute units for a 4x4 proof in the prototype, one transaction. The syscalls alone cost 86,029 for a 4x4 board, 95,539 for 9x9 and 124,069 for 16x16. The program's own figures are in `docs/compute.md` | About 382,000 compute units for a 4x4 proof and 409,000 for 9x9, the whole instruction, in one transaction (`docs/compute.md`). Over BN254, `mosaic-plonk` gives about 968,000 | About 509,000 to 526,000 compute units for a 4x4 proof, the whole instruction, in one transaction after an upload of about 50 (15.17, `docs/compute.md`). The prototype's verifier alone takes 342,000 to 358,000. Plonky3's own verifier takes 5.0 million |
| Verifier available | The program's own, over the BLS12-381 syscalls, unaudited; none for BLS12-381 was found on crates.io on 2026-12-28. `groth16-solana`, used in production by Light Protocol, verifies only BN254 | The program's own, over the BLS12-381 syscalls, unaudited (15.16). `mosaic-plonk` verifies only BN254 | The program's own, over the SHA-256 syscall, for this statement only, unaudited (15.17). None that is reusable was found |
| Hides the solution | Yes | Yes | Only in a hiding mode, which not every library has |
| Post-quantum | No | No | Believed so |

Post-quantum standing is recorded but is not a selection criterion. Solana's own signatures are not post-quantum, and a bounty lives for hours or days.

**The curve.** Groth16 runs over BLS12-381, not BN254. On 6 December 2026 the Ethereum Foundation warned that BN254 "should now be treated as insecure, including against classical, non-quantum attackers", without an estimate in bits or a named attack. Solana's runtime has BLS12-381 syscalls (SIMD-0388): addition and multiplication in G1, decompression and validation (the on-curve and subgroup checks) in G1 and G2, and a product of pairings. The feature has been active on devnet since epoch 1059; this was checked on 2026-12-28 with the pinned CLI, and mainnet was not checked. No crate on crates.io was found on 2026-12-28 that verifies Groth16 over BLS12-381 on Solana, so the program carries its own verifier over these syscalls. How it works is in 15.11. Its syscalls cost, in solana-program-runtime 4.3.2, 7,250 units to decompress a proof's three points, 64,514 for a pairing check of four pairs, and 4,755 per public input. Decompression makes the subgroup check itself, so no separate validation is needed. LiteSVM 0.18.4's list of mainnet features, dated 2026-12-09, has the syscalls active; mainnet itself was not asked. PLONK uses the same curve (13.20).

| Step | Proof system | Why this position | Gate to start |
| --- | --- | --- | --- |
| 1 | Groth16 over BLS12-381: arkworks first, then the other two toolchains in 15.5 | It is the cheapest to verify, and each of its toolchains has a BLS12-381 backend; a Rust prover for Circom is not checked for it (15.5). Its verifier is ours, over the runtime's syscalls, and unaudited, so it stays on devnet until audited (14.2) | None |
| 2 | PLONK over BLS12-381, with gnark (15.16) | The circuit of the gnark scheme (15.14) also compiles for PLONK: 307, 3,407 and 19,211 gates for the three board sizes. It shows what removing our own setup costs, on the same curve and with the same statement and encoding as step 1. Devnet only, because the verifier is ours and unaudited | Step 1 works on devnet |
| 3 | Hash-based STARK, with Plonky3 in its hiding mode | No setup at all, but no reusable Solana verifier. A time-boxed experiment whose success criterion is fixed in advance: a 4x4 proof verified on devnet, with the transactions and compute measured (15.17) | Steps 1 and 2 work. The prototype and the design came earlier, on 2027-01-01. The program's part is built, and the criterion was met on 2027-01-01 (UTC): two proofs verified and paid on devnet, with 51 and 50 transactions and 518,502 and 515,370 compute units (`docs/devnet.md`) |

### 15.5 Candidate toolchains

The facts below were read from each project's own repository or documentation between 2026-12-09 and 2026-12-11, and their BLS12-381 support on 2026-12-28. The BN254 figure for PLONK in 15.4 is Mosaic's own benchmark. The arkworks scheme was built and measured first, as a 4x4 prototype on 2026-12-30.

| Scheme | Circuit written in | Browser prover | Rust SDK prover | On-chain verifier |
| --- | --- | --- | --- | --- |
| Groth16, arkworks 0.6.0 with `ark-bls12-381` 0.6.0 | Rust | Our prover compiled to WebAssembly: 0.1 s for a 4x4 board in headless Chrome, with a module of 132 KB and a key of 60 KB after brotli. All three board sizes are measured in 15.12 | The same code, native | The program's own BLS12-381 verifier. Proofs need no conversion: arkworks writes points in the encoding of 15.11. The verifying key's conversion is written by hand |
| Groth16, gnark 0.16.5, its BLS12-381 backend | Go | gnark's CPU prover compiled to WebAssembly by the Go compiler (15.14). gnark's own browser build, which uses WebGPU, is experimental and not used | None: it would need a bridge to Go | The program's own BLS12-381 verifier. gnark writes points in the encoding of 15.11, so only the order and the signs of the key's points are converted. The circuit uses no commitment extension, so it uses none of gnark's gadgets that call `Commit`. The key converter refuses a gnark key that has a commitment key, and the program refuses a proof whose length is not that of three points |
| Groth16, Circom 2.2.3 with snarkjs 0.8.1 (15.15) | Circom, compiled with `--prime bls12381`. The circuit uses no circomlib template | snarkjs, over `bls12381`. It is licensed under GPL-3.0, so its prover is a package of its own and the web app that ships it is under GPL-3.0 | None: it would need a second prover, in Rust | The program's own BLS12-381 verifier; the conversion from snarkjs's key and proof files is written by hand |
| PLONK, gnark 0.16.5, its BLS12-381 backend (15.16) | The Go circuit of 15.14 | gnark's CPU prover compiled to WebAssembly, as in 15.14 | None | The program's own, over the BLS12-381 syscalls |

arkworks comes first because one prover, in the program's own language, serves both SDKs.

Noir with Sunspot is not a candidate: Sunspot proves and verifies only over BN254. Its README says so, and its Solana verifier library, `gnark-verifier-solana` 2.0.0, depends on `ark-bn254` and the `alt_bn128` syscalls.

**Reference code.** Mosaic ships a 9x9 sudoku circuit written with arkworks and proved with Groth16. It cannot be used as it is, for four reasons:

- Its row, column and box check tests only the sum and the sum of squares, which `2,2,3,3,4,7,7,8,9` passes. Its own documentation says so.
- The proof is not bound to a wallet, so anyone can copy it.
- It has 81 public inputs, one per cell, where a few packed values would do.
- Its setup seed is published in the source.

Mosaic also has an adapter from arkworks keys and proofs to the on-chain byte layout. It targets BN254 and the layout of `groth16-solana`, so it is a reference for the conversion the arkworks scheme needs, not a part of it. It is unaudited.

### 15.6 Setup on devnet

- **Groth16 schemes** use a setup run by one party. Whoever ran it could have kept its secrets and forge proofs.
  - **Randomness.** The setup draws its secrets from the operating system and drops them when it ends. They are not derived from a published seed, with which anyone could take every devnet pool.
  - **Files.** It writes one proving key and one verifying key per board size, and both are committed. A proving key is not secret.
  - **Marker.** The verifying key's file starts with the text `sudoku-bounty/insecure-test-setup/v1`. The program compiles the whole file in and refuses to read a test key without the marker (`InvalidVerifyingKey`), so the marker is in every binary that holds such a key.
  - **Build feature.** These keys are compiled in only under the program's `devnet-test-keys` feature, which is off by default. Without it no scheme has a key, and creating a proof-mode bounty fails with `UnsupportedScheme`.
  - **Test.** A test reads both binaries. The one built without the feature contains neither the marker nor any point of a test key; the form of a point at infinity, which is almost all zeros, is not searched for, nor is the `x` coordinate of a standard generator, which the PLONK verifier (15.16) puts into every build. The one built with it contains the marker and every key.
- **The PLONK scheme** uses the output of a public ceremony and needs no setup of ours. Its keys are still compiled in only with `devnet-test-keys`, because its verifier is unaudited. They carry a marker of their own, `sudoku-bounty/unaudited-verifier/v1`, and the test above looks for it in both binaries in the same way.
- **The STARK scheme** has no setup and no key, only fixed parameters. They are compiled in as a file with the marker `sudoku-bounty/unaudited-verifier/v1`, only with `devnet-test-keys`, and the test above looks for them in the same way (15.17).
- **Before real funds,** every Groth16 circuit needs a ceremony with several independent participants (14.2). Its keys get a new scheme id.

### 15.7 Research track

These were examined and are not planned, except the fourth row, from which step 3 of 15.4 started (15.17).

| Route | What was found |
| --- | --- |
| PQZK: a Winterfell 0.12 STARK verified in a Solana program | Winterfell's proofs are not zero-knowledge, so the solution could leak. A 4.4 KB proof of a toy statement already costs 1.10 million of the 1.4 million compute units. Research-only and unaudited |
| Aspis: a Circle STARK verified in one transaction | Zero-knowledge, with machine-checked proofs, but its verifier checks one statement, an Aspis payment. A 55.8 KB proof, 18 transactions and 1.27 million compute units. Unaudited |
| STARKPack: merging many STARK proofs into one | It helps a prover who makes many proofs. Each solver here makes one, so there is nothing to merge. It adds no hiding and has no Solana verifier |
| Plonky3 in its hiding mode, verified across several transactions, as ShorStop does | The only general-purpose hash-based route found that hides its input. The hiding mode is in Plonky3's own code: a hiding Merkle commitment and hiding FRI. No reusable Solana verifier exists: the sudoku statement and the verifier would both be ours to write. ShorStop's verifier is an Anchor program that accumulates a proof across transactions. ShorStop reports that hiding adds 50 to 80 percent to proving time and about a third to proof size, and lists a Plonky3 proof of a 64-step Fibonacci statement at about 99 KB, settings not stated. At about 1,000 bytes per transaction, a proof that size takes on the order of a hundred upload transactions before verification starts. This program does not spread verification: a verifier written for the sudoku statement fits one transaction (15.17) |
| Mosaic's FRI-STARK verifier | Unfinished by its own status table, with a target of about 9.4 million compute units, above the limit of one transaction |
| Starkom: PLONK constraints over a hash-based FRI commitment (`starkom-plonk` 13.1.0) | Hides its input only when blinding is turned on, and it is off by default. No trusted setup. Offers SHA-256 and Keccak, which Solana provides as syscalls. Its only verifier is for Ethereum, for one field with Keccak, and accepts only version 13 proofs. One maintainer, no audit found, and at major version 13 seven months after its first release, so the proof format still changes. Proof size and proving in a browser are not checked. It was the alternative to Plonky3 for step 3 |

### 15.8 Risks

- **Total and silent failures.** A leaked setup secret, a missing constraint or a missing check in the program's own verifier lets an outsider take every pool that accepts that scheme, and ordinary tests show none of them (11.4).
- **The chosen scheme.** A bounty's pool is only as safe as the one scheme its creator chose (15.2).
- **A broken scheme stays live until an upgrade.** Verifiers are compiled in, so switching one off takes a program upgrade. Bounties that accept it stay exposed until then (15.2).
- **Many circuits.** Every scheme needs a circuit, a key and a review per board size.
- **Unaudited parts.** arkworks describes itself as an academic prototype. gnark's PLONK backend over BLS12-381 has not been checked for an audit. The program's own BLS12-381 verifier is new code that no one else uses: it gets its own review and tests, including points off the curve and outside the subgroup.
- **A PLONK verifier of our own.** No reusable one exists over BLS12-381, so the program gets a second hand-written verifier. It is larger than the first: it replays the proof's transcript and does field arithmetic for which Solana has no syscall. It stays on devnet until audited.
- **The BLS12-381 syscalls.** They are active on devnet; mainnet was not asked (15.4). They work in Mollusk 0.16.4 and LiteSVM 0.18.4, and their declarations build with Pinocchio and platform tools v1.57.
- **Limits for PLONK.** Its largest transaction leaves 11 bytes free, with a separate fee payer (15.16). One more account or a longer proof would not fit.
- **A STARK verifier of our own.** A third hand-written verifier, whose security also rests on parameters: 81 bits proven and 103 conjectured, by Plonky3's own calculator (15.17). Its constraints are as easy to get wrong as a circuit's.
- **Crowding still applies.** Every submission writes the one Bounty account (12.4).

No question of section 13 is open for this phase.

### 15.9 Sources

- Groth16 on Solana: [groth16-solana](https://github.com/Lightprotocol/groth16-solana) (BN254 only); [SIMD-0388, BLS12-381 syscalls](https://github.com/solana-foundation/solana-improvement-documents/pull/388) and [their implementation](https://github.com/anza-xyz/cryptography)
- PLONK's setup and verifier: [Ethereum's KZG ceremony](https://github.com/ethereum/kzg-ceremony), [its verifier and set sizes](https://github.com/ethereum/kzg-ceremony-verifier), [the last challenge attack](https://eprint.iacr.org/2024/398)
- BN254: [Ethereum Foundation, "A security warning about the BN254 curve"](https://blog.ethereum.org/2026/12/06/bn254-security-warning)
- Toolchains: [arkworks groth16](https://github.com/arkworks-rs/groth16), [gnark's BLS12-381 Groth16 backend](https://github.com/Consensys/gnark/tree/v0.16.5/backend/groth16/bls12-381), [Circom's primes](https://github.com/iden3/circom/blob/master/mkdocs/docs/getting-started/compilation-options.md), [snarkjs](https://github.com/iden3/snarkjs), [Sunspot](https://github.com/reilabs/sunspot) and [its Solana verifier library](https://github.com/reilabs/sunspot/tree/main/gnark-solana/crates/verifier-lib) (BN254 only), [gnark WebGPU and WebAssembly backend](https://github.com/Consensys/gnark/tree/v0.16.5/backend/accelerated/webgpu), [Plonky3](https://github.com/Plonky3/Plonky3)
- Verifier libraries and reference code: [Mosaic](https://github.com/wienerlabs/mosaic)
- Hash-based routes: [PQZK full-chain](https://github.com/pqzk-labs/solana-pqzk-fullchain) and [its paper](https://eprint.iacr.org/2025/1741), [Aspis ZK](https://github.com/DJBarker87/aspisZK), [ShorStop](https://github.com/LimeChain/ShorStop), [Winterfell](https://github.com/facebook/winterfell), [STARKPack](https://www.nethermind.io/blog/starkpack-aggregating-starks-for-shorter-proofs-and-faster-verification)
- Survey: [ZK on Solana in 2026: a practical comparison](https://aspis.djbmaths.uk/research/zk-on-solana-2026/), written by the author of Aspis

### 15.10 Proof mode in the program

#### Creation

`create_bounty_*` with `mode = 1` makes the checks of 5.3, in the same order, with these in place of the schedule check:

- `scheme` names a scheme that this build has a key for, at this `box_side`. Anything else fails with `UnsupportedScheme`: `0`, an unknown id, and a scheme without a key for the board size.
- `commit_deadline` is zero, `reveal_deadline >= now + MIN_PROOF_WINDOW` and `reveal_deadline <= now + MAX_SCHEDULE`. Otherwise `InvalidSchedule`.

`reveal_deadline` is the bounty's **expiry**. Proofs are accepted before it, and from it the creator can take back unwon prizes. The minimum of one hour is there because a shorter window is easy to crowd out (6, row 20).

#### Winner record

Seeds: `["winner", bounty, solver]`. One per winning wallet per bounty.

| Field | Size | Meaning |
| --- | --- | --- |
| `discriminator` | 1 | `3` for a WinnerRecord |
| `version` | 1 | layout version, `1` |
| `bump` | 1 | canonical PDA bump |
| `bounty` | 32 | the bounty that was won |
| `solver` | 32 | who won |
| `bounty_created_slot` | 8 | copy of the bounty's `created_slot` |

Total: 75 bytes. The solver pays the rent deposit and gets it back with `close_winner_record`. The rules of 5.3 for a Submission hold for it as well: when it exists, how its version is treated, and that its address is checked against the signer, never against its own `solver` field.

#### `submit_proof_sol` and `submit_proof_token`

Arguments: `proof` (bytes).

| Variant | Accounts |
| --- | --- |
| `submit_proof_sol` | solver (s, w), bounty (w), winner record (w), System Program |
| `submit_proof_token` | solver (s, w), bounty (w), winner record (w), mint, vault (w), solver token account (w), token program, System Program |

Checks, in this order, so that the costly one comes last:

- The Bounty's `asset` matches the instruction, and its `mode` is 1.
- Now is before `reveal_deadline`, and the unwon prizes have not been refunded (`BountyExpired`). The second condition matters only if the clock ever went back (6, Clock).
- `winners_len < max_winners` (`BountyFull`).
- This build has a key for the bounty's `scheme` and `box_side` (`UnsupportedScheme`).
- The winner record is the PDA for `(bounty, signer)`. It does not exist, or it belongs to an earlier instance: its `bounty_created_slot` differs from the Bounty's `created_slot`. Otherwise `AlreadyWon`.
- Token variant: the mint and the vault are the bounty's own, and the destination is a token account whose authority is the solver and is not the vault, as in `claim_token`. The solver signs, so it need not be their associated token account.
- The proof verifies for the public inputs of 15.3, built from the signer's address and the Bounty's givens (15.11).

Effects:

- Create the winner record, tolerating lamports already at its address, or overwrite the earlier one.
- Increment `winners_len`, then pay one prize to the solver with the settlement routine, which increments `claimed`. `winners` and `commit_count` stay zero.

There is no second step: the solver is paid in the transaction that carries the proof. "The first N solvers" are the first N whose transactions land.

#### Proof upload

An account in which a solver collects a proof that is too large for one transaction. Seeds: `["proof", bounty, solver]`. One per solver per bounty.

| Field | Size | Meaning |
| --- | --- | --- |
| `discriminator` | 1 | `4` for a ProofUpload |
| `version` | 1 | layout version, `1` |
| `bump` | 1 | canonical PDA bump |
| `reserved` | 1 | zero; keeps the proof at a multiple of four bytes |
| `bounty` | 32 | the address the upload was opened for |
| `solver` | 32 | who writes it |
| `proof` | the rest | the proof |

The header has 68 bytes. The length of the proof is that of the account less the header; it is stored nowhere else. The solver pays the rent deposit and gets it back with `close_proof_upload`. The program puts no meaning on the bytes before they are submitted, and no other wallet can write them. An upload at another address than the one its instruction asks for fails with `InvalidSeeds`, and every other failure without an error named here has the error of 5.3 and 5.7 that the other accounts have.

**`resize_proof_upload`.** Argument: `length` (`u32`), the length of the proof. Accounts: solver (s, w), bounty, upload (w), System Program.

- The upload is the PDA for `(bounty account, signer)`. The bounty account is used for its address only and may be anything: an upload for an address without a bounty costs its owner rent and is of no use.
- If no upload exists, create it, tolerating lamports already there, with the header and at most 10,240 bytes in all. That is the most an account can get in one instruction when a program creates it.
- If one exists, bring it nearer to `68 + length`: grow it by at most 10,240 bytes, the runtime's limit for one instruction, or cut it at once. The bytes that remain keep their value, and new ones are zero.
- Before it grows, the solver tops it up to the rent deposit for the new size. When it is cut, the surplus stays until it is closed.
- The program sets no limit on `length` of its own. An upload longer than any proof costs only its owner, and the verifier refuses it.
- So a client puts as many of these instructions into one transaction as the size takes: 5 for a proof of 15.17.

**`write_proof_upload`.** Arguments: `offset` (`u32`), `chunk` (bytes). Accounts: solver (s), upload (w).

- The upload is the PDA for `(upload.bounty, signer)`.
- `offset` plus the length of `chunk` is at most the length of the proof (`UploadOutOfBounds`).
- Effect: copy `chunk` to `offset`. Chunks may come in any order and more than once.

**`close_proof_upload`.** No arguments. Accounts: solver (s, w), upload (w).

- The upload is the PDA for `(upload.bounty, signer)`. It can be closed at any time.
- Effect: close it and return all its lamports to the solver, with the routine that closes the program's other accounts. It can be opened again in the same transaction.

#### `submit_uploaded_proof_sol` and `submit_uploaded_proof_token`

No arguments. The accounts are those of `submit_proof_sol` and `submit_proof_token`, with the upload, read-only, after the winner record.

The checks and effects are those of `submit_proof_*` in the same order, with one check more directly before the proof is verified: the upload exists and is the PDA for `(bounty, signer)`. The proof is everything after its header. The upload is not changed; a client closes it in the same transaction.

Which of the two families a solver uses is not tied to the scheme. Where the bytes come from does not change what the verifier checks, and a proof of the wrong length fails in either.

#### `close_winner_record`

No arguments.

Accounts: solver (s, w), winner record (w), bounty.

Lets a winner recover the record's rent once the bounty is gone.

Checks:

- The record is the PDA for `(record.bounty, signer)`.
- The bounty account passed in is at the address stored in `record.bounty` (`BountyMismatch`).
- No Bounty exists at that address, or its `created_slot` differs from the record's. Otherwise `CloseNotAllowed`: while the instance exists, the record is what keeps the wallet from winning again.

Effect: close the record and return all its lamports to the solver.

#### Lifecycle

| Action | When it is allowed |
| --- | --- |
| `submit_proof_*`, `submit_uploaded_proof_*` | before the expiry, while a slot is free |
| `resize_proof_upload`, `write_proof_upload`, `close_proof_upload` | at any time, by the solver |
| `close_bounty_*`: refund and close | from the expiry, or as soon as all N prizes are paid |
| `close_winner_record` | once the bounty is closed |

Every winner is paid at once, so `claimed == winners_len` always holds, and one `close_bounty_*` both refunds and closes. After the Nth winner nothing more can be won and the creator can close the bounty at once (R5, R6).

### 15.11 The Groth16 verifier

It answers one question: does this proof hold for these public inputs under this key? It uses the BLS12-381 syscalls and no other cryptography.

**Encoding.** Every point is in the big-endian encoding of the Zcash specification, which the syscalls read and arkworks writes.

- **Proof.** A in G1 (48 bytes), B in G2 (96) and C in G1 (48), compressed: exactly 192 bytes. It is the only form accepted.
- **Verifying key.** Uncompressed: `-alpha` in G1 (96 bytes), `beta`, `-gamma` and `-delta` in G2 (192 each), then points in G1 (96 each): one constant, and one per public input. Three points are stored negated, so the program never negates one.

**Steps and errors.** The first that fails decides the error.

| Step | Refuses | Error |
| --- | --- | --- |
| 1. The key has one point per public input, and the constant | A key of another size | `InvalidVerifyingKey` |
| 2. The proof has 192 bytes | Any other length | `InvalidProofLength` |
| 3. None of A, B and C has the infinity flag set | The point at infinity, which decompression would accept | `InvalidProofPoint` |
| 4. Decompress A, B and C | A coordinate that is not below the field's prime, a missing compression flag, a point off its curve or outside its subgroup | `InvalidProofPoint` |
| 5. Fold the public inputs: `X` = the constant plus each input times its point | Nothing a caller can cause. A failing syscall means a bad key | `InvalidVerifyingKey` |
| 6. The pairing syscall on `(A, B)`, `(-alpha, beta)`, `(X, -gamma)` and `(C, -delta)` | Nothing a caller can cause: the points of the proof have passed step 4. A failing syscall means a bad key | `InvalidVerifyingKey` |
| 7. The product of the four pairings is 1 | Every proof that does not hold | `InvalidProof` |

- **Where the key is checked.** The converter refuses a key with a point off its curve, outside its subgroup or at infinity, or with another number of points than the board size needs, and a test repeats those checks on every key compiled in. The multiplication and the pairing check the curve and the subgroup of their points once more on each call. The addition checks the curve only. The constant point is only ever added, so its subgroup is covered by the pairing's check of `X`.
- **Return values.** A syscall reports a refused input by its return value and leaves the result unwritten. The program checks the value of every call and never reads a result after a failure.
- **Malleability.** A valid proof can be turned into another valid proof of the same statement. Nothing in the program treats a proof's bytes as unique (15.2).
- **Host builds.** Off-chain, the same steps call `solana-bls12-381-syscall`, which the runtime itself uses for these syscalls. That is a second code path, so tests on the host say nothing about how the program calls the syscalls (15.13).

### 15.12 The first scheme's circuit and keys

`circuits/arkworks/` holds the circuit, the native prover, the key converter and the setup. The program does not depend on it.

**Circuit.** One circuit for a board of any side `n = box_side^2`. The board side is fixed when the key is made. Its rules:

| Rule | Constraints | 4x4 | 9x9 | 16x16 |
| --- | --- | --- | --- | --- |
| Each given is 0 or its cell | 1 per cell | 16 | 81 | 256 |
| Each cell is from 1 to n: the product of `cell - k` for k from 1 to n is 0 | `n - 1` per cell | 48 | 648 | 3,840 |
| Any two cells that share a row, column or box differ: their difference has an inverse | 1 per pair | 56 | 810 | 4,992 |
| The packed givens equal the public input | 1 per chunk | 1 | 3 | 9 |
| The wallet's inputs are used | 1 per chunk | 2 | 2 | 2 |
| Total | | 123 | 1,544 | 9,099 |

**Prover.** It refuses a solution that does not satisfy the circuit. arkworks makes that check in debug builds only, and otherwise returns a proof that does not verify. It refuses a proving key of another board size. Its random scalars `r` and `s` are drawn from a generator seeded with the SHA-256 of a tag, 32 bytes of entropy, the wallet, the givens and the solution. The entropy must be fresh for every proof: whoever can guess it can test guesses of the solution against the proof. The statement is hashed in because repeating `r` and `s` is worse: from two or three proofs of one solution for different wallets that share them, anyone can compute a proof for a further wallet without the solution.

**Keys.** Each board size has a proving key, `circuits/arkworks/keys/<n>x<n>.pk`, in arkworks' uncompressed form, and a verifying key in the form of 15.11, `program/src/admission/proof/keys/<n>x<n>.vk`. The setup writes all of them in one run, or nothing when one of the files exists, and a test checks that each pair belongs together. Whoever swaps the proving key a client loads can test guesses of the solution against its proofs, so the SDKs carry the SHA-256 of each proving key and refuse another. Reading a key does not check its points, so the hash is the only check of the file. The uncompressed form was chosen by measuring both in headless Chrome on one laptop:

| | 4x4 | 9x9 | 16x16 |
| --- | --- | --- | --- |
| Key, uncompressed | 73,584 bytes, read in 2 ms | 939,984 bytes, 8 ms | 5,942,640 bytes, 45 ms |
| Key, compressed | 36,816 bytes, read in 0.2 s | 470,016 bytes, 1.8 s | 2,971,344 bytes, 10.9 s |
| Proving, one thread | 0.09 s | 0.8 s | 4.6 s |

Reading a compressed key takes a square root per point, which costs about twice the time of the proof itself.

### 15.13 Tests of proof mode

| Level | What it covers |
| --- | --- |
| Encoding | Shared vectors, checked by the program and by the circuit crate |
| Circuit | It agrees with `sudoku-core` on valid and invalid grids of every board size. Adversarial witnesses, set directly in the constraint system and not by the honest witness generator, that break one instance of one rule and nothing else leave it unsatisfied: every pair of cells that shares a row, column or box, by `sudoku-core`'s answer, and no other pair; the range and the given of every cell; every byte of the packed givens and of the wallet. The table of 15.12 |
| Verifier | In the built program: rows 2, 3, 4 and 7 of 15.11, for each of A, B and C where the row applies, with the error. In a small SBF program made only for tests, which compiles the same verifier source and takes the key from an account: rows 1, 5 and 6, by keys that make each syscall fail. On the host: the same answer as `ark-groth16` on valid and invalid proofs. A public input of zero and one of 31 bytes of `0xFF` |
| Keys | Every compiled-in point is on its curve, in its subgroup and not at infinity, except that a `Q` point of a PLONK key may be (15.16); each verifying key belongs to its proving key; the two binaries of 15.6. Once a scheme is on devnet, the SHA-256 of each of its keys, pinned by scheme id and board size |
| Instructions | One failing test per check of 15.10, with its error, and the success paths, `close_winner_record` and a winner record address that already holds lamports included |
| Shared scheme tests | A valid proof wins. These fail: one sent by another wallet, one made for other givens, a second one from the same wallet, one sent after the last slot is taken, after expiry or after the refund, and one for a bounty that is not in proof mode or whose scheme this build does not have |
| Flows | Whole lifecycles for SOL, SPL Token and Token-2022: N winners and a close at once, fewer than N and a refund at expiry, a bounty re-created at the same address, in a later slot and in the same one |
| Attacks | Rows 33 to 36 and 39 to 42 of section 6 in the built program, and row 43 for PLONK. Rows 44 to 47 come with the STARK scheme (15.17). Row 37 is the Circuit level and row 38 the Keys level |
| Measurements | Compute units of `submit_proof_*`, `submit_uploaded_proof_*` and the three instructions of an upload, for each board size and asset kind, and the largest transaction, in `docs/compute.md` |

### 15.14 The second scheme: Groth16 with gnark

`circuits/gnark/` is a Go module with the circuit, the prover, the key converter and the setup. The statement, its encoding and the rules are those of the first scheme (15.3, 15.12), and the program verifies its proofs with the verifier of 15.11. The scheme adds to the program three keys, `program/src/admission/proof/keys/gnark/<n>x<n>.vk`, and their rows in the scheme table.

- **Circuit.** One circuit for a board of any side. gnark's compiler writes some rules as two rows, so it has 156, 1,709 and 9,620 constraints for the three board sizes.
- **Public inputs.** Every public input, the givens' included, is multiplied by itself in a row of its own. The argument that a seen proof cannot be changed into one for other public inputs needs each of them to be present in the first factors of the constraints, independently of every other variable. arkworks adds a row per public input for this. gnark does not, so the circuit does.
- **No commitment.** The converter refuses a key with a commitment key, and the prover a proof with a commitment. Of the key's points the converter checks what 15.11 asks for.
- **Prover.** Only the TypeScript SDK has one: `@sudoku-bounty/sdk/provers/gnark`, gnark's CPU prover compiled for the browser with Go 1.27.4. gnark draws the randomness of each proof from Go's `crypto/rand`, which is `crypto.getRandomValues` in a browser and in Node. The Rust SDK knows the scheme and has no prover for it (15.2).
- **Files.** The prover reads two files per board size: the proving key, `keys/<n>x<n>.pk`, in gnark's raw form, whose points are not checked on reading, and the compiled constraint system, `keys/<n>x<n>.r1cs`, which a gnark key does not contain. The SDK carries the SHA-256 of both and refuses others (15.12).
- **Setup.** A one-party setup as in 15.6, with its own secrets and the same marker in the binary. It writes all files or, when one exists, none.

Measured in Node 24 on one laptop, in one thread, beside the first scheme:

| | arkworks | gnark |
| --- | --- | --- |
| Module, and with brotli | 0.45 MB, 0.13 MB | 10.7 MB, 2.2 MB |
| Proving key and constraint system, 4x4, 9x9, 16x16 | 74 KB, 940 KB, 5.9 MB | 93 KB, 901 KB, 5.5 MB |
| Proof, 4x4, 9x9, 16x16 | 0.09 s, 0.8 s, 4.7 s | 0.3 s, 1.3 s, 6.9 s |

The tests of 15.13 apply to this scheme as well: the shared scheme tests, the adversarial witnesses, and the checks of its keys and of the converter. The verifier's own tests are not repeated, because no line of it changes.

### 15.15 The third scheme: Groth16 with Circom

`circuits/circom/` holds the circuit in Circom and its keys; the key converter and the setup, which use snarkjs, are in the prover's package. As with the second scheme, the statement, its encoding, the rules and the program's verifier stay as they are, and the program gets three keys, `program/src/admission/proof/keys/circom/<n>x<n>.vk`, and their rows.

- **Circuit.** One template for a board of any side, compiled per board size with `--prime bls12381`. It uses no circomlib template, so none has to be checked for that prime. A value that the circuit assigns without a constraint (`<--`) is always one that the next line constrains: the inverses of the differing cells are the only ones. Every public input is squared in a constraint of its own, as in 15.14. snarkjs adds a row per public input itself; the squares keep the property in the circuit and not in the tool.
- **Setup.** snarkjs's own two phases, run by one party: a powers-of-tau phase over BLS12-381 and a contribution to each circuit's key. A key without that contribution has `delta` equal to `gamma`, and anyone can forge proofs for it. The converter refuses such a key, one whose powers of tau nobody contributed to (`alpha` or `beta` is the generator), and what 15.11 asks it to refuse. The setup writes all files or, when one exists or a write fails, none. Tests compare each proving key with the constraint system beside it, so that a key of a weaker circuit is found.
- **Randomness.** snarkjs draws a proof's two random values from a ChaCha20 stream that it seeds once per thread, from `crypto.getRandomValues` in a browser and the operating system in Node. Where `getRandomValues` is missing it would use `Math.random`, so the prover refuses to prove there.
- **Prover.** snarkjs, in the browser and in Node, from a package of its own, `@sudoku-bounty/prover-circom` in `sdk/ts-prover-circom/`. snarkjs starts no workers of its own: in a browser the prover runs in one worker and in Node in the calling thread, like the others (7.5). It reads two files per board size from `circuits/circom/keys/`, the proving key, `<n>x<n>.zkey`, and the witness program that Circom compiled to WebAssembly, `<n>x<n>.wasm`, and refuses either when its SHA-256 is not the one it carries. The constraint system beside them, `<n>x<n>.r1cs`, is for tests. CI compiles the circuit again and compares it and the witness program with the committed files.
- **Licence.** snarkjs is under GPL-3.0. The package and the web app, which ships it, are therefore under GPL-3.0, and the app's footer links to its source code. The program, the circuits and the SDKs do not contain snarkjs.
- The Rust SDK knows the scheme and has no prover for it (15.2).

Measured on one laptop. Compute is for the whole `submit_proof_sol` instruction with the winner record's address at the first candidate; each further candidate adds 356 units (`docs/compute.md`):

| | 4x4 | 9x9 | 16x16 |
| --- | --- | --- | --- |
| Constraints, non-linear and linear | 123 and 1 | 1,544 and 3 | 9,099 and 9 |
| Proving key and witness program | 92 KB and 41 KB | 1.15 MB and 65 KB | 7.2 MB and 197 KB |
| Proof in headless Chrome, one thread, files loaded | 0.15 s | 0.8 s | 4.2 s |
| `submit_proof_sol` | 90,190 | 100,436 | 131,049 |

The tests are those named at the end of 15.14.

Circomspect 0.9.0 was run with `--curve BLS12_381` on `sudoku.circom` itself: it does not report on included files, so a run on `9x9.circom` finds nothing whatever the circuit holds. It gives no error, three warnings and twelve notes. Each warning is meant: the inverse is assigned with `<--` and constrained on the next line, and the inverse and the square of a public input each occur in one constraint only. The notes say that field arithmetic wraps, which the rules account for, and that a loop counter is compared, which stays below 17.

### 15.16 Design of the PLONK scheme

Step 2 of 15.4, scheme id 4. The build started on 2026-12-31, after the first proofs of step 1 on devnet (`docs/devnet.md`).

- **Statement and circuit.** Those of 15.14, compiled with gnark's PLONK compiler. The proof system is gnark 0.16.5's PLONK over BLS12-381 with KZG commitments and SHA-256 challenges, without its commitment extension.
- **Setup.** One public ceremony for every circuit: the KZG ceremony of Ethereum, over BLS12-381. It is sound if one contributor was honest. Its output has four independent sets, of 2^12, 2^13, 2^14 and 2^15 points in G1. gnark needs three more points than the power of two that holds the gates:

| | 4x4 | 9x9 | 16x16 |
| --- | --- | --- | --- |
| Gates | 307 | 3,407 | 19,211 |
| Points needed | 515 | 4,099 | 32,771 |
| Set | 2^12 | 2^13 | none: the largest has 32,768 |

- **Board sizes.** 4x4 and 9x9. 16x16 needs a larger ceremony, such as Filecoin's over the same curve, or a circuit of at most 16,384 gates. Neither is planned.
- **Key preparation.** A tool reads the ceremony's published transcript, checks its SHA-256 against one written in the repository, checks with pairings that the points of a set are powers of one secret, checks that each set it uses starts at the standard generators of G1 and G2, which the program uses, and that the domain is the one in the program's scheme table, and derives gnark's files. The trust in the points rests on the SHA-256: the other checks would also pass for points whose secret someone knows. Every step is deterministic, so anyone can repeat it and compare. The proving key's points in Lagrange form are derived, not taken from elsewhere.
- **Reference.** gnark v0.16.5, `backend/plonk/bls12-381/verify.go`, with the commit of gnark-crypto that `circuits/gnark/go.mod` pins. Where this section and that code differ and the difference is not listed below, the code is right and this section is corrected.
- **Proof.** Exactly 624 bytes, in one accepted form: nine points in G1, compressed as in 15.11 (48 bytes each), then six field elements, big-endian (32 bytes each), in this order: `L`, `R`, `O`, `Z`, `H0`, `H1`, `H2`, `W`, `W'`, `l`, `r`, `o`, `s1`, `s2`, `zw`. `W` opens at `zeta` and `W'` at `omega * zeta`; `l` to `s2` are the values at `zeta`, and `zw` is the value of `Z` at `omega * zeta`. All fifteen are chosen by whoever sends the proof. gnark writes 664 bytes: two length fields more, and the value of the linearised polynomial, which the verifier computes. The prover module converts, and is the only code that does.
- **Size.** The largest transaction, `submit_proof_token` with the creation of the token account, has 1,125 bytes, and 1,221 with a separate fee payer: 693 and 789 with a Groth16 proof of 192 (`docs/compute.md`), plus 432. The limit is 1,232.
- **Verifying key.** A marker, the text `sudoku-bounty/unaudited-verifier/v1`; eight points in G1, uncompressed: `S1`, `S2`, `S3`, `Ql`, `Qr`, `Qm`, `Qo`, `Qk`; the secret of the ceremony's set for this board size times the generator of G2, uncompressed; then `1/n`, `omega` and the coset shift `u`, big-endian. The size of the domain `n`, the power of two that holds the gates, and the number of public inputs `k` are in the scheme table. The key tool refuses a key with commitment points (`Qcp`), another `k` than 15.3 gives for the board, or a point off its curve or outside its subgroup. A `Q` point may be at infinity: a selector that is zero everywhere commits to it. The other points may not.
- **Hashes.** All are SHA-256. A point is hashed as its 96 uncompressed bytes, those of the key and those the program computes included; the point at infinity is the byte `0x40` and 95 zeros. A field element is hashed as 32 bytes, big-endian. A hash becomes a field element when it is read as a big-endian number and reduced by the prime. A name is hashed as its ASCII letters. `previous` is the 32 bytes of the hash before it, not reduced.

| Challenge | Hash of |
| --- | --- |
| `gamma` | `"gamma"`, `S1`, `S2`, `S3`, `Ql`, `Qr`, `Qm`, `Qo`, `Qk`, the public inputs, `L`, `R`, `O` |
| `beta` | `"beta"`, previous |
| `alpha` | `"alpha"`, previous, `Z` |
| `zeta` | `"zeta"`, previous, `H0`, `H1`, `H2` |
| `v`, which folds the openings at `zeta` | `"gamma"`, `zeta`, `D`, `L`, `R`, `O`, `S1`, `S2`, `d`, `l`, `r`, `o`, `s1`, `s2`, `zw` |
| `lambda`, which joins the two openings | `"lambda"`, `F`, `W`, `Z`, `W'`, `zeta`, `v` |

  `D` is the commitment to the linearised polynomial, `d` its value at `zeta`, and `F` the folded commitment (steps 6 and 7). In the last two rows `zeta` and `v` are the reduced elements.

**Steps and errors.** The first that fails decides the error. The public inputs are `p[0]` to `p[k-1]`.

| Step | Refuses | Error |
| --- | --- | --- |
| 1. The key has the marker and the length above, and the public inputs are `k` | A key of another form | `InvalidVerifyingKey` |
| 2. The proof has 624 bytes | Any other length | `InvalidProofLength` |
| 3. None of the nine points has the infinity flag set, and each decompresses | As steps 3 and 4 of 15.11 | `InvalidProofPoint` |
| 4. Each of the six field elements is below the prime | A second way to write an element | `InvalidProof` |
| 5. Derive `gamma`, `beta`, `alpha`, `zeta`. Invert the product of `zeta - omega^i` for `i` from 0 to `k-1`, and compute from it `L1`, the first Lagrange polynomial at `zeta`, and `PI`, the sum of each public input times its Lagrange polynomial at `zeta` | A product of zero, which has no inverse, and a public input that is not below the prime, which 15.3 never makes | `InvalidProof` |
| 6. Compute `d = -(PI - alpha^2*L1 + alpha*(l + beta*s1 + gamma)*(r + beta*s2 + gamma)*(o + gamma)*zw)`, and `D` from the key's points, `Z`, `H0`, `H1` and `H2` as gnark does | Nothing a caller can cause. A failing syscall means a bad key | `InvalidVerifyingKey` |
| 7. Derive `v`. Compute `F = D + v*L + v^2*R + v^3*O + v^4*S1 + v^5*S2`, and the value `f` from `d`, `l`, `r`, `o`, `s1`, `s2` in the same way | As step 6 | `InvalidVerifyingKey` |
| 8. Derive `lambda`. The pairing syscall on `(F + lambda*Z - (f + lambda*zw)*G1 + zeta*W + lambda*omega*zeta*W', G2)` and `(-(W + lambda*W'), secret*G2)` | As step 6 | `InvalidVerifyingKey` |
| 9. The product of the two pairings is 1 | Every proof that does not hold | `InvalidProof` |

**Differences from gnark's verifier.** These are all that change what is accepted or hashed, and each is intended. The program also takes the generators, which the key tool has compared, and `n` from its own code instead of the key, and gets `L1` from the one inversion of step 5; neither changes a result:

- gnark accepts a point at infinity in a proof. The program refuses it, as in 15.11.
- gnark receives `d` and compares it with the value it computes. The program is not sent it and uses its own, which goes into the same hash.
- gnark's inversion turns zero into zero and goes on. The program refuses.
- **The last challenge.** gnark joins the two openings with a random number of its own. A program has no randomness, so it hashes. The hash covers everything step 8 depends on: `F`, `Z`, `W`, `W'` and `zeta` directly, and every value through `v`. A verifier that left out `W` or `W'` could be given a forged proof; that flaw was found in gnark's Solidity verifier in 2023 (GHSA-7p92-x423-vwj6).

**The rest of the design:**

- **Inversion.** The program computes the one inverse itself, with the binary extended Euclidean algorithm. The runtime has a syscall for modular powers, which would give it cheaply, but its feature is not active on devnet (first steps, below). An inverse sent with the proof and checked by one multiplication would cost far less compute, but 32 bytes, and with a separate fee payer the largest transaction would no longer fit.
- **Prover.** gnark's own, with fresh randomness from the system for every proof; unlike the prover of 15.12, it does not hash the statement into it. It is called with `WithStatisticalZeroKnowledge`: by default gnark blinds the wires and the grand product but not the three parts of the quotient, `H0` to `H2`, and the proof then does not hide the solution fully. The option changes neither the form of a proof nor its check. Both hashes are SHA-256, gnark's default. It refuses a wrong solution before proving. Only the TypeScript SDK has it: `@sudoku-bounty/sdk/provers/gnark-plonk`, compiled for the browser like that of 15.14, with a module of 10.9 MB (1.9 MB after brotli). It reads a proving key (148 KB for 4x4, 836 KB for 9x9) and a constraint system (5 KB and 38 KB), each pinned by its SHA-256. A proof in headless Chrome, in one thread with the files loaded, takes 1.3 s for 4x4 and 6.6 s for 9x9. The Rust SDK knows the scheme and has no prover for it (15.2).
- **What clients say.** The keys are not from one party, so the warning of 15.6 about one does not apply. Where the CLI and the app name the scheme, they say instead that its verifier is unaudited and that it is for devnet only.
- **Cost.** The parts, estimated; the measured total is under the first steps, below. The syscalls: 9 decompressions, 20 multiplications and their additions in G1, one of them to negate `W + lambda*W'`, and a pairing of two pairs, about 153,000 compute units at the prices of the pinned runtime. The field arithmetic runs in the program itself and comes on top, the inversion above all. The total is above the default 200,000 units per instruction and has to leave room below 1.4 million per transaction. The target of 5.8 therefore does not hold for this scheme, and the SDK sets the limit per scheme.
- **First steps of the build.** Done on 2026-12-31, with a small program in Mollusk and a read of devnet. They leave the design as it is:
  - The feature of the syscall for modular powers, `expH2ppKPW2ANEdEmAjfhSEcnBQJfmoX4FjuNpe9ttg`, has no account on devnet. That of the BLS12-381 syscalls is active.
  - A multiplication in the scalar field costs about 1,310 compute units in Montgomery form with limbs of 32 bits, and 2,070 with limbs of 64. An inversion costs 50,700 on average over 300 random elements and 53,100 at most; the element -1 costs 57,800. By a power it would cost 550,000.
  - The addition and multiplication syscalls accept the point at infinity as an input and return it as a result, and the pairing accepts it in G1. No term has to be left out. Multiplication refuses a scalar that is not below the prime.
  - The built verifier alone, compiled into a small program, costs about 378,000 units for 4x4 and 405,000 for 9x9, and up to 1,800 more or less with the proof. That is below half of a transaction's 1.4 million. The whole instruction, with the token payout that costs most, takes 388,537 and 415,188, and up to about 2,300 more with the proof (`docs/compute.md`). More than half is left free, so the design stays as it is; had it not, the inverse would be sent with the proof.
- **Tests.** Those of 15.13 and 15.14, with the steps above in place of those of 15.11. The verifier's own tests also compare it with gnark's on valid proofs and on proofs damaged in every element, compare every intermediate challenge with gnark's but the last, which gnark does not have, check that a proof with `l`, `r` or `o` set to zero fails with `InvalidProof`, and make a proof that would pass if the last hash left out `W` or `W'`.
- **Where it runs.** Devnet only, although its setup is not a one-party one: its verifier is ours and unaudited. Its keys are compiled in only with `devnet-test-keys`, like those of the other schemes (15.6).

### 15.17 Design of the STARK scheme

Step 3 of 15.4, scheme id 5, for the 4x4 board. A time-boxed experiment. The design follows the prototype in `prototypes/stark-4x4/`, whose README has the measurements cited here. Steps 1 and 2 of the order below are done, and the success criterion of 15.4 was met on devnet on 2027-01-01 (UTC). Step 3 is built.

**Proof system.** Plonky3 0.8.0, its univariate STARK with hiding FRI.

| Choice | Value |
| --- | --- |
| Field | KoalaBear, with the prime `P = 0x7f000001`. Challenges are in its extension of degree 4 by a root `w` of `w^4 = 3` |
| Hash | SHA-256, for the Merkle trees and the transcript |
| Trace | 16 columns, one per cell, and 64 rows that all hold the whole solution. Plonky3 adds 64 random ones |
| Hiding | 4 random codewords, and 8 random elements as salt in every leaf |
| FRI | Blowup 64, so a domain of 2^13 points; 22 queries; 16 bits of grinding; folding by 8, 8 and 2 to a constant |
| Security, by Plonky3's own calculator | 81 bits proven, 103 conjectured |

- **Why 64 rows.** No constraint links two rows, so the trace is opened at one point only. Hiding then needs at least `2 * (22 + 4)` = 52 rows, and the number is a power of two.
- **Why these parameters.** 100 proven bits take 170 to 240 KB with the same parts. For an experiment on devnet, 81 are accepted; for real funds they are not (14.2).

**Constraints,** on every row, in this order. Cells, givens and columns are in row-major order, as in the Bounty, and box `i` starts at row `2 * floor(i / 2)` and column `2 * (i mod 2)`. `g` is a given and `c` its cell:

1. For each cell: `g * (c - g) = 0`, then `(c - 1)(c - 2)(c - 3)(c - 4) = 0`.
2. For `i` from 0 to 3, for row `i`, then column `i`, then box `i`: `(sum of its four cells) - 10 = 0`, then `(their product) - 24 = 0`. The sign matters for the check in step 4. Four numbers from 1 to 4 with that sum and product are all different. The rule holds only together with the range above, and only for this board size.

The rows need not be equal: each one alone satisfies every rule. The highest degree is 4, and the quotient has 8 chunks.

**Public inputs.** 27 field elements: the wallet's 32 bytes in 11 chunks, ten of 3 bytes and one of 2, each read as a little-endian number; then the 16 givens, one per element. A chunk is below 2^24 and so below `P`, which makes the encoding one-to-one. The wallet appears in no constraint. In a STARK it does not have to: the transcript absorbs every public input before the first challenge, so all challenges change with each of them.

**Proof.** A sequence of 32-bit little-endian words. A field element `a` is written as `a * 2^32 mod P`, the form in which Plonky3 stores and hashes it. An extension element is four words, the coefficients of 1, `w`, `w^2` and `w^3`.

| Part | Words |
| --- | --- |
| Roots of the trace, the quotient and the random polynomial | 3 x 8 |
| Values at the out-of-domain point: 4 + 4 of the random polynomial, 16 + 4 of the trace, 4 + 4 of each quotient chunk; the last 4 of each are masks. 92 extension elements | 368 |
| Roots of the three folding rounds | 3 x 8 |
| The final polynomial, a constant | 4 |
| The grinding witness | 1 |
| For each of 22 queries: the rows of the random polynomial (8), the trace (20) and the 8 quotient chunks (8 each), each row and each chunk followed by its 8 of salt; then for each round the values beside the one the verifier computes (28, 28, 4), followed by 8 of salt | 22 x 256 |
| Digests that the queries need and do not give, for the trees of the random polynomial, the trace, the quotient and the three folding rounds, in this order; in each tree level by level from the leaves, by ascending index | 8 each |

- **Length.** Without digests 24,212 bytes. The queries decide how many digests are needed, at most 764, so a proof has at most 48,660 bytes. One example has 47,092.
- **The converter** from Plonky3's proof is part of the prover, and the only code that knows both forms.

**Transcript.** `state` is a SHA-256 digest. To absorb is to replace it by the hash of `state` followed by the absorbed bytes, all in one hash. The first one has no `state` before it. Numbers of 32 bits are read from the end of `state`, four bytes at a time, big-endian. When `state` is used up, it is replaced by its own hash; what is left of it is dropped when something is absorbed.

- An extension element takes four coefficients, that of 1 first. Each is the low 31 bits of the next number, and a value that is not below `P` is skipped.
- The grinding number and the query positions are the low 16 and 13 bits of the next number itself. Nothing is skipped.

Each line of the table is one absorption, its parts joined in the order given.

| Absorbed | Then drawn |
| --- | --- |
| Parameters 1, the trace's root, the public inputs | `alpha`, which joins the constraints |
| The roots of the quotient and of the random polynomial | `zeta`, the out-of-domain point |
| Parameters 2, the 92 values at `zeta` | `gamma`, which joins the openings |
| Parameters 3, the first folding root | `beta1` |
| The second folding root | `beta2` |
| The third folding root | `beta3` |
| The final polynomial | Nothing |
| The witness | The grinding number, whose 16 bits must be zero, then the 22 query positions |

**Arithmetic.** What the steps below use:

- **Forms.** Every constant in this section is the element itself, not its `a * 2^32` form. A word of the proof is read back by multiplying it with the inverse of `2^32`.
- **Public inputs** are absorbed in the same form as the proof's elements, `a * 2^32 mod P`, 4 bytes each.
- **Domain.** `t` is Plonky3's generator of order 2^13, the element `0x6ac49f88` of order 2^24 raised to the power 2^11. The point of query `q` is `3 * t^r`, where `r` is `q` with its 13 bits reversed.
- **`alpha`.** The constraints are joined as `sum = sum * alpha + constraint`, in their order, so the last one has the factor 1.
- **`gamma`.** The value at place `i` of the 92, masks included, has the factor `gamma^i`. A query's value is the sum of `gamma^i * (value at zeta - opened value)`, divided by `zeta` less the query's point.
- **Quotient.** The four values `a`, `b`, `c`, `d` of a chunk at `zeta` stand for `a + b*w + c*w^2 + d*w^3`. The quotient at `zeta` is the value at `zeta^64 / 3^64` of the polynomial of degree below 8 that takes the value of chunk `k` at `u^k`, where `u = t^(2^10)`.
- **Folding.** The points of the folding leave out the factor 3: `x = t^r`. Round 1 takes the 8 values whose positions share all bits but the lowest 3, and gives the value at `beta1` of the polynomial of degree below 8 through them. Round 2 does the same with `beta2`, the positions without their lowest 3 bits, and the points `x^8`. Round 3 takes 2 values, with `beta3`, the positions without their lowest 6 bits, and the points `x^64`.
- **Trees.** A leaf is the hash of its row with the salt, of all 8 chunks with theirs for the quotient. The leaf of a folding round is the hash of all its values in the order of their positions, then the salt; the verifier puts the value it computed in its place among them. A node is the hash of its left and right child. The leaf of a query at position `q` has the index `q` in the trees of the opened rows, which have 13 levels, and `q` without its lowest 3, 6 and 7 bits in those of the rounds, which have 10, 7 and 6.

**Parameters file.** The three byte strings of the table are what Plonky3 absorbs to fix its configuration and the shape of the statement. They have 268, 364 and 220 bytes and do not depend on the proof. The program compiles in one file: the marker of 15.6, then the three. It stands where the other schemes have a verifying key. A test records what Plonky3 hashes and compares. A change of any parameter or constraint gets a new scheme id (15.2).

**Steps and errors.** The first that fails decides the error.

| Step | Refuses | Error |
| --- | --- | --- |
| 1. The parameters file has the marker and its length | A file of another form | `InvalidVerifyingKey` |
| 2. The proof has at least 24,212 bytes, a whole number of digests after them, and starts at a multiple of four | Another length. The upload's layout gives the alignment; a proof in instruction data is always too short | `InvalidProofLength` |
| 3. The values at `zeta`, the final polynomial and the witness are below `P` | A second way to write an element | `InvalidProof` |
| 4. `zeta^64` is not 1. The constraints at `zeta`, joined with `alpha`, equal the quotient there times `zeta^64 - 1` | A trace that breaks a constraint | `InvalidProof` |
| 5. The grinding | A witness without 16 zero bits | `InvalidProof` |
| 6. For each query, the opened values are below `P`; their differences from the values at `zeta`, joined with `gamma` and divided by the distance from `zeta` to the query's point, are the value that enters the folding. No distance is zero | Values at `zeta` that are not those of the committed columns, once step 7 is made | `InvalidProof` |
| 7. The values beside it are below `P`, and three rounds of folding give the final polynomial | Columns of too high a degree | `InvalidProof` |
| 8. The opened rows hash up to the six roots. Two queries of one leaf open the same data. The digests are exactly as many as needed | Rows that were not committed | `InvalidProofLength` when a digest is needed and none is left, or one is left at the end; otherwise `InvalidProof` |

Step 8 goes through the trees in the order of the layout and compares each root before the next tree. So a proof without its last digest, or with one more at its end, fails with `InvalidProofLength`. One that lacks a digest in an earlier tree reads the wrong ones from there on, and fails with `InvalidProof` at the first root that does not match. One that lacks any digest of the last tree runs out of digests before that tree's root is known, and fails with `InvalidProofLength`.

**Differences from Plonky3's verifier.** Plonky3 0.8.0 is the reference for the transcript and the arithmetic. Where this section and its code differ there and the difference is not listed here, the code is right and this section is corrected. The layout, the order of the steps and the errors are this section's own. The prototype is no reference: it notices a broken digest at the end only in step 8.

- The program accepts one set of parameters, one statement and one layout.
- Salt is hashed as it is, without a check that it is below `P`. A second form of the same salt has another hash and does not reach the root.

**The rest of the design:**

- **Compute.** The verifier alone takes 491,995 to 519,443 units over 20 proofs, in Mollusk; `submit_uploaded_proof_*` with it, the winner record and the payout took 508,802 to 526,267 over four runs, each with a new proof, on which the cost depends, of a transaction's limit of 1.4 million (`docs/compute.md`). It uses no heap. The prototype, built without overflow checks, takes 341,718 to 358,212. The program has them, but the verifier multiplies field elements without a check in the deployed build, because with it the instruction costs more than a transaction's 1.4 million units. Each factor of such a product is below `P`, which is below 2^31, or a constant or a given of at most 255, so a sum of four products fits 64 bits. Debug builds, and so the host tests, check every one of these products. Sums and differences are checked in every build. The scheme and the upload together add 53,864 bytes to the devnet build, which is now 199,064, and 52,744 to the default one, now 174,608.
- **Upload.** 967 bytes of proof fit one transaction, or 871 with a separate fee payer, both with a compute budget set; `program/tests/tx_size.rs` measures it. So the example takes 49 transactions, or 55, plus one that opens the upload and one that submits. On devnet, on 2027-01-01 (UTC), proofs of 46,484 and 45,940 bytes took 51 and 50 transactions in all, and 91 and 76 seconds from opening the upload to the payout (`docs/devnet.md`). The rent for the largest proof, an account of 48,728 bytes, is 0.126 SOL, as `solana rent` gave it for devnet on 2027-01-01, and it returns. Clients read the rate from the chain.
- **Prover.** Plonky3's, with the configuration above. It refuses a wrong solution before proving, and checks its own proof with Plonky3's verifier before it returns it. Its randomness is seeded as in 15.12, from fresh entropy, the wallet, the givens and the solution: the masks hide the solution only while no two proofs share them. A native proof takes 0.1 to 0.3 s. In a browser it takes 0.5 to 0.7 s, and 0.9 to 1.2 s the first time, with the loading of the module: headless Chrome on one laptop, in one thread, 16 proofs of 44,340 to 46,868 bytes. The module is 450,066 bytes, 166 KB compressed.
- **What hiding means here.** It is Plonky3's own hiding mode for a univariate STARK, which its authors call statistical and not perfect, and for which its documentation gives no proof of the whole protocol. Data that the prover committed to is opened once and never used for a second proof.
- **Rust.** The crates are pinned exactly, and the Rust SDK has them behind a feature, `plonky3`. The first step of the build is to check that they resolve in the repository's workspace without moving the versions pinned for the program (4.2). If they do not, the prover stays in a workspace of its own, with a command-line tool that makes the devnet proof through the Rust SDK, and the SDK itself gets no prover for the scheme.
- **Resizing accounts.** Growing an account needs Pinocchio's feature `account-resize`, which costs every instruction a little for each account. Together with the code this section adds, it made the existing instructions 3 to 57 units dearer (`docs/compute.md`); the feature's own share was not measured.
- **What clients say.** As for PLONK: there is no setup to trust, the verifier is unaudited, and the scheme is for devnet only. They also name the 81 proven bits.
- **Where it runs.** Devnet only, like every scheme so far (15.6).

- **Files.** The prover, the converter and the native tests go in `circuits/plonky3/`, the parameters file in `program/src/admission/proof/keys/plonky3/4x4.params`.

**Order and time box.**

1. The upload and the scheme in the program, with tests against a native prover.
2. The Rust SDK and the CLI, and a proof on devnet. This meets the success criterion of 15.4.
3. The browser prover and the TypeScript SDK, then the app. The app offers the scheme on devnet only with a prover that runs in the browser (15.1).

The box has no fixed end: after each part the developer decides whether the next one starts. If a part cannot be finished, or the next one is not started, the experiment ends there with a written account of why, and what is not complete is not deployed.

**Tests.** Those of 15.13 that do not concern curve points, and:

- **Verifier.** It agrees with Plonky3's on valid proofs with different wallets and randomness. It refuses a change of one bit in every word, every changed wallet byte and given, every element of step 3, 6 and 7 plus the prime, proofs of a wrong solution, and wrong lengths, among them the last digest removed and one added at the end. The positions are checked against numbers above `P`, which a verifier that skips them would get wrong for about one proof in six.
- **Checks that no proof can reach.** Step 1, and in steps 4 and 6 the two divisions by zero, whose chance is far below 2^-80. Their tests give the check a wrong parameters file or a chosen `zeta` directly: the first in the test program of 15.13, the others on the host.
- **Constraints.** The adversarial witnesses of 15.13, one per rule and nothing else broken, and agreement with `sudoku-core`.
- **Forgeries.** A prover that cheats, for row 47 of section 6. Its honest proofs are accepted, so each refusal comes from the lie. Each forgery is accepted once the check that stops it is removed.
- **Upload.** One failing test per check of 15.10, with its error; an upload opened, written out of order, cut and grown again; one that holds lamports before it is opened; one closed and opened again in one transaction; the largest proof; a Groth16 proof won through an upload; rows 44 to 46 of section 6.

**Alternatives.**

| Alternative | Why not |
| --- | --- |
| An upload at the address of a new key pair, created in one step by the client | The client would have to keep the address to get the rent back. A derived one can be found again from any device |
| Verification over several transactions, with its state kept in an account | Not needed: it fits one. It would add states that can be attacked between two steps |
| Plonky3's own verifier in the program | 5.0 million compute units for these parameters, more than three times the limit |
| One salt for all 8 quotient chunks | About 4,900 bytes less, but the prover would need a commitment scheme of our own in place of Plonky3's |

## 16. Change log

Every change to this spec made after it was accepted as the basis for the build is listed here, with its reason, before the code changes. This log is the updated design document the brief asks for.

| Date | Change | Reason |
| --- | --- | --- |
| 2026-12-14 | Accepted as the basis for the build. [plan.md](plan.md) written | Start of the build |
| 2026-12-14 | 4.2: Mollusk pinned to 0.16.4 instead of 0.18.1, LiteSVM to 0.18.4; Agave held at 4.4.2 | Mollusk 0.18.1 and LiteSVM 0.18.4 need different versions of the Solana runtime crates and cannot share a workspace. Later Agave releases have no Intel Mac build |
| 2026-12-14 | 9: a failing test asserts the specific error. 7.3: the Rust client is built over a transport. 15.2: a submit instruction also fails once every slot is taken; the winner record stores `created_slot` and is closed by its own instruction. 15.3: one public-input encoding per field | Review of `plan.md` |
| 2026-12-16 | 15.4, 15.7: Plonky3's hiding mode confirmed in its own code; proof size and upload estimate added from ShorStop's README | Checked while working out how a post-quantum proof would be verified |
| 2026-12-16 | 15.7: Starkom added to the routes examined | Proposed as a post-quantum option |
| 2026-12-21 | 5.3: discriminator numbers listed; trailing bytes are an error. 5.7: seven errors added for checks no standard error describes. 4.1: program tests live in `program/tests/`; `docs/compute.md` holds the measurements of 5.8 | Settled while building the program |
| 2026-12-21 | 5.7: custom codes start at 6000 and are listed. 5.3: `reveal` also refuses a refunded bounty; creation writes the state before the deposit, so the settlement routines can check the asset. 6, row 6, and 14.1: the cost of pushing the sequence counter past N; a rise in the rent rate | Security review of the SOL path |
| 2026-12-21 | 6: row 28 added. 14.1: required memos added to the frozen-account limitation | Found while building the token path: a Token-2022 winner can make unsigned payments to their associated token account fail |
| 2026-12-21 | 5.6: a pre-existing vault must look like a fresh associated token account (`InvalidVault`, 5.7); extensions are checked at creation only, with the assumption stated and a Token-2022 upgrade check added to 14.2; the final close reads the mint only when it transfers. 6, rows 16 and 28, and 14.1: widened | Security review of the token path |
| 2026-12-21 | 5.3: `close_bounty_token` checks the creator's token account, apart from its address, only when it transfers to it; `close_bounty_*` refuse an unknown mode, as the code already did (also 6, row 27; 9; 12.9). 5.6 and 14.1: a closed and re-created mint can block the final close. 8, 12.5 and 13.3: `MintCloseAuthority` added beside the freeze authority. 4.1: `docs/coverage.md` holds the checklist-to-test map and the mutation record | Red team of the whole program |
| 2026-12-23 | 8: pages rendered by a Cloudflare Worker instead of a static single-page app, with chunks fetched on intent and while idle, and a table of what runs where; a simulation of the program in the browser until M7 and M8, with a network switch; each action's transactions and checks shown as they run, with a narrator; proof-mode controls as previews on the simulation; board input by keyboard, mouse and touch; a generated puzzle and a filled-in solution for testing; a possible read-only RPC proxy, not built. 10: the app's checks in CI, and CI deploys the app. 13.8: host chosen. 4.1, 4.2: the app's stack | The developer asked for server rendering, hosting on `workers.dev` with deploys from CI, the app before the SDK, mode and scheme switches, a visual account of the chain's work, and auto-fill for testing |
| 2026-12-23 | 7.2: progress reports from the send-and-confirm functions. 8: the Worker has no server functions or API routes and no solution reaches it; prover modules excluded from idle prefetch; the simulation's checks, wallet and clock; the proof-mode preview's provisional assumptions listed; auto-fill defined. 6: row 29, a malicious web app. 9: an app test level. 10: who handles the Cloudflare token, environment secrets. 13: question 18. 14.1: trust in the web app; solver programs. 15: the preview is not phase 2 code | Review of the first revision |
| 2026-12-23 | 6: row 29 is checked by review and a header test, not an attack test; its wallet claim dropped. 7.2: slots where a stage has one; the instruction-level functions report nothing. 8: `ChainGateway` named; prover modules fetched only on choice; the content security policy; checks on a landed transaction marked as inferred; the listing exception scoped; a 10-second limit for auto-fill. 9: generation, headers and requests tested. 10: the developer stores the secrets, agents never use the token; the branch deploy accepted. 14.1: the solver line reworded | Second review |
| 2026-12-23 | 4.2: `@cloudflare/vite-plugin` pinned to 1.72.4 instead of 2.2.3 | Version 2 reads `cloudflare.config.ts` from the `cf` CLI instead of `wrangler.jsonc`, and Wrangler 4.177.0 refuses to deploy its build output. 1.72.4 is maintained and works with Wrangler, which section 10 deploys with |
| 2026-12-23 | 8: the simulation also evaluates the argument and balance checks of 5.3, not only those of state and time | Found when the simulation was built: those checks fail from the app's own inputs, so they can be shown |
| 2026-12-24 | 8: when Create is pressed the board is solved in the browser; a board with no solution needs a ticked confirmation, and one the in-browser solver could not settle in 10 seconds gets a warning; a warning that a bounty cannot be cancelled and that unwon prizes return from `reveal_deadline`. A guard on committing again on the same bounty instance: a confirmed warning, nothing sent for an identical commitment, one commit at a time. 9: tests for both. 13: question 19 | Found in the review of the web app: a creator could lock a deposit on an unsolvable board without knowing it, and a solver committing twice moves behind every commit made since. The program is unchanged; the SDK side is question 19 |
| 2026-12-24 | 8: "Until M8" becomes "Until M7 and M8"; a devnet preview that reads only the balance, the clock, the genesis hash and the rent-exempt minimum and sends nothing, with the actions it disables; the selected network is remembered; a remembered wallet is shown as disconnected until reconnected; a devnet demo key, non-extractable, kept in IndexedDB, offered only on devnet's genesis hash, signing only the app's own transactions; the signing and reading rows of "What runs where"; a banner when the wallet or demo key cannot pay for a commit, linking to the devnet faucet; the app's rules for storing and deleting solutions, one entry per commitment and bounty instance, deleted only on finalized state; tabs sharing one simulated world under a lock; the simulated creators and solvers; the memory-only and mismatch warnings. 7.2: storage entries per commitment. 6: row 30. 9: tests for these. 14.1: the demo key's and stored solutions' loss | Asked for by the developer, to test with a real wallet and the real faucet before the SDK exists. The storage rules come from a review that found one entry per bounty could be overwritten before the new commit was known to land. The tab, storage and simulated-actor rules were built in the simulation before they were written here; this entry records them, corrected by the spec review |
| 2026-12-25 | 8: the wallet menu's devnet block (address, balance, what a commit needs, copy button, faucet link, a line to fund only from the devnet faucet), under the genesis-hash gate; a click, tap or Enter on the devnet faucet link, in the no-SOL banner or the wallet menu, also copies the full address, says so before and after, and shows the full address when the clipboard is refused. 6: row 30 names the wallet menu. 9: the App row tests them | Asked by the developer: the faucet page takes no address from a link, so copying the address when the link is followed saves a step. The wallet menu's devnet block was built in M9 before it was written here; this entry records it |
| 2026-12-25 | 8: on devnet, under the genesis-hash gate, the header's account button shows the SOL balance beside the short address, from the no-SOL warning's reads, cut to at most 4 decimals, with a placeholder until a read for that account succeeds; the balance and the dot take the warning colour while that warning shows for that account; the button has one wider width on devnet with an account. 9: the App row tests it | Asked for by the developer: the balance was visible only in the wallet menu and, when short, in the banner |
| 2026-12-25 | 8: on the simulation the account button shows the simulated SOL balance, cut the same way, with no warning colour, once this tab has loaded the world, which the button never loads itself; it reads again after an operation, a clock move or another tab's change, with a placeholder after the world loads or the account changes; the gate list names the account button's devnet balance; in the header the button has a minimum width, the server's, and otherwise fits its content, replacing one fixed wider width on devnet and the rule that cut a balance too long for it. 9: the App row tests it | Asked for by the developer: a balance on the simulation too, and the fixed width left wide empty margins around short balances such as "1 SOL" |
| 2026-12-28 | 8: the STARK preview's verification follows its compute, about 9.4 million units in all (15.7, the target of Mosaic's unfinished verifier, assumed for want of a measurement) in steps of at most 1.2 million, so 8 steps, where it had 1.2 million over 4 steps; the figure shown names beside it the two examples of 15.4 that verify in one transaction after a multi-transaction upload. 8: Under the hood, an animated SVG drawing for each stage of each proof system's prover, proof and verifier, with plain words, shown on the solver page and the How it works page as the run progresses, and on a new Proof lab page with step controls, two failure variations and toy-parameter computations; a proof operation's entry in the view of on-chain activity links to the lab. 9: the App row tests them, and the Manual row adds a pass on the lab | Asked by the developer: the preview split a verification that fits one transaction over four, and the proof views showed mostly text; the developer asked for an animated drawing of each stage |
| 2026-12-28 | 8: the Proof lab's controls sit in a bar at the top of the stages that stays in view, with a control of the current stage and a speed of ¼× added to ½×, 1× and 2×; the run's states, the steps and the stage control are defined; a step or a jump plays the stage it lands on, which stops at its end while the run is paused; keyboard shortcuts and the keys they leave alone, anywhere in the lab except R, and inside the view in a live run; a live run's bar holds its place until the controls appear; with reduced motion every stage shows whole and the stage control is not offered. 9: the App row tests them; the Manual row checks that the bar stays in view | Asked for by the developer: the controls sat under the stages, out of reach on a tall drawing; a paused step showed a finished, still stage, so a drawing's movement could be seen only by playing the whole run; the controls had no keyboard shortcuts; ½× was still too fast to follow some drawings; and on a phone the four speeds did not fit the bar, so the speed control there is one button that steps through them |
| 2026-12-28 | 15: Groth16 runs over BLS12-381 with the program's own verifier over the BLS12-381 syscalls (SIMD-0388), in place of `groth16-solana` over BN254; its proof size and an itemised compute estimate follow; each scalar field has its own encoding; Noir with Sunspot leaves the candidates; gnark's and snarkjs's key and proof formats are converted by hand, and gnark circuits use no commitment extension; Mosaic's adapter is a reference only; a marker in the devnet binary replaces `groth16-solana`'s insecure-setup mark; step 1 stays on devnet until audited; step 2's Circom circuit is compiled for BN254 and packs the same bytes per element as the Groth16 encoding; Circom compiles with `--prime bls12381` and each circomlib template is checked for it, PLONK with `--prime bn128`; the gnark key converter refuses a commitment key and the program refuses a proof of another length; the test for a mainnet build looks for the marker and the test keys' bytes; risks for the new verifier, PLONK's BN254 and the syscalls' activation; new sources. 13: question 20, on PLONK's curve. 14.2: if phase 2 ships, the syscalls on mainnet and a powers-of-tau phase over BLS12-381. 11.4: the compute figure, the own verifier and its missing-check failure. 8: the Groth16 on-chain stages begin with the point check; the stubs show the figures of 15.4 and 15.7 only. 9: the App row tests the point-check stage and drops the gnark and Sunspot notes | Asked for by the developer. The Ethereum Foundation's warning of 6 December 2026 that BN254 should be treated as insecure; the BLS12-381 syscalls are active on devnet (checked 2026-12-28); gnark, arkworks, snarkjs and Circom prove over BLS12-381, Sunspot does not; no published Solana verifier of Groth16 over BLS12-381 was found. The M9 preview follows in the app |
| 2026-12-28 | 13: question 14 answered: a bounty accepts exactly one proof scheme; question 17 notes what revoking a bounty's only scheme leaves. 15.2: creation checks that `schemes` names exactly one known scheme that supports the board size; the weakest-link rule becomes one scheme per bounty, and M12 fixes whether `schemes` stays a bitmask with one bit set or becomes a scheme id; the SDK loads the prover for the bounty's scheme, and refuses when none is registered; the app's creator picks one scheme and the solver proves with the bounty's scheme. 5.1: `schemes` names the one accepted scheme. 8: the creator's scheme choice is one group of radio buttons under a heading per proof system; the "Prove with" menu shows the bounty's scheme, and its prover is fetched when the solver selects it; in proof mode the simulation refuses any `schemes` other than one known scheme that supports the board size, with `UnsupportedMode`. 9: the App row tests them. 14.2: the one-scheme condition leaves the mainnet list. 15.8: the weakest-link risk names the chosen scheme, and 13.14 leaves the open questions. plan.md 2.2, 2.3, 2.4, 2.6, 2.7, M12, M13, M14 and 4.2 follow | Asked for by the developer: one scheme per bounty, so a bounty is never weaker than the scheme its creator chose. Comparing schemes side by side needs separate bounties |
| 2026-12-28 | 7.2: how transactions are resent, signed again and reported, with an unknown outcome as a typed error; one pending commit per bounty and solver, recorded with the stored solution; the fee rule and its caps; the schedule rule and its 90-second minimum; status carries the stored commitment and its instance; an SDK refuses to replace an earlier commit unless asked; progress reports carry expiry and the outcome. 7.3: the TypeScript sketch matches the pinned wallet plugin; which signers are accepted; reads without a wallet; `recoverRent`, `listSubmissions` and the instruction-level functions named; one transport interface. 4.2: the TypeScript SDK's dependencies: associated token addresses, compute-budget instructions and signers come from the maintained clients, and Token-2022 extension lists are read by the SDK itself so that it rejects what the program rejects. 6, row 20, 8 and 15.2: worded to match. 7.4: the e2e commit window. 9: the SDK row. 13.19: narrowed. 14.1: two limitations | Settled before building the TypeScript SDK, and revised after review. The earlier wording, a higher fee on each resend, needed a new signature each time, so two versions of one commit could both land |
| 2026-12-28 | 7.2: failed reads are repeated, until the deadline for a commit and a reveal; no answer older than what the call has seen is used, and the slot of a landed commit is recorded; only the first send is simulated, and which simulation answers are not failures; a claim that fails never stops the reveal; a transaction that ran out of compute gets one larger limit; pending commits of any solution are waited for and removed once settled; what `reveal` does when an earlier one landed; the compute limit covers the token program, the extensions and a full winners list; a fee payer does not sign what the wallet changed. 7.3: the separate fee payer, what it pays for, and that it never acts. 5.8: what is measured. 6: row 31. 8: stored solutions are deleted on one finalized answer. 9: tests for these. 14.1: a repeated commit without a record of the first | The SDK review, a review of this change and the first devnet run: a commit repeated on a lagging node's answer lost its place, a solution could be deleted right after its commit, reveals ran out of compute behind a long winners list, and one refused read ended a waiting reveal |
| 2026-12-28 | 7.2: the two minutes for failed reads are added up over the call, a request without an answer ends after 30 seconds, and an abort ends the wait; the slots seen hold for the whole call, through a reveal's wait and into its claim; the expiry of a transaction is looked for by the slots of the answers, not by planned pauses; an unknown outcome of a create carries the address and the `id`, and what a repeated create reports; an old status answer does not hold up the proof of expiry; `ProgramFailedToComplete` counts as running out of compute, and a claim that runs out never delays its reveal; resends go on while a send is unanswered, and what a late simulation answer may still change; a reveal whose Submission is gone or that fails at its own instruction; the wallet signs alone before a separate fee payer, and when a fee payer is separate. 7.3: the `id` in the sketch. 9: tests for these | The later SDK reviews, a review of this text and the devnet runs. A dropped commit could be signed again minutes after it expired, a limit that was too low was usually not recognised, a second `reveal` after a paid one failed, a fee payer could sign what the wallet had changed, and a create without an answer could be repeated as a second bounty |
| 2026-12-28 | 8: the app acts on devnet through the SDK, in place of the devnet preview: the genesis-hash gate for every read and action, unknown outcomes, one deposit per create, the refresh rule, what a closed account no longer tells, and how tokens are named; the simulation is described as a mode of its own. 13: question 18 answered: it stays. 8: the demo key checks each transaction before it signs; a confirmation to replace a commit covers one commitment. 7.2: a commit can name the commitment it replaces. 6: row 30. 9: the App row tests these | The SDK (M7) and the devnet deployment (M8) exist, so the adapter the app was built for can be written |
| 2026-12-28 | 8: devnet comes first in the network switch; the no-SOL banner has a second button that switches to the simulation; a first visit opens devnet instead of the simulation; choosing the simulation is remembered too, not only choosing devnet. 13: question 18. 9: the App row tests these | Asked for by the developer. Until now a visitor who chose the simulation was not told apart from one who never chose, so a new default would have moved them |
| 2026-12-28 | 8: a jump from the list of stages no longer acts as a step: it pauses the run and loops the chosen stage, replacing the rule that a jump goes on through the run while it plays; the stage control pauses a loop, in its rest too, and a looping stage goes on looping when continued or replayed; with reduced motion a jump shows the stage whole; the bar's tooltips open below it; for a time, the lab compares where the playback controls sit (centred, before the speed control or after it) and how value chips are drawn (rounded or flat), with the controls centred and the chips rounded by default, the choices kept in this browser and applied to every view of the stages. 9: the App row tests the loop, the comparison and the tooltips' side; the Manual row checks the tooltips | Asked for by the developer: a stage chosen from the list moved on to the next one while the run played; the controls at the left of the bar did not suit, and the rounded value chips are to be compared with a flat version before one is kept. Seen in the developer's screenshot: a tooltip above the bar covered the header |
| 2026-12-29 | 8: at the left of the stages' bar, in the lab and in a live run, the view is named: the proof system and "Under the hood", with the scheme in a live run; while the bar is held under the site's header, the current stage's number, the number of stages and the stage's name slide in in its place, and the view's name returns once the bar is back in place; the change never changes the bar's height or moves a control; a bar with less room shows the proof system alone and the numbers alone, and one with no room keeps the name on its own line; with reduced motion nothing slides. In the lab's comparison, the placement after the speed control puts the stage control between the speed control and the others. Parts of every stage's drawing respond to the pointer and to a tap: the part and the parts linked to it come forward, the rest fades, and a hint gives the part's name and what it holds or does, adding nothing the text equivalent does not say; hints are hidden from screen readers, and parts are not controls and are not reached by the keyboard; the highlight clears on pointing away, leaving the drawing, a second tap, a tap outside its parts, Escape, a change of stage or the drawing starting again; with reduced motion it changes without transition. 9: the App row tests these; the Manual row checks them on a desktop and a phone | Asked for by the developer: the bar should name the view on the controls' line and, once scrolled, name the current stage with its index, with an animation; the stage control should sit between the speed control and the others in the after-speed placement; the drawings should respond to the pointer with highlights, fades and hints |
| 2026-12-29 | 7.2: a read of no accounts sends no request and is never old. 8: a failed read runs again by itself after 20 seconds; what a screen says when its first read fails, when a bounty seen before is gone, and when a bounty is fully paid before its reveal deadline; the reader's own paid win is shown as theirs; every name a node has for a fee payer that cannot pay leads to a message that asks for SOL, and that says so when the fee was paid. 9: the SDK and App rows test these | The first round of the app on the real devnet. The submissions of an account without an open one were never shown, because the SDK took the empty answer for an old one and repeated the read for two minutes. An account without SOL got an unknown error, since devnet names it `InvalidAccountForFee` and LiteSVM `AccountNotFound`. A rate limit right after a create made its page say that nothing was sent, and a creator who had just closed a bounty was told that it might not have appeared yet |
| 2026-12-29 | 4.2: the crates of the Rust client, pinned to the versions the workspace already resolves to. 7.1: the Rust client has no Anchor traits and does not compile the renderer's RPC fetch functions; what decoding does not check | `@codama/renderers-rust` 3.2.0 asks for `solana-address` ~2.2 and `solana-instruction` ~3.2, which Cargo cannot resolve beside the 2.8.0 and 3.5.1 that LiteSVM and the program tests need. The fetch functions would add `solana-rpc-client` for reads that the Rust SDK makes through its own transport |
| 2026-12-29 | 4.2: the crates of the Rust SDK. 5.3: an unsigned `claim_token` to a token account of the solver other than the associated one gives `DestinationNotOwned`, as the program does. 6: row 31 in the Rust SDK. 7.2: the price doubles after an expiry, not when a transaction is signed again for another reason, and a node's own pause counts up to 60 seconds, as the TypeScript SDK does; a stored solution whose commit is pending is not deleted, as in the TypeScript SDK. 7.3: the shape of the Rust SDK, and how it differs from the TypeScript one: it blocks, its signers return only a signature, finalization is waited for through a handle, both file stores share one format, and the program address is fixed. 9: the SDK row tests these | The Rust SDK was only sketched. Finalization is reported through a handle so that the progress callback runs only on the caller's thread. A Rust `Signer` cannot return a changed transaction, so the check on the wallet becomes a check of the signature. One file format costs nothing, and a program on one SDK can reveal what a program on the other committed |
| 2026-12-29 | 8: the lab's comparison of two design choices is removed, and with it the after-speed placement's rule from the 2026-12-29 entry that names the view in the bar; the choices kept are the playback controls centred in the bar, with the speed control at their right and the view's name at their left where it fits, and value chips rounded; the list of stages is named as outside the bar, where it already was. 9: the App row checks the bar's DOM order in place of the comparison's checks of each choice, of its defaults with nothing stored, and of a choice kept across a reload and sending no request; the design-comparison choice leaves the list of controls that keep the arrows, Home and Space; the Manual row checks the centred controls and the rounded chips | Asked for by the developer, who made both choices the 2026-12-28 entry left open: centred controls and rounded chips |
| 2026-12-29 | 7.4: the CLI's subcommands, cluster, wallet, amounts, solutions, store, output and exit codes; what `create` says before it signs; what `e2e` checks first, how its wallets are funded and emptied, where it may run, how it goes on after a lagging node and what it leaves when it fails. 4.2: the CLI's crates. 9: the CLI row | The CLI was only sketched. The public devnet endpoint gives no airdrops, so the solver wallets are funded by the creator, and the SOL left in them goes back. The Solana CLI's configuration may point at mainnet-beta, so it is not read and mainnet-beta is refused |
| 2026-12-29 | 7.2: a failed commit leaves its stored solution, and removes its own records; saves and updates of one entry at the same time; a file that is not an entry is read again before it is renamed aside. 8: the removal after a failed commit applies to the simulation only. 9: the SDK row tests these, and the App row names the simulation. 14.1: two processes that update one entry at the same moment, and a slow writer without hard links | A test of two saves at once failed now and then in CI: without hard links, the second save took the file the first was still writing for a damaged one. Reading that code showed that a failed commit could delete the solution of a commit that landed through another client. A check before the removal cannot be made one step with it across processes, and the deletion rules remove such an entry anyway |
| 2026-12-29 | 6: row 32, a lying RPC endpoint. 6 and 9: which rows the attack tests leave out, and what checks those instead. 7.2: rent is not recovered from a Submission that can still win, also at the instruction level; a stored solution is checked against its commitment before a reveal; a store that cannot be read does not hide a match that is kept in memory; one store per cluster; the file store's modes and temporary files. 7.4: `--store` holds one directory per cluster, so solutions that an earlier version put into the directory itself are found only after a move into `<genesis hash>/solutions`; the whole deposit is printed before `create` signs; a mint's authorities in `status` and `commit`, and the ten seconds `commit` gives that read; control characters replaced. 9: tests for these. 14: trust in the RPC endpoint, and a second endpoint before mainnet | The client-side red team of M10, on the SDKs and the CLI |
| 2026-12-29 | 6: what the content security policy does not stop (row 29), and a planted demo key (row 30). 8: a mint that is not well known is shown in full on the bounty's page; a commit asks first when the solution stays in memory only; when two boards count as the same; who pays for a winner's token account; that a page opened before a deploy reloads itself, and when it does not. 9: the App row tests these, and the headers of the static files. 10: a commit that lacks the head of `main` is not deployed, and what happens to a waiting deploy. 14.1: what the same-board warning and the content security policy do not catch, a replaced demo key, and leaving devnet during an action. 14.2: the list of well-known mints | The client-side red team of M10, on the web app, its Worker and the deploy from CI. `web-app` was behind a fix of the stored solutions on `main`, and its next push would have taken that fix off the site |
| 2026-12-29 | 7.2: what a reveal does while its Bounty is confirmed and not yet finalized. 9: the SDK row tests it | Found while the README was tried on a local validator: a reveal started within seconds of the create failed as if the bounty did not exist, and `e2e` could not finish there |
| 2026-12-29 | 4.2: the tool that publishes the IDL is a pinned development dependency | The README gave the upgrade authority's key to a tool whose dependencies no lockfile fixed |
| 2026-12-29 | 8: the words of Under the hood beside each drawing and the hints are written for a reader who sees a stage for the first time and knows little about zero-knowledge proofs: a few short sentences, six at most, that say what the drawing shows and what the stage does, with a term of the field explained in everyday words where the proof system's stages first use it, in the order of the stages, where they had been a line or two that named the stage; the stage's name stays as its title; a stage's notes and labels are written in the same plain language, each label still opening with its mark; the plain words keep every mark and qualifier that the stage or the specification attaches to what it shows, keep the name of a check or a part that section 8 or 9 asks them to name, and claim nothing about the program that the specification does not; a hint may take two short sentences, where it took one. 9: the App row speaks of a stage's plain words, not of a line, and the Manual row adds a two-sentence hint on a phone and a read for unexplained terms. No stage, drawing, value or figure changes | Asked for by the developer: the words beside the drawings and the hints were dense with terms, and a first-time reader could not follow what the screen showed |
| 2026-12-30 | 8: the verdict of Under the hood names what ended a live run in which no check failed, and says so when it is not known whether a transaction landed, with that transaction's stages marked as not known, and a signed transaction that the app cannot name counted as the one that pays. 9: the App row tests both | A run that was declined, cancelled or expired was shown as rejected by the verifier, and one whose outcome is not known would have been shown as accepted. No run of phase 1 ends that way, because the simulation never does and proof mode is not offered on devnet |
| 2026-12-30 | 15: the outline becomes the design of proof mode and of its first scheme, Groth16 with arkworks: creation, the winner record, `submit_proof_*`, `close_winner_record`, the public-input encoding, the verifier with its encoding, steps and errors, the circuit's rules, the test keys and their build feature, how a scheme is retired and revoked, and the tests. The estimates of 15.4 give way to measurements. 5: the field `schemes` becomes `scheme`, one id instead of a bitmask; three instructions, one account type, one constant and eight errors. 6: rows 33 to 42. 13: questions 12, 13 and 15 to 17 answered. 4, 8, 9, 10, 12 and 14 follow | Milestone M12, after the prototype of M11: a 4x4 proof made in a browser verified in the test runtimes for 91,131 compute units. An id cannot name two schemes and does not run out after sixteen. The point at infinity passes decompression, so the verifier refuses it itself |
| 2026-12-30 | After an independent review of the revision above. 15.11: the program checks every syscall's return value; a failing pairing syscall is `InvalidVerifyingKey`; what the addition syscall checks is stated correctly. 15.13: the verifier is tested in a built program and not only on the host; adversarial witnesses cover every pair, cell and byte; attacks and measurements added. 5.3: the winner record in the rules for existence, absent accounts and PDA checks. 6, row 20, and 14.1: crowding a proof-mode bounty. 10: the two builds and where each goes. 15.12: the SDKs check a proving key's hash. Stale statements in 2.1, 4.1, 8, 11.4, 15.2 and 15.4 corrected. After the security review of the program: 10 and 14.2, the marker is searched for in the file before a deploy |
| 2026-12-30 | 7.5: proof mode in both SDKs: creating, `solve`, provers, status, winner records and listings. 7.2 Mode-aware and 7.4 follow: `solve`, `create --scheme` and `e2e --scheme` in the CLI. 15.12: proving keys are kept uncompressed, and all three board sizes are measured in a browser | Milestone M14. A compressed 16x16 key takes 10.9 s to read in a browser, an uncompressed one 45 ms |
| 2026-12-30 | 15.12: the prover derives its randomness from the entropy and the statement together, and refuses a key of another board size; the setup writes nothing when a key file exists. 15.11: the converter refuses a key with the wrong number of points. 6, row 33, names the attack | The security review of the circuit computed a valid proof for a wallet of its choice from three proofs that had been given the same entropy |
| 2026-12-30 | 8: Proof mode replaces the proof-mode preview: devnet offers it through the SDK, the simulation takes the program's ids, checks and errors, and both say when a scheme's keys come from one party. Under the hood says what is real in a devnet run. Prover modules load when a proof starts. 9: the App row follows | Milestone M14 |
| 2026-12-30 | 15.14: the second scheme, Groth16 with gnark, id 2, for all three board sizes; 15.2 and 15.5 follow. It comes before the Circom scheme | gnark's proofs passed the program's verifier unchanged on all three board sizes. snarkjs, the browser prover for Circom, is licensed under GPL-3.0, and whether the app may ship it is undecided |
| 2026-12-30 | 13.20, 15.4, 15.5, 15.8: PLONK runs over BLS12-381 with gnark and the program's own verifier, not over BN254 with Circom and `mosaic-plonk`, and starts once step 1 works on devnet. 15.15: the third scheme, Groth16 with Circom, id 3; the web app is under GPL-3.0 because it ships snarkjs | Decided by the developer. The gnark circuit compiled for PLONK unchanged and its proofs are 656 bytes. Circom's proofs for 4x4 and 9x9 boards passed the program's verifier unchanged |
| 2026-12-31 | 15.16: the design of the PLONK scheme, for 4x4 and 9x9 boards. 15.15: measurements of the Circom scheme and Circomspect's result. 7.5: a prover's memory after a proof | Ethereum's ceremony covers these sizes and is three points short for 16x16. The review of the gnark scheme found copies of the solution in a prover's memory |
| 2026-12-31 | 7.5: `solve` looks for a win of the wallet before the expiry and the free slots, and finds it also when the bounty is closed; what an aborted prover does; fees of a win found later | The review of the SDKs. A wallet whose win took the last slot, after a call with an unknown outcome, was told that the bounty was full |
| 2026-12-31 | 15.15: where the Circom prover's randomness comes from, and that it refuses to prove without a secure source; the setup leaves no part of its output when a write fails; the proving keys are compared with the constraint systems | Independent review of the Circom scheme |
| 2026-12-31 | 8: leaving the page or choosing another account cancels a proof only until it is made, not the sending of its transaction; the reload is also offered when a prover's files cannot be loaded; the app also reads a proof's landed transaction, for the compute it used | A signed transaction that is no longer resent can cost the prize. A deploy removes the files an open page still names |
| 2026-12-31 | 15.15: the compute of the Circom scheme, measured like that of the other two | The earlier figures were single runs that included address searches of different lengths. The three schemes cost the same within 3 units |
| 2026-12-31 | 15.16: the first steps of the build: what field arithmetic costs, that the syscall for modular powers is not active on devnet, and how the group syscalls treat infinity | Milestone M16 started. The design stands |
| 2026-12-31 | 15.16: built: the prover's entry point, size and speed, the cost of the whole instruction, what clients say about the scheme, two further points where the program and gnark differ in form, and what the key tool's checks do not show. 7.5, 8, 15.2: scheme id 4 | Measurements and the independent review of the verifier |
| 2026-12-31 | 15.6: the test of the default build does not search for the `x` coordinate of a generator | The PLONK verifier needs the generators, and the negated generator is a point of the Circom keys |
| 2026-12-31 | 15.16: gnark is called with its option for statistical zero knowledge. 5.8, 8, 15.4, 15.8, 15.13: what is now measured about PLONK | Independent review of the prover: by default gnark leaves the parts of the quotient unblinded |
| 2026-12-31 | 15.15: the Circom scheme's compute, 20 units higher | The curve operations moved to a module that both verifiers use, and the program was measured again |
| 2026-12-31 | 15.16: the PLONK proof is 624 bytes without the linearised value and without a sent inverse; the bytes of the key and of every hash; steps with errors; every difference from gnark; keys only with `devnet-test-keys`, with a marker of their own (15.6). 6: row 43. 5.8, 7.5: compute per proof system. 15.4: the proof's size. 15.13: a key point that may be at infinity. 4.1, 8, 13, 15.8: stale statements corrected | Independent review: the text left the transcript open, gave no errors, and its largest transaction did not fit with a separate fee payer |
| 2026-12-30 | 8: every word drawn inside a drawing, such as a heading, a caption, a legend or the name of a part, follows the same plain language as the words beside it: a term of the field only where the words, notes, labels or hints of its stage or of an earlier one, or a caption of the same drawing, explain it, in every view that shows the drawing, the Proof lab, each of its variations and a live run; a drawn heading may repeat the stage's title and is held to the same rule; what counts as a term of the field, for the words beside a drawing and for section 9 as well, with the names of the three proof systems and the words "prover" and "verifier" left out of it; symbols, values and formulas are not held to the rule, with what counts as a symbol, and a word or a term drawn outside a formula, or a unit after a value, counted as a drawn word; the rules on marks, qualifiers and claims, and on the name of a check or a part, cover the drawn words. 9: the manual read covers the words in the drawings, in the Proof lab, in each of its variations and in a live run of each proof system, and looks for a dropped mark or qualifier and for a claim the specification does not make, as well as for an unexplained term | Asked for by the developer: the words inside the drawings used terms that the words beside them no longer did, so a first-time reader could follow the words and not the drawing |
| 2027-01-01 | 15.17: the design of the STARK scheme, id 5: parameters, constraints, the encoding for its field, the bytes of the proof, the transcript, steps with errors, differences from Plonky3, order of work and tests. 15.10: the proof upload, its three instructions and `submit_uploaded_proof_*`. 5.1, 5.3, 5.7, 5.8, 6 (rows 44 to 47), 7.5, 14, 15.1 to 15.4, 15.6 to 15.8, 15.13, 1, 4.2, 7.4: what follows from them. 8, 9: the STARK preview uploads and then verifies in one transaction | Milestone M17 started. The prototype showed that a verifier written for this statement fits one transaction, so only the upload is needed. An independent review was worked in: the arithmetic was not written out, the retries of an upload were open, and some checks had no way to be tested |
| 2027-01-01 | 8: on devnet, copy buttons and explorer links for transactions and for a bounty's address. 9: the App row tests them | Asked by the developer: a signature was shown shortened, with no way to copy it or to look it up |
| 2027-01-01 | 15.17: the STARK verifier's field multiplications are not checked for overflow in the deployed build; the bound that makes it safe. 15.2, 15.17: the scheme is in the devnet build | Measured while building it: with the check, which is a 128-bit multiplication on Solana, a proof exceeds the compute limit |
| 2027-01-01 | 5.3: the field arithmetic of the PLONK and STARK verifiers is named as the exception to checked arithmetic. 4.2, 15.4: the status of the STARK scheme. 15.17: compute, size and transaction figures measured in the program. Step 8: a digest missing in the last tree is a length error, as the table of steps says | The program's part is built; its tests found the sentence on step 8 at odds with the table |
| 2027-01-01 | 7.5: how an upload's transactions are paced, what stops it, a late write of an earlier call, a refused signature, one upload per wallet and bounty in a client, no instruction form. 7.4: what `recover-rent`, `list --solver` and the progress of an upload print. 15.17: the range of the compute | Open questions found while building part 2 of M17 |
| 2027-01-01 | 7.5: a failed write is waited for with the others, one without enough compute stops nothing, a proof longer than any of its scheme is refused, an upload is also closed after a win from elsewhere. 7.4: `solve` names an upload it leaves open | Independent review of part 2 of M17: a call could end with writes still on their way, and rent could stay behind unsaid |
| 2027-01-01 | 7.5: an upload also stays with a wallet that cannot be used, and when another client changed it | The review of the SDKs. Closing the upload after another client's change would have ended that client's run too |
| 2027-01-01 | 7.4: what `solve` says of an upload it leaves, also after a win from elsewhere, and that the upload's transactions are progress. 7.5: an upload that is gone when the submission runs is read again. 14.1: a second call while an earlier submission may still land | The second review of the Rust SDK and the CLI |
| 2027-01-01 | 8: the STARK scheme has its id 5 in the app and is offered for 4x4 only; the simulation uploads with the program's own instructions, and its invented buffer and verification steps are gone; the solver's list shows open proof uploads. 7.5: what Kit's wallet signer does with several transactions | The scheme is built (15.17), so the app no longer needs a preview of it. An upload left by an ended run holds about 0.13 SOL, which its owner must be able to find and recover |
| 2027-01-02 | 8: a part without an answer is no unknown outcome of the run, every failed run with an upload says what became of the deposit, and after an unknown outcome the app says to wait | The review of the SDK and the app. A deposit of about 0.13 SOL could stay behind without a word, and the app's advice after an unknown outcome could make a submission fail |
| 2027-01-02 | 15.4, 15.17: the STARK scheme's success criterion is met, and the measurements of a whole upload | Two proofs were verified and paid on devnet |
