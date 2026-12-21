# Sudoku Bounty

A Solana program in which anyone can post a sudoku with a prize pool, and the first N people to solve it split the pool equally. Solutions go through commit-reveal, so a published solution cannot be copied. TypeScript and Rust SDKs, a CLI and a web app are built on it.

- [docs/intent.md](docs/intent.md): what is asked for
- [docs/spec.md](docs/spec.md): the design
- [docs/plan.md](docs/plan.md): modules, order of work, who writes and reviews what
- [CLAUDE.md](CLAUDE.md) and [REVIEW.md](REVIEW.md): rules for AI agents working in this repository, and the review checklist

## Status

Milestone M0. The toolchain and workspaces are in place. The program is a stub that rejects every instruction, and `sudoku-core` is empty.

## Prerequisites

| Tool | Version |
| --- | --- |
| Rust (host) | 1.100.1, pinned by `rust-toolchain.toml`. Needs [rustup](https://rustup.rs), which downloads this version the first time a `cargo` command runs in the repository |
| Agave (Solana CLI, `cargo build-sbf`) | 4.4.2 |
| platform-tools | v1.57 (default of `cargo build-sbf` 4.5.0 bundled with Agave 4.4.2; SBF Rust 1.95.0) |
| Node.js | 24 or newer |
| pnpm | 10.12.1 |

Intel Macs must stay on Agave 4.4.2 and platform-tools v1.57: newer releases publish no Intel Mac builds.

Install Agave 4.4.2:

```sh
sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.2/install)"
```

Then put its tools on your `PATH`, for example in `~/.zshenv` or `~/.bashrc`, and open a new terminal:

```sh
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
```

`solana --version` should print `4.4.2`, and `cargo build-sbf --version` should print `4.5.0` with default platform-tools `v1.57`.

## Build and test

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57
cargo test --workspace
pnpm install
```

What to expect:

- Build before testing. The program tests load `target/deploy/sudoku_bounty.so`, or the file in `SBF_OUT_DIR` if that variable is set, so an old build is tested as it is.
- `cargo test` runs the `sudoku-core` unit and property tests, the Mollusk instruction tests, and the LiteSVM flow and attack tests, about 360 in all. `token_instructions` takes about a minute, mostly for the test that tries every Token-2022 extension type.
- The first `cargo build-sbf` downloads platform-tools v1.57 into `~/.cache/solana`, which takes a few minutes.
- `cargo build-sbf` writes `target/deploy/sudoku_bounty.so` and a throwaway keypair next to it. Both are git-ignored.
- `cargo build-sbf` prints a warning that it was installed with the Solana CLI and suggests `cargo install cargo-build-sbf`. Ignore it: newer versions default to platform-tools v1.58, which has no Intel Mac build.
- `pnpm install` has nothing to install until the TypeScript packages exist.

## Layout

Directories marked "not yet" are planned in the spec and do not exist.

```
program/              Pinocchio program
  src/settlement/     pool custody, payout, refund and close; create_bounty_*, close_bounty_*
  src/admission/      commit_reveal in phase 1: commit, reveal, claim_*, close_submission
  src/token.rs        mint and token-account checks, Token-2022 extension allowlist
  tests/              Mollusk instruction tests, LiteSVM flow and attack tests
crates/sudoku-core/   no_std board and solution checks, with property tests
docs/                 intent.md, spec.md, plan.md, compute.md, coverage.md
idl/                  not yet
clients/js/           not yet
clients/rust/         not yet
sdk/ts/               not yet
sdk/rust/             not yet
cli/                  not yet
app/                  not yet
tests/                not yet
```
