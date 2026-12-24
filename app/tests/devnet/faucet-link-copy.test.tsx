/**
 * The faucet link copies the address (spec 8, Wallet and the no-SOL warning;
 * 9 App row): a click on the link, in the no-SOL banner and in the wallet
 * menu, writes the full address to the clipboard in the click and does not stop
 * the click; a line beside it then says to paste the address on the faucet page
 * and choose devnet, or, when the write is refused or there is no clipboard,
 * shows the full address to copy. That line stays until the page has been
 * visible again for 10 seconds. The RPC is mocked; only `setTimeout` is faked,
 * after the page is up, and `document.visibilityState` is overridden.
 */

import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, mountApp, settle, until } from "../helpers/app.tsx";
import { DEVNET_GENESIS, ENOUGH, installMockRpc, type MockRpc } from "../helpers/devnetRpc.ts";
import { createFakeIdb } from "../helpers/fakeIdb.ts";

const NETWORK_KEY = "sudoku-bounty:network";
const ADDRESS = "4Nd1mYQq1k5V8k3dJgW1dQZ2W1pTn4kq7oQy6y1m3t9X";
const FAUCET = "https://faucet.solana.com";

let rpc: MockRpc;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.localStorage.setItem(NETWORK_KEY, "devnet");
  createFakeIdb().install();
  writeText = vi.fn(async () => {});
  setClipboard({ writeText });
  setVisibility("visible");
  // The click's default action stands, and in happy-dom it would open the real page: keep it off the network.
  const settings = (window as unknown as { happyDOM?: { settings: { navigation: object } } })
    .happyDOM?.settings;
  if (settings) {
    Object.assign(settings.navigation, {
      disableMainFrameNavigation: true,
      disableChildFrameNavigation: true,
      disableChildPageNavigation: true,
      disableFallbackToSetURL: true,
    });
  }
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  rpc?.restore();
  setVisibility("visible");
  window.localStorage.clear();
});

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
}
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
async function changeVisibility(state: "visible" | "hidden") {
  setVisibility(state);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

type Surface = "banner" | "menu";

async function open(surface: Surface): Promise<HTMLAnchorElement> {
  rpc = installMockRpc({
    genesis: DEVNET_GENESIS,
    balances: { [ADDRESS]: surface === "banner" ? 100_000n : ENOUGH },
  });
  await mountApp("/bounties");
  await until(() => expect(rpc.methods()).toContain("getGenesisHash"));
  const { setActiveSigner } = await import("../../src/features/wallet/signer.ts");
  await act(async () => {
    setActiveSigner({
      address: ADDRESS as never,
      kind: "wallet",
      label: "Test wallet",
      network: "devnet",
      transactionSigner: { address: ADDRESS } as never,
    });
  });
  if (surface === "banner") {
    await until(() => expect(document.querySelector("[data-funding]")).not.toBeNull());
  } else {
    await until(() => expect(rpc.callsOf("getBalance").length).toBeGreaterThan(0));
    await settle(60);
    await act(async () => {
      fireEvent.click(document.querySelector("[aria-haspopup=dialog]") as HTMLElement);
    });
    await until(() => expect(document.querySelector("[data-balances]")).not.toBeNull());
  }
  const link = await findLink(surface);
  // From here on the 10-second line runs on a clock the test moves.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return link;
}

async function findLink(surface: Surface): Promise<HTMLAnchorElement> {
  let found: HTMLAnchorElement | null = null;
  await until(() => {
    const scope =
      surface === "banner"
        ? document.querySelector("[data-funding]")
        : document.querySelector("[data-balances]")?.parentElement;
    found = scope?.querySelector<HTMLAnchorElement>("a[data-faucet]") ?? null;
    expect(found).not.toBeNull();
  });
  return found as unknown as HTMLAnchorElement;
}

const noteOf = (link: HTMLElement) =>
  link.parentElement?.querySelector<HTMLElement>("[data-faucet-note]") as HTMLElement;
const kindOf = (link: HTMLElement) => noteOf(link).getAttribute("data-faucet-note");

/** Clicks and returns whether the click's default action was left alone. */
async function click(link: HTMLElement): Promise<boolean> {
  let notPrevented = false;
  await act(async () => {
    notPrevented = fireEvent.click(link);
  });
  return notPrevented;
}

describe.each(["banner", "menu"] as const)("the faucet link in the %s", (surface) => {
  it("keeps its address, new tab and rel, and says before it is followed that it copies the address", async () => {
    const link = await open(surface);
    expect(link.getAttribute("href")).toBe(FAUCET);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    const scope = surface === "banner" ? document.querySelector("[data-funding]") : document.body;
    const said = `${link.textContent} ${link.parentElement?.textContent}`;
    expect(said).toMatch(/cop(y|ies)[^.]*address/i);
    expect(scope?.textContent).toMatch(/cop(y|ies)[^.]*address/i);
    expect(writeText).not.toHaveBeenCalled();
    expect(kindOf(link)).toBe("idle");
  });

  it("writes the full address to the clipboard in the click, once, and does not stop the click", async () => {
    const link = await open(surface);
    const notPrevented = await click(link);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
    expect(notPrevented).toBe(true);
    expect(link.getAttribute("href")).toBe(FAUCET);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("requests the copy in the click itself, before the write has settled", async () => {
    const link = await open(surface);
    let release: () => void = () => {};
    writeText.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
    let notPrevented = false;
    await act(async () => {
      notPrevented = fireEvent.click(link);
      // Synchronously after the click: asked for, and no line yet.
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(notPrevented).toBe(true);
    expect(kindOf(link)).toBe("idle");
    await act(async () => release());
    expect(kindOf(link)).toBe("copied");
  });

  it("says the address was copied, to paste it on the faucet page and choose devnet, politely", async () => {
    const link = await open(surface);
    await click(link);
    expect(kindOf(link)).toBe("copied");
    const note = noteOf(link);
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toMatch(/copied/i);
    expect(note.textContent).toMatch(/paste/i);
    expect(note.textContent).toMatch(/faucet page/i);
    expect(note.textContent).toMatch(/devnet/i);
    expect(note.querySelector("[data-faucet-address]")).toBeNull();
  });

  it("shows the full address to copy when the write is refused, and the click still stands", async () => {
    const link = await open(surface);
    writeText.mockImplementation(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    const notPrevented = await click(link);
    expect(notPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
    expect(kindOf(link)).toBe("refused");
    const shown = noteOf(link).querySelector("[data-faucet-address]");
    expect(shown?.textContent).toBe(ADDRESS);
    expect(noteOf(link).textContent).toMatch(/copy/i);
    expect(noteOf(link).textContent).toMatch(/paste/i);
    expect(noteOf(link).textContent).not.toMatch(/address copied/i);
    expect(link.getAttribute("href")).toBe(FAUCET);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows the full address to copy when the browser has no clipboard, and the click still stands", async () => {
    const link = await open(surface);
    setClipboard(undefined);
    const notPrevented = await click(link);
    expect(notPrevented).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(kindOf(link)).toBe("refused");
    expect(noteOf(link).querySelector("[data-faucet-address]")?.textContent).toBe(ADDRESS);
    expect(link.getAttribute("href")).toBe(FAUCET);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows the full address, not a shortened one, even where the page shortens it", async () => {
    const link = await open(surface);
    setClipboard(undefined);
    await click(link);
    const text = noteOf(link).querySelector("[data-faucet-address]")?.textContent ?? "";
    expect(text).toBe(ADDRESS);
    expect(text).not.toMatch(/…|\.\.\./);
  });

  it("keeps the copied line while the page is hidden and for 10 visible seconds in a row after", async () => {
    const link = await open(surface);
    await click(link);
    expect(kindOf(link)).toBe("copied");
    // The faucet opens in front: the page is hidden for a long time.
    await changeVisibility("hidden");
    await advance(10_000);
    expect(kindOf(link)).toBe("copied");
    await advance(10 * 60_000);
    expect(kindOf(link)).toBe("copied");
    await changeVisibility("visible");
    await advance(9_900);
    expect(kindOf(link)).toBe("copied");
    await advance(100);
    expect(kindOf(link)).toBe("idle");
    expect(noteOf(link).textContent).toBe("");
  });

  it("each return to visible needs 10 continuous visible seconds: a hidden stretch pauses the count and resets it", async () => {
    const link = await open(surface);
    await click(link);
    await advance(6_000);
    await changeVisibility("hidden");
    await advance(30_000);
    expect(kindOf(link)).toBe("copied");
    await changeVisibility("visible");
    await advance(9_900);
    expect(kindOf(link)).toBe("copied");
    // Hidden again just short of 10 in a row: the count starts over.
    await changeVisibility("hidden");
    await advance(1_000);
    await changeVisibility("visible");
    await advance(9_900);
    expect(kindOf(link)).toBe("copied");
    await advance(100);
    expect(kindOf(link)).toBe("idle");
  });

  it("the refused line does not time out: it stays visible for minutes, hidden or not, with the address", async () => {
    const link = await open(surface);
    setClipboard(undefined);
    await click(link);
    await advance(10_000);
    expect(kindOf(link)).toBe("refused");
    await advance(10 * 60_000);
    expect(kindOf(link)).toBe("refused");
    await changeVisibility("hidden");
    await advance(5 * 60_000);
    await changeVisibility("visible");
    await advance(10 * 60_000);
    expect(kindOf(link)).toBe("refused");
    const note = noteOf(link);
    expect(note.querySelector("[data-faucet-address]")?.textContent).toBe(ADDRESS);
    expect(note.textContent).toMatch(/copy/i);
    expect(note.textContent).toMatch(/paste/i);
    expect(note.textContent).toMatch(/faucet page/i);
    expect(note.textContent).toMatch(/devnet/i);
  });

  it("the refused line's address is selectable text", async () => {
    const link = await open(surface);
    setClipboard(undefined);
    await click(link);
    const shown = noteOf(link).querySelector<HTMLElement>("[data-faucet-address]");
    expect(shown?.className).not.toMatch(/select-none/);
    expect(shown?.className).toMatch(/select-(all|text)/);
  });

  it("says to fund the address only from the devnet faucet, and that clicking the link copies it", async () => {
    await open(surface);
    const scope = surface === "banner" ? document.querySelector("[data-funding]") : document.body;
    expect(scope?.textContent).toMatch(/only from the devnet faucet/i);
    expect(scope?.textContent).toMatch(/clicking the link copies the address/i);
  });

  it("when the page never leaves, the line goes after 10 seconds and not before", async () => {
    const link = await open(surface);
    await click(link);
    await advance(9_900);
    expect(kindOf(link)).toBe("copied");
    await advance(100);
    expect(kindOf(link)).toBe("idle");
  });
});

describe("the wallet menu's devnet block", () => {
  it("shows the SOL balance, what a commit needs, a copy button and the faucet link above the banner's threshold", async () => {
    const link = await open("menu");
    expect(document.querySelector("[data-funding]")).toBeNull();
    const block = document.querySelector("[data-balances]")?.parentElement as HTMLElement;
    expect(block.querySelector("[data-balance=SOL]")?.textContent).toBe("0.00178676");
    expect(block.textContent).toContain("A commit needs");
    expect(block.textContent).toContain("0.00178676");
    expect(block.textContent).toContain("Copy address");
    expect(block.contains(link)).toBe(true);
  });

  it("its copy button writes the full address", async () => {
    await open("menu");
    const copy = document
      .querySelector<HTMLElement>("[data-balances]")
      ?.parentElement?.querySelector<HTMLElement>("[data-copy]");
    expect(copy?.getAttribute("data-copy")).toBe(ADDRESS);
    await click(copy as HTMLElement);
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
  });

  it.each([false, true])(
    "the line goes with the menu: closing it and opening it again shows no line (refused: %s)",
    async (refuse) => {
      const link = await open("menu");
      if (refuse) setClipboard(undefined);
      await click(link);
      expect(kindOf(link)).toBe(refuse ? "refused" : "copied");
      const toggle = document.querySelector("[aria-haspopup=dialog]") as HTMLElement;
      const dialog = document
        .querySelector("[data-balances]")
        ?.closest("dialog") as HTMLDialogElement;
      await act(async () => {
        fireEvent.click(dialog.querySelector('[aria-label="Close"]') as HTMLElement);
      });
      await advance(2_000);
      expect(dialog.open).toBe(false);
      await act(async () => {
        fireEvent.click(toggle);
      });
      await advance(2_000);
      const again = await findLink("menu");
      expect(kindOf(again)).toBe("idle");
      expect(document.querySelector("[data-faucet-address]")).toBeNull();
    },
  );
});

describe("the banner's line goes with the banner", () => {
  it("a refused line is gone when the banner has gone after a funded read and comes back", async () => {
    const link = await open("banner");
    setClipboard(undefined);
    await click(link);
    expect(kindOf(link)).toBe("refused");
    rpc.setBalance(ADDRESS, ENOUGH);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(5_000);
    expect(document.querySelector("[data-funding]")).toBeNull();
    expect(document.querySelector("[data-faucet-address]")).toBeNull();
    rpc.setBalance(ADDRESS, 100_000n);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(5_000);
    const again = await findLink("banner");
    expect(kindOf(again)).toBe("idle");
    expect(document.querySelector("[data-faucet-address]")).toBeNull();
  });
});
