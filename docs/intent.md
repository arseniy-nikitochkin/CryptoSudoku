# Intent: Sudoku Bounty on Solana

- Status: draft
- Date: 2026-12-04
- Sources: the [project brief](https://claude.ai/artifact/UKg7H941vBarLceymBTkVT) and the [Solana on-chain learning plan](https://claude.ai/artifact/GXuHNDgQHA22JKjgHF4RUh). Both are internal and written in Russian.

This file restates the brief in English and adds the constraints the learning plan places on the build. Where the two disagree, the brief wins. The design that answers this intent is in [spec.md](spec.md).

## Problem

Engineers moving to Solana on-chain development from another stack need one project that exercises what real work involves: program derived addresses, cross-program calls, SPL Token and Token-2022, competing transactions, security, and client SDKs.

The brief sets a task that is short to state and leaves the stack and the design open on purpose. The developer makes the decisions and has to be able to defend them. The goal is understanding, not perfect code.

The task: a program in which anyone can post a sudoku with a prize pool, and the first N people to solve it each receive an equal share.

## Proposed outcome

### What the program does

- **Create a bounty.** The creator supplies:
  - a sudoku board: its size and the filled cells;
  - a prize pool, deposited at creation, in native SOL, an SPL token, or a Token-2022 token;
  - the number of winners N, who split the pool equally.
- **Solve.** Anyone can submit a solution. The program verifies it and pays the first N correct ones.
- **Finish.** After the Nth winner the bounty closes.
- **Board sizes.** At least two different sizes.

Example: the creator deposits 100 USDC with N = 5. The first five people with a correct solution get 20 USDC each.

### What ships with it

| Deliverable | What the brief asks for |
| --- | --- |
| TypeScript SDK and Rust SDK | Speak in task terms: create a bounty, submit a solution, get the status. The developer using them should not think about accounts or token types. A client generated from the IDL can be the bottom layer but is too low-level alone. |
| Web app | Works against devnet with a real wallet. Two modes: creator (create a bounty, watch its state) and solver (find open bounties, solve, submit, see the result). Built on the TypeScript SDK. Looks do not matter; the whole scenario must be doable by hand. Publicly reachable. |
| Script or CLI | Built on the SDK. Runs the whole scenario on devnet for each prize type. |
| Repository | Program, both SDKs, tests. |
| README | Enough for a colleague to build, run the tests and deploy from scratch. |
| Devnet deployment | The program is live on devnet. |
| Updated design doc | What changed during the build, and why. |
| Limitations list | Known limitations, and what would still be done before mainnet. |

### What success looks like

The review will focus on:

- problems the developer found and solved without being told;
- how correct and how well protected the program is;
- why these tools and approaches were chosen;
- tests, especially for invalid and malicious scenarios;
- whether the SDK is easy for someone who sees it for the first time;
- what was hardest and what deserves a deeper look.

## Affected users and systems

**Users**

- Creators, who fund bounties and want unclaimed money back.
- Solvers, who want the prize they earned and nobody else taking it.
- Developers who integrate through the SDKs.
- The reviewing team.

**Systems**

- Solana devnet, reached through an RPC provider.
- System Program, SPL Token, Token-2022 and the Associated Token Account program.
- Browser wallets, through Wallet Standard.
- Static hosting for the web app.
- The project's GitHub repository.

## Constraints

### From the brief

- **Threat assumption.** Assume the program runs on mainnet with real money, and every participant acts only in their own interest.
- **Design first, then code.** The design doc should cover:
  - accounts, instructions and the bounty lifecycle;
  - how tokens are handled;
  - what can go wrong: who could get something they are not owed, and how;
  - which alternatives were considered and why this one was chosen;
  - how it will be tested and deployed;
  - what the SDK looks like;
  - how the interface is built and where it gets its data;
  - what is still unclear.
- **Open decisions belong to the developer.** That includes the framework, the account model, which tokens to accept, undescribed situations, testing, deployment and upgrade rights, the SDK design, and the web app's stack, data source and hosting.
- **Write assumptions down.** When in doubt, record the assumption and move on. Record anything deferred, with the reason.
- **AI tools are encouraged**, provided the developer understands what was produced.

### From the learning plan

Only the points that constrain this build are listed.

| Area | Constraint |
| --- | --- |
| Program library | Pinocchio, not Anchor. Use the current API names (`AccountView`, `Address`); older guides use `AccountInfo` and `Pubkey`. |
| Client library | Solana Kit (`@solana/kit`). Not `@solana/web3.js` 1.x. Wallets through Wallet Standard. |
| Clients from an IDL | Pinocchio generates no IDL, so the interface is described separately and clients are generated with Codama. |
| Testing | Mollusk for single instructions and compute-unit measurements. LiteSVM for multi-instruction flows, cross-program calls and tokens. Not `solana-bankrun`. |
| Security | Every account check is written by hand: signer, owner, writable, PDA address with canonical bump, account type, re-initialization, duplicate accounts, program id of every cross-program call, checked arithmetic, correct account closing, safe use of `unsafe`. Each check has a test that makes it fail. |
| Before mainnet | Decide who holds the upgrade authority (multisig or none). Verified build. `security.txt`. IDL published on-chain. Rent costs calculated. External audit. These are listed for this project, not all done. |
| Agents | An AI agent only ever holds a devnet key. Keys with real funds or upgrade authority are never given to an agent. |

## Open questions

These are carried into the spec, which answers each one or keeps it open.

1. A submitted solution is public. How does the program stop someone from copying a correct solution, either from the chain or while the transaction is in flight?
2. One person can use many wallets. Is preventing that in scope?
3. Which tokens are accepted, and which Token-2022 extensions?
4. What happens if nobody solves the puzzle, or fewer than N people do? When does the creator get the money back?
5. Which board sizes? Must the program check that a puzzle is solvable, or has exactly one solution?
6. Who pays for each account, and when is it closed?
7. How is a pool split when it does not divide evenly by N?
8. Where does the web app get its list of bounties, and where is it hosted?
9. Who can upgrade the program?
