/**
 * Rules of spec 8 "Devnet" that the screens' review corrected: a visible
 * message for a commit refused after the board was edited; no devnet gateway
 * created, and nothing asked of one, before the genesis hash is confirmed or
 * when it is another cluster's, from any page; a reveal whose claim was sent
 * alone; the list of paid and unpaid winners with unknown outcomes; a
 * `bounty-exists` that landed; a token shown by its address; an action pressed
 * on one network and refused when another is selected; a bounty not shown by
 * the latest read; the memory-only record of a create; a paid winner whose
 * solver is not known. The gateway is a fake devnet one.
 */

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateRecorded } from "../../src/chain/gateway.ts";
import type { Asset, BountyView, TokenAsset } from "../../src/chain/types.ts";
import { act, settle, until } from "../helpers/app.tsx";
import { solved } from "../helpers/boards.ts";
import {
  actAs,
  body,
  NETWORK_KEY,
  openDevnet,
  pasteBoard,
  press,
  teardownDevnet,
} from "../helpers/devnetApp.tsx";
import { OTHER_GENESIS } from "../helpers/devnetRpc.ts";
import {
  addr,
  BOUNTY,
  CREATOR,
  chainError,
  commitmentOf,
  committedStatus,
  createFakeDevnet,
  createResult,
  type FakeDevnet,
  hex,
  makeBounty,
  makeSolverStatus,
  NOW,
  OTHER_SOLVER,
  revealResult,
  SOLVER,
} from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

const text = (cells: Uint8Array) => [...cells].join("");
const warning = () => document.querySelector<HTMLElement>("[data-repeat-commit-warning]");

describe("a commit refused after the board was edited while it ran", () => {
  it("says that the commit was not sent and that the chain holds another commitment, and never goes silent", async () => {
    const fake = createFakeDevnet();
    const c1 = await commitmentOf(BOUNTY, SOLVER, solved(2, 3));
    const c2 = await commitmentOf(BOUNTY, SOLVER, solved(2, 5));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.on("getBounty", async () => makeBounty());
    fake.on("getSolverStatus", async () => committedStatus(c1));
    fake.on("commit", async () => {
      await gate;
      throw await chainError({
        kind: "submission-changed",
        bounty: BOUNTY,
        solver: SOLVER,
        commitment: hex(c2),
      });
    });
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next]")).not.toBeNull());
    await pasteBoard(text(solved(2, 4)));
    await press(/^Commit again$/);
    await until(() => expect(warning()).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector("[data-confirm-repeat-commit]") as HTMLElement);
    });
    await until(() => expect(fake.callsOf("commit")).toHaveLength(1));
    await pasteBoard(text(solved(2, 6)));
    release();
    await settle(500);
    expect(fake.callsOf("commit")).toHaveLength(1);
    const said = body();
    expect(said).toMatch(/not sent|nothing was sent/i);
    expect(said).toMatch(/another commitment|commitment on-chain changed|changed/i);
  });
});

describe("before the genesis hash is confirmed, and on another cluster", () => {
  const PAGES = ["/", "/bounties", `/bounties/${BOUNTY}`, "/create", "/me", "/me?tab=submissions"];

  async function expectUntouched(opened: Awaited<ReturnType<typeof openDevnet>>) {
    await settle(600);
    expect(opened.created(), "the devnet gateway was created").toBe(0);
    expect(opened.fake.calls, "something was asked of the gateway").toEqual([]);
  }

  it.each(PAGES)("another cluster: %s creates no gateway and asks nothing of one", async (path) => {
    const opened = await openDevnet(path, { rpc: { genesis: OTHER_GENESIS } });
    await actAs(CREATOR);
    await until(() =>
      expect(document.querySelector('[data-network-note="Devnet"]')).not.toBeNull(),
    );
    await until(() => expect(body()).toContain("not devnet"));
    await expectUntouched(opened);
  });

  it.each(PAGES)(
    "before the answer arrives: %s creates no gateway and asks nothing of one",
    async (path) => {
      const opened = await openDevnet(path, {
        beforeMount: () => {
          vi.stubGlobal("fetch", () => new Promise(() => {}));
        },
      });
      await actAs(CREATOR);
      await expectUntouched(opened);
    },
  );

  it("/create: neither the clock nor a mint lookup reaches a gateway on another cluster", async () => {
    const opened = await openDevnet("/create", { rpc: { genesis: OTHER_GENESIS } });
    await actAs(CREATOR);
    await until(() => expect(screen.queryByLabelText("Asset")).not.toBeNull());
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Asset"), { target: { value: "custom" } });
    });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText("Token mint address"), {
        target: { value: addr(77) },
      });
    });
    await expectUntouched(opened);
  });
});

