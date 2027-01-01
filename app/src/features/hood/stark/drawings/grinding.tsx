/**
 * Grinding: the prover tries nonces until SHA-256 of the transcript state and
 * the nonce starts with 8 zero bits. Work that is cheap once and costly to
 * repeat for every forged attempt.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { STARK_TITLES } from "../titles.ts";
import type { GrindingAttempt } from "../types.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { easeOut, n2, span } from "./geometry.ts";
import {
  CheckMark,
  Chip,
  Eyebrow,
  Label,
  modeFor,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  shortHex,
  transcriptHints,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const ROWS = 8;
const ROW0 = 84;
const PITCH = 17;
const BITS_X = 84;
const BIT = 8;
const BITS = 16;

const bitsOf = (hex: string): number[] =>
  hex
    .slice(0, BITS / 4)
    .split("")
    .flatMap((h) => {
      const v = Number.parseInt(h, 16);
      return [3, 2, 1, 0].map((s) => (v >> s) & 1);
    });

/** A fixed list of attempts for a drawing without values. */
const SCHEMATIC: readonly GrindingAttempt[] = Array.from({ length: 12 }, (_, nonce) => ({
  nonce,
  hashPrefix:
    nonce === 11
      ? "00a7c3e1"
      : `${
          ["9f31", "6e02", "c4a8", "1b7d", "e590", "3a2c", "80f4", "5d1e", "f27b", "2c96", "71e3"][
            nonce
          ]
        }0000`,
  zeroBits: nonce === 11 ? 8 : 0,
}));

export function describeGrinding(props: StarkDrawingProps): string {
  const g = props.run?.prover?.grinding;
  if (!g) {
    if (props.run) return "Not reached: the browser stopped at the trace.";
    return "The prover tries nonces until the hash of the transcript state and the nonce starts with enough zero bits. Drawn, not computed.";
  }
  return `The prover hashes the transcript state ${shortHex(g.state)} with nonce 0, 1, 2 and on, until SHA-256 starts with ${g.bits} zero bits. Nonce ${g.nonce} is the first that does, after ${g.attempts} attempts, about 2 to the ${g.bits}, ${2 ** g.bits}, expected: its hash begins ${g.hash.slice(0, 8)}. The verifier checks it with one hash; a forger must redo the work for every attempt. The nonce is absorbed into the transcript before the query positions are drawn.`;
}

/** The grinding hints: the hash, the zero-bit target, the attempts, their count and the nonce found. */
function grindingHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  return [
    {
      id: "hash",
      name: "Grinding hash",
      text: "SHA-256 of the transcript state, a grinding tag and a nonce. The transcript state ties the work to this one proof.",
    },
    {
      id: "target",
      name: "Zero-bit target",
      text: "The hash must start with this many zero bits. Each extra bit doubles the cost of retrying for lucky queries.",
      links: ["attempts"],
    },
    {
      id: "attempts",
      name: "Nonces tried",
      text: computed
        ? "Each row is one nonce tried, computed with toy parameters. Its leading zero bits are coloured, and most rows miss the target."
        : "Each row is one nonce tried, with its leading zero bits coloured. Drawn, not computed.",
      links: ["target"],
    },
    ...(computed
      ? [
          {
            id: "count",
            name: "Attempts",
            text: "How many nonces the browser hashed. On average it takes about 2 to the power of the required bits.",
          },
          {
            id: "nonce",
            name: "Nonce found",
            text: "The first nonce whose hash meets the target. The program checks it with one hash and then hashes it into the transcript.",
            links: ["tx-grind", "tx-nonce"],
          },
        ]
      : []),
    ...transcriptHints(ribbon, { "tx-grind": ["nonce"], "tx-nonce": ["nonce"] }),
  ];
}

