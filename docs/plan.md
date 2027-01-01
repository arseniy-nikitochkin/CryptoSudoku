# Plan: Sudoku Bounty on Solana

- Status: in use, updated as milestones complete
- Date: 2026-12-14
- Builds: [spec.md](spec.md), which answers [intent.md](intent.md)

This file says which files are created, how the code is divided into swappable modules, the order of work, who writes and reviews each part, and what counts as proof that a part is done. Section numbers without a file name refer to `spec.md`. Sections of this file are written as "plan section N".

The work has two phases. Phase 1 ships commit-reveal. Phase 2 adds zero-knowledge proof schemes beside it.

## 1. Files that change

| Path | Content | Milestone |
| --- | --- | --- |
| `Cargo.toml`, `rust-toolchain.toml`, `package.json`, `pnpm-workspace.yaml` | Cargo and pnpm workspaces, pinned toolchain | M0 |
| `.github/workflows/` | CI: format, lint, build, tests, generated-code drift; the web app's checks and its deploy | M0, extended by each milestone |
| `CLAUDE.md`, `REVIEW.md`, `.claude/agents/` | Rules and roles for AI agents, and the review checklist | M0 |
| `crates/sudoku-core/` | Board and solution checks, `no_std` | M1 |
| `program/src/` | Entrypoint, dispatch, account layouts, errors | M2 |
| `program/src/settlement/` | Pool custody, payout, refund, close; `create_bounty_*`, `close_bounty_*` | M2 to M4 |
| `program/src/admission/commit_reveal/` | `commit`, `reveal`, `claim_*`, `close_submission`, and the hooks of mode 0 | M2 to M4 |
| `tests/` | LiteSVM flows and attack tests | M3 to M5 |
| `idl/`, `clients/js/`, `clients/rust/` | Generated IDL and clients, committed | M6 |
| `sdk/ts/`, `sdk/rust/` | Hand-written SDKs | M7 |
| `cli/` | Rust CLI with the `e2e` scenario | M8 |
| `app/` | Web app: TanStack Start, and `wrangler.jsonc` for the Cloudflare Worker that renders it | M9 |
| `README.md` | Build, test and deploy instructions | M0, completed in M10 |
| `docs/spec.md` | Change log (16), limitations and pre-mainnet list (14) | Throughout, completed in M10 |
| `prototypes/groth16-4x4/` | The measured prototype: 4x4 circuit, browser prover, verifier program. Not part of the product | M11 |
| `circuits/arkworks/`, `circuits/vectors/` | The first scheme's circuit, prover, key converter and test-key setup, its proving keys, and the shared vectors of the public-input encoding | M13 |
| `program/src/admission/proof/` | `submit_proof_*`, `close_winner_record`, the scheme table, the public inputs, the Groth16 verifier and the verifying keys | M13 |
| `prototypes/stark-4x4/` | The measured prototype: 4x4 STARK, native prover, a verifier for this statement and a prover that cheats. Not part of the product | M17 |
| `sdk/*/provers/`, further circuits and verifiers | Prover modules and the later schemes. Paths are a sketch | M14 to M17 |

## 2. Modular architecture and how modules are swapped

This section is the build-level view of sections 4 and 15.2. Solid lines are phase 1 and are built as drawn. Dashed lines are phase 2. Those of the program follow spec 15.10 to 15.12; those of the clients are a sketch until M14. Where this section and the spec differ, the spec governs.

### 2.1 The program's modules

Admission modules decide who wins. Only the settlement routines move money. The settlement instructions ask the bounty's admission module two things: whether a new bounty's arguments are valid for its mode, and whether its winners are final.

```mermaid
flowchart TD
  IX["Instruction: the first byte selects the handler"] --> DISPATCH["Entrypoint and dispatch"]
  DISPATCH --> SETTLE["settlement/<br/>create_bounty_*, close_bounty_*"]
  DISPATCH --> CR["admission/commit_reveal/<br/>commit, reveal, claim_*, close_submission<br/>and the hooks of mode 0"]
  DISPATCH -.-> PROOF["admission/proof/ (phase 2)<br/>submit_proof_sol, submit_proof_token,<br/>close_winner_record, and the hooks of mode 1;<br/>with the STARK, the proof upload and<br/>submit_uploaded_proof_sol, _token"]
  SETTLE -- "mode 0 hooks: creation checks,<br/>are the winners final?" --> CR
  SETTLE -. "mode 1 hooks" .-> PROOF
  PROOF -. "mode 1, scheme accepted:<br/>select verifier and key" .-> TABLE["Scheme table<br/>id to verifier, one key per board size"]
  TABLE -.-> G16["Groth16 verifier<br/>our own, BLS12-381, step 1"]
  TABLE -.-> PLONK["PLONK verifier<br/>our own, step 2"]
  TABLE -.-> STARK["Hash-based STARK verifier<br/>ours, step 3"]
  SETTLE -- "deposit, refund, close" --> ROUTINES
  CR -- "claim_*: pay one prize" --> ROUTINES
  PROOF -. "after the verifier accepts:<br/>pay one prize" .-> ROUTINES
  ROUTINES["Settlement routines: the only code that moves the pool<br/>deposit, pay one prize, refund unwon prizes, close accounts"]
  ROUTINES --> EXT["System Program, SPL Token, Token-2022,<br/>Associated Token Account program"]
```

