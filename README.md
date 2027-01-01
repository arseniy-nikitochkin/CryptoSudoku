# Sudoku Bounty

A Solana program in which anyone can post a sudoku with a prize pool, and the first N people to solve it split the pool equally. Solutions go through commit-reveal: a solution is revealed only after commits have closed, so it cannot be copied into a commit. The exception is the same puzzle posted in two bounties with different schedules (spec 14.1). TypeScript and Rust SDKs, a CLI and a web app are built on it.

- [docs/intent.md](docs/intent.md): what is asked for
- [docs/spec.md](docs/spec.md): the design. It governs
- [docs/plan.md](docs/plan.md): modules, order of work, who writes and reviews what
- [docs/devnet.md](docs/devnet.md): the devnet deployment, the published IDL and the `e2e` transactions
- [CLAUDE.md](CLAUDE.md) and [REVIEW.md](REVIEW.md): rules for AI agents working in this repository, and the review checklist

## Status

Phase 1 (commit-reveal) is built: the program, both SDKs, the CLI and the web app. Sections 3.1 and 3.2 of `docs/plan.md` hold the status of each milestone, including what is still open. Phase 2 (zero-knowledge proof schemes, spec 15) is in the program: proof mode with five schemes, Groth16 made with arkworks, gnark and Circom, PLONK made with gnark, and a STARK made with Plonky3 for 4x4 boards, in the build for devnet only. The SDKs, the CLI and the web app support all five. The program deployed on devnet has all five. On devnet the arkworks, PLONK and STARK schemes have paid their first proofs (`docs/devnet.md`).

The program is deployed on devnet at `Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a`. The web app runs at https://sudoku.chainworks.workers.dev and acts on devnet only.

**Upgrade authority.** The developer's devnet key, for the duration of the project. The program keypair, which fixes the program id, is kept outside the repository. Neither key is ever committed or given to an agent.

**Not ready for mainnet.** Known limitations are in spec 14.1 and the work required before mainnet is in spec 14.2. The CLI refuses to sign on mainnet-beta.

## Where to use it

- CLI: [cli/README.md](cli/README.md)
- Rust SDK: [sdk/rust/README.md](sdk/rust/README.md)
- TypeScript SDK: [sdk/ts/README.md](sdk/ts/README.md)
- Web app: [app/README.md](app/README.md)

## Prerequisites