export function GrindingDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const ribbonFrame = useRibbonFrame();
  const g = run?.prover?.grinding ?? null;
  const mode = modeFor(run, g !== null);
  const tried = g?.tried ?? SCHEMATIC;
  const bits = g?.bits ?? 8;
  const last = tried.length - 1;
  const search = span(p, 0.08, 0.84);
  const current = Math.min(last, Math.floor(search * last + 1e-9));
  const found = search >= 1;
  const win = easeOut(span(p, 0.84, 0.92));
  const first = Math.max(0, current - ROWS + 1);
  const rows = tried.slice(first, current + 1);
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 20), (e) => e.index === 18 || e.index === 19, 2);

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        {run ? `Grinding · ${bits} leading zero bits` : "Grinding · leading zero bits"}
      </Eyebrow>
      <Part hint="hash" shown={span(p, 0, 0.08) > 0}>
        <Label x={X0} y={48} size={9.5} className="fill-ink-muted" mono opacity={span(p, 0, 0.08)}>
          {`SHA-256(state ‖ 0x02 ‖ nonce)${g ? ` · state ${shortHex(g.state, 4, 4)}` : ""}`}
        </Label>
      </Part>
    </g>
  );

  const table = (
    <g>
      {/* Column heads and the zero-bit target. */}
      <g opacity={n2(span(p, 0.02, 0.1))}>
        <Part tags={["attempts"]}>
          <Label x={BITS_X - 14} y={70} size={9} anchor="end" className="fill-ink-faint">
            Nonce
          </Label>
          <Label
            x={BITS_X + bits * BIT + 4 + (BITS - bits) * BIT * 0.5}
            y={70}
            size={9}
            anchor="middle"
            className="fill-ink-faint"
          >
            Any
          </Label>
        </Part>
        <Part
          hint="target"
          shown={span(p, 0.02, 0.1) > 0}
          hit={{ x: BITS_X - 3, y: 60, width: bits * BIT + 4, height: 13 }}
        >
          <rect
            x={BITS_X - 3}
            y={74}
            width={bits * BIT + 4}
            height={ROWS * PITCH - 2}
            rx={4}
            fill="none"
            strokeWidth={0.8}
            strokeDasharray="2 3"
            className={STARK.stroke}
          />
          <Label
            x={BITS_X + (bits * BIT) / 2}
            y={70}
            size={9}
            anchor="middle"
            className={STARK.fill}
          >
            {`First ${bits} bits: 0`}
          </Label>
        </Part>
        <Part tags={["attempts"]}>
          <Label x={BITS_X + BITS * BIT + 12} y={70} size={9} className="fill-ink-faint">
            Hash starts
          </Label>
        </Part>
      </g>
      <Part hint="attempts">
        {rows.map((a, k) => {
          const y = ROW0 + (k + (ROWS - rows.length)) * PITCH;
          const isCurrent = a.nonce === tried[current]?.nonce;
          const winner = found && isCurrent;
          const b = bitsOf(a.hashPrefix);
          const zeros = b.indexOf(1);
          const lead = zeros < 0 ? BITS : zeros;
          return (
            <g key={a.nonce} opacity={isCurrent ? undefined : n2(0.35 + (0.4 * (k + 1)) / ROWS)}>
              {winner ? (
                <rect
                  x={X0}
                  y={y - 11}
                  width={X1 - X0 - 120}
                  height={15}
                  rx={3}
                  className="fill-success-soft"
                  opacity={n2(win)}
                />
              ) : null}
              <Label
                x={BITS_X - 14}
                y={y}
                size={10}
                anchor="end"
                className={winner ? "fill-ink" : "fill-ink-muted"}
                mono
              >
                {String(a.nonce)}
              </Label>
              {b.map((bit, j) => (
                <rect
                  // biome-ignore lint/suspicious/noArrayIndexKey: bits are positional
                  key={j}
                  x={BITS_X + j * BIT}
                  y={y - 8}
                  width={BIT - 2}
                  height={9}
                  rx={1.5}
                  className={
                    bit === 0 ? (j < lead && j < bits ? STARK.fill : "fill-line") : "fill-ink-faint"
                  }
                  opacity={bit === 0 && !(j < lead && j < bits) ? 0.9 : undefined}
                />
              ))}
              <Label
                x={BITS_X + BITS * BIT + 12}
                y={y}
                size={10}
                className={winner ? "fill-ink" : "fill-ink-muted"}
                mono
              >
                {a.hashPrefix}…
              </Label>
              <Label x={BITS_X + BITS * BIT + 82} y={y} size={9} className="fill-ink-faint" mono>
                {`${Math.min(lead, a.zeroBits)} zero`}
              </Label>
            </g>
          );
        })}
      </Part>
    </g>
  );

  const count = (
    <g>
      {/* The count, and the nonce found. */}
      {g ? (
        <Part hint="count" shown={span(p, 0.06, 0.14) > 0}>
          <g opacity={n2(span(p, 0.06, 0.14))}>
            <Label x={X1} y={104} size={28} anchor="end" className="fill-ink" mono weight="light">
              {String(current + 1)}
            </Label>
            <Label x={X1} y={122} size={9.5} anchor="end" className="fill-ink-faint">
              {current === 0 ? "attempt" : "attempts"}
            </Label>
            <Label x={X1} y={138} size={9.5} anchor="end" className="fill-ink-faint">
              {`About ${2 ** bits} expected`}
            </Label>
          </g>
        </Part>
      ) : null}
      {win > 0 && g ? (
        <Part hint="nonce">
          <g opacity={win < 1 ? n2(win) : undefined}>
            <Chip x={X1 - 96} y={160} w={96} h={20} size={10} box={`${STARK.soft} ${STARK.stroke}`}>
              {`Nonce ${g.nonce}`}
            </Chip>
            <CheckMark x={X1 - 108} y={170} s={10} t={win} className="stroke-success" />
            <Label x={X1} y={198} size={9.5} anchor="end" className="fill-ink-faint">
              The program checks it
            </Label>
            <Label x={X1} y={211} size={9.5} anchor="end" className="fill-ink-faint">
              with one hash
            </Label>
          </g>
        </Part>
      ) : null}
    </g>
  );

  const ribbonNode = (
    <RibbonRow
      items={ribbon}
      t={p}
      at={[0.02, 0.92]}
      drawn={mode === "drawn" ? "The tries are drawn, not computed." : null}
    />
  );

  return (
    <StarkSvg
      stage="grinding"
      status={frame.status}
      title={STARK_TITLES.grinding}
      desc={describeGrinding(props)}
      mode={mode}
      hints={grindingHints(g !== null, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 320, 54], node: head },
        { key: "table", box: [16, 58, 340, 210], node: table },
        ...(g ? [{ key: "count", box: [350, 72, 462, 216] as const, node: count }] : []),
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {table}
      {count}
      {ribbonNode}
    </StarkSvg>
  );
}
