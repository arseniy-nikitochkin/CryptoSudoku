import { useEffect, useEffectEvent, useState } from "react";
import { ChainError } from "../../chain/errors.ts";
import type { ChainGateway } from "../../chain/gateway.ts";
import type {
  Address,
  Asset,
  Balances,
  BountyView,
  ProofUploadAccount,
  SolverNextAction,
  SolverStatus,
} from "../../chain/types.ts";
import type { BoxSide } from "../../sudoku/board.ts";
import { useReadsAllowed } from "../devnet/endpoint.ts";
import { loadGateway, useGatewayState } from "../wallet/gateway.ts";

/*
 * Data hooks. Each reads through the gateway in the browser and refetches when
 * a chain operation finishes or the clock moves, and when the clock crosses a
 * time the data depends on (a deadline). Refetches are throttled. The server
 * renders `undefined`, which screens show as skeletons at their final size.
 * On devnet nothing is read until the endpoint is confirmed as devnet's (spec 8
 * "Genesis hash"): the key waits, so the screen keeps its skeleton, or says why.
 * A failed refresh keeps the data and sets the error beside it: screens show
 * both (spec 8 "Refreshing"). A failed read, first or not, runs again by itself:
 * the gateway tells of changes only, and a chain that stands still has none.
 *
 * A query's key is scoped by the network of the gateway it reads, so one
 * network's data never shows on another: after a network change the old
 * data no longer matches, and the screen shows its skeleton until the new
 * network's gateway has answered.
 */

/** Shortest time between two refetches of one query, in ms. */
const THROTTLE_MS = 700;

/** No refresh for this long after an answer that limits the request rate and names no time. */
const RATE_LIMIT_HOLD_MS = 10_000;

/** A failed read runs again after this long, while the page is visible (spec 8 "Refreshing"). */
const REREAD_MS = 20_000;

const EMPTY_QUERY = { key: null, data: undefined, error: null } as const;

type QueryState<T> = {
  readonly key: string | null;
  readonly data: T | undefined;
  readonly error: unknown;
};

/** The result of a data hook. `data` is undefined until the first read, and on the server. */
export type Query<T> = {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly loading: boolean;
  /** Reads again after a failure, loading the gateway again if that is what failed. */
  readonly retry: () => void;
};

type QueryOptions<T> = {
  /** Unix seconds at which the data changes by itself: deadlines, openings. */
  readonly boundaries?: (data: T) => readonly number[];
  /** False to wait for a gateway that something else loads, never asking for one. */
  readonly loadGateway?: boolean;
};

/**
 * Runs `fetcher` against the gateway for `key`, and again when it should. A null
 * key waits. The fetcher may change between renders; only the key restarts it.
 */
export function useChainQuery<T>(
  key: string | null,
  fetcher: (gateway: ChainGateway) => Promise<T>,
  options: QueryOptions<T> = {},
): Query<T> {
  const { gateway, error: gatewayError } = useGatewayState({
    load: options.loadGateway ?? true,
  });
  // While no gateway is there, as during a network change, no earlier data matches.
  const scoped = key === null ? null : `${gateway ? gateway.network : "none"}:${key}`;
  const [state, setState] = useState<QueryState<T>>(EMPTY_QUERY);
  // Bumped by retry(), to run the reading effect again.
  const [attempt, setAttempt] = useState(0);
  const read = useEffectEvent(fetcher);
  const boundariesOf = useEffectEvent((data: T) => options.boundaries?.(data) ?? []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is not read; a change of it is retry(), which reads again
  useEffect(() => {
    if (!gateway || scoped === null) return;
    let alive = true;
    let timer: number | undefined;
    let running = false;
    let again = false;
    let lastRun = 0;
    // After an answer that limits the request rate, no refresh starts before this time (spec 8).
    let holdUntil = 0;
    let seenUnix = 0;
    let seenFinal = 0;
    let boundaries: readonly number[] = [];
    let rereadTimer: number | undefined;
    // The time for reading a failed read again came while the page was hidden.
    let overdue = false;

    const load = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      window.clearTimeout(rereadTimer);
      overdue = false;
      let failed = false;
      try {
        do {
          again = false;
          failed = false;
          lastRun = Date.now();
          try {
            const clock = await gateway.getClock();
            const data = await read(gateway);
            if (!alive) return;
            seenUnix = clock.unixTimestamp;
            seenFinal = clock.finalizedUnixTimestamp;
            boundaries = boundariesOf(data);
            setState({ key: scoped, data, error: null });
          } catch (error) {
            if (!alive) return;
            failed = true;
            if (
              error instanceof ChainError &&
              error.detail.kind === "network" &&
              error.detail.reason === "rate-limited"
            )
              holdUntil = Date.now() + RATE_LIMIT_HOLD_MS;
            setState((previous) => ({
              key: scoped,
              data: previous.key === scoped ? previous.data : undefined,
              error,
            }));
          }
        } while (again && alive);
      } finally {
        running = false;
      }
      if (failed && alive) rereadTimer = window.setTimeout(reread, REREAD_MS);
    };

    const schedule = () => {
      if (timer !== undefined) return;
      const wait = Math.max(0, THROTTLE_MS - (Date.now() - lastRun), holdUntil - Date.now());
      timer = window.setTimeout(() => {
        timer = undefined;
        void load();
      }, wait);
    };

    const reread = () => {
      overdue = document.visibilityState === "hidden";
      if (!overdue) schedule();
    };
    const onVisibility = () => {
      if (overdue) reread();
    };

    void load();
    document.addEventListener("visibilitychange", onVisibility);
    const offEvents = gateway.subscribe((event) => {
      if (event.type === "operation.finished" || event.type === "clock.moved") schedule();
    });
    const offClock = gateway.subscribeClock((clock) => {
      const crossed = boundaries.some(
        (at) =>
          (seenUnix < at && at <= clock.unixTimestamp) ||
          (seenFinal < at && at <= clock.finalizedUnixTimestamp),
      );
      if (crossed) schedule();
    });
    // Accounts changed by other actors: another tab, the bots, or other people on a real network.
    const offChanges = gateway.subscribeChanges(() => schedule());
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearTimeout(rereadTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      offEvents();
      offClock();
      offChanges();
    };
  }, [gateway, scoped, attempt]);

  // A network change empties the gateway store before the next gateway loads,
  // and a null key stops the query: forget the data then. The simulation's
  // gateway is kept across networks, so after a round trip it comes back
  // under the same key, and its old data must not show before it answers.
  if ((gateway === null || scoped === null) && state.key !== null) setState(EMPTY_QUERY);
  const current = state.key === scoped ? state : null;
  const retry = () => {
    // With data on screen the error stays until the new answer is there: no flicker.
    setState((previous) => (previous.data !== undefined ? previous : { ...previous, error: null }));
    if (!gateway) {
      loadGateway().catch(() => {
        // The error is in the gateway store, and shows again.
      });
    }
    setAttempt((n) => n + 1);
  };
  return {
    data: current?.data,
    error: current?.error ?? (key !== null ? gatewayError : null),
    loading: key !== null && (current === null || current.data === undefined) && !current?.error,
    retry,
  };
}