describe("a reveal that was not sent, with a claim that paid", () => {
  it("says that no reveal was sent and that the claim paid", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => makeBounty({ phase: "settlement" }));
    fake.on("getSolverStatus", async () =>
      makeSolverStatus({
        outcome: "pending",
        nextAction: { kind: "reveal", closesAt: NOW + 5_000, alsoClaims: false },
        solutionStored: true,
        solutionStorage: "local-storage",
      }),
    );
    fake.on("reveal", async () =>
      revealResult({
        notSent: "already-verified",
        winner: true,
        claimed: true,
        prize: 500_000_000n,
        signatures: ["sigClaimAlone"],
      }),
    );
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-next=reveal]")).not.toBeNull());
    await press(/^Reveal solution$/);
    await until(() => expect(document.querySelector("[data-reveal-result]")).not.toBeNull());
    const said = document.querySelector("[data-reveal-result]")?.textContent ?? "";
    expect(said).toMatch(/no reveal was sent/i);
    expect(said).toMatch(/claim/i);
    expect(said).toMatch(/0\.5 SOL was paid|paid 0\.5 SOL/i);
  });
});

describe("paying the unpaid winners", () => {
  const A = addr(51);
  const B = addr(52);
  const C = addr(53);
  const view = () =>
    makeBounty({
      phase: "settlement",
      creator: CREATOR,
      maxWinners: 3,
      winners: [A, B, C].map((solver, seq) => ({ seq, solver, paid: false, claimableNow: true })),
      creatorAction: { kind: "pay-winners", unpaid: 3 },
    });

  async function open(claim: (solver: string) => Promise<unknown>): Promise<FakeDevnet> {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => view());
    fake.on("getSolverStatus", async () => makeSolverStatus({ solver: CREATOR }));
    fake.on("claim", async (input: never) => claim((input as { solver: string }).solver));
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("[data-creator=pay-winners]")).not.toBeNull());
    await press(/^Pay \d+ unpaid winner/);
    await until(() => expect(document.querySelector("[data-pay-result]")).not.toBeNull());
    return fake;
  }

  const paid = async (solver: string) => ({
    operationId: "c",
    signatures: ["s"],
    slot: 1,
    simulated: false,
    solver,
    prize: 1n,
    rentReturned: 0n,
  });

  it("an unknown claim is listed as not known, never as not paid, and the others are paid", async () => {
    await open(async (solver) => {
      if (solver === B)
        throw await chainError({
          kind: "outcome-unknown",
          action: "claim",
          signatures: ["sigUnknownB"],
          bounty: BOUNTY,
        });
      return paid(solver);
    });
    const result = document.querySelector("[data-pay-result]") as HTMLElement;
    expect(result.querySelector(`[data-pay-unknown="${B}"]`)).not.toBeNull();
    expect(result.querySelector(`[data-pay-failed="${B}"]`)).toBeNull();
    expect(result.textContent).not.toMatch(/Not paid/);
    expect(result.textContent).toMatch(/not known/i);
    expect(result.textContent).toContain("sigUnknownB");
    expect(result.textContent).toMatch(/Paid 2 winners/);
  });

  it("does not say that nobody was paid while a claim is unknown", async () => {
    await open(async () => {
      throw await chainError({
        kind: "outcome-unknown",
        action: "claim",
        signatures: ["sigU"],
        bounty: BOUNTY,
      });
    });
    const result = document.querySelector("[data-pay-result]") as HTMLElement;
    expect(result.textContent).not.toMatch(/Nobody was paid/i);
    expect(result.textContent).not.toMatch(/Not paid/);
  });

  it("says nobody was paid when every claim failed for sure (control)", async () => {
    await open(async () => {
      throw await chainError({
        kind: "precheck",
        error: "NotAWinner",
        instruction: "claim_sol",
        checkId: null,
      });
    });
    const result = document.querySelector("[data-pay-result]") as HTMLElement;
    expect(result.textContent).toMatch(/Nobody was paid/i);
    expect(result.textContent).toMatch(/Not paid/);
  });

  it("a refused signature stops the loop: no further claim is sent", async () => {
    const fake = await open(async () => {
      throw await chainError({ kind: "wallet-rejected", txId: "tx" });
    });
    expect(fake.callsOf("claim")).toHaveLength(1);
  });
});

