import { isAddress } from "@solana/kit";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { formatAmount, parseAmount } from "../../chain/amounts.ts";
import { ChainError } from "../../chain/errors.ts";
import type {
  CreateBountyInput,
  CreateBountyOptions,
  CreateRecorded,
  ScheduleInput,
} from "../../chain/gateway.ts";
import { MIN_EXPIRES_IN, scheduleFrom } from "../../chain/schedule.ts";
import { assetWarnings } from "../../chain/status.ts";
import { type Address, type Asset, SOL, type TokenAsset } from "../../chain/types.ts";
import { Section } from "../../layout/Page.tsx";
import { cn } from "../../lib/cn.ts";
import { intentHandlers } from "../../lib/preload.ts";
import { getSudokuEngine, knownSolution } from "../../sudoku/engine-client.ts";
import { checkGivens } from "../../sudoku/rules.ts";
import { Button } from "../../ui/Button.tsx";
import { CheckboxChip } from "../../ui/CheckboxChip.tsx";
import { Field, Input, Select } from "../../ui/Field.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import type { BoxSide } from "../board/index.ts";
import { useReadsAllowed, useSelectedNetwork } from "../devnet/endpoint.ts";
import { ModeSwitch } from "../proof/ModeSwitch.tsx";
import { canSolveHere, offeredSchemes, type ProofNetwork } from "../proof/offered.ts";
import { SchemePicker } from "../proof/SchemePicker.tsx";
import { useChainNow } from "../wallet/chainClock.ts";
import { loadGateway, warmGateway } from "../wallet/gateway.ts";
import { useSigner } from "../wallet/signer.ts";
import { useActionsUnavailable } from "./availability.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { describeError, errorNameOf } from "./errors.ts";
import { useAssets } from "./hooks.ts";
import { MemoryOnlyWarning } from "./MemoryOnlyWarning.tsx";
import { SignerGate } from "./SignerGate.tsx";
import { UnavailableNote } from "./UnavailableNote.tsx";
import { useChainAction } from "./useChainAction.ts";
import { WarningList } from "./WarningList.tsx";

type Mode = "commit-reveal" | "proof";

/** The first scheme offered on a network for a board size: chosen when proof mode opens. */
function defaultScheme(network: ProofNetwork, boxSide: BoxSide): number | null {
  return offeredSchemes(network).find((s) => canSolveHere(network, s.id, boxSide))?.id ?? null;
}

/** Schedule presets, in seconds. */
const COMMIT_FOR = { "10m": 600, "1h": 3_600, "1d": 86_400, "7d": 604_800 } as const;
const REVEAL_FOR = { "1h": 3_600, "1d": 86_400, "7d": 604_800 } as const;
/**
 * Proof-mode expiry presets, in seconds from now. The shortest is the
 * program's minimum of an hour plus the 30 seconds a create may take to land
 * (15.10, 7.5), so that it is not refused on the way.
 */
const EXPIRES_IN = { "1h": MIN_EXPIRES_IN, "1d": 86_400, "7d": 604_800 } as const;
type CommitPreset = keyof typeof COMMIT_FOR;
type RevealPreset = keyof typeof REVEAL_FOR;

/** The select's value for "a token that is not in the list": its mint address is typed in. */
const CUSTOM_ASSET = "custom";

/** What reading a typed mint address found. */
type MintLookup =
  | { readonly status: "idle" }
  | { readonly status: "reading"; readonly mint: string }
  | { readonly status: "found"; readonly mint: string; readonly asset: TokenAsset }
  | { readonly status: "missing"; readonly mint: string }
  | { readonly status: "failed"; readonly mint: string; readonly message: string };