The commit-reveal instructions refuse a bounty whose mode is not 0, as listed in 5.3 "Mode". The proof instructions refuse one whose mode is not 1.

### 2.2 The client side

The web app talks only to the SDK. The SDK reads the bounty's mode and takes one of two paths. In proof mode it then loads the prover module for the bounty's scheme. The modules cover the three proof systems of 15.4, in the order they are tried.

```mermaid
flowchart TD
  CREATOR["Web app, creator<br/>chooses mode and one scheme"] --> CREATE["SDK: createBounty"]
  SOLVER["Web app, solver<br/>'Prove with' menu"] --> SOLVE["SDK: solve (phase 2)"]
  SOLVE -- "reads bounty.mode" --> ADM{"AdmissionMethod"}
  ADM -- "mode 0" --> CR["commitReveal<br/>commit now; reveal and claim later,<br/>when the status says they are due"]
  CR --> CRIX["commit, reveal, claim_*"]
  ADM -. "mode 1" .-> PR["proof<br/>load the prover for the bounty's scheme<br/>from the provers registered in this SDK"]
  PR -.-> PROVE["SolutionProver.prove<br/>givens, solution, wallet"]
  PROVE -.-> G["Groth16, step 1<br/>arkworks, gnark, Circom"]
  PROVE -.-> P["PLONK, step 2<br/>gnark, devnet only"]
  PROVE -.-> S["Hash-based STARK, step 3<br/>Plonky3 in hiding mode, believed post-quantum"]
  G -. "proof fits one transaction" .-> SUBMIT["submit_proof_*<br/>the proof"]
  P -. "fits one transaction,<br/>11 bytes to spare" .-> SUBMIT
  S -. "proof too large for one transaction" .-> CHUNK["Upload in chunks to a temporary account<br/>bound to the signer, then verify and pay<br/>in one transaction"]
```

Each prover is one module, loaded on first use. Five schemes are drawn: three Groth16 toolchains, one PLONK and one STARK. The chunked path on the right is the proof upload of 15.10.

In phase 1 the public actions are those of 7.3: commit, reveal, claim, close. `solve` arrives with phase 2.

### 2.3 One proof-mode submission

The steps marked with a star are the only ones that differ between two schemes.

```mermaid
sequenceDiagram
  actor Solver
  participant App as Web app
  participant SDK
  participant Prover as Prover module
  participant Program
  Solver->>App: prove with the bounty's scheme from the "Prove with" menu
  App->>SDK: solve(bounty, solution)
  SDK->>Prover: ★ load the module for the bounty's scheme, first use only
  SDK->>Prover: ★ prove(givens, solution, wallet)
  Prover-->>SDK: proof bytes
  SDK->>Program: submit_proof_* with the proof
  Note over SDK,Program: The program checks, in order:<br/>1. bounty.asset matches and bounty.mode == 1<br/>2. the bounty has not expired and is not refunded<br/>3. a winner slot is free<br/>4. ★ this build has a key for the bounty's scheme<br/>and board size<br/>5. no winner record exists for this wallet<br/>and this bounty instance<br/>6. for tokens: mint, vault and destination<br/>7. public inputs = signer + givens, built by the program<br/>8. ★ the scheme's verifier accepts the proof<br/>Then it creates the winner record and pays one prize<br/>through the settlement routine (15.10)
  Program-->>SDK: paid
  SDK-->>App: result
```

This is the path for Groth16 and PLONK. For a STARK the proof is first written to an upload bound to the signer, in about 50 transactions that make none of these checks. `submit_uploaded_proof_*` then makes all of them, in the same order, with a check of the upload itself before the last, and pays (15.10, 15.17).

### 2.4 The two switches

| Switch | Who sets it | Where it lives | What it selects |
| --- | --- | --- | --- |
| Mode | The creator, at creation | `mode` byte in the Bounty (5.1) | Which admission module accepts the bounty |
| Scheme | The creator, at creation | `scheme` in the Bounty (5.1): the id of one scheme (15.2) | Which prover the solver's SDK runs, and which verifier and key check every proof sent to the bounty |

### 2.5 Interfaces

The names of the first block are a sketch of phase 1, and those of the TypeScript block a sketch of M14. The spec names the same things in words.

Program, phase 1:

