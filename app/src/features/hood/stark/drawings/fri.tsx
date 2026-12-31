/**
 * FRI: D's 64 values are folded in half four times. Each round is committed,
 * a challenge β comes out of the transcript, and every pair (f(x), f(−x))
 * folds into one value of the next round. The last layer must be constant.
 */

import { type HoodHint, Part } from "../../draw/hints.tsx";
import { FINAL_LAYER_SIZE, FRI_ROUNDS, LDE_SIZE } from "../params.ts";
import { STARK_TITLES } from "../titles.ts";
import { RibbonRow, useRibbonFrame } from "./commitment.tsx";
import { countIn, easeInOut, easeOut, lerp, n2, span } from "./geometry.ts";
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
  share,
  shortHex,
  transcriptHints,
  useNarrow,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const PITCH = 4.8;
const BAR_W = 3.2;
const BAR_H = 20;
const LABEL_Y0 = 64;
const ROW_GAP = 42;
const ROOT_X = 336;
const BETA_X = 410;
const SUB = ["₀", "₁", "₂", "₃"];

const labelY = (k: number) => LABEL_Y0 + k * ROW_GAP;
const baseY = (k: number) => labelY(k) + 26;
const roundStart = (k: number) => 0.08 + 0.2 * k;

const schematic = (n: number, seed: number) =>
  Array.from({ length: n }, (_, j) => 40 + ((j * 71 + seed * 37) % 180));

export function describeFri(props: StarkDrawingProps): string {
  const fri = props.run?.prover?.fri;
  if (!fri) {
    if (props.run) return "Not reached: the browser stopped at the trace.";
    return "FRI folds the combined polynomial's values in half round after round, each round committed and folded with a challenge from the transcript, until a constant is left. Drawn, not computed.";
  }
  const rounds = fri.rounds
    .map(
      (r) =>
        `round ${r.index}: ${r.domain.size} values of degree ${r.degree}, below ${r.degreeBound}, committed under ${shortHex(r.tree.root)}, folded with β${SUB[r.index]} = ${r.beta}`,
    )
    .join("; ");
  return `Each round pairs f(x) with f(−x) and folds them: ${fri.formula}. ${rounds}. The final layer is ${fri.final.values.join(", ")}: the constant ${fri.final.constant}, degree ${fri.final.degree}. Folding halves the degree each round, so only a low-degree D ends as a constant.`;
}

/** The layer a round folds into: the next round, or the final layer after the last. */
const nextLayer = (k: number) => (k + 1 < FRI_ROUNDS ? `round-${k + 1}` : "final");

/** FRI's hints: the folding rule, each round with its root and β, and the final layer. */
function friHints(computed: boolean, ribbon: readonly RibbonItem[]): HoodHint[] {
  const rounds = [0, 1, 2, 3].flatMap((k): HoodHint[] => [
    {
      id: `round-${k}`,
      name: `Round ${k}`,
      text:
        k === 0
          ? "D's values at the extended points. This is FRI's first layer, folded into the next round with β₀."
          : `The fold of round ${k - 1}: half as many values, from a curve of half the degree.`,
      links: [`root-${k}`, `beta-${k}`, nextLayer(k)],
    },
    {
      id: `root-${k}`,
      name: `Round ${k} root`,
      text: "A Merkle root over this round's values. It is committed before β is drawn, so the browser cannot fold to suit it.",
      links: [`round-${k}`, `tx-fri-root-${k}`],
    },
    {
      id: `beta-${k}`,
      name: `Challenge β${SUB[k]}`,
      text: "Drawn from the transcript after the round's root. It folds each pair (f(x), f(−x)) into one value of the next layer.",
      links: [`round-${k}`, nextLayer(k), `tx-beta-${k}`],
    },
  ]);
  return [
    {
      id: "rule",
      name: "Folding rule",
      text: "The values at x and −x are merged, with β, into one value at x². The new curve has half the degree.",
    },
    ...rounds,
    {
      id: "final",
      name: "Final layer",
      text: computed
        ? "The last values, sent whole. With toy parameters they are one constant, and only a D of low degree folds down to one."
        : "The last values, sent whole. Only a D of low degree folds down to a constant.",
      links: [`round-${FRI_ROUNDS - 1}`],
    },
    ...transcriptHints(
      ribbon,
      Object.fromEntries([
        ...[0, 1, 2, 3].flatMap((k) => [
          [`tx-fri-root-${k}`, [`root-${k}`]],
          [`tx-beta-${k}`, [`beta-${k}`]],
        ]),
        ["tx-final", ["final"]],
      ]),
    ),
  ];
}

