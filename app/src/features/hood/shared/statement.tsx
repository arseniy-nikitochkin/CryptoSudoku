/**
 * The statement (spec 8, 15.3), shared by every track: the givens and the
 * wallet are public inputs, the solution is the private input. The solution
 * stays in the browser; only the proof leaves it.
 */

import { shortenAddress } from "../../../lib/format.ts";
import {
  bezier,
  bezierPath,
  easeInOut,
  easeOut,
  lerp,
  n2,
  type Pt,
  span,
  stagger,
} from "../draw/geometry.ts";
import { type HoodHint, Part } from "../draw/hints.tsx";
import { Board, Chip, DrawPath, Eyebrow, HoodSvg, Label, TONE, useHoodView } from "../draw/svg.tsx";
import type { DrawingProps, HoodContext, HoodStage } from "../model.ts";

function walletWord(ctx: HoodContext<unknown>): string {
  return ctx.mode === "live" ? "your wallet" : "the sample wallet";
}

function givenCount(ctx: HoodContext<unknown>): number {
  return ctx.input.givens.reduce((n, g) => n + (g ? 1 : 0), 0);
}

const PATH: readonly [Pt, Pt, Pt, Pt] = [
  [190, 252],
  [262, 252],
  [330, 282],
  [446, 282],
];

function StatementDrawing({ ctx, frame }: DrawingProps<unknown>) {
  const p = frame.progress;
  const { givens, solution, prover } = ctx.input;
  const tone = TONE[ctx.system];
  const g = givenCount(ctx);
  let order = 0;
  const givenAt = new Map<number, number>();
  givens.forEach((v, i) => {
    if (v) givenAt.set(i, order++);
  });
  const nonGivens = solution.length - g;
  let k = 0;
  const solvedAt = new Map<number, number>();
  solution.forEach((_, i) => {
    if (!givens[i]) solvedAt.set(i, k++);
  });
  const revealGiven = (i: number) => stagger(p, givenAt.get(i) ?? 0, Math.max(1, g), 0.02, 0.26);
  const wallet = easeOut(span(p, 0.16, 0.34));
  const lock = span(p, 0.6, 0.72);
  const travel = easeInOut(span(p, 0.74, 0.97));
  const at = bezier(...PATH, travel);
  const { narrow } = useHoodView();
  const browser = (
    <g>
      {/* This browser: the private side. */}
      <Part hint="browser">
        <rect
          x={14}
          y={30}
          width={238}
          height={244}
          rx={16}
          strokeWidth={1}
          strokeDasharray="4 4"
          className="fill-sunken stroke-line-strong"
        />
        <Eyebrow x={32} y={54}>
          This browser
        </Eyebrow>
      </Part>
      <Part hint="solution" hit={{ x: 58, y: 70, width: 140, height: 140 }}>
        <Board
          x={58}
          y={70}
          size={140}
          cells={solution}
          givens={givens}
          valueClass={tone.fill}
          reveal={(i) =>
            givens[i]
              ? revealGiven(i)
              : stagger(p, solvedAt.get(i) ?? 0, Math.max(1, nonGivens), 0.3, 0.62)
          }
        />
      </Part>
      <Part hint="solution" shown={lock > 0}>
        <g opacity={n2(lock)}>
          <Lock x={62} y={226} className={tone.stroke} />
          <Label x={82} y={238} size={12} className="fill-ink">
            Solution
          </Label>
          <Label x={narrow ? 62 : 136} y={narrow ? 258 : 238} size={11} className="fill-ink-faint">
            Private input
          </Label>
        </g>
      </Part>
    </g>
  );
  const token = (x: number, y: number) => (
    <g transform={`translate(${n2(x)} ${n2(y)})`}>
      <rect x={-22} y={-11} width={44} height={22} rx={6} className={tone.fill} />
      <Label x={0} y={4} size={12} anchor="middle" className="fill-canvas font-medium" mono>
        π
      </Label>
    </g>
  );
  const publicSide = (
    <g>
      <Part hint="public" shown={p > 0}>
        <Eyebrow x={290} y={54} opacity={span(p, 0, 0.08)}>
          Public inputs
        </Eyebrow>
      </Part>
      <Part hint="givens" shown={p > 0} hit={{ x: 292, y: 70, width: 100, height: 100 }}>
        <Board
          x={292}
          y={70}
          size={100}
          cells={givens}
          givens={givens}
          reveal={revealGiven}
          lines={span(p, 0, 0.12)}
        />
        <Label x={404} y={88} size={12} className="fill-ink" opacity={span(p, 0.1, 0.26)}>
          Givens
        </Label>
        <Label
          x={404}
          y={104}
          size={11}
          className="fill-ink-faint"
          opacity={span(p, 0.1, 0.26)}
          mono
        >
          {g} cells
        </Label>
      </Part>
      <Part hint="wallet" shown={wallet > 0}>
        <g transform={`translate(${n2((1 - wallet) * 12)} 0)`}>
          <Chip
            x={290}
            y={190}
            w={170}
            h={26}
            opacity={wallet}
            box="fill-surface stroke-line-strong"
          >
            {shortenAddress(prover, 6)}
          </Chip>
          <Label x={292} y={232} size={11} className="fill-ink-faint" opacity={wallet}>
            {narrow ? "Bound to the proof" : "Wallet: bound to the proof"}
          </Label>
        </g>
      </Part>
      {narrow && travel > 0 ? (
        <Part hint="proof">
          <g opacity={n2(travel)}>
            {token(lerp(270, 314, travel), 262)}
            <Label x={344} y={266} size={11} className="fill-ink-muted">
              Only the proof leaves
            </Label>
          </g>
        </Part>
      ) : null}
    </g>
  );
  return (
    <HoodSvg
      title="The statement"
      desc={statementDescribe(ctx)}
      hints={statementHints(ctx)}
      panels={[
        { key: "browser", box: [8, 24, 258, 280], node: browser, maxScale: 1.15 },
        { key: "public", box: [282, 40, 470, 278], node: publicSide, maxScale: 1.3 },
      ]}
    >
      {browser}
      {publicSide}
      {/* Only the proof leaves. */}
      <Part
        hint="proof"
        shown={span(p, 0.7, 0.8) > 0}
        hit={{ x: 186, y: 242, width: 266, height: 48 }}
      >
        <DrawPath
          d={bezierPath(PATH)}
          t={span(p, 0.7, 0.8)}
          dashed
          className="stroke-line-strong"
        />
        {travel > 0 ? token(at[0], at[1]) : null}
        <Label
          x={446}
          y={266}
          size={11}
          anchor="end"
          className="fill-ink-muted"
          opacity={span(p, 0.84, 1)}
        >
          Only the proof leaves
        </Label>
      </Part>
    </HoodSvg>
  );
}