```rust
// Settlement routines: the only code that moves the pool.
fn pay_one_prize(bounty: &mut Bounty, payee: &Payee) -> ProgramResult;
fn refund_unwon(bounty: &mut Bounty, creator: &Payee) -> ProgramResult;
fn close_accounts(bounty: &Bounty, creator: &AccountView) -> ProgramResult;

// Admission hooks. The settlement instructions call the ones for the bounty's mode.
fn validate_create(mode: Mode, args: &CreateArgs, now: i64) -> ProgramResult; // schedule and other per-mode checks
fn winners_final(bounty: &Bounty, now: i64) -> bool; // gates the refund and the close
// Mode 0: winners_final is `now >= reveal_deadline || claimed == max_winners` (5.3).

// The mode checks of 5.3: in commit, reveal and claim_*, and in the last case of close_submission.
fn require_mode(bounty: &Bounty, mode: Mode) -> ProgramResult; // fails with UnsupportedMode
```

Program, phase 2:

```rust
// Hooks of mode 1, called by the settlement instructions like those of mode 0.
fn validate_schedule(commit_deadline: i64, reveal_deadline: i64, now: i64) -> ProgramResult;
fn winners_final(bounty: &Bounty, now: i64) -> bool;

// The scheme table: which verifier and key check a bounty's proofs.
enum Verifier { Groth16(VerifyingKey<'static>) }   // a second proof system adds a variant
impl Verifier {
    fn find(scheme: u16, box_side: u8) -> Result<Self, ProgramError>;   // UnsupportedScheme
    fn verify(&self, inputs: &PublicInputs, proof: &[u8]) -> ProgramResult;
}

// Groth16 (15.11). The public inputs are those of 15.3.
fn verify(key: &VerifyingKey, inputs: &[[u8; 32]], proof: &[u8]) -> ProgramResult;
```

TypeScript SDK. The Rust SDK mirrors it with traits.

```ts
// Internal, one per mode. Phase 1 ships one: commitReveal.
interface AdmissionMethod {
  mode: number;
  status(bounty: Bounty, solver?: Address): Promise<SolverStatus>;   // includes nextAction
}

// Phase 2: one per scheme, whatever the proof system. Spec 7.5 has its rules.
interface SolutionProver {
  scheme: number;                        // the scheme id (15.2)
  supports(boxSide: 2 | 3 | 4): boolean;
  prove(input: { boxSide; givens; solution; wallet; signal? }): Promise<Uint8Array>;
}

sudokuBounty({ provers: [arkworksGroth16()] });   // registration, one entry per scheme
```

- **Public actions.** Phase 1 keeps the step actions of 7.3. Phase 2 adds `solve`, which dispatches on the mode. In mode 0 it commits, and reveal and claim follow as `status().nextAction` says. In mode 1 it proves and submits in one step.
- **Same prover interface.** It is the same for all three proof systems. What differs is how the proof reaches the program. The SDK's table of schemes says whether a proof is uploaded first, and `solve` does it (7.5).
- **Where a scheme is available.** An SDK offers a scheme when it registers a prover for it. The Rust SDK registers only provers that run natively, and reports the others as unavailable.
- **The contract.** Between any prover and any verifier the contract is Statement v1 (15.3): one statement, and one public-input encoding per field.

### 2.6 How a module is swapped

| To do this | What changes | What does not change |
| --- | --- | --- |
| Try another scheme as a solver | Solve a bounty created under that scheme | Everything else |
| Create a bounty under another scheme | The creator's choice of scheme when creating the bounty | Everything else |
| Add a toolchain for a proof system the program already verifies, for example Circom for Groth16 | A circuit that implements Statement v1, and its key; a converter from its key and proof format to the program's layout; one row in the scheme table; one prover module in each SDK that can run it; one line of registration | Settlement, every instruction, the other schemes, the app's screens |
| Add a proof system whose proof fits one transaction, as PLONK does | The row above, plus one verifier, and a public-input encoding for its field when no scheme on that field exists yet | The same |
| Add a proof system whose proof does not fit, as the Plonky3 STARK does not | The row above, plus a public-input encoding for its field. The first such scheme also brings the upload: its account, its three instructions and `submit_uploaded_proof_*` (15.10) | Settlement, commit-reveal, the other schemes. Only the first such scheme adds instructions to proof mode |
| Add an admission method that is not a proof | One module under `admission/` with its instructions and its two hooks; one new `mode` value; one `AdmissionMethod` in each SDK; the app's creator form and listing filter | Settlement routines and the other admission modules |
| Retire a scheme | Creation stops accepting its scheme id. The id is never reused (15.2) | Bounties that already accept it keep it |
| Revoke a broken scheme | A program upgrade removes its keys, so creation and the submit instructions refuse its id. Funded bounties that accept it return their pool at expiry (15.2) | The other schemes |

- **A program upgrade.** Every row that touches the program needs one, because verifiers and keys are compiled in (15.2).
- **Toolchains that do not fit the first rows.** Those rows assume a verifier compiled into the program and the shared encoding. A toolchain that needs its own verifier program or an extra public input changes the submit instruction's accounts or the encoding; none of 15.5's toolchains does today. It goes through a spec revision first (15.2, 15.5).
- **Shared scheme tests.** Every scheme runs the same parametrized tests. A valid proof wins. These fail:
  - a proof sent by another wallet;
  - a proof made for other givens;
  - a second proof from the same wallet;
  - a proof sent after the last slot is taken;
  - a proof sent after expiry, or after the refund;
  - a proof for a bounty whose scheme this build does not have, on a Bounty account built by the test, or for a bounty not in proof mode.