describe("bounty-exists carries a signature and whether it landed", () => {
  async function refused(signature: string | null, landed: boolean) {
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => {
      throw await chainError({ kind: "bounty-exists", bounty: BOUNTY, signature, landed });
    });
    await openDevnet("/create", { fake });
    await actAs(CREATOR);
    const cells = new Uint8Array(16);
    cells[0] = 1;
    await pasteBoard(text(cells));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    await press(/Create bounty/);
    await until(() => expect(document.querySelector("[data-error]")).not.toBeNull());
    return document.querySelector("[data-error]")?.textContent ?? "";
  }

  it("with a signature, a second create was signed: it does not say that nothing was sent, and shows the signature", async () => {
    const said = await refused("sigSecondCreate", false);
    expect(said).not.toMatch(/nothing (more )?was sent/i);
    expect(said).toContain("sigSecondCreate");
    expect(said).toContain(BOUNTY);
  });

  it("with no signature, nothing was sent, and it says so", async () => {
    const said = await refused(null, false);
    expect(said).toMatch(/nothing (more )?was sent/i);
  });
});

describe("a token that is not well known, shown by its short address with an empty name", () => {
  const MINT = addr(61);
  const SYMBOL = "9m5Z…Qw3k";
  const token: TokenAsset = {
    kind: "spl-token",
    mint: MINT,
    tokenProgram: addr(62),
    symbol: SYMBOL,
    name: "",
    decimals: 6,
    freezeAuthority: null,
    closeAuthority: null,
    extensions: [],
    wellKnown: false,
    simulated: false,
  };
  const tokenBounty = (): BountyView => {
    const v = makeBounty({ creator: CREATOR, prize: 2_500_000n });
    return {
      ...v,
      asset: token as Asset,
      account: { ...v.account, asset: 1, mint: MINT },
      status: {
        ...v.status,
        prize: { ...v.status.prize, asset: token, perWinner: 2_500_000n, total: 5_000_000n },
      },
    };
  };
  const clean = (said: string) => {
    expect(said).toContain(SYMBOL);
    expect(said).not.toMatch(/\(\s*\)|\[\s*\]|undefined|\bnull\b|NaN/);
  };

  it("on the list of open bounties", async () => {
    const fake = createFakeDevnet();
    fake.on("listBounties", async () => [tokenBounty()]);
    await openDevnet("/bounties", { fake });
    await until(() => expect(document.querySelector("[data-count='1']")).not.toBeNull());
    clean(body());
    expect(document.querySelector("[data-not-well-known]")).not.toBeNull();
  });

  it("on the bounty page", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () => tokenBounty());
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
    expect(document.querySelector("[data-prize]")?.textContent).toContain(`2.5 ${SYMBOL}`);
    clean(body());
  });

  it("in the creator's list and the solver's list", async () => {
    const fake = createFakeDevnet();
    fake.on("listBounties", async () => [tokenBounty()]);
    fake.on("listSolverStatuses", async () => [makeSolverStatus({ outcome: "pending", seq: 0 })]);
    fake.on("getBounty", async () => tokenBounty());
    const { app } = await openDevnet("/me", { fake });
    await actAs(CREATOR);
    await until(() => expect(document.querySelector("li[data-bounty]")).not.toBeNull());
    clean(body());
    await act(async () => {
      await app.router.navigate({ to: "/me", search: { tab: "submissions" } });
    });
    await until(() => expect(document.querySelector("li[data-outcome]")).not.toBeNull());
    clean(body());
  });

  it("in the create form's asset choice", async () => {
    const fake = createFakeDevnet();
    fake.on("listAssets", async () => [
      { kind: "sol", symbol: "SOL", name: "SOL", decimals: 9 },
      token,
    ]);
    await openDevnet("/create", { fake });
    await actAs(CREATOR);
    await until(() => expect(screen.queryByLabelText("Asset")).not.toBeNull());
    await until(() => expect(screen.getByLabelText("Asset").textContent).toContain(SYMBOL));
    expect(screen.getByLabelText("Asset").textContent).not.toMatch(/\(\s*\)|undefined|\bnull\b/);
  });
});

