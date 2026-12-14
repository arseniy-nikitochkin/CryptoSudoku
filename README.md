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
| Rust (host) | 1.100.1, pinned by `rust-toolchain.toml` (installed by rustup on first use) |
| Agave (Solana CLI, `cargo build-sbf`) | 4.4.2 |
| platform-tools | v1.57 (default of `cargo build-sbf` 4.5.0 bundled with Agave 4.4.2; SBF Rust 1.95.0) |
| Node.js | 24 or newer |
| pnpm | 10.12.1 |

Intel Macs must stay on Agave 4.4.2 and platform-tools v1.57: newer releases publish no Intel Mac builds.

Install Agave 4.4.2:

```sh
sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.2/install)"
```

## Build and test

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57
pnpm install
```

The first `cargo build-sbf` downloads platform-tools v1.57 into `~/.cache/solana`, which takes a few minutes.

`cargo build-sbf` writes `target/deploy/sudoku_bounty.so` and a throwaway keypair next to it. Both are git-ignored.

## Layout

Directories marked "not yet" are planned in the spec and do not exist.

```
program/              Pinocchio program (stub)
  src/settlement.rs   pool custody, payout, refund and close (empty)
  src/admission/      commit_reveal in phase 1 (empty)
crates/sudoku-core/   no_std board and solution checks (empty)
docs/                 intent.md, spec.md, plan.md
idl/                  not yet
clients/js/           not yet
clients/rust/         not yet
sdk/ts/               not yet
sdk/rust/             not yet
cli/                  not yet
app/                  not yet
tests/                not yet
```