- **Circuit tests.** Each circuit also gets adversarial-witness tests (M13).

### 2.7 Which milestone builds which seam

| Seam | Phase | Milestone |
| --- | --- | --- |
| `settlement/` and `admission/` modules; `mode` and `schemes` in the Bounty; the zero check at creation; `validate_create` for mode 0 | 1 | M2 |
| Shared settlement routines; the mode checks of 5.3; `winners_final` for mode 0 | 1 | M3, M4 |
| `AdmissionMethod` in both SDKs with commit-reveal as its only implementation; listings filtered by mode | 1 | M7 |
| On devnet the app reads the mode and leaves out bounties it cannot handle; on the simulation it shows the proof-mode preview of spec section 8 | 1 | M9 |
| `submit_proof_*`, the scheme table, the Groth16 verifier, the arkworks key and proof converter, the winner record and the instruction that closes it, the hooks of mode 1 | 2 | M13 |
| `SolutionProver`, `solve`, the first prover module, the creator's scheme choice and the "Prove with" menu wired to the SDK | 2 | M14 |
| Groth16 with Circom and gnark: one row, one key and proof converter and one prover module each | 2 | M15 |
| PLONK: one row, one prover module, one verifier | 2 | M16 |
| Plonky3 STARK: prover module, verifier, the proof upload and its own encoding, as a time-boxed experiment | 2 | M17 |

## 3. Order of work

Each milestone names its proof. A milestone is done when the proof exists in the repository or in CI, not when the code is written.

### 3.1 Phase 1: commit-reveal

| # | Milestone | Proof |
| --- | --- | --- |
| M0 | Toolchain pinned for the development machine and CI. Cargo and pnpm workspaces. `CLAUDE.md`, `REVIEW.md`, agent definitions. CI skeleton. A check that the test libraries planned for M2 to M5 resolve together | `cargo build-sbf` builds a stub program locally and in CI. The library check of plan section 7 passes |
| M1 | `sudoku-core`: the givens check and the solution check (5.5) | Unit tests by the developer, and property tests written from the spec by a different author; both pass |
| M2 | Program skeleton with the `settlement/` and `admission/` modules, account layouts (5.1), errors (5.7), `create_bounty_sol`. The developer creates the program keypair, kept outside the repository; its address is the program id from here on | Mollusk: the success path and one failing test per check, each asserting its error code, including non-zero `mode` and `schemes` |
| M3 | SOL path complete: `commit`, `reveal`, `claim_sol`, `close_bounty_sol`, `close_submission`, with the mode checks of 5.3 | Mollusk per instruction. LiteSVM lifecycles with a moved clock. Attack tests for every threat-model row that needs no token. `close_submission` succeeds for a `Committed` submission, and when its Bounty is gone or was re-created, whatever the mode at that address |
| M4 | Token path: `create_bounty_token`, `claim_token`, `close_bounty_token`, and the mint rules (5.6) | The token matrix of section 9, and the remaining attack rows |
| M5 | Security pass and measurements | Each negative test asserts its specific error. A mutation pass: each check in the program is removed in turn and the suite rerun, and at least one test fails each time. A table mapping each checklist item (9) and each threat-model row (6) to its tests; the client side of rows 3 and 20 is marked as covered in M7, rows 29 and 30 as covered by app tests in M9, row 31 as covered by the SDK tests of M7, and row 32 as accepted. A compute report per instruction and board size, and the largest transactions shown to fit (5.8). A fresh-context red-team report with every finding fixed or listed |
| M6 | IDL from Shank annotations, and Codama clients in TypeScript and Rust (7.1) | Clients committed. CI fails when regeneration changes them. Every instruction is sent through both generated clients against LiteSVM, and both account types are decoded by both clients |
| M7 | TypeScript SDK and Rust SDK (7), including the mode seam, the TypeScript port of the board checks, and a Rust SDK client built over a transport with RPC and LiteSVM implementations | SDK tests on LiteSVM for every action. One test per principle of 7.2, with the chain's clock, recent fees, block heights and signature statuses mocked; this covers the client side of threat rows 3 and 20. Both SDKs produce the same commitment and the same check results for shared vectors. A listing leaves out a bounty whose mode is not 0. The largest transactions, with the SDK's compute-budget instructions, fit in 1,232 bytes. The first-time-user findings are fixed or listed |
| M8 | Devnet deployment and the on-chain IDL, both done by the developer. CLI with `e2e` (7.4, 10) | The program id and deploy transaction. The IDL readable in an explorer. The output of a completed `e2e` run each for SOL, SPL Token and Token-2022, with the signatures |
| M9 | Web app, publicly hosted (8) | A public `workers.dev` URL, deployed by CI. The app tests of spec section 9 pass in CI. A manual walkthrough with a real wallet on devnet, recorded step by step, covering every screen, action and warning of section 8, including paying an unpaid winner and recovering rent, with board input by keyboard, mouse and phone touch, and the auto-fill. A recorded pass on the simulation for the proof-mode preview, the simulated marking and the network switch. M9 is built on the simulation first and closes only after M8 |
| M10 | README, limitations and pre-mainnet list (14), change log (16). A red team of the client side | A fresh-context verifier builds and runs the tests from a clean clone using only the README, and follows its deploy steps against a local validator with a fresh program keypair. The developer follows the devnet, IDL and hosting steps. A fresh-context red team of the SDKs, the CLI and the app against the threat rows that depend on clients (3, 20, 21, 29 to 32) and the warnings of section 8, including the app's Worker and its CI deploy, with every finding fixed or listed |

