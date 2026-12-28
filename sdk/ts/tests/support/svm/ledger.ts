// A ledger of what every actor must hold, in lamports and in the asset, updated by hand
// from the spec as a flow proceeds and compared with the chain at each checkpoint.

import type { Address } from "@solana/kit";
import { expect } from "vitest";
import type { TestAsset } from "./assets.ts";
import type { World } from "./world.ts";

interface Entry {
  label: string;
  lam: bigint;
  tok: bigint;
}

export class Ledger {
  private readonly entries = new Map<Address, Entry>();

  private readonly world: World;
  private readonly asset: TestAsset;

  constructor(world: World, asset: TestAsset) {
    this.world = world;
    this.asset = asset;
  }

  /** Starts tracking an address from what the chain holds now. */
  async track(address: Address, label: string): Promise<void> {
    this.entries.set(address, {
      label,
      lam: this.world.lamportsOf(address),
      tok: this.asset.isSol ? 0n : await this.asset.balance(address),
    });
  }

  /** Tracks an address with an expected balance of zero, for an account that must not exist. */
  expectGone(address: Address, label: string): void {
    this.entries.set(address, { label, lam: 0n, tok: 0n });
  }

  private entry(address: Address): Entry {
    const found = this.entries.get(address);
    if (!found) throw new Error(`ledger: ${address} is not tracked`);
    return found;
  }

  /** Lamports gained (negative: spent). */
  lamports(address: Address, delta: bigint): void {
    this.entry(address).lam += delta;
  }

  /** Tokens gained in the asset's associated token account (tokens only). */
  tokens(address: Address, delta: bigint): void {
    this.entry(address).tok += delta;
  }

  /** The asset moves: lamports for SOL, tokens otherwise. */
  prize(address: Address, delta: bigint): void {
    if (this.asset.isSol) this.lamports(address, delta);
    else this.tokens(address, delta);
  }

  /** Sets the expected lamports outright (for a closed account). */
  setLamports(address: Address, value: bigint): void {
    this.entry(address).lam = value;
  }

  setTokens(address: Address, value: bigint): void {
    this.entry(address).tok = value;
  }

  /** Compares every tracked address with the chain. */
  async check(step: string): Promise<void> {
    for (const [address, entry] of this.entries) {
      expect(this.world.lamportsOf(address), `${step}: lamports of ${entry.label}`).toBe(entry.lam);
      if (!this.asset.isSol) {
        expect(await this.asset.balance(address), `${step}: ${entry.label} token balance`).toBe(
          entry.tok,
        );
      }
    }
  }
}
