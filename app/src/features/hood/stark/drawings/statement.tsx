/**
 * The statement (spec 8, 15.3): the givens and the wallet go to the public
 * side and into the transcript first; the solution stays in this browser.
 */

import { shortenAddress } from "../../../../lib/format.ts";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { STARK_TITLES } from "../titles.ts";
import { Lock, MiniBoard } from "./board.tsx";
import { bezierPath, drop, easeInOut, easeOut, n2, span, stagger } from "./geometry.ts";
import {
  Chip,
  DrawPath,
  Eyebrow,
  eventHint,
  Label,
  type RibbonItem,
  ribbonFor,
  STARK,
  StarkSvg,
  TRANSCRIPT_HINT,
  TranscriptRibbon,
  textWidth,
  transcriptHints,
  useText,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

function boardOf(props: StarkDrawingProps) {
  const { run, live } = props;
  if (run) {
    return {
      side: 4,
      givens: run.statement.givens,
      solution: run.statement.solution,
      wallet: run.statement.wallet.address,
    };
  }
  const side = (live?.boxSide ?? 2) ** 2;
  return {
    side,
    givens: live?.givens ? Array.from(live.givens) : null,
    solution: null,
    wallet: live?.wallet ?? null,
  };
}

export function describeStatement(props: StarkDrawingProps): string {
  const b = boardOf(props);
  const given = b.givens ? b.givens.filter((g) => g !== 0).length : null;
  const wallet = b.wallet ? shortenAddress(b.wallet, 4) : "the solver's wallet";
  return `Left, inside this browser, the ${b.side} by ${b.side} solution: the private input, locked, which never leaves. Right, the public inputs: the givens${given === null ? "" : `, ${given} cells`}, and ${wallet}. Both are absorbed into the Fiat–Shamir transcript before anything else, so every challenge depends on them. Only the proof leaves the browser.`;
}

/**
 * The statement's hints: the private solution, the public givens and wallet,
 * the wires that absorb them, the transcript, and the proof that leaves.
 */
function statementHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  const absorbed = {
    "tx-givens": ["givens", "absorb-givens"],
    "tx-wallet": ["wallet", "absorb-wallet"],
  };
  return [
    {
      id: "solution",
      name: "Solution, the private input",
      text: computed
        ? "The filled board the proof is about; it stays in this browser, and the prover sends only the proof."
        : "The filled board the proof is about, its values not shown; it stays in this browser, and only the proof is sent.",
    },
    {
      id: "givens",
      name: "Givens, a public input",
      text: "The puzzle's filled cells, known to the verifier too; the proof shows the solution keeps every one of them.",
      links: ["absorb-givens", "tx-givens"],
    },
    {
      id: "wallet",
      name: "Wallet, a public input",
      text: "The solver's address, which the proof is made for, so the same proof sent from another wallet fails.",
      links: ["absorb-wallet", "tx-wallet"],
    },
    {
      id: "proof",
      name: "Proof π",
      text: "The only thing sent, bound to the public inputs; in the hiding mode it reveals nothing about the solution.",
      links: ["givens", "wallet"],
    },
    ...(ribbon.length > 0
      ? transcriptHints(ribbon, absorbed)
      : [
          TRANSCRIPT_HINT,
          eventHint("tx-start"),
          { ...eventHint("tx-givens"), links: absorbed["tx-givens"] },
          { ...eventHint("tx-wallet"), links: absorbed["tx-wallet"] },
        ]),
  ];
}

/** The ribbon sits under the public side; its chips' centres. */
const RIBBON_X = 180;
const RIBBON_W = X1 - RIBBON_X;
/** The ribbon's chips start after its label. */
const CHIPS_X = RIBBON_X + 52;
const GIVENS_CHIP = CHIPS_X + 68 + 31;
const WALLET_CHIP = CHIPS_X + 136 + 31;
const BOARD = { x: 256, y: 86, size: 80 } as const;
const WALLET = { x: 352, y: 86, w: 104 } as const;