**Status of M6 to M10.** M6 and M7 are done. Of M8, the devnet deployment, the published IDL, the CLI and its `e2e` runs are done, with their transactions in [devnet.md](devnet.md). A look at the IDL in an explorer is still open. The web app of M9 is on `main` and acts on devnet through the TypeScript SDK; its walkthrough with a real wallet on devnet is still open. Of M10, the red team of the client side is done, with every finding fixed or listed in spec 14; a build and all tests from a clean clone, and a deployment to a local validator with a fresh program keypair, were done by two fresh-context verifiers with only the README. The developer's own pass through the devnet, IDL and hosting steps is still open.

### 3.2 Phase 2: proof schemes

Phase 2 was planned to start after M10. The developer started it on 2026-12-29, while the last steps of phase 1 were open: the walkthrough of M9 with a real wallet and the steps of M8 and M10 that only the developer can take. M12 comes before any phase 2 program code.

| # | Milestone | Proof |
| --- | --- | --- |
| M11 | Prototype: a 4x4 sudoku circuit in arkworks that implements Statement v1 (15.3), proved natively and in a browser over BLS12-381, verified in a local test runtime by a prototype of the program's own verifier over the BLS12-381 syscalls that makes the point checks of 15.4, kept outside `program/src/`. The circuit's public-input encoding is provisional: M12 fixes it, and M13 rebuilds the circuit and the verifier to the M12 revision | Measured compute units, proof size, transaction size, proving time and download size, recorded in the repository. In the same runtime, a valid proof accepted, and refused: a proof with A, B or C altered, one sent by another wallet and one made for other givens. The measured compute is recorded beside the 15.4 estimate, which the spec then replaces |
| M12 | Phase 2 revision of the spec, replacing section 15. It covers the accounts of `submit_proof_*`; the winner record, the `created_slot` it stores and the instruction that closes it; the public-input encoding; expiry and creation checks for proof mode, including the form of `schemes`, a bitmask with one bit set or a scheme id, with `0` still naming no scheme, and whether `submit_proof_*` still takes a scheme id; section 9's Mode paragraph and REVIEW.md's Mode item for proof mode; how a scheme is revoked; the Groth16 verifier: the one point encoding and proof length the program accepts, which points are checked on-chain and which at conversion, its errors, a section 9 row and a REVIEW.md item for it; and final names for the interfaces of plan section 2 | A reviewed spec diff. Questions 13.12 to 13.17 and 13.20 answered, or kept open with a reason |
| M13 | Proof mode in the program for Groth16 with arkworks: `submit_proof_sol`, `submit_proof_token`, the scheme table, the verifier, the winner record and its close instruction, the circuit for every board size and the devnet test keys. The field `schemes` becomes `scheme`, so the IDL, both generated clients and both SDKs are updated with it, and the tests of M2 to M7 that asserted the old behaviour of mode 1 are reopened: their author changes them to follow 5.3 | Every level of 15.13, in Mollusk and LiteSVM on both builds of spec 10, which CI makes. Creation with `mode = 1` fails for `scheme` 0, an unknown id, and any scheme in the build without `devnet-test-keys`, and succeeds for a known scheme with a key for the board size. A mutation pass over the proof module. Rows 33 to 42 in `docs/coverage.md` and the proof-mode figures in `docs/compute.md`. Independent reviews of the circuit and of the program |
| M14 | `SolutionProver` and `solve` in both SDKs, the first prover module, the creator's scheme choice and the "Prove with" menu in the app | SDK tests. Proving measured in a browser on all three board sizes, which decides the form of the proving key (15.12). The CLI's `e2e` for proof mode (15.2), the README, and, by the developer, the devnet redeploy with `devnet-test-keys` and the new IDL. A manual walkthrough of a proof-mode bounty on devnet |
| M15 | Further Groth16 toolchains, one at a time, 4x4 first: gnark (spec 15.14), then Circom (15.15). A toolchain that needs its own verifier program or an extra public input gets a spec revision first | For each: the shared scheme tests, adversarial-witness tests, a static analyser where one exists for the toolchain (Circomspect for Circom), and a proof verified on devnet. For Circom, Circomspect run for the BLS12-381 prime if it supports it, and a test that the converter refuses a key without a contribution. For gnark, a test that the key converter refuses a key with a commitment key |
| M16 | PLONK scheme over BLS12-381: the gnark circuit, gnark's prover, the program's own verifier. Devnet only. The design is spec 15.16; it starts once a proof of M13 or M15 has been verified on devnet, with the measurement and the check named there as first steps | The shared scheme tests. The verifier's own tests, as in M13, and a comparison with gnark's verifier on valid and damaged proofs. Row 43 in `docs/coverage.md`. A proof verified on devnet, with compute and transaction size measured, the token accounts and a separate fee payer included |
| M17 | Time-boxed experiment: a hash-based STARK with Plonky3 in its hiding mode. It starts with a prototype and a spec revision for the proof upload and the scheme (15.10, 15.17), and goes on in the order given there | The tests of 15.17 for the verifier, the constraints, the forgeries and the upload, and the shared scheme tests. Rows 44 to 47 in `docs/coverage.md`, and a mutation pass over the verifier and the new instructions. IDL and clients regenerated. Independent reviews (4.2). A 4x4 proof verified on devnet, with transactions and compute measured, in `docs/compute.md` and `docs/devnet.md`. The browser prover, the TypeScript SDK and the app, with the tests of 7.5's uploads (spec 9). Or a written account of why a part was not done, which closes the milestone only when no unfinished part of it is in `program/` |