/** A small padlock. */
function Lock({ x, y, className }: { x: number; y: number; className: string }) {
  return (
    <g transform={`translate(${x} ${y})`} fill="none" strokeWidth={1.3} className={className}>
      <rect x={0.5} y={6} width={13} height={9.5} rx={2} />
      <path d="M3.5 6V4a3.5 3.5 0 0 1 7 0v2" />
    </g>
  );
}

/** The parts of the statement that respond to the pointer, for every track that draws it. */
function statementHints(ctx: HoodContext<unknown>): readonly HoodHint[] {
  return [
    {
      id: "browser",
      name: "This browser",
      text: "The solution and the work on it stay inside this frame, on this device. Only the finished proof leaves it.",
      links: ["solution"],
    },
    {
      id: "solution",
      name: "Solution",
      text: "The filled-in board. It is the secret: the proof is built from it, but it never leaves this browser.",
    },
    {
      id: "public",
      name: "Public inputs",
      text: "What everyone can see: the givens and the wallet. The program fills these in itself, so a proof cannot lie about them.",
      links: ["givens", "wallet"],
    },
    {
      id: "givens",
      name: "Givens",
      text: "The numbers the puzzle starts with. The program reads them from the bounty, and the solution must match every one.",
      links: ["solution"],
    },
    {
      id: "wallet",
      name: ctx.mode === "live" ? "Your wallet" : "Sample wallet",
      text: "The address the proof is made for. The program takes it from whoever signs the transaction, so a copied proof pays no one else.",
    },
    {
      id: "proof",
      name: "Proof π",
      text: "The only thing that is sent. The program can check it, but it reveals nothing about the solution.",
      links: ["givens", "wallet"],
    },
  ];
}

function statementDescribe(ctx: HoodContext<unknown>): string {
  const n = ctx.input.boxSide * ctx.input.boxSide;
  return `On the left, inside this browser, the ${n} by ${n} solution: the private input, which never leaves this browser. On the right, the public inputs: the givens, ${givenCount(ctx)} cells, and ${walletWord(ctx)}, ${shortenAddress(ctx.input.prover, 4)}. A proof, marked π, leaves the browser for the program; the solution does not.`;
}

/** The statement stage, shared by every track. */
export function statementStage<D>(): HoodStage<D> {
  return {
    id: "statement",
    side: "statement",
    title: "The statement",
    summary: (ctx) =>
      `The claim to prove: “I know a solution to this puzzle, and this proof is for this wallet.” The givens (the numbers the puzzle starts with) and ${walletWord(ctx)} are the public inputs: anyone may see them. The solution is the private input. It stays in this browser, and only the proof is sent.`,
    describe: statementDescribe,
    facts: (ctx) => [
      { label: "Public", value: `${givenCount(ctx)} givens, 1 wallet` },
      { label: "Private", value: `${ctx.input.solution.length} cells` },
    ],
    honesty: () => [],
    labMs: 4_600,
    Drawing: StatementDrawing,
  };
}
