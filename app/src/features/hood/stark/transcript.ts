/**
 * The Fiat–Shamir transcript of the toy STARK, over SHA-256.
 *
 * - Start: `state = SHA-256(TRANSCRIPT_DOMAIN)`.
 * - Absorb: `state = SHA-256(state ‖ 0x00 ‖ data)`.
 * - Squeeze: `digest = SHA-256(state ‖ 0x01)`, then `state = digest`; the
 *   challenge is the first 4 bytes of the digest, big-endian, modulo 257 (or
 *   modulo the number of query positions). 2³² ≡ 1 (mod 257), so 0 is more
 *   likely than the other values by about 2⁻³²: a bias the toy accepts.
 * - Grinding: `SHA-256(state ‖ 0x02 ‖ nonce)` with a 4-byte big-endian nonce
 *   must start with the required zero bits; the nonce is then absorbed.
 *
 * Every step is recorded as an event, in order, for drawing.
 */

import { concat, encodeU32, leadingZeroBits, readU32, sha256, toHex } from "./bytes.ts";
import { P } from "./field.ts";
import { TRANSCRIPT_DOMAIN } from "./params.ts";

const ABSORB_TAG = new Uint8Array([0x00]);
const SQUEEZE_TAG = new Uint8Array([0x01]);
const GRIND_TAG = new Uint8Array([0x02]);

/** One step of the transcript, as drawn. */
export interface TranscriptEvent {
  readonly index: number;
  readonly kind: "start" | "absorb" | "squeeze" | "grind";
  /** What was absorbed or drawn, in a few words: "wallet", "trace root", "ζ". */
  readonly label: string;
  /** The challenge's symbol for a squeeze: "α", "ζ", "λ", "β₀", "q₀"; null otherwise. */
  readonly symbol: string | null;
  /** Hex of the absorbed bytes, or of the grinding nonce; null for a squeeze. */
  readonly data: string | null;
  /** Hex of the squeeze or grinding digest; null for an absorb. */
  readonly digest: string | null;
  /** The challenge drawn, or the grinding hash's leading zero bits; null for an absorb. */
  readonly value: number | null;
  /** False for a squeeze whose value was refused and drawn again. */
  readonly accepted: boolean;
  /** Why a squeeze was drawn again; null otherwise. */
  readonly note: string | null;
  /** Hex. */
  readonly stateBefore: string;
  /** Hex. */
  readonly stateAfter: string;
}

/** A refusal rule for a squeezed value: the reason to draw again, or null to accept. */
export type SqueezeRule = (value: number) => string | null;

export class Transcript {
  private state: Uint8Array<ArrayBuffer>;
  private readonly log: TranscriptEvent[] = [];

  private constructor(state: Uint8Array<ArrayBuffer>) {
    this.state = state;
  }

  /** A transcript in its initial state. */
  static async start(): Promise<Transcript> {
    const domain = new TextEncoder().encode(TRANSCRIPT_DOMAIN);
    const t = new Transcript(await sha256(domain));
    t.log.push({
      index: 0,
      kind: "start",
      label: `domain "${TRANSCRIPT_DOMAIN}"`,
      symbol: null,
      data: toHex(domain),
      digest: null,
      value: null,
      accepted: true,
      note: null,
      stateBefore: "",
      stateAfter: toHex(t.state),
    });
    return t;
  }

  /** The events so far, in order. */
  get events(): readonly TranscriptEvent[] {
    return this.log;
  }

  /** The current state, as hex. */
  get stateHex(): string {
    return toHex(this.state);
  }

  async absorb(label: string, data: Uint8Array): Promise<void> {
    const before = this.state;
    this.state = await sha256(concat(before, ABSORB_TAG, data));
    this.record({
      kind: "absorb",
      label,
      symbol: null,
      data: toHex(data),
      digest: null,
      value: null,
      accepted: true,
      note: null,
      stateBefore: toHex(before),
    });
  }

  /** A field element, drawn again while `rule` refuses it. */
  squeezeElement(label: string, symbol: string, rule: SqueezeRule = () => null): Promise<number> {
    return this.squeeze(label, symbol, P, rule);
  }

  /** An integer in 0..modulus-1, drawn again while `rule` refuses it. */
  async squeeze(
    label: string,
    symbol: string,
    modulus: number,
    rule: SqueezeRule = () => null,
  ): Promise<number> {
    for (;;) {
      const before = this.state;
      const digest = await sha256(concat(before, SQUEEZE_TAG));
      this.state = digest;
      const value = readU32(digest) % modulus;
      const refusal = rule(value);
      this.record({
        kind: "squeeze",
        label,
        symbol,
        data: null,
        digest: toHex(digest),
        value,
        accepted: refusal === null,
        note: refusal,
        stateBefore: toHex(before),
      });
      if (refusal === null) return value;
    }
  }

  /** The grinding hash for `nonce` at the current state, without changing it. */
  grindingHash(nonce: number): Promise<Uint8Array> {
    return grindingHash(this.state, nonce);
  }

  /**
   * Records the grinding check of `nonce` and absorbs the nonce. Returns the
   * hash's leading zero bits; the caller compares them with the requirement.
   */
  async grind(nonce: number): Promise<{ readonly hash: Uint8Array; readonly zeroBits: number }> {
    const hash = await grindingHash(this.state, nonce);
    const zeroBits = leadingZeroBits(hash);
    this.record({
      kind: "grind",
      label: "grinding check",
      symbol: null,
      data: toHex(encodeU32(nonce)),
      digest: toHex(hash),
      value: zeroBits,
      accepted: true,
      note: null,
      stateBefore: this.stateHex,
    });
    await this.absorb("grinding nonce", encodeU32(nonce));
    return { hash, zeroBits };
  }

  private record(event: Omit<TranscriptEvent, "index" | "stateAfter">): void {
    this.log.push({ ...event, index: this.log.length, stateAfter: toHex(this.state) });
  }
}

/** `SHA-256(state ‖ 0x02 ‖ nonce)`, the nonce as 4 bytes big-endian. */
export function grindingHash(state: Uint8Array, nonce: number): Promise<Uint8Array> {
  return sha256(concat(state, GRIND_TAG, encodeU32(nonce)));
}
