import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { formatAmount, parseAmount } from "../../chain/amounts.ts";
import type { CreateBountyInput, ScheduleInput } from "../../chain/gateway.ts";
import { SCHEMES } from "../../chain/schemes.ts";
import { assetWarnings } from "../../chain/status.ts";
import { type Asset, SOL } from "../../chain/types.ts";
import { Section } from "../../layout/Page.tsx";
import { cn } from "../../lib/cn.ts";
import { intentHandlers } from "../../lib/preload.ts";
import { checkGivens } from "../../sudoku/rules.ts";
import { Badge, PROOF_SYSTEM_LABELS, type ProofSystem } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CheckboxChip } from "../../ui/CheckboxChip.tsx";
import { Field, Input, Select } from "../../ui/Field.tsx";
import { SegmentedControl, type SegmentedOption } from "../../ui/SegmentedControl.tsx";
import type { BoxSide } from "../board/index.ts";
import { warmGateway } from "../wallet/gateway.ts";
import { useSigner } from "../wallet/signer.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { describeError, errorNameOf } from "./errors.ts";
import { useAssets } from "./hooks.ts";
import { SignerGate } from "./SignerGate.tsx";
import { useChainAction } from "./useChainAction.ts";
import { WarningList } from "./WarningList.tsx";

type Mode = "commit-reveal" | "proof";

const MODE_OPTIONS: ReadonlyArray<SegmentedOption<Mode>> = [
  { value: "commit-reveal", label: "Commit-reveal" },
  { value: "proof", label: "Zero-knowledge" },
];

/** Verification cost estimates of spec 15.4, shown on the scheme chips. */
const SYSTEMS: Array<[ProofSystem, string]> = [
  ["groth16", "78k–109k CU"],
  ["plonk", "≈968k CU · devnet"],
  ["stark", "chunked · several tx"],
];

/** Schedule presets, in seconds. */
const COMMIT_FOR = { "10m": 600, "1h": 3_600, "1d": 86_400, "7d": 604_800 } as const;
const REVEAL_FOR = { "1h": 3_600, "1d": 86_400, "7d": 604_800 } as const;
type CommitPreset = keyof typeof COMMIT_FOR;
type RevealPreset = keyof typeof REVEAL_FOR;

/** The u64 limit of spec 5.1 amounts. */
const U64_MAX = 2n ** 64n - 1n;

type FormField = "board" | "asset" | "prize" | "winners" | "schedule" | "schemes";
type Problems = Partial<Record<FormField, string>>;

/** The field a gateway pre-check failure belongs to. */
function fieldOf(name: string | null): FormField | null {
  switch (name) {
    case "InvalidBoard":
    case "InvalidGivens":
      return "board";
    case "InvalidWinnerCount":
      return "winners";
    case "InvalidPrize":
    case "AmountOverflow":
      return "prize";
    case "InvalidSchedule":
      return "schedule";
    case "UnsupportedMintExtension":
      return "asset";
    case "UnsupportedMode":
      return "schemes";
    default:
      return null;
  }
}

function givensProblem(boxSide: BoxSide, cells: Uint8Array): string | null {
  const result = checkGivens(boxSide, cells);
  if (result.ok) return null;
  if (result.error === "InvalidBoard") return "The board has an unsupported size.";
  if (result.reason === "out-of-range") return `A given is above ${result.max}.`;
  if (result.reason === "repeat")
    return `The givens repeat ${result.value} in ${result.unit.kind} ${result.unit.index + 1}.`;
  return "The givens break the rules of the puzzle.";
}

/**
 * The creator's form (spec 8 "Creator mode"): admission mode, asset, prize per
 * winner, winners and schedule, wired to `createBounty`. Mistakes are shown
 * before anything is sent, and a refusal by the gateway's own early checks is
 * put on the field it belongs to. On success it goes to the new bounty's page.
 */