export function StatementDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const mode = run ? "computed" : "drawn";
  const b = boardOf(props);
  const givenIdx: number[] = [];
  b.givens?.forEach((g, i) => {
    if (g) givenIdx.push(i);
  });
  const freeIdx = Array.from({ length: b.side * b.side }, (_, i) => i).filter(
    (i) => !(b.givens?.[i] ?? 0),
  );
  const revealGiven = (i: number) =>
    stagger(p, givenIdx.indexOf(i), Math.max(1, givenIdx.length), 0.02, 0.2);
  const revealFree = (i: number) =>
    stagger(p, freeIdx.indexOf(i), Math.max(1, freeIdx.length), 0.24, 0.48, 0.85);
  const wallet = easeOut(span(p, 0.12, 0.3));
  const lock = span(p, 0.48, 0.58);
  const absorb = span(p, 0.6, 0.82);
  const travel = easeInOut(span(p, 0.84, 1));

  const events = run?.prover?.transcript ?? run?.verification?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 3), (e) => e.index > 0, 1);
  const givensWire = drop(
    [BOARD.x + BOARD.size - 12, BOARD.y + BOARD.size + 2],
    [GIVENS_CHIP, 244],
    0.5,
  );
  const walletWire = drop([WALLET.x + WALLET.w - 24, WALLET.y + 24], [WALLET_CHIP, 244], 0.5);
  // "Private, stays here" follows "Solution" at the size both render, or takes the
  // line under it when the card cannot hold both, and the card grows to hold it.
  const solutionSize = useText(11.5);
  const privateSize = useText(10.5);
  const besideX = X0 + 36 + textWidth("Solution", solutionSize) + 0.6 * solutionSize;
  const beside = besideX + textWidth("Private, stays here", privateSize) <= X0 + 192 - 10;
  const privateX = beside ? besideX : X0 + 36;
  const privateY = beside ? 196 : 196 + privateSize * 1.3;
  const cardBottom = beside ? 208 : privateY + 12;
  const piY = cardBottom + travel * (252 - cardBottom);

  const privateNode = (
    <g>
      {/* This browser: the private side. */}
      <Part tags={["solution"]}>
        <rect
          x={X0}
          y={36}
          width={192}
          height={n2(cardBottom - 36)}
          rx={14}
          strokeWidth={1}
          strokeDasharray="4 4"
          className="fill-sunken stroke-line-strong"
        />
      </Part>
      <Eyebrow x={X0 + 16} y={56}>
        This browser
      </Eyebrow>
      <Part hint="solution">
        <MiniBoard
          x={X0 + 40}
          y={66}
          size={112}
          side={b.side}
          cells={b.solution}
          givens={b.givens}
          valueClass={STARK.fill}
          reveal={(i) => ((b.givens?.[i] ?? 0) ? revealGiven(i) : revealFree(i))}
          dots={!b.solution}
        />
        <g opacity={n2(lock)}>
          <Lock x={X0 + 16} y={184} className={STARK.stroke} />
          <Label x={X0 + 36} y={196} size={11.5} className="fill-ink">
            Solution
          </Label>
          <Label x={privateX} y={privateY} size={10.5} className="fill-ink-faint">
            Private, stays here
          </Label>
        </g>
      </Part>
      {/* Only the proof will leave. */}
      {travel > 0 ? (
        <Part hint="proof">
          <path
            d={`M${X0 + 96} ${n2(cardBottom)}V${n2(piY)}`}
            strokeWidth={1}
            strokeDasharray="2 3"
            className="stroke-line-strong"
          />
          <g transform={`translate(${X0 + 96} ${n2(piY)})`} opacity={n2(Math.min(1, travel * 3))}>
            <rect x={-18} y={-10} width={36} height={20} rx={6} className={STARK.fill} />
            <Label
              x={0}
              y={4.3}
              size={12}
              anchor="middle"
              className="fill-canvas"
              mono
              weight="medium"
            >
              π
            </Label>
          </g>
        </Part>
      ) : null}
      <Part hint="proof" shown={span(p, 0.92, 1) > 0}>
        <Label
          x={X0 + 96}
          y={286}
          size={10.5}
          anchor="middle"
          className="fill-ink-muted"
          opacity={span(p, 0.92, 1)}
        >
          Only the proof leaves
        </Label>
      </Part>
    </g>
  );

  const publicNode = (
    <g>
      {/* The public side. */}
      <Eyebrow x={BOARD.x} y={56} opacity={span(p, 0, 0.08)}>
        Public inputs
      </Eyebrow>
      <Part hint="givens" shown={span(p, 0, 0.1) > 0}>
        <Label x={BOARD.x} y={78} size={11.5} className="fill-ink" opacity={span(p, 0.02, 0.12)}>
          Givens
        </Label>
        <Label
          x={BOARD.x}
          y={BOARD.y + BOARD.size + 14}
          size={9.5}
          className="fill-ink-faint"
          opacity={span(p, 0.08, 0.2)}
        >
          {b.givens ? `${givenIdx.length} cells` : `${b.side}×${b.side}`}
        </Label>
        <MiniBoard
          x={BOARD.x}
          y={BOARD.y}
          size={BOARD.size}
          side={b.side}
          cells={b.givens}
          givens={b.givens}
          reveal={revealGiven}
          lines={span(p, 0, 0.1)}
        />
      </Part>
      <Part hint="wallet" shown={wallet > 0}>
        <g
          opacity={wallet < 1 ? n2(wallet) : undefined}
          transform={`translate(${n2((1 - wallet) * 10)} 0)`}
        >
          <Label x={WALLET.x} y={78} size={11.5} className="fill-ink">
            Wallet
          </Label>
          <Chip x={WALLET.x} y={WALLET.y} w={WALLET.w} h={22} size={10}>
            {b.wallet ? shortenAddress(b.wallet, 5) : "Solver's wallet"}
          </Chip>
          <Label x={WALLET.x} y={WALLET.y + 40} size={10} className="fill-ink-faint">
            The proof is
          </Label>
          <Label x={WALLET.x} y={WALLET.y + 53} size={10} className="fill-ink-faint">
            made for it
          </Label>
        </g>
      </Part>
    </g>
  );

  const wires = (
    <g>
      {/* Public inputs absorbed first. */}
      <Part tags={["absorb-givens"]}>
        <DrawPath
          d={bezierPath(givensWire)}
          t={absorb * 1.4}
          strokeWidth={0.9}
          className="stroke-line-strong"
        />
      </Part>
      <Part tags={["absorb-wallet"]}>
        <DrawPath
          d={bezierPath(walletWire)}
          t={absorb * 1.4 - 0.2}
          strokeWidth={0.9}
          className="stroke-line-strong"
        />
      </Part>
    </g>
  );

  const ribbonNode =
    ribbon.length > 0 ? (
      <TranscriptRibbon
        items={ribbon}
        y={268}
        t={span(absorb, 0.45, 1)}
        x={RIBBON_X}
        width={RIBBON_W}
      />
    ) : (
      <SchematicRibbon y={268} t={span(absorb, 0.45, 1)} />
    );

  return (
    <StarkSvg
      stage="statement"
      status={frame.status}
      title={STARK_TITLES.statement}
      desc={describeStatement(props)}
      mode={mode}
      hints={statementHints(run !== null, ribbon)}
      panels={[
        { key: "private", box: [16, 30, 224, 294], node: privateNode },
        { key: "public", box: [248, 44, 464, 188], node: publicNode },
        { key: "ribbon", box: [176, 238, 464, 294], node: ribbonNode },
      ]}
    >
      {privateNode}
      {publicNode}
      {wires}
      {ribbonNode}
    </StarkSvg>
  );
}

/** The first transcript chips, without values: for a live run. */
function SchematicRibbon({ y, t }: { y: number; t: number }) {
  return (
    <g>
      <Part
        hint="transcript"
        hit={{ x: RIBBON_X, y: y - 6, width: CHIPS_X - RIBBON_X, height: 12 }}
      >
        <path d={`M${CHIPS_X - 6} ${y}H${X1}`} strokeWidth={1} className="stroke-line-strong" />
        <Label x={RIBBON_X} y={y + 3} size={9} className="fill-ink-faint">
          Transcript
        </Label>
      </Part>
      {["Start", "Givens", "Wallet"].map((w, k) => (
        <Chip
          key={w}
          hint={`tx-${w.toLowerCase()}`}
          x={CHIPS_X + k * 68}
          y={y - 22}
          w={62}
          h={17}
          size={9}
          opacity={k === 0 ? 0.45 : span(t, (k - 1) / 2, k / 2)}
          box="fill-surface stroke-line-strong"
          text="fill-ink-muted"
        >
          {w}
        </Chip>
      ))}
    </g>
  );
}
