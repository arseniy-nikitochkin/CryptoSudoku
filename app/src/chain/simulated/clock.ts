/**
 * The simulation's slot clock: about 400 ms per slot, unix time advancing in
 * step, a speed factor, a pause, and a control that moves time forward (never
 * back), like LiteSVM's clock in the program tests. The finalized clock lags
 * 32 slots behind; reveals wait for it (spec 6 row 3, 7.2).
 */

import { ChainError } from "../errors.ts";
import type { ChainClock } from "../types.ts";
import type { WorldState } from "./world.ts";

/** Chain milliseconds per slot. */
export const SLOT_MS = 400;
/** Slots between processed and finalized. */
export const FINALITY_SLOTS = 32;

interface Waiter {
  readonly slot: number;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

/** Drives `state.slot` and `state.unixMs`. */
export class SimClock {
  private readonly state: WorldState;
  private speed = 1;
  private paused = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Waiter[] = [];
  private disposed = false;
  private readonly listeners = new Set<(clock: ChainClock) => void>();
  /** Recent (slot, unixMs) pairs, to read the clock at the finalized slot. */
  private history: [number, number][] = [];

  constructor(state: WorldState) {
    this.state = state;
  }

  get slot(): number {
    return this.state.slot;
  }

  /** `Clock.unix_timestamp`: whole seconds. */
  get unixTimestamp(): number {
    return Math.floor(this.state.unixMs / 1000);
  }

  getSpeed(): number {
    return this.speed;
  }

  setSpeed(speed: number): void {
    this.speed = Math.min(16, Math.max(0.25, speed));
    if (this.timer) {
      this.stop();
      this.start();
    }
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.notify();
  }

  /** Real milliseconds per slot at the current speed. */
  msPerSlot(): number {
    return SLOT_MS / this.speed;
  }

  start(): void {
    if (this.timer || this.disposed) return;
    const step = () => {
      this.timer = setTimeout(step, this.msPerSlot());
      if (!this.paused) this.tick();
    };
    this.timer = setTimeout(step, this.msPerSlot());
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Stops the clock for good. Every wait for a slot not yet reached rejects
   * with "cancelled", now and later, so that nothing waits on a clock that
   * will not move again.
   */
  dispose(): void {
    this.stop();
    this.disposed = true;
    const waiting = this.waiters;
    this.waiters = [];
    for (const w of waiting) w.reject(new ChainError({ kind: "cancelled" }));
  }

  private tick(): void {
    this.state.slot += 1;
    this.state.unixMs += SLOT_MS;
    this.history.push([this.state.slot, this.state.unixMs]);
    if (this.history.length > FINALITY_SLOTS * 2)
      this.history.splice(0, this.history.length - FINALITY_SLOTS * 2);
    this.release();
    this.notify();
  }

  /** Moves chain time forward by `seconds`; slots advance in step. */
  advance(seconds: number): void {
    if (!(seconds > 0)) return;
    const slots = Math.max(1, Math.ceil((seconds * 1000) / SLOT_MS));
    this.state.slot += slots;
    this.state.unixMs += seconds * 1000;
    this.history = [];
    this.release();
    this.notify();
  }

  /**
   * Moves chain time forward to another tab's clock, if that one is ahead
   * (never back); waiters and listeners hear of it as of any move.
   */
  catchUp(slot: number, unixMs: number): void {
    if (slot <= this.state.slot && unixMs <= this.state.unixMs) return;
    this.state.slot = Math.max(this.state.slot, slot);
    this.state.unixMs = Math.max(this.state.unixMs, unixMs);
    this.history = [];
    this.release();
    this.notify();
  }

  /** Sets chain time directly, for seeding only. */
  setTime(slot: number, unixMs: number): void {
    this.state.slot = slot;
    this.state.unixMs = unixMs;
    this.history = [];
  }

  /** Resolves once the processed slot has advanced by `slots`. */
  waitSlots(slots: number): Promise<void> {
    return this.waitUntilSlot(this.state.slot + slots);
  }

  /** Resolves once the processed slot reaches `slot`. */
  waitUntilSlot(slot: number): Promise<void> {
    if (this.state.slot >= slot) return Promise.resolve();
    if (this.disposed) return Promise.reject(new ChainError({ kind: "cancelled" }));
    return new Promise((resolve, reject) => {
      this.waiters.push({ slot, resolve, reject });
    });
  }

  /** Real-time delay scaled by the speed factor, for UI pacing (signature prompt, checks ticking). */
  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms / this.speed)));
  }

  private release(): void {
    const ready = this.waiters.filter((w) => w.slot <= this.state.slot);
    if (ready.length === 0) return;
    this.waiters = this.waiters.filter((w) => w.slot > this.state.slot);
    for (const w of ready) w.resolve();
  }

  subscribe(listener: (clock: ChainClock) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const clock = this.snapshot();
    for (const listener of [...this.listeners]) {
      try {
        listener(clock);
      } catch (error) {
        console.error("clock listener failed", error);
      }
    }
  }

  /** The clock as `ChainClock`. */
  snapshot(): ChainClock {
    const finalizedSlot = this.state.slot - FINALITY_SLOTS;
    const entry = this.history.find(([slot]) => slot === finalizedSlot);
    const finalizedMs = entry ? entry[1] : this.state.unixMs - FINALITY_SLOTS * SLOT_MS;
    return {
      slot: this.state.slot,
      unixTimestamp: this.unixTimestamp,
      finalizedSlot,
      finalizedUnixTimestamp: Math.floor(finalizedMs / 1000),
      observedAt: Date.now(),
      msPerSlot: this.msPerSlot(),
      speed: this.speed,
      paused: this.paused,
    };
  }
}