export function CreateForm({ boxSide, cells }: { boxSide: BoxSide; cells: Uint8Array }) {
  const navigate = useNavigate();
  const signer = useSigner();
  const assets = useAssets();
  const [mode, setMode] = useState<Mode>("commit-reveal");
  const [systems, setSystems] = useState<ReadonlySet<ProofSystem>>(() => new Set(["groth16"]));
  const [assetKey, setAssetKey] = useState("sol");
  const [prizeText, setPrizeText] = useState("0.5");
  const [winnersText, setWinnersText] = useState("3");
  const [commitPreset, setCommitPreset] = useState<CommitPreset>("1h");
  const [revealPreset, setRevealPreset] = useState<RevealPreset>("1d");
  const [expiryPreset, setExpiryPreset] = useState<RevealPreset>("1d");
  const [checked, setChecked] = useState(false);

  const create = useChainAction(({ gateway, options }, input: CreateBountyInput) =>
    gateway.createBounty(input, options),
  );

  const list: readonly Asset[] = assets.data ?? [SOL];
  const asset: Asset = list.find((a) => (a.kind === "sol" ? "sol" : a.mint) === assetKey) ?? SOL;
  const schemeIds = SCHEMES.filter(
    (s) => systems.has(s.system) && s.boxSides.includes(boxSide),
  ).map((s) => s.id);

  const perWinner = parseAmount(prizeText, asset.decimals);
  const winners = Number(winnersText);

  const validate = (): Problems => {
    const problems: Problems = {};
    const board = givensProblem(boxSide, cells);
    if (board) problems.board = board;
    if (perWinner === null)
      problems.prize =
        asset.decimals === 0
          ? "Enter a whole number."
          : `Enter an amount with at most ${asset.decimals} decimals.`;
    else if (perWinner <= 0n) problems.prize = "The prize must be more than zero.";
    if (!Number.isInteger(winners) || winners < 1 || winners > 32)
      problems.winners = "Winners must be a whole number from 1 to 32.";
    if (
      perWinner !== null &&
      perWinner > 0n &&
      !problems.winners &&
      perWinner * BigInt(winners) > U64_MAX
    )
      problems.prize = "The prize times the winners is too large to hold.";
    if (mode === "proof" && schemeIds.length === 0)
      problems.schemes = "Accept at least one proof system.";
    return problems;
  };

  const problems = checked ? validate() : {};
  // A refusal by the gateway's early checks lands on its field when the form has not changed since.
  const refusal = create.state.status === "failed" ? create.state.error : null;
  const refusedField = fieldOf(errorNameOf(refusal));
  const refusalText = refusal && refusedField ? describeError(refusal).summary : undefined;
  const fieldError = (field: FormField): string | undefined =>
    problems[field] ?? (refusedField === field ? refusalText : undefined);

  const deposit =
    perWinner !== null && perWinner > 0n && Number.isInteger(winners) && winners >= 1
      ? perWinner * BigInt(winners)
      : null;

  const submit = async () => {
    setChecked(true);
    if (Object.keys(validate()).length > 0 || perWinner === null) return;
    const schedule: ScheduleInput =
      mode === "proof"
        ? { expiresIn: REVEAL_FOR[expiryPreset] }
        : { commitFor: COMMIT_FOR[commitPreset], revealFor: REVEAL_FOR[revealPreset] };
    const input: CreateBountyInput = {
      boxSide,
      givens: cells.slice(),
      prize: asset.kind === "sol" ? { asset: "SOL", perWinner } : { mint: asset.mint, perWinner },
      winners,
      schedule,
      mode,
      ...(mode === "proof" ? { schemes: schemeIds } : {}),
    };
    const result = await create.run(input);
    if (result) await navigate({ to: "/bounties/$bountyId", params: { bountyId: result.bounty } });
  };

  const toggleSystem = (system: ProofSystem, on: boolean) =>
    setSystems((current) => {
      const next = new Set(current);
      if (on) next.add(system);
      else next.delete(system);
      return next;
    });

  const unmapped = refusal && !refusedField ? refusal : null;
  const generalProblems = [fieldError("board"), fieldError("schemes")].filter(
    (text): text is string => text !== undefined,
  );

  return (
    <>
      <Section title="Admission">
        <SegmentedControl
          aria-label="Admission mode"
          block
          options={MODE_OPTIONS}
          value={mode}
          onChange={setMode}
        />
        {mode === "commit-reveal" ? (
          <p className="text-ink-muted text-sm">
            Solvers commit a hash first and reveal after the commit deadline. The earliest valid
            commits win.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="flex flex-wrap items-center gap-2 text-ink-muted text-sm">
              <Badge appearance="outline">Preview</Badge>
              Simulated chain only. Accepted proof systems:
            </p>
            <div className="flex flex-wrap gap-2">
              {SYSTEMS.map(([system, detail]) => (
                <CheckboxChip
                  key={system}
                  tint={system}
                  label={PROOF_SYSTEM_LABELS[system]}
                  detail={detail}
                  checked={systems.has(system)}
                  onCheckedChange={(on) => toggleSystem(system, on)}
                />
              ))}
            </div>
            <p className="text-ink-faint text-xs">
              Each system stands for every scheme built on it ({schemeIds.length} accepted for this
              board). Costs are published estimates. A bounty is as safe as the weakest scheme it
              accepts.
            </p>
          </div>
        )}
      </Section>

      <Section title="Prize">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3">
          <Field label="Asset" error={fieldError("asset")}>
            <Select value={assetKey} onChange={(event) => setAssetKey(event.target.value)}>
              {list.map((a) => (
                <option
                  key={a.kind === "sol" ? "sol" : a.mint}
                  value={a.kind === "sol" ? "sol" : a.mint}
                >
                  {a.symbol}
                  {a.kind !== "sol" && a.simulated ? " (test)" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Per winner" error={fieldError("prize")}>
            <Input
              mono
              inputMode="decimal"
              placeholder="0.5"
              suffix={asset.symbol}
              value={prizeText}
              onChange={(event) => setPrizeText(event.target.value)}
            />
          </Field>
        </div>
        {asset.kind !== "sol" ? <WarningList warnings={assetWarnings(asset)} /> : null}
        <Field
          label="Winners"
          error={fieldError("winners")}
          hint={
            deposit !== null
              ? `1 to 32. The deposit is ${formatAmount(deposit, asset.decimals)} ${asset.symbol}.`
              : "1 to 32. The deposit is the prize times the winners."
          }
        >
          <Input
            mono
            type="number"
            min={1}
            max={32}
            value={winnersText}
            onChange={(event) => setWinnersText(event.target.value)}
          />
        </Field>
      </Section>

      <Section title="Schedule">
        {mode === "commit-reveal" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Commits close" error={fieldError("schedule")}>
              <Select
                value={commitPreset}
                onChange={(event) => setCommitPreset(event.target.value as CommitPreset)}
              >
                <option value="10m">in 10 minutes</option>
                <option value="1h">in 1 hour</option>
                <option value="1d">in 1 day</option>
                <option value="7d">in 7 days</option>
              </Select>
            </Field>
            <Field label="Reveals close">
              <Select
                value={revealPreset}
                onChange={(event) => setRevealPreset(event.target.value as RevealPreset)}
              >
                <option value="1h">1 hour later</option>
                <option value="1d">1 day later</option>
                <option value="7d">7 days later</option>
              </Select>
            </Field>
          </div>
        ) : (
          <Field label="Expires" error={fieldError("schedule")}>
            <Select
              value={expiryPreset}
              onChange={(event) => setExpiryPreset(event.target.value as RevealPreset)}
            >
              <option value="1h">in 1 hour</option>
              <option value="1d">in 1 day</option>
              <option value="7d">in 7 days</option>
            </Select>
          </Field>
        )}
        <p className={cn("text-ink-faint text-xs", mode === "proof" && "hidden")}>
          Reveals open 60 seconds after commits close and stay open at least an hour.
        </p>
      </Section>

      <div className="flex flex-col gap-3 border-line border-t pt-6">
        {!signer ? <SignerGate action="create the bounty" /> : null}
        {generalProblems.map((text) => (
          <p key={text} role="alert" className="text-danger text-sm" data-form-problem="">
            {text}
          </p>
        ))}
        <Button
          variant="primary"
          block
          loading={create.running}
          onClick={() => void submit()}
          {...intentHandlers(warmGateway)}
        >
          Create bounty
        </Button>
        <p className="text-ink-faint text-xs">
          The prize is deposited when the bounty is created. Only the program pays it out.
        </p>
        {unmapped ? <ErrorNotice error={unmapped} /> : null}
      </div>
    </>
  );
}
