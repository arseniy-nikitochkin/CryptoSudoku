/**
 * The creator's form in proof mode on devnet (spec 8 "Proof mode": "Creating", "A one-party setup",
 * "A program without the scheme"; 15.2): the form has the admission switch, one expiry in place of
 * the two deadlines and one radio group of the schemes the SDK knows and the app can prove, ids 1 to
 * 4; the one-party warning is beside the choice of 1 to 3, and PLONK (4) says instead that its
 * verifier is unaudited and that it is for devnet only (15.16); the create sends one `scheme`; and a program that
 * refuses it with `UnsupportedScheme` or `UnsupportedMode` is reported as one that does not accept
 * this kind of bounty yet, with nothing deposited. The gateway is a fake devnet one.
 */

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CreateBountyInput } from "../../src/chain/gateway.ts";
import { act, until } from "../helpers/app.tsx";
import {
  actAs,
  body,
  openDevnet,
  pasteBoard,
  press,
  teardownDevnet,
} from "../helpers/devnetApp.tsx";
import { CREATOR, chainError, createFakeDevnet, createResult } from "../helpers/fakeDevnet.ts";

afterEach(teardownDevnet);

async function open(onCreate?: () => Promise<unknown>) {
  const fake = createFakeDevnet();
  fake.on("createBounty", onCreate ?? (async () => createResult()));
  const opened = await openDevnet("/create", { fake });
  await actAs(CREATOR);
  const cells = new Uint8Array(16);
  cells[0] = 1;
  await pasteBoard([...cells].join(""));
  await until(() => expect(body()).toContain("Pasted a 4×4 board"));
  return opened;
}

async function toProof() {
  await until(() =>
    expect(screen.queryByRole("radiogroup", { name: "Admission mode" })).not.toBeNull(),
  );
  const modes = screen.getByRole("radiogroup", { name: "Admission mode" });
  await act(async () => {
    fireEvent.click(within(modes).getByRole("radio", { name: /Zero-knowledge/ }));
  });
}

const schemeRadios = () => [
  ...document.querySelectorAll<HTMLInputElement>("fieldset[data-selected] input[type=radio]"),
];

describe("the creator's form on devnet offers proof mode", () => {
  it("has the admission switch with both modes, and says nothing of proof mode not being offered", async () => {
    await open();
    await until(() =>
      expect(screen.queryByRole("radiogroup", { name: "Admission mode" })).not.toBeNull(),
    );
    const modes = screen.getByRole("radiogroup", { name: "Admission mode" });
    expect(within(modes).getAllByRole("radio")).toHaveLength(2);
    expect(body()).not.toMatch(/not offered on devnet/i);
    expect(document.querySelector("[data-admission=commit-reveal]")).toBeNull();
  });

  it("in proof mode offers one radio group of exactly the schemes 1 to 5, built ones, no preview", async () => {
    await open();
    await toProof();
    expect(screen.getByRole("group", { name: "Proof scheme" })).toBeTruthy();
    expect(schemeRadios().map((r) => Number(r.value))).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(schemeRadios().map((r) => r.name)).size).toBe(1);
    expect(schemeRadios().filter((r) => r.checked)).toHaveLength(1);
    expect(body()).toMatch(/PLONK/);
    expect(body()).toMatch(/STARK/);
    expect(body()).not.toMatch(/preview/i);
    expect(
      document.querySelectorAll('fieldset[data-selected] input[type="checkbox"]'),
    ).toHaveLength(0);
  });

  it("shows the one-party setup warning beside the choice, in plain words, for each of the three schemes", async () => {
    await open();
    await toProof();
    for (const key of ["groth16-arkworks", "groth16-gnark", "groth16-circom"]) {
      await act(async () => {
        fireEvent.click(
          document.querySelector<HTMLInputElement>(
            `[data-scheme="${key}"] input`,
          ) as HTMLInputElement,
        );
      });
      const warning = document.querySelector(
        `[data-scheme="${key}"] [data-warning="one-party-setup"]`,
      );
      expect(warning, key).not.toBeNull();
      expect(warning?.textContent).toMatch(
        /Whoever made them could forge a proof and take the prizes/,
      );
      expect(warning?.textContent).toMatch(/devnet only/);
    }
  });

  it("PLONK's choice carries no one-party warning, and says that its verifier is unaudited and that it is for devnet only", async () => {
    await open();
    await toProof();
    await act(async () => {
      fireEvent.click(
        document.querySelector<HTMLInputElement>(
          '[data-scheme="plonk-gnark"] input',
        ) as HTMLInputElement,
      );
    });
    const item = document.querySelector('[data-scheme="plonk-gnark"]') as HTMLElement;
    expect(item.querySelector('[data-warning="one-party-setup"]')).toBeNull();
    expect(document.querySelector('[data-warning="one-party-setup"]')).toBeNull();
    expect(item.querySelectorAll('[data-warning="unaudited-verifier"]')).toHaveLength(1);
    expect(item.textContent).toMatch(/unaudited/i);
    expect(item.textContent).toMatch(/devnet only/i);
    expect(
      schemeRadios()
        .filter((r) => r.checked)
        .map((r) => Number(r.value)),
    ).toEqual([4]);
  });

  it("asks for one expiry, and no commit window", async () => {
    await open();
    await toProof();
    expect(body()).toMatch(/expir/i);
    expect(body()).not.toMatch(/commit window|commit deadline/i);
  });

  it.each([
    [1, "groth16-arkworks"],
    [2, "groth16-gnark"],
    [3, "groth16-circom"],
  ] as const)(
    "a press of Create with scheme %i sends mode proof, that one scheme and an expiry, for the chosen account",
    async (id, key) => {
      const { fake } = await open();
      await toProof();
      await act(async () => {
        fireEvent.click(
          document.querySelector<HTMLInputElement>(
            `[data-scheme="${key}"] input`,
          ) as HTMLInputElement,
        );
      });
      await press(/Create bounty/);
      await until(() => expect(fake.callsOf("createBounty")).toHaveLength(1));
      const call = fake.callsOf("createBounty")[0];
      if (!call) throw new Error("no createBounty call");
      const [input, options] = call.args as [CreateBountyInput, { signer: { address: string } }];
      expect(input.mode).toBe("proof");
      expect(input.scheme).toBe(id);
      expect("schemes" in input).toBe(false);
      expect(input.schedule).toHaveProperty("expiresIn");
      expect(input.schedule).not.toHaveProperty("commitFor");
      expect(options.signer.address).toBe(CREATOR);
    },
  );

  it("a commit-reveal create on devnet sends no scheme", async () => {
    const { fake } = await open();
    await until(() =>
      expect(screen.queryByRole("button", { name: /Create bounty/ })).not.toBeNull(),
    );
    await press(/Create bounty/);
    await until(() => expect(fake.callsOf("createBounty")).toHaveLength(1));
    const [input] = (fake.callsOf("createBounty")[0]?.args ?? []) as [CreateBountyInput];
    expect(input.mode ?? "commit-reveal").toBe("commit-reveal");
    expect(input.scheme ?? 0).toBe(0);
  });
});

