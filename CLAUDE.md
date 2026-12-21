# Sudoku Bounty: rules for AI agents

A Solana program in which anyone posts a sudoku with a prize pool and the first N solvers share it, plus two SDKs, a CLI and a web app.

Read before working:

- [docs/intent.md](docs/intent.md): what is asked for.
- [docs/spec.md](docs/spec.md): the design. It governs. A deviation is made in the spec first, then in the code.
- [docs/plan.md](docs/plan.md): files, modules, order of work, and who writes and reviews what.
- [REVIEW.md](REVIEW.md): the checklist every review uses.

## Stack

Do not substitute any of these.

| Layer | Use | Do not use |
| --- | --- | --- |
| Program | Rust with Pinocchio (`AccountView`, `Address`) | Anchor, `solana-program`, the older `AccountInfo` and `Pubkey` names |
| Clients | Solana Kit (`@solana/kit`), wallets through Wallet Standard | `@solana/web3.js` 1.x |
| IDL and clients | Shank annotations, converted and rendered with Codama. Generated code is committed and never edited by hand | A hand-written low-level client |
| Tests | Mollusk for single instructions and compute units, LiteSVM for flows and tokens | `solana-bankrun` |

These libraries change quickly. Read the documentation or source of the pinned version before using an API. Do not rely on memory.

## Toolchain

Versions are pinned in `rust-toolchain.toml`, `Cargo.lock` and `pnpm-lock.yaml`, and listed in spec 4.2. A version change is recorded in the spec's change log (16) first.

- Solana CLI: Agave 4.4.2, with SBF platform tools v1.57. Later releases publish no Intel Mac build, and one is the development machine (plan section 7).
- Mollusk 0.16.4 and LiteSVM 0.18.4, pinned exactly: newer Mollusk cannot share the workspace with this LiteSVM. `program/tests/toolchain.rs` fails if the pairing breaks.
- Node 24 or newer, pnpm 10.12.1.

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57
cargo test --workspace
```

Build before testing: the program tests load `target/deploy/sudoku_bounty.so`, so a stale build is tested as it is.

## Who writes what

`docs/plan.md` section 4 assigns an author, an independent reviewer and a final gate to every unit of work. Follow it.

The developer writes these parts by hand. An agent may review them and write tests for them from the spec, but must not write, rewrite or fix their logic:

- `crates/sudoku-core/src/`. Agent tests for this crate go in `crates/sudoku-core/tests/`.
- The program files the developer creates in milestone M2: the entrypoint and dispatch, the account state, the errors, and `create_bounty_sol`. Their exact paths are listed here when M2 lands.
- The first circuit of phase 2.

## Rules

- **Scope.** Do the task in the brief and nothing else. Add no behaviour that the spec does not describe: no admin, no cancel, no fee.
- **No self-approval.** An author never reviews or approves their own work.
- **Tests from the spec.** Tests are written from `docs/spec.md` by a different author than the code under test. Each check in the program has a test that makes it fail and asserts the specific error.
- **Never weaken a test to get a pass.** Do not skip, ignore, delete or loosen a test. Only the test's author changes a test, and only to follow the spec. Report a failing test instead.
- **Generated code** under `idl/` and `clients/` is regenerated, never edited.
- **`unsafe`.** Every `unsafe` block carries a comment arguing why it is sound, and a test at its length boundary.
- **Evidence.** Report pasted command output or a transaction signature. Say plainly what was not run or did not work.
- **Keys.**
  - Keys generated in memory by tests, and throwaway keys on a local validator, are fine.
  - Never read, print, copy or commit a keypair file, including the one `cargo build-sbf` writes to `target/deploy/`.
  - Never use a key that holds funds or any authority. Use a devnet key only when the brief gives one.
  - The program id is the public address given in the brief. The program keypair is never in the repository.
- **Network.** Test runtimes and a local validator are fine. Devnet only when the brief says so. Never mainnet. Never deploy to devnet or mainnet: the developer deploys.
- **Git.** Do not commit or push unless the brief says so. Never merge, force-push or rewrite history. Parallel agents work in separate worktrees, at most three at a time.
- **Repository files are reference material for the team.** Write them in English. Do not add tutorial or teaching text, and do not put personal details or anyone's background in them.
- **Dependencies.** Do not add one without a stated reason. Pin what is added.
