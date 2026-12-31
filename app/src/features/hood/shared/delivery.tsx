/**
 * Inline delivery (spec 8, 15.1, 15.2), shared by Groth16 and PLONK: the
 * proof's bytes travel in the one transaction that verifies them and pays,
 * next to the accounts, within the 1,232 bytes a transaction may have.
 *
 * The lab's layout is a placeholder: a legacy transaction with one
 * signature, six account keys, two compute-budget instructions and a submit
 * instruction whose data is a discriminator, the scheme id, a length and the
 * proof. It is not the byte layout of the program's submit_proof_* (15.10).
 */

import { MAX_TRANSACTION_SIZE } from "../../../chain/program.ts";
import { formatInteger } from "../../../lib/format.ts";
import { easeOut, n2, span, stagger } from "../draw/geometry.ts";
import { type HoodHint, Part } from "../draw/hints.tsx";
import { Eyebrow, HoodSvg, Label, TONE, useTextSize } from "../draw/svg.tsx";
import type { DrawingProps, HoodContext, HoodStage } from "../model.ts";

/** One part of the transaction. */
export interface TxSegment {
  readonly key:
    | "signature"
    | "header"
    | "accounts"
    | "blockhash"
    | "budget"
    | "instruction"
    | "proof";
  readonly label: string;
  readonly bytes: number;
}

/** The placeholder layout of a transaction carrying a proof of `proofBytes`. */
export function txLayout(proofBytes: number, liveTotal: number | null = null): TxSegment[] {
  const segments: TxSegment[] = [
    { key: "signature", label: "signature", bytes: 1 + 64 },
    { key: "header", label: "header", bytes: 3 },
    { key: "accounts", label: "6 account keys", bytes: 1 + 6 * 32 },
    { key: "blockhash", label: "blockhash", bytes: 32 },
    { key: "budget", label: "compute budget", bytes: 1 + 8 + 12 },
    {
      key: "instruction",
      label: "submit: accounts, scheme id, length",
      bytes: 1 + 1 + 4 + 2 + 1 + 1 + 4,
    },
    { key: "proof", label: "proof", bytes: proofBytes },
  ];
  if (liveTotal === null) return segments;
  // The run's own size: the difference goes to the accounts, the part that varies most.
  const sum = segments.reduce((a, s) => a + s.bytes, 0);
  return segments.map((s) =>
    s.key === "accounts"
      ? { ...s, label: "account keys", bytes: Math.max(32, s.bytes + liveTotal - sum) }
      : s,
  );
}

/** Proof bytes of a system in the lab: the stub's placeholder size of its first scheme. */
export type ProofSizeOf = (ctx: HoodContext<unknown>) => number;

const total = (segments: readonly TxSegment[]) => segments.reduce((a, s) => a + s.bytes, 0);

function sizes(ctx: HoodContext<unknown>, proofSize: ProofSizeOf) {
  const proofBytes = ctx.live?.proofBytes ?? proofSize(ctx);
  const segments = txLayout(proofBytes, ctx.live?.txBytes ?? null);
  const limit = ctx.live?.txMaxBytes ?? MAX_TRANSACTION_SIZE;
  return { proofBytes, segments, size: total(segments), limit };
}