The first scheme has all three board sizes from M13 on, from one circuit (13.15). For the later schemes, circuits for 9x9 and 16x16 follow once the 4x4 one passes.

**Status of phase 2.** M11 was done on 2026-12-30; its measurements are in `prototypes/groth16-4x4/README.md`. M12 followed on the same day as a revision of the spec, and an independent review of it was worked in (16). The developer's gate on it is open. M13's code, tests and reviews are done: the program, the circuit for all three board sizes and the test keys, with reviews of the program, the circuit and the tests by a different model, their findings worked in. M14's code, tests and reviews are done too: both SDKs, the CLI, the app's proof mode and the README. So are M15's: its two toolchains are in the program, the TypeScript SDK and the app, and the Rust SDK and the CLI know them without a prover. The program on devnet was upgraded on 2026-12-31, and two proofs of the first scheme were verified and paid there (`docs/devnet.md`), which let M16 start. M16's code and tests are written: the verifier, the keys, the browser prover, both SDKs, the CLI and the app. The program was upgraded again on 2026-12-31, and a PLONK proof made in the app was verified and paid on devnet (`docs/devnet.md`). Open: proofs of schemes 2 and 3 on devnet, and the walkthrough of the app. M17 has a prototype with its measurements, `prototypes/stark-4x4/README.md`, and a design (15.17). The PLONK proof on devnet that its part of the program waited for (15.4) is there, and that part is written with its tests: the verifier, the upload, the native prover, the IDL and the clients. Both SDKs and the CLI upload, submit and recover such a proof, and the app makes one in the browser, all with their tests. The program was upgraded on 2027-01-01 (UTC), and two STARK proofs made by the CLI were uploaded, verified and paid on devnet (`docs/devnet.md`). The reviews, rows 44 to 47 and the mutation pass are done (`docs/coverage.md`). Beyond M17's own list, a STARK proof made in the app on devnet is open, as part of the walkthrough.

## 4. Who writes and reviews what

Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 are Claude models. Fable orchestrates: it owns the docs, writes the task briefs, integrates the work and holds the gates shown.

### 4.1 Phase 1

| Unit | Author | Independent review | Final gate |
| --- | --- | --- | --- |
| `intent.md`, `spec.md`, `plan.md` | Fable 5.2 | Opus 5.5, fresh context | Developer. Team review continues in parallel (plan section 6) |
| `sudoku-core` and its unit tests | Developer | Opus 5.5 | Fable |
| Program skeleton, account state, `create_bounty_sol` | Developer | Opus 5.5, security pass | Fable |
| Remaining instructions, token path, mint rules | Opus 5.5 | Fable, against the checklist and the spec | Developer |
| Tests and measurements: property tests for `sudoku-core`, Mollusk, LiteSVM, attacks, the mutation pass, SDK tests, shared vectors, CLI tests, app tests, the checklist-to-test table, the compute report | Sonnet 5.5, from the spec only, an instance that did not write the code | Opus 5.5, coverage against the threat model | Fable |
| IDL and client generation | Sonnet 5.5 | Opus 5.5 on the configuration. Drift is caught by a CI step | Fable |
| TypeScript SDK, Rust SDK | Sonnet 5.5 | Opus 5.5. Haiku 5.5 as a first-time user, advisory only | Fable |
| CLI and `e2e` | Sonnet 5.5 | Opus 5.5 on the code. A Sonnet 5.5 verifier with fresh context runs it and reports | Developer, who runs it on devnet |
| Web app | Opus 5.5 for the scaffold and design, the architecture, the board input, the simulation, solution storage, the chain visualization, the proof-mode preview, the warnings of spec section 8, the devnet demo key and the adapter over the SDK. Sonnet 5.5 for the CI checks and deploy, and the remaining screens | Opus 5.5 on the parts Sonnet writes and Sonnet 5.5 on the parts Opus writes, both with fresh context. Fable 5.2 also reviews solution storage, the warnings, the devnet demo key and the adapter over the SDK | Developer, manual walkthrough |
| Cloudflare account, API token and deploy secrets | Developer | none | none |
| Scaffold, CI, lint, README | Sonnet 5.5 | Opus 5.5 on the code. A Sonnet 5.5 verifier with fresh context does a clean-clone build | Fable |
| `CLAUDE.md`, `REVIEW.md`, agent definitions | Fable 5.2 | Opus 5.5 | Developer |
| Devnet deploy, on-chain IDL, upgrade authority, program keypair | Developer | Fable, read-only check of the on-chain result | none |
| Whole-program red team (M5) | Opus 5.5, fresh context | Fable triages | Developer |
| Client-side red team (M10) | Opus 5.5, fresh context | Fable triages | Developer |