| Tool | Version |
| --- | --- |
| Rust (host) | 1.100.1, pinned by `rust-toolchain.toml`. Needs [rustup](https://rustup.rs), which downloads this version the first time a `cargo` command runs in the repository |
| Agave (Solana CLI, `cargo build-sbf`, `solana-test-validator`) | 4.4.2 |
| platform-tools | v1.57 (default of `cargo build-sbf` 4.5.0 bundled with Agave 4.4.2; SBF Rust 1.95.0) |
| Node.js | 24 or newer |
| pnpm | 10.12.1, named in `packageManager` of `package.json`. Not every Node version includes Corepack: where `corepack --version` works, `corepack enable` makes `pnpm` the pinned version; otherwise run `npm install --global pnpm@10.12.1` |
| Go | 1.27.4, named in `circuits/gnark/go.mod`. Only for the circuit of the second proof scheme and its browser prover; everything else builds without it |
| Circom | 2.2.3. Only to make new keys for the third proof scheme or to compile its circuit again; everything else builds and is tested without it |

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

Run everything from the repository root. The Rust tests, the generated client's tests, the SDK's tests and the app's tests load the built program, `target/deploy/sudoku_bounty.so`, and the tests of proof mode also load `target/deploy-devnet/sudoku_bounty.so` and a small program made only for tests, `target/deploy-harness/verifier_harness.so`, so build all three first. An old build is tested as it is.

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57 --features devnet-test-keys --sbf-out-dir target/deploy-devnet
cargo build-sbf --manifest-path program/tests/verifier-harness/Cargo.toml --tools-version v1.57 --sbf-out-dir target/deploy-harness
cargo test --workspace
```

```sh
pnpm install --frozen-lockfile
pnpm --filter @sudoku-bounty/client run typecheck
pnpm --filter @sudoku-bounty/client run test
pnpm --filter @sudoku-bounty/sdk run lint
pnpm --filter @sudoku-bounty/sdk run typecheck
pnpm --filter @sudoku-bounty/sdk run build
pnpm --filter @sudoku-bounty/sdk run test
pnpm --filter @sudoku-bounty/prover-circom run lint
pnpm --filter @sudoku-bounty/prover-circom run typecheck
pnpm --filter @sudoku-bounty/prover-circom run test
pnpm --filter @sudoku-bounty/app run lint
pnpm --filter @sudoku-bounty/app run typecheck
pnpm --filter @sudoku-bounty/app run test
pnpm --filter @sudoku-bounty/app run build
```

With Go, for the second proof scheme's circuit:

```sh
(cd circuits/gnark && go vet ./... && go test ./...)
```

These are the commands CI runs (`.github/workflows/ci.yml`), plus `cargo clippy -p sudoku-bounty -- -D warnings` with `--features idl` and with `--features devnet-test-keys`, for the code that the first clippy run does not compile. Success is exit code 0 from each.

What to expect:

- `cargo test` runs the `sudoku-core` unit and property tests, the Mollusk instruction tests, the LiteSVM flow and attack tests, and the tests of the Rust client, the Rust SDK and the CLI: over a thousand tests, several minutes. `token_instructions` takes about a minute, mostly for the test that tries every Token-2022 extension type.
- The first `cargo build-sbf` downloads platform-tools v1.57 into `~/.cache/solana`, which takes a few minutes.
- The first `cargo build-sbf` command builds the program without any proof scheme. The second, with `--features devnet-test-keys`, builds the one for devnet: its proof schemes use keys from a one-party setup, and whoever ran the setup could forge proofs, so it must never hold real funds (spec 15.6). The third builds the program the verifier's tests need.
- `cargo build-sbf` writes `sudoku_bounty.so` and a throwaway keypair next to it. Both are git-ignored. The keypair is not the program's key: do not use or copy it.
- `cargo build-sbf` prints a warning that it was installed with the Solana CLI and suggests `cargo install cargo-build-sbf`. Ignore it: newer versions default to platform-tools v1.58, which has no Intel Mac build.
- `pnpm install` says that it ignored the build scripts of `esbuild` and `workerd`. Leave it at that: the commands above pass without them.
- The generated client's tests are 91 in 5 files and run in seconds. The SDK's tests are about a thousand and take one to two minutes. The app's tests are about 2,500 and take about ten minutes on a laptop. They use every core, and `VITEST_MAX_WORKERS=6` in the environment keeps some free. On a loaded machine the three `tests/hood/*live-theatre.test.tsx` files, and sometimes others there, hit their time limits. Run such a file alone, `pnpm --filter @sudoku-bounty/app exec vitest run tests/hood/live-theatre.test.tsx`, before treating it as a failure. CI passes them in the full run.
- The CLI reads nothing from the Solana CLI's configuration; it signs only with the key file given as `--keypair`.

### Generated code

`idl/`, `clients/js/src/generated/` and `clients/rust/src/generated/` are generated from the Shank annotations in `program/src/` by Codama, and committed. They are never edited by hand. After a change to the program's interface, regenerate and commit the result:

```sh
pnpm generate
```

The first run installs `shank-cli` 0.4.9 into `target/tools/` (it compiles, a few minutes). It prints a warning about `solana-rpc-client` missing from a `Cargo.toml`; that is expected. Success is a last line that names the program id and the four outputs. CI deletes the generated files, regenerates, and fails when anything differs from what is committed, so `git status` must show no change after a run on a clean tree.

The provers that make proofs in a browser and in Node are built from Rust and Go, and committed too, in `sdk/ts/provers/*/generated/`. After a change to a circuit or prover under `circuits/`, rebuild its module and commit the result:

```sh
pnpm build:prover arkworks   # Rust
pnpm build:prover gnark      # Go
pnpm build:prover gnark-plonk
pnpm build:prover plonky3    # Rust
```

The Rust ones add the `wasm32-unknown-unknown` target to the Rust toolchain and install `wasm-bindgen-cli` into `target/tools/` on the first run (it compiles, a few minutes). Building the SDKs and the app needs none of this. The keys the provers read are in `circuits/*/keys/` and stay as they are: bounties already made depend on them (spec 15.2).

The keys of the PLONK scheme are derived from the published output of Ethereum's KZG ceremony, so anyone can repeat the derivation and compare. This checks the downloaded file against its SHA-256 and the committed keys against what it derives, and writes nothing in the repository:

```sh
curl -L -o /tmp/transcript.json https://media.githubusercontent.com/media/ethereum/kzg-ceremony/main/transcript.json
cd circuits/gnark && go run ./cmd/plonk-keys -check /tmp/transcript.json
```

## Run the program on a local validator

Make a key for yourself, outside the repository, and start a validator with the program loaded at the address in the code. `--bpf-program` takes an address or a keypair file; the address is enough, and the program's keypair is not needed. Run the validator from the root of the repository, in its own terminal; it keeps running until stopped, and writes `test-ledger/` there, which is git-ignored.

```sh
mkdir -p ~/keys
solana-keygen new --no-bip39-passphrase -o ~/keys/me.json
solana-test-validator --reset --bpf-program Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a target/deploy/sudoku_bounty.so
```

In another terminal, fund the key and check the program. A `solana-keygen` key file is a secret, and so is the seed phrase that `solana-keygen new` prints, which gives the same key: keep both out of the repository. `--silent` leaves the phrase out, for a key that needs no backup.

```sh
solana airdrop 20 --keypair ~/keys/me.json --url localhost
solana program show Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a --keypair ~/keys/me.json --url localhost
```

`program show` prints the program id, `Authority: 11111111111111111111111111111111` (not upgradeable) and the data length 174608. Restart with `--reset` after every rebuild of the program: a validator only loads the program when it creates its ledger.

Build the CLI and run one whole bounty. The key plays creator and solver. Pass `--url localhost` to every command: the default is devnet.

```sh
cargo build --release -p sudoku-bounty-cli
echo 1234341221434321 > ~/keys/solution.txt
target/release/sudoku-bounty create --url localhost --keypair ~/keys/me.json --board 1200340021430321 --prize 0.01 --winners 1 --commit-for 90s --reveal-for 1h
```

`create` prints the bounty's address on its `bounty:` line. Put it in the next command, and run `commit` at once: commits close 90 seconds after the create (`--commit-for 90s`). `commit` keeps the solution for the reveal in `~/.sudoku-bounty/<genesis hash>/solutions`, readable by you only; `--store DIR` keeps it elsewhere. Then run `reveal`. `reveal` waits for the commit window and the one-minute gap to pass (about two and a half minutes) and then reveals and claims.

```sh
BOUNTY=address-from-create
target/release/sudoku-bounty commit $BOUNTY --url localhost --keypair ~/keys/me.json --solution ~/keys/solution.txt
target/release/sudoku-bounty reveal $BOUNTY --url localhost --keypair ~/keys/me.json
target/release/sudoku-bounty close $BOUNTY --url localhost --keypair ~/keys/me.json
```

Success: `reveal` ends with `claimed: yes` and `prize: 0.01 SOL`, and `close` with `closed: yes`. `status`, `list` and the other subcommands are in [cli/README.md](cli/README.md).

The short way through a whole run is `e2e`, which creates a bounty with two winners, has two new wallets commit, reveal and be paid, closes it and returns their SOL. It takes a few minutes. Use `--asset spl-token` or `--asset token-2022` for a token prize.

```sh
target/release/sudoku-bounty e2e --asset sol --url localhost --keypair ~/keys/me.json
```

Success is `result: passed` on the last line, after one `step:` line for each transaction. The run's key files and stored solutions are in a new directory under `~/.sudoku-bounty/e2e` (printed as `directory:`); they are private and can be deleted.

The TypeScript SDK and the Rust SDK take the endpoint as a parameter: see their READMEs. The web app acts on devnet only (spec 8): it refuses an endpoint whose genesis hash is not devnet's.

Stop the validator with Ctrl-C in its terminal.

## Deploy with a program keypair of your own

The program id is fixed in `declare_id!` in `program/src/lib.rs`. The program binary does not contain it: the program reads its own address from the runtime, so the same `sudoku_bounty.so` deploys under any id. `pnpm generate` and the builds take the id from that one line; a few tests also name it (below). To deploy under another id:

1. Make the program keypair and the upgrade authority key. Both are secrets; keep them outside the repository, and back up the program keypair: the chain shows its public address, never the keypair, and without it the program cannot be deployed again at that id. The upgrade authority may be an existing key, and may be the same key as the one that pays.

   ```sh
   solana-keygen new --no-bip39-passphrase -o ~/keys/sudoku-program.json
   solana-keygen new --no-bip39-passphrase -o ~/keys/sudoku-upgrade.json
   solana-keygen pubkey ~/keys/sudoku-program.json
   ```

2. Replace the address in `declare_id!("...")` in `program/src/lib.rs` with that public key. This is the only file edited by hand.
3. Run `pnpm generate`. It reads the id from the line above and rewrites `idl/sudoku_bounty.json`, `idl/sudoku_bounty.codama.json`, `clients/js/src/generated/pdas/bounty.ts`, `clients/js/src/generated/pdas/submission.ts`, `clients/js/src/generated/programs/sudokuBounty.ts` and `clients/rust/src/generated/programs.rs`, and nothing else. The TypeScript SDK, the Rust SDK, the CLI and the app take the id from the generated clients.
4. Build the program for devnet, and the CLI again: the CLI has the id compiled in.

   ```sh
   cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57 --features devnet-test-keys --sbf-out-dir target/deploy-devnet
   cargo build --release -p sudoku-bounty-cli
   ```

5. Start a local validator without the program, fund the upgrade authority, and deploy. Success is `Program Id:` followed by your address, and `program show` naming your upgrade authority.

   ```sh
   solana-test-validator --reset
   ```

   ```sh
   solana airdrop 20 --keypair ~/keys/sudoku-upgrade.json --url localhost
   solana program deploy target/deploy-devnet/sudoku_bounty.so --program-id ~/keys/sudoku-program.json --keypair ~/keys/sudoku-upgrade.json --url localhost
   solana program show YOUR_PROGRAM_ID --keypair ~/keys/sudoku-upgrade.json --url localhost
   ```

   `--keypair` pays and, unless `--upgrade-authority` names another key, is the upgrade authority. The deploy costs about 0.59 SOL, held as rent by the program's data account.

   The bounty flow of the section above then runs with your id: use `~/keys/sudoku-upgrade.json` or any funded key as `--keypair`.

6. Deploy to devnet with the same command. The key needs devnet SOL (https://faucet.solana.com, or a transfer): have at least 1 SOL. Only your own keys go here; never use a key that holds funds you cannot lose.

   ```sh
   solana program deploy target/deploy-devnet/sudoku_bounty.so --program-id ~/keys/sudoku-program.json --keypair ~/keys/sudoku-upgrade.json --url devnet
   ```

   The CLI and the e2e runs then work against devnet as in [cli/README.md](cli/README.md). The web app for your program is built after step 3; see Hosting for deploying it.

What names the old id and does not follow:

- 31 Rust tests in five test targets fail. They pin the project's deployment, and the `rust` job of CI runs them. Run the suites on the unmodified tree before you change the id. Two files hold the address in a string: `clients/rust/tests/support/mod.rs` (`PROGRAM_ID`) and `sdk/rust/tests/offline/schedule.rs`. Change both to your id and the tests of `sudoku-bounty-client` and `sudoku-bounty-sdk` pass.
- The last one, `the_program_accepts_every_vector_digest_as_the_commitment` in `program/tests/commitment_vectors.rs`, needs twelve entries of `crates/sudoku-core/tests/vectors.json` whose `program_id` is yours. The file repeats these entries for each id the repository has used; the test takes those of the id it is built with. Add twelve: copy each entry that has the project's `program_id`, and set in the copy `program_id` to yours, `bounty` to the program derived address under your id of the seeds `"bounty"`, the entry's `bounty_creator` (32 bytes) and its `bounty_id` (a `u64`, little-endian), and `digest` to the SHA-256 of `sudoku-bounty/commit/v1`, the 32 bytes of the new `bounty`, the 32 bytes of the `solver` and the `solution` bytes (the file's own notes and spec 5.5 say the same). Keep the old entries. This was checked under another id with a script that is not in the repository.
- The TypeScript suites (client, SDK, app) pass under another id without a change, also with the added entries.
- `README.md` and `docs/devnet.md` give the project's id and transactions as records. Do not copy them for your deployment.

## Upgrade a deployed program

Build, and run the same `deploy` command again. The program keypair is not needed: the program's address is enough, and the key given as `--keypair` (or `--upgrade-authority`) must be the upgrade authority.

```sh
cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57 --features devnet-test-keys --sbf-out-dir target/deploy-devnet
solana program deploy target/deploy-devnet/sudoku_bounty.so --program-id YOUR_PROGRAM_ID --keypair ~/keys/sudoku-upgrade.json --url devnet
```

Deploy the build with `devnet-test-keys` every time. The other one verifies no proof scheme, so funded proof-mode bounties could not be won until they expire. Both files are called `sudoku_bounty.so`, so check the one you are about to deploy:

```sh
LC_ALL=C grep -a -c 'sudoku-bounty/insecure-test-setup' target/deploy-devnet/sudoku_bounty.so
```

A number above 0 means the build with the test keys: deploy it to devnet or a local validator and nowhere else. `0` means the build without them.

Success is `Program Id:` and a signature, and a later `Last Deployed In Slot` in `solana program show`. An upgrade writes the file into a buffer account first, then swaps it in. Published IDL: after an interface change, run `pnpm generate` and publish the IDL again (next section).

On devnet's public endpoint the default five signing attempts can run out. What helps, each flag in `solana program deploy --help` of 4.4.2:

```sh
solana-keygen new --no-bip39-passphrase -o ~/keys/sudoku-buffer.json
solana program deploy target/deploy-devnet/sudoku_bounty.so --program-id YOUR_PROGRAM_ID --keypair ~/keys/sudoku-upgrade.json --url devnet --use-rpc --buffer ~/keys/sudoku-buffer.json --max-sign-attempts 20
```

- `--use-rpc` sends the write transactions to the RPC endpoint instead of the validators' TPU ports.
- `--buffer` names the buffer account, so that a failed deploy can be resumed by running the same command again.
- `--max-sign-attempts` is the number of times transactions are signed again after their blockhash expires (default 5, each about a minute).

An upgrade that stops half-way leaves the buffer account with its rent. Run the command above again to resume it, or give the SOL back:

```sh
solana program show --buffers --keypair ~/keys/sudoku-upgrade.json --url devnet
solana program close BUFFER_ADDRESS --keypair ~/keys/sudoku-upgrade.json --url devnet
```

A buffer key file, the program keypair, the upgrade authority key and any seed phrase are secrets. Once a buffer exists only its authority can write to it, and a program upgraded from a buffer runs what it holds, so the upgrade authority's key is the one to guard; the buffer's key file names and resumes the buffer. Keep them all out of the repository, shell history and chat.

To check what is on the chain, dump the program and compare it with the build. The dump can be longer than the file, because the program's data account is padded with zeros: compare the first bytes, and check that the rest is zeros. This runs on macOS and Linux; the files go outside the repository.

```sh
solana program dump YOUR_PROGRAM_ID ~/sudoku-onchain.so --url devnet
SIZE=$(wc -c < target/deploy-devnet/sudoku_bounty.so | tr -d ' ')
head -c $SIZE ~/sudoku-onchain.so | cmp - target/deploy-devnet/sudoku_bounty.so
tail -c +$((SIZE+1)) ~/sudoku-onchain.so | tr -d '\0' | wc -c | tr -d ' '
```

Success: `cmp` prints nothing, and the last command prints `0` (the count of bytes after the build's length that are not zero). `cmp` names the first byte that differs, or says `EOF` when the dump is shorter. This compares the build in front of you with the chain. Whether another machine builds the same bytes is not established: the same machine and toolchain gave the same file for the project's deployment (`docs/devnet.md`), and a verified build is still open (spec 14.2).

Local validators take the same commands with `--url localhost`; the flags above, and the dump and comparison, were run there with a program upgraded and a buffer closed.

## Publish the IDL

The IDL is published with the Program Metadata program, so explorers can decode the program's instructions and accounts. The file is `idl/sudoku_bounty.codama.json`. The signer must be the program's upgrade authority, so the tool is handed that key file. The tool, `@solana-program/program-metadata` 0.11.2, is a pinned development dependency of the workspace root: `pnpm install` has already put it in place, from the lockfile, and `pnpm exec` runs it without a download. Run these from the repository root.

```sh
pnpm exec program-metadata write idl YOUR_PROGRAM_ID idl/sudoku_bounty.codama.json --keypair ~/keys/sudoku-upgrade.json --rpc https://api.devnet.solana.com
```

In this tool `--rpc` is the endpoint; `--url` is a source for the data to upload, not an endpoint. Without `--rpc` the tool uses the endpoint in the Solana CLI's configuration, or localhost: always give it. The same command updates the IDL later. The metadata account's rent is paid by `--keypair`, or by `--payer`.

Read it back and compare with the file; no keypair is needed. The copy goes outside the repository:

```sh
pnpm exec program-metadata fetch idl YOUR_PROGRAM_ID --rpc https://api.devnet.solana.com -o ~/sudoku-idl-from-chain.json
cmp ~/sudoku-idl-from-chain.json idl/sudoku_bounty.codama.json
```

`cmp` prints nothing when they are the same. `docs/devnet.md` has the account and transactions of the project's IDL. A local validator does not have the Program Metadata program, so this step is for devnet.

## Hosting the web app

The app in `app/` is a TanStack Start app that runs on a Cloudflare Worker; the Worker holds no state, key or secret. Run these from the repository root after `pnpm install`; the CI commands are in Build and test.

```sh
pnpm --filter @sudoku-bounty/app run dev
```

`dev` serves it locally and reads devnet. `VITE_RPC_URL` (build time, https, http only for localhost) names another devnet endpoint. The CI build does not set it, so the deployed app uses the public devnet endpoint; a fork that wants another adds `VITE_RPC_URL` to the environment of the `Build` step of the `app` job in `.github/workflows/ci.yml`. The value ships in the client bundle, so it must not hold a secret. There is no local deploy: only CI deploys (spec 10).

CI deploys on a push to `main` or `web-app`, when all other jobs pass. Both branches deploy to one Worker, so a push to `web-app` whose commit does not contain the head of `main` is not deployed and its run fails: merge `main` into `web-app` first. A commit that is no longer the head of its branch is skipped with a notice; its successor deploys itself. Deploys run one at a time, and GitHub keeps only one waiting run: when another queues behind it, the waiting one is cancelled. A deploy of `main` that shows as cancelled is run again by hand, with Re-run in the Actions tab (it skips if its commit is no longer the head). The deploy changes nothing on-chain. It ships the build output that the `app` job tested.

To host it from scratch, with your own Cloudflare account and a GitHub repository that has this CI:

1. Cloudflare: the account needs a workers.dev subdomain (Wrangler refuses to publish to workers.dev without one, and cannot ask in CI: register it once in the Cloudflare dashboard). The Worker is named `sudoku` in `app/wrangler.jsonc` and is served at `https://sudoku.<your subdomain>.workers.dev`; change `SITE_URL` in `app/src/config.ts` to that address, since it is the canonical URL.
2. Cloudflare: create an account API token from the "Edit Cloudflare Workers" template, with its account resources scoped to the one account that hosts the Worker, and note the account id.
3. GitHub: in the repository's settings create an environment named `workers-dev`, and limit its deployment branches to `main` and `web-app`.
4. Add two secrets to that environment, not to the repository: `CLOUDFLARE_API_TOKEN` (the token) and `CLOUDFLARE_ACCOUNT_ID`. For example, with the GitHub CLI, which asks for the value:

   ```sh
   gh secret set CLOUDFLARE_API_TOKEN --env workers-dev
   gh secret set CLOUDFLARE_ACCOUNT_ID --env workers-dev
   ```

5. Push to `main`. Success is a green `deploy` job whose summary names the URL. Without the secrets the job fails with a message that names them.

The app reads the program id from the generated client, so an app for your own program is built after the id change (see Deploy with a program keypair of your own). It cannot be deployed through this CI as it stands: `deploy` needs the `rust` job, which runs the tests that name the project's id. A fork has two ways. Make those tests pass for its id (the two strings and the twelve vector entries, as above), or host the app for the project's id and leave the id alone.

## Layout

```
program/              Pinocchio program
  src/settlement/     pool custody, payout, refund and close; create_bounty_*, close_bounty_*
  src/admission/      how winners are chosen
    commit_reveal/    commit, reveal, claim_*, close_submission
    proof/            submit_proof_*, close_winner_record, the proof upload, and the Groth16, PLONK and STARK verifiers
  src/token.rs        mint and token-account checks, Token-2022 extension allowlist
  tests/              Mollusk instruction tests, LiteSVM flow and attack tests
crates/sudoku-core/   no_std board and solution checks, with property tests and shared vectors
circuits/arkworks/    circuit, native prover, keys and test-key setup of the first proof scheme
circuits/arkworks-wasm/  the same prover for browsers and Node, built by `pnpm build:prover`
circuits/plonky3-wasm/   the fifth scheme's prover for browsers and Node, built the same way
circuits/gnark/       circuit, prover, keys and test-key setup of the second proof scheme, in Go; plonk/ and keys/plonk/ of the fourth
circuits/circom/      circuit and keys of the third proof scheme, in Circom
circuits/plonky3/     constraints and prover of the fifth proof scheme, a STARK
circuits/vectors/     test vectors shared by the program, the circuits and the SDKs
prototypes/           the measured prototypes of phase 2 (plan M11, M17), not part of the product
docs/                 intent.md, spec.md, plan.md, compute.md, coverage.md, devnet.md
idl/                  Shank IDL and Codama tree, generated by `pnpm generate`
clients/js/           Solana Kit client rendered by Codama (src/generated), with its tests
clients/rust/         Rust client rendered by Codama (src/generated), rustfmt-formatted
sdk/ts/               TypeScript SDK on the generated client; provers/ holds its proof makers
sdk/ts-prover-circom/ prover and test-key setup of the third proof scheme, on snarkjs, under GPL-3.0
sdk/rust/             Rust SDK on the generated client
cli/                  Command line on the Rust SDK, with the `e2e` devnet run (cli/README.md)
app/                  web app (TanStack Start on a Cloudflare Worker)
scripts/              what `pnpm generate` and `pnpm build:prover` run
.github/workflows/    CI: checks, the generated-code check and the app's deploy
```