describe("an action pressed on one network when another is selected before the gateway is there", () => {
  it("a create pressed while the devnet gateway is still loading sends nothing once the network changed", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => createResult());
    await openDevnet("/create", { fake, slowGateway: slow });
    await actAs(CREATOR);
    const cells = new Uint8Array(16);
    cells[0] = 1;
    await pasteBoard(text(cells));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    await press(/Create bounty/);
    await act(async () => {
      fireEvent.click(
        document.querySelector<HTMLElement>("input[value=simulation]") as HTMLElement,
      );
    });
    release();
    await settle(800);
    expect(fake.callsOf("createBounty")).toEqual([]);
    // The page of the bounty a landed create leads to was never opened.
    expect(fake.callsOf("getBounty")).toEqual([]);
    expect(window.localStorage.getItem(NETWORK_KEY)).not.toBe("devnet");
  });

  it("a create whose board check is running when the network changes sends nothing", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => createResult());
    vi.doMock("../../src/sudoku/engine-client.ts", async () => {
      const { solve } = await import("../../src/sudoku/solver.ts");
      return {
        EngineCancelledError: class extends Error {},
        knownSolution: () => null,
        getSudokuEngine: () => ({
          prewarm: async () => {},
          generate: async () => {
            throw new Error("not used");
          },
          solve: async (side: 2, givens: Uint8Array) => {
            await gate;
            return solve(side, givens);
          },
        }),
      };
    });
    try {
      await openDevnet("/create", { fake });
      await actAs(CREATOR);
      const cells = new Uint8Array(16);
      cells[0] = 1;
      await pasteBoard(text(cells));
      await until(() => expect(body()).toContain("Pasted a 4×4 board"));
      await press(/Create bounty/);
      await act(async () => {
        fireEvent.click(
          document.querySelector<HTMLElement>("input[value=simulation]") as HTMLElement,
        );
      });
      release();
      await settle(800);
      expect(fake.callsOf("createBounty")).toEqual([]);
      expect(fake.callsOf("getBounty")).toEqual([]);
    } finally {
      vi.doUnmock("../../src/sudoku/engine-client.ts");
    }
  });
});

describe("a bounty that the latest read did not show", () => {
  it("says so, does not invite a second create, and shows the bounty once a later read finds it", async () => {
    const fake = createFakeDevnet();
    let there = false;
    fake.on("getBounty", async () => (there ? makeBounty() : null));
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await until(() => expect(document.querySelector('[data-empty="bounty"]')).not.toBeNull());
    const said = document.querySelector('[data-empty="bounty"]')?.textContent ?? "";
    expect(said).toMatch(/latest read did not show/i);
    expect(said).not.toMatch(/create (it )?again|create a bounty|no bounty at this address/i);
    // The page's own navigation has a Create link; the empty state itself invites nothing.
    expect(
      document.querySelector('[data-empty="bounty"]')?.querySelector('a[href="/create"]'),
    ).toBeNull();
    there = true;
    await act(async () => {
      fake.change();
    });
    await until(() => expect(document.querySelector('[data-empty="bounty"]')).toBeNull(), 8_000);
    await until(() => expect(document.querySelector("[data-prize]")).not.toBeNull());
  });
});