### 4.2 Phase 2

| Unit | Author | Independent review | Final gate |
| --- | --- | --- | --- |
| First circuit: 4x4 sudoku in arkworks | Developer | Opus 5.5, hunting for missing constraints | Fable |
| Prototype harness: browser build of the prover, local verification test, measurements | Opus 5.5 | Fable | Developer |
| Phase 2 spec revisions: M12, and before M15, M16 or M17 where needed | Fable 5.2 | Opus 5.5, fresh context | Developer |
| Proof-mode program code: `submit_proof_*`, the winner record and its close, verifier wiring, the proof upload | Opus 5.5 | Fable, against the spec | Developer |
| Groth16 verifier over the BLS12-381 syscalls | Opus 5.5 | Fable, hunting for missing point, encoding and input checks, against the spec and the verifier tests of M13. An Opus 5.5 red team with fresh context is advisory, as in M5 | Developer |
| STARK verifier, its constraints and the prover's converter | Opus 5.5 | Fable, hunting for missing checks, constraints and values that no challenge covers, against 15.17 and Plonky3's verifier. A red team with fresh context is advisory, as for Groth16 | Developer |
| Key and proof converters for each Groth16 toolchain | Opus 5.5 | Fable, against 15.5 and M12: refuses a commitment key, a key over another curve, and points off their curve, outside their subgroup or at infinity | Developer |
| The circuit for every board size in `circuits/arkworks/`, and circuits for other toolchains | Opus 5.5, modelled on the first circuit | Fable, with the adversarial-witness tests and the static analysis of M13 and M15 | Developer |
| Phase 2 tests, including the shared scheme tests, the adversarial-witness tests and the STARK prover that cheats | Sonnet 5.5, from the spec only | Opus 5.5 | Fable |
| Provers in both SDKs, the creator's scheme choice and the "Prove with" menu in the app (a preview on the simulation exists from M9) | Opus 5.5 | Fable | Developer, manual walkthrough |
| Devnet test keys for Groth16 | A script in the repository, written by Opus 5.5 and run by an agent | Fable checks the insecure-setup marker in the program binary (15.6) | Developer |

Devnet test keys come from a setup that is insecure by design and marked so in the program, so no secret is at stake and an agent may run it. The rule on keys in plan section 5 concerns keys with funds or upgrade authority.

## 5. Rules

- No author approves their own work.
- A review of design or code uses a different model from the author's. A verifier that only runs commands and reports may use the same model.
- Reviewers receive the diff, `spec.md` and `plan.md`. They never receive the author's summary.
- Every unit has tests written from the spec by a different author than its code. The developer's own unit tests for the hand-written parts come in addition to these.
- Evidence is pasted command output or a transaction signature, not a statement that something passed.
- Nothing merges until the developer can explain it.
- A deviation from the spec is made in the spec first, then in the code.
- Parallel agents work in separate git worktrees, at most three at a time.
- Agents hold only a throwaway devnet key. The developer runs program deploys and holds the program keypair and the upgrade authority. The web app is deployed only by CI (spec 10).
- Haiku never writes or approves repository content. Its first-time-user report is advisory: others fix or list its findings, and the report is not committed.

## 6. Review policy

There is no review gate. The build proceeds on the answers the spec gives today, including its open questions (13) and areas of concern (12).

Every change to the spec during the build, whether it comes from a reviewer or from what the build reveals, is dated in the spec's change log (16) before the code changes. The affected milestones are then reopened here. That log is the "updated design doc" the brief asks for.

## 7. Risks