function DeliveryDrawing({
  ctx,
  frame,
  proofSize,
}: DrawingProps<unknown> & { proofSize: ProofSizeOf }) {
  const p = frame.progress;
  const tone = TONE[ctx.system];
  const { segments, size, limit, proofBytes } = sizes(ctx, proofSize);
  const x0 = 24;
  const width = 432;
  const k = width / limit;
  const barY = 128;
  const barH = 34;
  let at = x0;
  const n = segments.length;
  const unitSize = useTextSize(13);
  const counted = Math.round(
    segments.reduce((a, s, i) => a + s.bytes * easeOut(stagger(p, i, n, 0.08, 0.72, 0.35)), 0),
  );
  return (
    <HoodSvg
      title="Inline delivery"
      desc={deliveryDescribe(ctx, proofSize)}
      hints={deliveryHints(ctx, segments, limit)}
    >
      <Eyebrow x={x0} y={46}>
        One transaction
      </Eyebrow>
      <Label x={x0} y={70} size={13} className="fill-ink">
        The proof travels next to the accounts
      </Label>
      {/* The limit: the whole bar is 1,232 bytes. */}
      <Part hint="limit">
        <rect
          x={x0}
          y={barY}
          width={width}
          height={barH}
          rx={8}
          strokeWidth={1}
          strokeDasharray="3 4"
          className="fill-none stroke-line-strong"
        />
      </Part>
      {segments.map((s, i) => {
        const t = easeOut(stagger(p, i, n, 0.08, 0.72, 0.35));
        const w = s.bytes * k;
        const x = at;
        at += w;
        const proof = s.key === "proof";
        if (t <= 0) return null;
        // The proof slides in from the left; the other parts fill in place.
        const dx = proof ? -(1 - t) * 60 : 0;
        // A part a few bytes wide gets a box wide enough to point at.
        const hitW = Math.max(w, SEGMENT_HIT);
        return (
          <Part
            key={s.key}
            hint={s.key}
            hit={
              w < SEGMENT_HIT
                ? { x: x + w / 2 - hitW / 2, y: barY - 4, width: hitW, height: barH + 8 }
                : undefined
            }
          >
            <g opacity={n2(proof ? t : Math.min(1, t * 1.4))}>
              <rect
                x={n2(x + dx + 0.75)}
                y={barY + 0.75}
                width={n2(Math.max(1, w * (proof ? 1 : t) - 1.5))}
                height={barH - 1.5}
                rx={i === 0 ? 7 : 2}
                className={proof ? tone.fill : i % 2 === 0 ? "fill-line-strong" : "fill-line"}
              />
              {proof ? (
                <Label
                  x={x + dx + w / 2}
                  y={barY + barH / 2 + 4}
                  size={12}
                  anchor="middle"
                  className="fill-canvas font-medium"
                  mono
                >
                  {`${formatInteger(s.bytes)} B`}
                </Label>
              ) : null}
            </g>
          </Part>
        );
      })}
      {/* Labels above: the overhead and the proof. */}
      <Part hint="overhead" shown={span(p, 0.1, 0.3) > 0}>
        <Label
          x={x0}
          y={barY - 12}
          size={11}
          className="fill-ink-faint"
          opacity={span(p, 0.1, 0.3)}
        >
          Signature, accounts, blockhash, instructions
        </Label>
      </Part>
      <Part hint="proof" shown={span(p, 0.6, 0.8) > 0}>
        <Label
          x={x0 + (size - proofBytes) * k}
          y={barY + barH + 22}
          size={11}
          className="fill-ink-muted"
          opacity={span(p, 0.6, 0.8)}
        >
          Proof
        </Label>
      </Part>
      {/* The limit marker. */}
      <Part hint="limit" hit={{ x: x0 + width - 6, y: barY - 12, width: 12, height: barH + 24 }}>
        <path
          d={`M${x0 + width} ${barY - 10}V${barY + barH + 10}`}
          strokeWidth={1.2}
          className="stroke-ink-faint"
        />
        <Label
          x={x0 + width}
          y={barY + barH + 22}
          size={11}
          anchor="end"
          className="fill-ink-faint"
          mono
        >
          {formatInteger(limit)} B limit
        </Label>
      </Part>
      {/* The count. */}
      <Part hint="total">
        <text x={x0} y={232}>
          <tspan fontSize={30} className="fill-ink font-light font-mono tabular-nums">
            {formatInteger(counted)}
          </tspan>
          <tspan dx={8} fontSize={n2(unitSize)} className="fill-ink-muted font-sans">
            {`of ${formatInteger(limit)} bytes`}
          </tspan>
        </text>
        <Label
          x={x0}
          y={258}
          size={12}
          className={size <= limit ? "fill-success" : "fill-danger"}
          opacity={span(p, 0.78, 0.92)}
        >
          {size <= limit
            ? `Fits one transaction, with ${formatInteger(limit - size)} bytes to spare.`
            : `Over the limit by ${formatInteger(size - limit)} bytes.`}
        </Label>
      </Part>
      <Part
        hint="send"
        shown={span(p, 0.86, 1) > 0}
        hit={{ x: x0 + width - 96, y: 212, width: 100, height: 46 }}
      >
        <g opacity={n2(span(p, 0.86, 1))}>
          <path
            d={`M${x0 + width - 92} 226H${x0 + width - 8}M${x0 + width - 16} 220l8 6-8 6`}
            strokeWidth={1.3}
            fill="none"
            className={tone.stroke}
          />
          <Label x={x0 + width} y={252} size={11} anchor="end" className="fill-ink-muted" minor>
            Sent to the program
          </Label>
        </g>
      </Part>
    </HoodSvg>
  );
}

/** The narrowest box, in view-box units, a part of the bar responds in. */
const SEGMENT_HIT = 8;