describe("a create whose record is kept in memory only", () => {
  const CELLS = (() => {
    const c = new Uint8Array(16);
    c[0] = 1;
    return c;
  })();

  async function open(storage: CreateRecorded["storage"]) {
    const fake = createFakeDevnet();
    const log: { outcome: "pending" | "ok" | "rejected"; signed: boolean } = {
      outcome: "pending",
      signed: false,
    };
    fake.on("createBounty", async (_input: never, options: never) => {
      const o = options as { onRecorded?: (r: CreateRecorded) => unknown };
      const outcome = await Promise.resolve(
        o.onRecorded?.({ storage, bounty: BOUNTY, id: 1n }),
      ).then(
        () => "ok" as const,
        () => "rejected" as const,
      );
      log.outcome = outcome;
      if (outcome === "rejected") throw await chainError({ kind: "cancelled" });
      log.signed = true;
      return createResult();
    });
    const opened = await openDevnet("/create", { fake });
    await actAs(CREATOR);
    await pasteBoard(text(CELLS));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    return { ...opened, log };
  }

  it("asks first, and nothing goes on until Create anyway", async () => {
    const { log, fake } = await open("memory");
    await press(/Create bounty/);
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create anyway/ })).not.toBeNull(),
    );
    expect(body()).toMatch(/close or reload|closing or reloading/i);
    await settle(400);
    expect(log.outcome).toBe("pending");
    expect(log.signed).toBe(false);
    await press(/Create anyway/);
    await until(() => expect(log.signed).toBe(true));
    expect(fake.callsOf("createBounty")).toHaveLength(1);
  });

  it("Cancel ends the create with nothing signed", async () => {
    const { log } = await open("memory");
    await press(/Create bounty/);
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create anyway/ })).not.toBeNull(),
    );
    await press(/^Cancel$/);
    await until(() => expect(log.outcome).toBe("rejected"));
    expect(log.signed).toBe(false);
  });

  it("choosing another account rejects it", async () => {
    const { log } = await open("memory");
    await press(/Create bounty/);
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create anyway/ })).not.toBeNull(),
    );
    await actAs(OTHER_SOLVER);
    await until(() => expect(log.outcome).toBe("rejected"));
    expect(log.signed).toBe(false);
  });

  it("changing the network rejects it", async () => {
    const { log } = await open("memory");
    await press(/Create bounty/);
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create anyway/ })).not.toBeNull(),
    );
    await act(async () => {
      fireEvent.click(
        document.querySelector<HTMLElement>("input[value=simulation]") as HTMLElement,
      );
    });
    await until(() => expect(log.outcome).toBe("rejected"));
    expect(log.signed).toBe(false);
  });

  it("leaving the page rejects it", async () => {
    const { log, app } = await open("memory");
    await press(/Create bounty/);
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create anyway/ })).not.toBeNull(),
    );
    await act(async () => {
      await app.router.navigate({ to: "/bounties" });
    });
    await until(() => expect(log.outcome).toBe("rejected"));
    expect(log.signed).toBe(false);
  });

  it("with storage that works it does not ask", async () => {
    const { log } = await open("local-storage");
    await press(/Create bounty/);
    await until(() => expect(log.signed).toBe(true));
    expect(screen.queryByRole("button", { name: /Create anyway/ })).toBeNull();
  });
});

describe("a paid winner whose solver is not known", () => {
  it("is shown as not known, with no address", async () => {
    const fake = createFakeDevnet();
    fake.on("getBounty", async () =>
      makeBounty({
        phase: "closed",
        winners: [{ seq: 0, solver: null, paid: true, claimableNow: false }],
      }),
    );
    fake.on("getSolverStatus", async () => makeSolverStatus());
    await openDevnet(`/bounties/${BOUNTY}`, { fake });
    await actAs(SOLVER);
    await until(() => expect(document.querySelector("[data-winners]")).not.toBeNull());
    const row = document.querySelector("[data-winners] li") as HTMLElement;
    expect(row.textContent).toMatch(/not known/i);
    expect(row.textContent).toMatch(/Paid/);
    expect(row.textContent).not.toMatch(/unknown solver|\bnull\b|undefined/i);
  });
});