function sameCells(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** The u64 limit of spec 5.1 amounts. */
const U64_MAX = 2n ** 64n - 1n;

/** How long the in-browser solver may take when Create is pressed (spec 8). */
const SOLVE_LIMIT_MS = 10_000;

/** The board a check was made for: its size and every cell. */
function boardKeyOf(boxSide: BoxSide, cells: Uint8Array): string {
  return `${boxSide}:${cells.join(",")}`;
}

/**
 * What the check when Create is pressed found for one board (spec 8 "Creator
 * mode"): it has a solution, it has none, or the solver stopped after 10
 * seconds, or failed, without settling it.
 */
type Solvability =
  | { readonly state: "checking"; readonly board: string }
  | { readonly state: "solved"; readonly board: string }
  | { readonly state: "no-solution"; readonly board: string }
  | { readonly state: "not-checked"; readonly board: string; readonly why: "gave-up" | "failed" };

/** A date and time for a chain unix time, in this browser's time zone. */
const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
});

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
    case "UnsupportedScheme":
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

/** A warning of spec 8 in the create form. */
function FormWarning({ name, children }: { name: string; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2.5 text-ink-muted text-sm" data-warning={name}>
      <IconAlert size={16} className="mt-0.5 shrink-0 text-warning" />
      <span className="min-w-0">{children}</span>
    </p>
  );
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
  // Both networks offer proof mode; each its own schemes (spec 8 "Creating").
  const network = useSelectedNetwork();
  const [mode, setMode] = useState<Mode>("commit-reveal");
  const [chosen, setChosenScheme] = useState<{ network: string; scheme: number | null } | null>(
    null,
  );
  // A choice belongs to the network it was made on; until there is one, the first offered.
  const chosenScheme =
    chosen !== null && chosen.network === network ? chosen.scheme : defaultScheme(network, boxSide);
  const [assetKey, setAssetKey] = useState("sol");
  const [prizeText, setPrizeText] = useState("0.5");
  const [winnersText, setWinnersText] = useState("3");
  const [commitPreset, setCommitPreset] = useState<CommitPreset>("1h");
  const [revealPreset, setRevealPreset] = useState<RevealPreset>("1d");
  const [expiryPreset, setExpiryPreset] = useState<RevealPreset>("1d");
  const [checked, setChecked] = useState(false);
  const [mintText, setMintText] = useState("");
  const [lookup, setLookup] = useState<MintLookup>({ status: "idle" });
  const lookupId = useRef(0);
  // The refusal the person has since answered by editing the form, and the board it was for.
  const [dismissed, setDismissed] = useState<unknown>(null);
  const [sent, setSent] = useState<{
    boxSide: BoxSide;
    cells: Uint8Array;
    network: string;
  } | null>(null);

  const create = useChainAction(
    (
      { gateway, options },
      input: CreateBountyInput,
      onRecorded: CreateBountyOptions["onRecorded"],
    ) => gateway.createBounty(input, { ...options, ...(onRecorded ? { onRecorded } : {}) }),
  );
  // When the create's record is kept in memory only, the person is asked before anything is
  // signed (spec 8 "One deposit per create"). A change of account, network or page cancels.
  const [ask, setAsk] = useState<{ answer: (go: boolean) => void } | null>(null);
  const asking = useRef<{ answer: (go: boolean) => void } | null>(null);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const onRecorded = (record: CreateRecorded): Promise<void> | undefined => {
    if (record.storage !== "memory") return undefined;
    setMemoryOnly(true);
    return new Promise<void>((resolve, reject) => {
      const entry = {
        answer: (go: boolean) => {
          asking.current = null;
          setAsk(null);
          if (go) resolve();
          else reject(new ChainError({ kind: "cancelled" }));
        },
      };
      asking.current = entry;
      setAsk(entry);
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of account or network is what cancels the question
  useEffect(() => {
    return () => asking.current?.answer(false);
  }, [signer?.address, network]);
  const unavailable = useActionsUnavailable();
  const reads = useReadsAllowed();
  const chainNow = useChainNow();
  // The solvability check of the board, and the box that says nobody can win it, both for one
  // board: any edit makes them another board's, which clears the box.
  const board = boardKeyOf(boxSide, cells);
  const [solvability, setSolvability] = useState<Solvability | null>(null);
  const found = solvability?.board === board ? solvability : null;
  const [nobodyCanWin, setNobodyCanWin] = useState<string | null>(null);
  // Any edit to the board clears the box, also when it comes back to a board the box was for.
  const [boxBoard, setBoxBoard] = useState(board);
  if (boxBoard !== board) {
    setBoxBoard(board);
    setNobodyCanWin(null);
  }
  const ticked = nobodyCanWin === board;
  const blockedByNoSolution = found?.state === "no-solution" && !ticked;
  // While the board is being solved the form's fields are disabled.
  const checking = solvability?.state === "checking";

  const list: readonly Asset[] = assets.data ?? [SOL];
  const mint = mintText.trim();
  // The asset the form deposits: a listed one, or the token read from a typed mint address.
  const asset: Asset | null =
    assetKey === CUSTOM_ASSET
      ? lookup.status === "found" && lookup.mint === mint
        ? lookup.asset
        : null
      : (list.find((a) => (a.kind === "sol" ? "sol" : a.mint) === assetKey) ?? null);
  // The one scheme (15.2); none when the board's size or the network does not offer the chosen one.
  const offered = offeredSchemes(network);
  const scheme =
    chosenScheme !== null &&
    offered.some((s) => s.id === chosenScheme) &&
    canSolveHere(network, chosenScheme, boxSide)
      ? chosenScheme
      : null;

  const perWinner = asset ? parseAmount(prizeText, asset.decimals) : null;
  const winners = Number(winnersText);

  /** Why there is no asset yet, in a sentence; null when there is one. */
  const assetIssue = (): { text: string; always: boolean } | null => {
    if (asset) return null;
    if (assetKey !== CUSTOM_ASSET)
      return {
        text: "This token is no longer in the list. Choose the asset again.",
        always: false,
      };
    if (mint === "") return { text: "Enter the token's mint address.", always: false };
    if (!isAddress(mint))
      return { text: "That is not a valid address.", always: mint.length >= 32 };
    if (lookup.status === "missing")
      return { text: "No token mint was found at this address.", always: true };
    if (lookup.status === "failed")
      return { text: `The token could not be read: ${lookup.message}`, always: true };
    return { text: "The token is still being read.", always: false };
  };

  const validate = (): Problems => {
    const problems: Problems = {};
    const board = givensProblem(boxSide, cells);
    if (board) problems.board = board;
    const noAsset = assetIssue();
    if (noAsset) problems.asset = noAsset.text;
    if (asset && perWinner === null)
      problems.prize =
        asset.decimals === 0
          ? "Enter a whole number."
          : `Enter an amount with at most ${asset.decimals} decimals.`;
    else if (perWinner !== null && perWinner <= 0n)
      problems.prize = "The prize must be more than zero.";
    if (!Number.isInteger(winners) || winners < 1 || winners > 32)
      problems.winners = "Winners must be a whole number from 1 to 32.";
    if (
      perWinner !== null &&
      perWinner > 0n &&
      !problems.winners &&
      perWinner * BigInt(winners) > U64_MAX
    )
      problems.prize = "The prize times the winners is too large to hold.";
    if (mode === "proof" && scheme === null)
      problems.schemes = "Choose a proof scheme for this board size.";
    return problems;
  };

  const problems = checked ? validate() : {};
  // A refusal by the gateway's early checks lands on its field when the form has not changed since.
  const failure = create.state.status === "failed" ? create.state.error : null;
  const refusal =
    failure !== null &&
    failure !== dismissed &&
    sent !== null &&
    sent.network === network &&
    sent.boxSide === boxSide &&
    sameCells(sent.cells, cells)
      ? failure
      : null;
  const refusedField = fieldOf(errorNameOf(refusal));
  const refusalText = refusal && refusedField ? describeError(refusal).summary : undefined;
  const liveAsset = assetIssue();
  const fieldError = (field: FormField): string | undefined =>
    problems[field] ??
    (field === "asset" && liveAsset?.always ? liveAsset.text : undefined) ??
    (refusedField === field ? refusalText : undefined);
  // Any edit answers the refusal that is showing.
  const edited = () => setDismissed(failure);

  const lookUp = (text: string) => {
    const wanted = text.trim();
    const id = ++lookupId.current;
    if (!isAddress(wanted)) {
      setLookup({ status: "idle" });
      return;
    }
    // Nothing is called on devnet before its endpoint is confirmed (spec 8 "Genesis hash").
    if (!reads) {
      setLookup({
        status: "failed",
        mint: wanted,
        message: unavailable ?? "The network is not ready.",
      });
      return;
    }
    setLookup({ status: "reading", mint: wanted });
    void loadGateway()
      .then((gateway) => gateway.getAsset(wanted as Address))
      .then(
        (found) => {
          if (id !== lookupId.current) return;
          setLookup(
            found
              ? { status: "found", mint: wanted, asset: found }
              : { status: "missing", mint: wanted },
          );
        },
        (error: unknown) => {
          if (id !== lookupId.current) return;
          setLookup({ status: "failed", mint: wanted, message: describeError(error).summary });
        },
      );
  };

  const deposit =
    perWinner !== null && perWinner > 0n && Number.isInteger(winners) && winners >= 1
      ? perWinner * BigInt(winners)
      : null;

  // Everything Create sends, and who sends it: a check that ends after any of it changed, or
  // after the form left the page, sends nothing (it would deposit what is no longer shown).
  const formKey = JSON.stringify([
    board,
    mode,
    scheme,
    assetKey,
    mint,
    prizeText,
    winnersText,
    commitPreset,
    revealPreset,
    expiryPreset,
    signer?.address ?? null,
    network,
  ]);
  const latestForm = useRef(formKey);
  const latestUnavailable = useRef(unavailable);
  useEffect(() => {
    latestForm.current = formKey;
    latestUnavailable.current = unavailable;
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const schedule: ScheduleInput =
    mode === "proof"
      ? { expiresIn: EXPIRES_IN[expiryPreset] }
      : { commitFor: COMMIT_FOR[commitPreset], revealFor: REVEAL_FOR[revealPreset] };
  // The reveal_deadline (proof mode: the expiry) the transaction would carry, estimated from the
  // chain's clock as the gateway computes it (spec 8, the cancellation warning).
  const refundsFrom =
    chainNow === null
      ? null
      : scheduleFrom(schedule, mode === "proof" ? 1 : 0, chainNow).revealDeadline;

  /**
   * The check when Create is pressed (spec 8 "Creator mode"): true when the
   * board may go on to the action. A board the form generated, and so solved,
   * passes at once; any other is solved in the browser for up to 10 seconds.
   * No solution: Create waits for the box. The solver stopped: the warning
   * shows, and the next press goes ahead.
   */
  const solvable = async (): Promise<boolean> => {
    if (knownSolution(boxSide, cells)) return true;
    if (found?.state === "solved" || found?.state === "not-checked") return true;
    if (found?.state === "no-solution") return ticked;
    if (found?.state === "checking") return false;
    const forBoard = board;
    setSolvability({ state: "checking", board: forBoard });
    let result: Solvability;
    try {
      const outcome = await getSudokuEngine().solve(boxSide, cells.slice(), {
        timeLimitMs: SOLVE_LIMIT_MS,
      });
      result =
        outcome.status === "solved"
          ? { state: "solved", board: forBoard }
          : outcome.status === "no-solution"
            ? { state: "no-solution", board: forBoard }
            : {
                state: "not-checked",
                board: forBoard,
                why: outcome.status === "gave-up" ? "gave-up" : "failed",
              };
    } catch {
      // The engine failed or was stopped: the board was not checked.
      result = { state: "not-checked", board: forBoard, why: "failed" };
    }
    // Only over this board's own check: a newer board's check is not overwritten by an older one.
    setSolvability((current) => (current?.board === forBoard ? result : current));
    return result.state === "solved";
  };

  const submit = async () => {
    setChecked(true);
    if (unavailable) return;
    if (Object.keys(validate()).length > 0 || perWinner === null || asset === null) return;
    const forForm = formKey;
    if (!(await solvable())) return;
    // The form left the page, or the board, a field or the account changed while the board was
    // being solved: what was checked is not what is shown, so nothing is sent.
    if (!mounted.current || forForm !== latestForm.current) return;
    // The network may have become unable to act while the board was checked.
    if (latestUnavailable.current) return;
    const input: CreateBountyInput = {
      boxSide,
      givens: cells.slice(),
      prize: asset.kind === "sol" ? { asset: "SOL", perWinner } : { mint: asset.mint, perWinner },
      winners,
      schedule,
      mode,
      ...(mode === "proof" && scheme !== null ? { scheme } : {}),
    };
    setSent({ boxSide, cells: cells.slice(), network });
    setDismissed(null);
    setMemoryOnly(false);
    const result = await create.run(input, onRecorded);
    if (result) await navigate({ to: "/bounties/$bountyId", params: { bountyId: result.bounty } });
  };

  // An unknown outcome and an earlier create that landed are not failures, and carry what the
  // person needs (signatures, the link): they stay until the next press of Create.
  // It belongs to the network it was pressed on: a devnet notice never shows on the simulation.
  const notice =
    failure !== null && sent?.network === network && describeError(failure).tone === "notice"
      ? failure
      : null;
  const unmapped = refusal && !refusedField && refusal !== notice ? refusal : null;
  const generalProblems = [fieldError("board"), fieldError("schemes")].filter(
    (text): text is string => text !== undefined,
  );

  return (
    <>
      <fieldset disabled={checking} className="contents" data-checking={checking || undefined}>
        <Section title="Admission">
          <ModeSwitch
            value={mode}
            onChange={(next) => {
              setMode(next);
              edited();
            }}
            block
          />
          {mode === "proof" ? (
            <SchemePicker
              schemes={offered}
              value={scheme}
              onChange={(next) => {
                setChosenScheme({ network, scheme: next });
                edited();
              }}
              boxSide={boxSide}
              canProve={(id) => canSolveHere(network, id, boxSide)}
            />
          ) : null}
        </Section>

        <Section title="Prize">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3">
            <Field
              label="Asset"
              error={assetKey === CUSTOM_ASSET ? undefined : fieldError("asset")}
            >
              <Select
                value={assetKey}
                onChange={(event) => {
                  setAssetKey(event.target.value);
                  edited();
                }}
              >
                {list.map((a) => (
                  <option
                    key={a.kind === "sol" ? "sol" : a.mint}
                    value={a.kind === "sol" ? "sol" : a.mint}
                  >
                    {a.symbol}
                    {a.kind !== "sol" && a.simulated ? " (test)" : ""}
                  </option>
                ))}
                <option value={CUSTOM_ASSET}>Another token (mint address)</option>
              </Select>
            </Field>
            <Field label="Per winner" error={fieldError("prize")}>
              <Input
                mono
                inputMode="decimal"
                placeholder="0.5"
                suffix={asset?.symbol ?? ""}
                value={prizeText}
                onChange={(event) => {
                  setPrizeText(event.target.value);
                  edited();
                }}
              />
            </Field>
          </div>
          {assetKey === CUSTOM_ASSET ? (
            <Field
              label="Mint address"
              error={fieldError("asset")}
              hint={
                lookup.status === "reading"
                  ? "Reading the token."
                  : lookup.status === "found" && asset
                    ? asset.kind !== "sol" && !asset.wellKnown
                      ? `${asset.decimals} decimals. Not on the well-known list, so it is shown by its address.`
                      : `${asset.symbol}${asset.name ? `, ${asset.name}` : ""}, ${asset.decimals} decimals.`
                    : "The address of a token mint, read from the chain."
              }
            >
              <Input
                mono
                spellCheck={false}
                autoComplete="off"
                placeholder="Token mint address"
                value={mintText}
                onChange={(event) => {
                  setMintText(event.target.value);
                  lookUp(event.target.value);
                  edited();
                }}
              />
            </Field>
          ) : null}
          {asset && asset.kind !== "sol" ? <WarningList warnings={assetWarnings(asset)} /> : null}
          <Field
            label="Winners"
            error={fieldError("winners")}
            hint={
              deposit !== null && asset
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
              onChange={(event) => {
                setWinnersText(event.target.value);
                edited();
              }}
            />
          </Field>
        </Section>

        <Section title="Schedule">
          {mode === "commit-reveal" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Commits close" error={fieldError("schedule")}>
                <Select
                  value={commitPreset}
                  onChange={(event) => {
                    setCommitPreset(event.target.value as CommitPreset);
                    edited();
                  }}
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
                  onChange={(event) => {
                    setRevealPreset(event.target.value as RevealPreset);
                    edited();
                  }}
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
                onChange={(event) => {
                  setExpiryPreset(event.target.value as RevealPreset);
                  edited();
                }}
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
      </fieldset>

      <div className="flex flex-col gap-3 border-line border-t pt-6">
        {!signer ? <SignerGate action="create the bounty" /> : null}
        {generalProblems.map((text) => (
          <p key={text} role="alert" className="text-danger text-sm" data-form-problem="">
            {text}
          </p>
        ))}
        <p className="tabular font-mono text-ink text-sm" data-deposit="">
          {deposit !== null && asset && perWinner !== null
            ? `Total deposit: ${formatAmount(deposit, asset.decimals)} ${asset.symbol} (${formatAmount(perWinner, asset.decimals)} × ${winners})`
            : "Total deposit: enter a prize and winners"}
        </p>
        <FormWarning name="cancellation">
          A bounty cannot be cancelled. Prizes nobody wins return to you from the{" "}
          {mode === "proof" ? "expiry" : "reveal deadline"},{" "}
          {refundsFrom === null ? (
            "a time read from the chain's clock"
          ) : (
            <time dateTime={new Date(refundsFrom * 1000).toISOString()} data-refunds-from="">
              about {dateTimeFormat.format(new Date(refundsFrom * 1000))}
            </time>
          )}
          , through the close action.
        </FormWarning>
        {found?.state === "checking" ? (
          <p className="text-ink-muted text-xs" data-solvability="checking">
            Checking in this browser that the board has a solution, for up to 10 seconds.
          </p>
        ) : null}
        {found?.state === "no-solution" ? (
          <div className="flex flex-col gap-2" data-solvability="no-solution">
            <FormWarning name="no-solution">
              This board has no solution, so nobody can win this bounty, and the deposit stays
              locked until the {mode === "proof" ? "expiry" : "reveal deadline"}.
            </FormWarning>
            <CheckboxChip
              checked={ticked}
              disabled={checking}
              onCheckedChange={(on) => setNobodyCanWin(on ? board : null)}
              label="Nobody can win this bounty, and I still want to create it"
              name="nobody-can-win"
            />
          </div>
        ) : null}
        {found?.state === "not-checked" ? (
          <FormWarning name="not-checked">
            {found.why === "gave-up"
              ? "The solver in this browser stopped after 10 seconds, so whether this board has a solution was not checked."
              : "The solver in this browser could not run, so whether this board has a solution was not checked."}{" "}
            If it has none, nobody can win, and the deposit stays locked until the{" "}
            {mode === "proof" ? "expiry" : "reveal deadline"}. Create stays available.
          </FormWarning>
        ) : null}
        <Button
          variant="primary"
          block
          loading={create.running || found?.state === "checking"}
          disabled={blockedByNoSolution || unavailable !== null}
          onClick={() => void submit()}
          {...intentHandlers(warmGateway)}
        >
          Create bounty
        </Button>
        <MemoryOnlyWarning
          memoryOnly={ask !== null}
          onConfirm={() => ask?.answer(true)}
          onCancel={() => ask?.answer(false)}
        />
        <UnavailableNote reason={unavailable} />
        <p className="text-ink-faint text-xs">
          The prize is deposited when the bounty is created. Only the program pays it out.
        </p>
        {unmapped ? <ErrorNotice error={unmapped} /> : null}
        {/* The live region is there before its content, so that the notice is announced. */}
        <div role="status" data-create-notice="">
          {notice ? <ErrorNotice error={notice} memoryOnly={memoryOnly} /> : null}
        </div>
      </div>
    </>
  );
}