export function FriDrawing(props: StarkDrawingProps) {
  const { run, frame } = props;
  const p = shownProgress(props);
  const ribbonFrame = useRibbonFrame();
  const fri = run?.prover?.fri ?? null;
  const mode = modeFor(run, fri !== null);
  const layers: readonly (readonly number[])[] = fri
    ? [...fri.rounds.map((r) => r.values), fri.final.values]
    : [0, 1, 2, 3, 4].map((k) => schematic(LDE_SIZE >> k, k));
  const events = run?.prover?.transcript ?? [];
  const ribbon = ribbonFor(events.slice(0, 18), (e) => e.index >= 9 && e.index <= 17, 1);
  const at = [0, 1, 2, 3].flatMap((k) => [roundStart(k), roundStart(k) + 0.03]).concat([0.9]);
  const final = layers[FRI_ROUNDS] ?? [];
  const finalT = span(p, roundStart(3) + 0.13, roundStart(3) + 0.2);
  const narrow = useNarrow();

  const head = (
    <g>
      <Eyebrow x={X0} y={30}>
        {fri
          ? `FRI · fold ${[0, 1, 2, 3, 4].map((k) => LDE_SIZE >> k).join(" → ")}`
          : "FRI · folding, round by round"}
      </Eyebrow>
      <Part hint="rule" shown={span(p, 0, 0.06) > 0}>
        <Label x={X0} y={46} size={9} className="fill-ink-muted" mono opacity={span(p, 0, 0.06)}>
          f′(x²) = (f(x) + f(−x))/2 + β·(f(x) − f(−x))/(2x)
        </Label>
      </Part>
    </g>
  );

  const rounds = [0, 1, 2, 3].map((k) => {
    const values = layers[k] ?? [];
    const n = values.length;
    const appear =
      k === 0 ? span(p, 0, 0.08) : span(p, roundStart(k - 1) + 0.13, roundStart(k - 1) + 0.2);
    const shown = countIn(appear, n, 0, 1);
    const root = easeOut(span(p, roundStart(k), roundStart(k) + 0.03));
    const beta = easeOut(span(p, roundStart(k) + 0.03, roundStart(k) + 0.06));
    const fold = span(p, roundStart(k) + 0.06, roundStart(k) + 0.2);
    const slide = easeInOut(span(fold, 0, 0.5));
    const ghost = slide > 0 && fold < 1 ? 1 - span(fold, 0.6, 1) : 0;
    const round = fri?.rounds[k];
    const base = baseY(k);
    // Narrow: the root and β go on a line under the bars.
    const chipY = narrow ? base + 6 : base - 18;
    const rootX = narrow ? X0 : ROOT_X;
    const betaX = narrow ? X0 + 76 : BETA_X;
    return (
      <g key={`r${n}`}>
        <Part hint={`round-${k}`} shown={appear > 0}>
          <Label
            x={X0}
            y={labelY(k)}
            size={9.5}
            className="fill-ink-muted"
            opacity={span(appear, 0, 0.3)}
          >
            {round
              ? `Round ${k} · ${n} values · degree ${round.degree} < ${round.degreeBound}`
              : `Round ${k}`}
          </Label>
          <path
            d={`M${X0} ${base}H${n2(X0 + n * PITCH)}`}
            strokeWidth={0.7}
            className="stroke-line"
            opacity={n2(span(appear, 0, 0.2))}
          />
          {values.map((v, j) => {
            if (j >= shown) return null;
            const h = Math.max(1, share(v) * BAR_H);
            return (
              <rect
                // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
                key={`b${j}`}
                x={n2(X0 + j * PITCH)}
                y={n2(base - h)}
                width={BAR_W}
                height={n2(h)}
                rx={0.8}
                className={fri ? STARK.fill : "fill-line-strong"}
              />
            );
          })}
        </Part>
        <Part tags={[`round-${k}`, nextLayer(k)]}>
          {ghost > 0
            ? values.slice(n / 2).map((v, j) => {
                const h = Math.max(1, share(v) * BAR_H);
                const x = lerp(X0 + (j + n / 2) * PITCH, X0 + j * PITCH + 1.6, slide);
                return (
                  <rect
                    // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
                    key={`g${j}`}
                    x={n2(x)}
                    y={n2(base - h + slide * 4)}
                    width={BAR_W}
                    height={n2(h)}
                    rx={0.8}
                    opacity={n2(0.7 * ghost)}
                    className="fill-ink-muted"
                  />
                );
              })
            : null}
          {ghost > 0 ? (
            <Label
              x={narrow ? X0 + 132 : k === 0 ? ROOT_X - 8 : X0 + n * PITCH + 10}
              y={narrow ? base + 17 : k === 0 ? labelY(0) : base - 6}
              size={9}
              anchor={!narrow && k === 0 ? "end" : "start"}
              className="fill-ink-muted"
              opacity={ghost}
              mono
            >
              {`Pairs fold with β${SUB[k]}`}
            </Label>
          ) : null}
        </Part>
        {root > 0 ? (
          <Chip
            hint={`root-${k}`}
            x={rootX}
            y={chipY}
            w={70}
            h={15}
            size={8.5}
            opacity={root}
            box="fill-surface stroke-line-strong"
            text="fill-ink-muted"
          >
            {round ? shortHex(round.tree.root, 4, 4) : "root"}
          </Chip>
        ) : null}
        {beta > 0 ? (
          <Chip
            hint={`beta-${k}`}
            x={betaX}
            y={chipY}
            w={46}
            h={15}
            size={8.5}
            opacity={beta}
            box={`${STARK.fill} ${STARK.stroke}`}
            text="fill-canvas"
          >
            {round ? `β${SUB[k]}=${round.beta}` : `β${SUB[k]}`}
          </Chip>
        ) : null}
      </g>
    );
  });

  const finalNode = (
    <Part hint="final" shown={finalT > 0}>
      {/* The final layer: four values, one constant. */}
      <Label
        x={X0}
        y={labelY(4) - 6}
        size={9.5}
        className="fill-ink-muted"
        opacity={span(finalT, 0, 0.3)}
      >
        {fri ? `Final layer · ${FINAL_LAYER_SIZE} values` : "Final layer"}
      </Label>
      {final.map((v, j) => (
        <Chip
          // biome-ignore lint/suspicious/noArrayIndexKey: positional marks of a fixed drawing
          key={`f${j}`}
          x={X0 + j * 38}
          y={labelY(4)}
          w={34}
          h={16}
          size={9.5}
          opacity={easeOut(span(finalT, j * 0.2, j * 0.2 + 0.4))}
          box={fri ? `${STARK.soft} ${STARK.stroke}` : "fill-surface stroke-line-strong"}
        >
          {fri ? String(v) : "·"}
        </Chip>
      ))}
      {fri ? (
        <g opacity={n2(span(p, 0.92, 1))}>
          <CheckMark
            x={X0 + 164}
            y={labelY(4) + 8}
            s={10}
            t={span(p, 0.92, 0.98)}
            className="stroke-success"
          />
          <Label x={X0 + 176} y={labelY(4) + 11.5} size={10} className="fill-ink" mono>
            {`Constant ${fri.final.constant}: degree ${fri.final.degree}`}
          </Label>
        </g>
      ) : null}
      {mode === "drawn" ? (
        <Label
          x={narrow ? X0 + 164 : X1}
          y={labelY(4) + 12}
          size={10.5}
          anchor={narrow ? "start" : "end"}
          className="fill-ink-faint"
        >
          Drawn, not computed
        </Label>
      ) : null}
    </Part>
  );

  const ribbonNode = <RibbonRow items={ribbon} t={p} at={at} />;
  const roundW = X0 + LDE_SIZE * PITCH + 10;

  return (
    <StarkSvg
      stage="fri"
      status={frame.status}
      title={STARK_TITLES.fri}
      desc={describeFri(props)}
      mode={mode}
      hints={friHints(fri !== null, ribbon)}
      height={ribbonFrame.height}
      panels={[
        { key: "head", box: [16, 18, 320, 52], node: head },
        ...rounds.map((node, k) => ({
          key: `round-${k}`,
          box: [16, labelY(k) - 12, roundW, baseY(k) + 24] as const,
          node,
        })),
        { key: "final", box: [16, labelY(4) - 18, roundW, labelY(4) + 20], node: finalNode },
        ribbonFrame.panel(ribbonNode),
      ]}
    >
      {head}
      {rounds}
      {finalNode}
      {ribbonNode}
    </StarkSvg>
  );
}