/** What each part of the transaction is for: the same words for every track and every run. */
const SEGMENT_HINTS: Readonly<Record<TxSegment["key"], { name: string; text: string }>> = {
  signature: {
    name: "Signature",
    text: "The solver's signature. It shows who sent the transaction, and the program takes the solver's wallet from it.",
  },
  header: {
    name: "Header",
    text: "A few bytes that say how many accounts sign and how many are only read.",
  },
  accounts: {
    name: "Account keys",
    text: "The address of every account the transaction touches, such as the bounty and the solver.",
  },
  blockhash: {
    name: "Recent blockhash",
    text: "The hash of a recent block. It makes the transaction expire quickly, so nobody can replay it later.",
  },
  budget: {
    name: "Compute budget",
    text: "Sets how much computing the transaction may use and what fee it offers.",
  },
  instruction: {
    name: "Submit instruction",
    text: "The call to the program: which accounts to use, which proof scheme, and how long the proof is.",
  },
  proof: {
    name: "Proof",
    text: "The proof's bytes. They ride in the same transaction that checks them, records the winner and pays.",
  },
};

function deliveryHints(
  ctx: HoodContext<unknown>,
  segments: readonly TxSegment[],
  limit: number,
): readonly HoodHint[] {
  const overhead = segments.filter((s) => s.key !== "proof").map((s) => s.key);
  return [
    ...segments.map((s) => ({ id: s.key, ...SEGMENT_HINTS[s.key] })),
    {
      id: "overhead",
      name: "Everything but the proof",
      text: "What every transaction carries anyway: a signature, account addresses, a blockhash and the instructions. The proof has to fit beside them.",
      links: overhead,
    },
    {
      id: "limit",
      name: "Transaction limit",
      text: `A transaction holds at most ${formatInteger(limit)} bytes (spec 15.1). The proof and everything else must fit inside.`,
      links: ["total"],
    },
    {
      id: "total",
      name: "Transaction size",
      text: ctx.live?.txBytes
        ? ctx.live.stub
          ? "The size of the simulated transaction with the stub's proof. Both are placeholders."
          : "The size of the transaction that was sent, with the real proof inside."
        : "All the parts added up. The layout is a placeholder: it shows the parts, not their exact sizes.",
      links: ["limit"],
    },
    {
      id: "send",
      name: "Sent to the program",
      text: "One transaction, all or nothing. If the proof fails, nothing is recorded and nobody is paid.",
    },
  ];
}

function deliveryDescribe(ctx: HoodContext<unknown>, proofSize: ProofSizeOf): string {
  const { size, limit, proofBytes } = sizes(ctx, proofSize);
  return `A bar for one transaction, ${formatInteger(limit)} bytes long. It fills with the signature, the account keys, the blockhash and the instructions, then the proof's ${formatInteger(proofBytes)} bytes slide in: ${formatInteger(size)} bytes in all, ${size <= limit ? "so the proof fits one transaction" : "over the limit"}. Then it is sent to the program.`;
}

/** The inline delivery stage, for a track whose proof fits one transaction. */
export function inlineDeliveryStage<D>(proofSize: ProofSizeOf): HoodStage<D> {
  // biome-ignore lint/correctness/noComponentHookFactories: made once per track, at module level, not per render
  function Drawing(props: DrawingProps<unknown>) {
    return <DeliveryDrawing {...props} proofSize={proofSize} />;
  }
  return {
    id: "delivery",
    side: "delivery",
    title: "Inline delivery",
    summary: () =>
      "The proof travels inside one transaction, the same one that checks it and pays the prize. A transaction holds at most 1,232 bytes, and the bar shows how much of that the proof takes.",
    describe: (ctx) => deliveryDescribe(ctx, proofSize),
    facts: (ctx) => {
      const { size, limit, proofBytes } = sizes(ctx, proofSize);
      return [
        { label: "Proof", value: `${formatInteger(proofBytes)} B` },
        {
          label: ctx.live?.txBytes ? "Transaction" : "Transaction, layout",
          value: `${formatInteger(size)} B`,
        },
        { label: "Limit", value: `${formatInteger(limit)} B` },
      ];
    },
    honesty: (ctx) => [
      ...(ctx.live?.txBytes && !ctx.live.stub
        ? []
        : [
            {
              kind: "placeholder" as const,
              text: ctx.live?.txBytes
                ? "sizes of the stub's proof and the simulated transaction"
                : "the transaction's layout, illustrative",
            },
          ]),
      { kind: "estimate", source: "spec 15.1", text: "1,232 bytes per transaction" },
    ],
    labMs: 4_400,
    Drawing,
  };
}