| Risk | Effect | Response |
| --- | --- | --- |
| The development machine is an Intel Mac, and the Solana toolchain is ending Intel Mac builds. Agave 4.5.0 and SBF platform tools v1.58 publish none | The machine cannot follow new releases | Agave 4.4.2 and platform tools v1.57 are pinned locally and in CI. Fallback: build in a Linux container |
| Libraries pin different versions of the Solana runtime crates. Found in M0: Mollusk 0.18.1 needs the 4.4 runtime crates and LiteSVM 0.18.4 the 4.3 ones, so they cannot share a Cargo workspace | Tests cannot use both libraries | Mollusk is pinned to 0.16.4, which uses the 4.3 crates like LiteSVM 0.18.4. A smoke test in the repository loads both with Pinocchio 0.12.0, so CI catches a broken pairing. Any upgrade of either library repeats the check |
| Phase 2 on-chain code (the BLS12-381 syscall declarations, a PLONK verifier, a Plonky3 verifier) must compile for SBF with the Rust of platform tools v1.57 | A proof system cannot run on-chain from this machine | The syscall declarations were checked in M11. The PLONK verifier was checked at the start of M16. The prototype of M17 compiles both Plonky3's verifier and its own |
| The BLS12-381 syscalls must be on in Mollusk 0.16.4, LiteSVM 0.18.4 and devnet, and their declarations must build with Pinocchio | The Groth16 verifier cannot be tested or run | Devnet checked on 2026-12-28 (active since epoch 1059); the test runtimes and the declarations checked in M11: both run them |
| Library versions move fast (4.2), and Pinocchio renamed core types recently | Examples and model knowledge are out of date | Versions are pinned in lockfiles. The documentation of the pinned version is read before a new API is used |
| The Shank to Codama path may not describe the hand-written account layouts exactly (13.7) | Generated clients encode or decode wrongly | M6's proof sends every instruction through both clients. Fallback: Codama's Rust macros |
| Some rejected Token-2022 extensions may not be creatable with the token programs bundled in the test runtimes | Rows of the token matrix cannot be tested | Hand-built mint account bytes as fixtures |
| No review gate | A reviewer's decision forces rework. Most decisions stay inside one admission module. Removing the mode fields (12.9) or putting proofs first (13.1) would change the account layout, the IDL, both SDKs and the app | Such a decision is taken before M6 where possible, while only the program and the app's simulation depend on the layout |
| Hand-written parts set the pace of M1, M2 and M11 | Later milestones wait | Work that does not depend on them is prepared in parallel: tests from the spec, CI, client generation setup |
| Accounts are read in place with `unsafe` (5.1) | A wrong length or cast corrupts state | Each `unsafe` block carries a written soundness argument and a test at its length boundary (9) |
| Agent-written code that the developer cannot explain | The brief's goal is missed | The explain-back rule in plan section 5, and the hand-written core parts |
| Public devnet RPC limits. Its `requestAirdrop` answers HTTP 410, "The RPC faucet is closed on this cluster" (seen 2026-12-25), and no faucet of the proof-of-work program `PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL` with a useful reward held SOL that day | `e2e` wallets cannot be funded by airdrop from the public endpoint; `e2e` and the app's listing fail now and then | The RPC endpoint is configurable. A provider is chosen at M8 (13.8). The creator's wallet is funded by the developer, from https://faucet.solana.com or by a transfer from a devnet account the developer holds, and `e2e` funds its solver wallets from it |
| The web app is built before the SDK and the devnet program | Its screens may not match what the SDK returns | Chain actions go through one interface in the app. The simulation implements it from the spec, and an adapter over the SDK is its second implementation, for devnet, once M7 and M8 land. The M9 walkthrough is done on devnet, not on the simulation |
| Phase 2 adds total and silent failure modes (15.8) | A flawed circuit, key or verifier loses every pool that accepts it | Devnet only. M12 before code. Adversarial-witness and shared scheme tests per scheme. For each verifier, the point, encoding, length and input-count tests and the differential tests of M13, and a review by a different model (section 4.2). A time box for M17 |

## 8. Proof

What counts as done, per deliverable of the brief.

| Deliverable | Proof |
| --- | --- |
| Program | Every automated test level of section 9 green in CI. The checklist-to-test table, the mutation pass and the red-team report of M5 |
| Devnet deployment | The program id, the deploy transaction, and the IDL readable in an explorer (M8) |
| TypeScript SDK and Rust SDK | SDK tests, the per-principle tests, and the first-time-user findings fixed or listed (M7) |
| Script or CLI | `e2e` transaction signatures for SOL, SPL Token and Token-2022 (M8) |
| Web app | A public `workers.dev` URL deployed by CI, the app tests, and the recorded walkthroughs (M9) |
| README | The clean-clone verifier's report (M10) |
| Updated design doc | The change log in `spec.md`, section 16 (M10) |
| Limitations list | Section 14 of `spec.md`, updated (M10) |
| Phase 2, per scheme | The shared scheme tests, the adversarial-witness tests, per verifier the verifier tests of M13, a proof verified on devnet, and its measurements (M13 to M17) |