/** The unix times at which a bounty's status changes by itself. */
export function bountyBoundaries(view: BountyView): number[] {
  const s = view.status.schedule;
  return s.kind === "commit-reveal"
    ? [s.commitDeadline, s.revealOpens, s.revealDeadline]
    : [s.expiry];
}

function nextActionBoundaries(next: SolverNextAction): number[] {
  switch (next.kind) {
    case "commit":
    case "reveal":
    case "prove":
      return [next.closesAt];
    case "wait":
      return [next.opensAt];
    default:
      return [];
  }
}

/** Bounties taking commits, or in proof mode taking proofs. */
export function useBounties(boxSide: BoxSide | undefined): Query<readonly BountyView[]> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads ? `bounties:${boxSide ?? "all"}` : null,
    (gateway) =>
      gateway.listBounties({
        phase: ["commit", "open"],
        ...(boxSide !== undefined ? { boxSide } : {}),
      }),
    { boundaries: (views) => views.flatMap(bountyBoundaries), loadGateway: reads },
  );
}

/** One bounty: null when the address holds none. */
export function useBounty(address: string): Query<BountyView | null> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads ? `bounty:${address}` : null,
    (gateway) => gateway.getBounty(address as Address),
    { boundaries: (view) => (view ? bountyBoundaries(view) : []), loadGateway: reads },
  );
}

/** The signer's submission and next action on one bounty. Waits for a signer. */
export function useSolverStatus(
  address: string,
  solver: Address | null,
): Query<SolverStatus | null> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads && solver ? `solver:${address}:${solver}` : null,
    (gateway) => gateway.getSolverStatus(address as Address, solver as Address),
    {
      boundaries: (status) => (status ? nextActionBoundaries(status.nextAction) : []),
      loadGateway: reads,
    },
  );
}

/** Bounties the signer created, closed ones included. */
export function useMyBounties(creator: Address | null): Query<readonly BountyView[]> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads && creator ? `mine:${creator}` : null,
    (gateway) => gateway.listBounties({ creator: creator as Address, includeClosed: true }),
    { boundaries: (views) => views.flatMap(bountyBoundaries), loadGateway: reads },
  );
}

/** A submission of the signer with the bounty it belongs to. */
export type SubmissionRow = {
  readonly status: SolverStatus;
  readonly bounty: BountyView | null;
};

/** The signer's submissions, each with its bounty. */
export function useMySubmissions(solver: Address | null): Query<readonly SubmissionRow[]> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads && solver ? `submissions:${solver}` : null,
    async (gateway) => {
      const statuses = await gateway.listSolverStatuses(solver as Address);
      return Promise.all(
        statuses.map(async (status) => ({
          status,
          bounty: await gateway.getBounty(status.bounty),
        })),
      );
    },
    {
      boundaries: (rows) => rows.flatMap((row) => nextActionBoundaries(row.status.nextAction)),
      loadGateway: reads,
    },
  );
}

/** The signer's proof uploads that are still open (spec 7.5). */
export function useProofUploads(solver: Address | null): Query<readonly ProofUploadAccount[]> {
  const reads = useReadsAllowed();
  return useChainQuery(
    reads && solver ? `proof-uploads:${solver}` : null,
    (gateway) => gateway.listProofUploads(solver as Address),
    { loadGateway: reads },
  );
}

/**
 * An address's SOL and token balances. With `loadGateway: false` it waits for
 * a gateway that a screen loads, and never asks for one.
 */
export function useBalances(
  owner: Address | null,
  options: { readonly loadGateway?: boolean } = {},
): Query<Balances> {
  return useChainQuery(
    owner ? `balances:${owner}` : null,
    (gateway) => gateway.getBalances(owner as Address),
    options,
  );
}

/** SOL and the tokens the gateway knows. */
export function useAssets(): Query<readonly Asset[]> {
  const reads = useReadsAllowed();
  return useChainQuery(reads ? "assets" : null, (gateway) => gateway.listAssets(), {
    loadGateway: reads,
  });
}