describe("a program that does not have the scheme (spec 8 'A program without the scheme')", () => {
  async function refused(error: "UnsupportedScheme" | "UnsupportedMode") {
    const { fake } = await open(async () => {
      throw await chainError({
        kind: "program",
        error,
        code: error === "UnsupportedScheme" ? 6032 : 6001,
        instruction: "create_bounty_sol",
        instructionIndex: 0,
        checkId: error === "UnsupportedScheme" ? "scheme" : "mode",
        landed: true,
        txId: "tx-1",
        signature: "sig-1",
        slot: 10,
      });
    });
    await toProof();
    await press(/Create bounty/);
    await until(() => expect(fake.callsOf("createBounty")).toHaveLength(1));
    await until(() =>
      expect(document.body.textContent).toMatch(/does not accept this kind of bounty/),
    );
    return fake;
  }

  it.each(["UnsupportedScheme", "UnsupportedMode"] as const)(
    "%s at creation says the program on this network does not accept this kind of bounty yet, and that nothing was deposited",
    async (error) => {
      await refused(error);
      const text = body();
      expect(text).toMatch(
        /The program on this network does not accept this kind of bounty yet\. Nothing was deposited\./,
      );
      // It is the program's answer, not a lie about the fee: nothing in it says that nothing was sent.
      expect(text).not.toMatch(/nothing was sent/i);
    },
  );

  it("does not say nothing was deposited for another program error at creation", async () => {
    const fake = createFakeDevnet();
    fake.on("createBounty", async () => {
      throw await chainError({
        kind: "program",
        error: "InvalidSchedule",
        code: 6006,
        instruction: "create_bounty_sol",
        instructionIndex: 0,
        checkId: "schedule-proof",
        landed: true,
        txId: "tx-1",
        signature: "sig-1",
        slot: 10,
      });
    });
    await openDevnet("/create", { fake });
    await actAs(CREATOR);
    const cells = new Uint8Array(16);
    cells[0] = 1;
    await pasteBoard([...cells].join(""));
    await until(() => expect(body()).toContain("Pasted a 4×4 board"));
    await toProof();
    await press(/Create bounty/);
    await until(() => expect(fake.callsOf("createBounty")).toHaveLength(1));
    await until(() => expect(document.querySelector("[data-error], [role=alert]")).not.toBeNull());
    expect(body()).not.toMatch(/does not accept this kind of bounty/);
  });
});
