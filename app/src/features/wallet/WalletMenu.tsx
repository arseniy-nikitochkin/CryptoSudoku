import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { formatAmount } from "../../chain/amounts.ts";
import type { Address, Signer } from "../../chain/types.ts";
import { cn } from "../../lib/cn.ts";
import { Address as AddressView } from "../../ui/Address.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { IconAlert } from "../../ui/icons.tsx";
import { Sheet } from "../../ui/Sheet.tsx";
import { Skeleton } from "../../ui/Skeleton.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { ErrorNotice } from "../bounty/ErrorNotice.tsx";
import { useAssets, useBalances } from "../bounty/hooks.ts";
import { useChainAction } from "../bounty/useChainAction.ts";
import { checkDevnetEndpoint, useDevnetEndpoint } from "../devnet/endpoint.ts";
import { FaucetLink } from "../devnet/faucet.tsx";
import { useFunding } from "../devnet/funding.ts";
import { endpointProblem } from "../devnet/NotActingState.tsx";
import { type DevnetKeySupport, devnetKeySupport } from "./devnetKey.ts";
import { selectNetwork, useNetwork } from "./gateway.ts";
import {
  chooseDemoKey,
  chooseWallet,
  disconnectSigner,
  forgetDevnetDemoKey,
  useSignerState,
} from "./signer.ts";
import { type DiscoveredWallet, getWalletClient } from "./walletClient.ts";

/** Wallets Wallet Standard found, live: a wallet that registers later appears. */
function useDiscoveredWallets(): readonly DiscoveredWallet[] {
  const { wallet } = getWalletClient();
  return useSyncExternalStore(
    wallet.subscribe,
    () => wallet.getState().wallets,
    () => wallet.getState().wallets,
  );
}

/** Whether this browser can keep a devnet demo key; null while that is being found out. */
function useDevnetKeySupport(enabled: boolean): DevnetKeySupport | null {
  const [support, setSupport] = useState<DevnetKeySupport | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    devnetKeySupport().then(
      (found) => {
        if (live) setSupport(found);
      },
      () => {
        if (live) setSupport({ supported: false, reason: "indexeddb" });
      },
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return enabled ? support : null;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col items-start gap-3 border-line border-b py-5 first:pt-0 last:border-b-0">
      <h3 className="eyebrow">{title}</h3>
      {children}
    </section>
  );
}

/** Balances and test money on the simulation. */
function SimulatedBalances({ owner }: { owner: Address }) {
  const balances = useBalances(owner);
  const assets = useAssets();
  const airdrop = useChainAction(async ({ gateway }) => {
    const simulation = gateway.simulation;
    if (!simulation) throw new Error("Airdrops exist only on the simulation.");
    return simulation.airdrop(owner);
  });
  const mint = useChainAction(async ({ gateway }, token: Address) => {
    const simulation = gateway.simulation;
    if (!simulation) throw new Error("Test tokens exist only on the simulation.");
    return simulation.mintTestTokens(owner, token);
  });
  const tokens = (assets.data ?? []).filter((asset) => asset.kind !== "sol" && asset.simulated);
  return (
    <>
      <dl className="flex flex-col gap-2.5" data-balances="">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-ink-muted text-sm">SOL</dt>
          <dd className="tabular font-mono text-sm" data-balance="SOL">
            {balances.data ? (
              formatAmount(balances.data.lamports, 9, { maxFractionDigits: 4 })
            ) : (
              <Skeleton className="h-4 w-16" />
            )}
          </dd>
        </div>
        {tokens.map((token) => {
          if (token.kind === "sol") return null;
          const held = balances.data?.tokens.find((t) => t.asset.mint === token.mint);
          return (
            <div key={token.mint} className="flex items-center justify-between gap-4">
              <dt className="text-ink-muted text-sm">{token.symbol}</dt>
              <dd className="flex items-center gap-3">
                <span className="tabular font-mono text-sm" data-balance={token.symbol}>
                  {balances.data ? (
                    formatAmount(held?.amount ?? 0n, token.decimals, { maxFractionDigits: 4 })
                  ) : (
                    <Skeleton className="h-4 w-12" />
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={mint.running}
                  onClick={() => void mint.run(token.mint)}
                >
                  Get test tokens
                </Button>
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="flex flex-col items-start gap-2">
        <Button
          variant="quiet"
          size="sm"
          loading={airdrop.running}
          onClick={() => void airdrop.run()}
        >
          Airdrop 2 SOL
        </Button>
        <p className="text-ink-faint text-xs">Simulated money, for trying the actions.</p>
      </div>
      {airdrop.state.status === "failed" ? <ErrorNotice error={airdrop.state.error} /> : null}
      {mint.state.status === "failed" ? <ErrorNotice error={mint.state.error} /> : null}
    </>
  );
}

/**
 * The devnet account's SOL, as the no-SOL banner reads it (the same reads, so
 * the two never disagree), with the address to copy and the devnet faucet.
 */
function DevnetBalance({ owner }: { owner: Address }) {
  const funding = useFunding();
  const known = funding.status === "known" && funding.address === owner ? funding : null;
  return (
    <>
      <dl className="flex w-full flex-col gap-2.5" data-balances="">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-ink-muted text-sm">SOL on devnet</dt>
          <dd
            className={cn("tabular font-mono text-sm", known?.short && "text-warning")}
            data-balance="SOL"
          >
            {known ? formatAmount(known.lamports, 9) : <Skeleton className="h-4 w-16" />}
          </dd>
        </div>
        {known ? (
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-ink-muted text-sm">A commit needs</dt>
            <dd className="tabular font-mono text-ink-muted text-sm">
              {formatAmount(known.cost.total, 9)}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton value={owner} label="Copy address" />
        <FaucetLink variant="quiet" size="sm" />
      </div>
      <p className="text-ink-faint text-xs">
        Fund this address only from the devnet faucet. Test SOL has no value, and the preview sends
        nothing.
      </p>
    </>
  );
}

/** Forgetting the devnet demo key, behind a confirmation that says what is lost. */
function ForgetDevnetKey({
  attempt,
  busy,
}: {
  attempt: (label: string, task: () => Promise<unknown>) => Promise<void>;
  busy: string | null;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
        Forget this key
      </Button>
    );
  }
  return (
    <fieldset
      aria-label="Forget the devnet demo key"
      className="flex w-full min-w-0 animate-enter flex-col gap-3 rounded-md border border-danger/40 bg-danger-soft p-4"
      data-forget-key=""
    >
      <p className="flex items-start gap-2.5 text-ink text-sm">
        <IconAlert size={16} className="mt-0.5 shrink-0 text-danger" />
        <span>
          Forget the devnet demo key? It exists only in this browser, so its address and the test
          SOL it holds are lost for good.
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="quiet"
          size="sm"
          className="text-danger"
          loading={busy === "forget"}
          onClick={() => void attempt("forget", forgetDevnetDemoKey)}
        >
          Forget the key
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
          Keep it
        </Button>
      </div>
    </fieldset>
  );
}

function ActingAs({
  signer,
  attempt,
  busy,
}: {
  signer: Signer;
  attempt: (label: string, task: () => Promise<unknown>) => Promise<void>;
  busy: string | null;
}) {
  const devnet = signer.network === "devnet";
  return (
    <Block title="Acting as">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge
          tone={signer.kind === "wallet" ? "accent" : "neutral"}
          data-signer-kind={signer.kind}
        >
          {signer.kind === "wallet"
            ? (signer.label ?? "Wallet")
            : devnet
              ? "Devnet demo key"
              : "Demo key"}
        </Badge>
        <AddressView value={signer.address} kind="Account" chars={6} />
      </div>
      {devnet ? (
        <DevnetBalance owner={signer.address} />
      ) : (
        <SimulatedBalances owner={signer.address} />
      )}
      <div className="flex w-full flex-col items-start gap-2">
        <Button
          variant="ghost"
          size="sm"
          loading={busy === "disconnect"}
          onClick={() => void attempt("disconnect", disconnectSigner)}
        >
          {signer.kind === "demo" && devnet ? "Stop using this key" : "Disconnect"}
        </Button>
        {signer.kind === "demo" && devnet ? (
          <ForgetDevnetKey attempt={attempt} busy={busy} />
        ) : null}
      </div>
    </Block>
  );
}

/** The preview runs only on devnet's genesis hash: while that is unknown or not so, say why. */
function EndpointGate() {
  const endpoint = useDevnetEndpoint();
  if (endpoint.status === "devnet") return null;
  const problem = endpointProblem(endpoint);
  return (
    <Block title="Devnet preview">
      {problem ? (
        <>
          <p className="text-ink-muted text-sm" data-endpoint={endpoint.status}>
            {problem} No wallet or demo key is offered.
          </p>
          <div className="flex flex-wrap gap-2">
            {endpoint.status === "failed" ? (
              <Button variant="quiet" size="sm" onClick={() => void checkDevnetEndpoint()}>
                Try again
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => selectNetwork("simulation")}>
              Switch to the simulated chain
            </Button>
          </div>
        </>
      ) : (
        <p
          className="flex items-center gap-2.5 text-ink-muted text-sm"
          data-endpoint={endpoint.status}
        >
          <Spinner />
          Checking that the RPC endpoint is devnet.
        </p>
      )}
    </Block>
  );
}

function DevnetKeyChoice({
  signer,
  attempt,
  busy,
}: {
  signer: Signer | null;
  attempt: (label: string, task: () => Promise<unknown>) => Promise<void>;
  busy: string | null;
}) {
  const support = useDevnetKeySupport(true);
  if (signer?.kind === "demo") return null;
  if (support === null) {
    return <Skeleton className="h-10 w-full" />;
  }
  if (!support.supported) {
    return (
      <p
        className="text-ink-muted text-sm"
        data-demo-key="unsupported"
        data-reason={support.reason}
      >
        {support.reason === "indexeddb"
          ? "This browser refuses IndexedDB, so it cannot keep a devnet demo key. Connect a wallet instead."
          : "This browser's WebCrypto has no Ed25519, so it cannot make a devnet demo key. Connect a wallet instead."}
      </p>
    );
  }
  return (
    <>
      <Button
        variant={signer ? "ghost" : "primary"}
        block={!signer}
        loading={busy === "demo"}
        data-demo-key="offered"
        onClick={() => void attempt("demo", () => chooseDemoKey())}
      >
        Use the devnet demo key
      </Button>
      <p className="text-ink-faint text-xs">
        Made in this browser on first use, and kept here. Its secret cannot be copied out. It holds
        only devnet test SOL; clearing this site's data, or the browser removing it, loses the key
        and what it holds.
      </p>
    </>
  );
}

/**
 * The account menu behind the header's Connect button: who the app acts for,
 * its balances, the wallets found through Wallet Standard, a demo key, and
 * disconnect. On the simulation: an airdrop and test tokens. In the devnet
 * preview: the real SOL balance, the address to copy and the devnet faucet,
 * and the devnet demo key where the browser can keep one. Loaded on intent,
 * never during server rendering.
 */
export default function WalletMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { signer, rememberedWallet } = useSignerState();
  const network = useNetwork();
  const endpoint = useDevnetEndpoint();
  const wallets = useDiscoveredWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const devnet = network === "devnet";
  const offered = !devnet || endpoint.status === "devnet";

  const attempt = async (label: string, task: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await task();
    } catch (failure) {
      // A newer attempt superseded this one: not a failure.
      if (!(failure instanceof DOMException && failure.name === "AbortError")) setError(failure);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Account"
      description={
        devnet
          ? "The devnet preview reads this account's SOL balance. It sends nothing, so nothing is signed."
          : "The simulation acts for this account. A wallet is never asked to sign."
      }
    >
      {devnet ? <EndpointGate /> : null}

      {signer && offered ? <ActingAs signer={signer} attempt={attempt} busy={busy} /> : null}

      {offered ? (
        <Block title={signer ? "Switch account" : "Choose an account"}>
          {rememberedWallet && !signer ? (
            <p className="text-ink-muted text-sm" data-remembered-wallet="">
              You used {rememberedWallet} here before. Connect it again to act for it: the app never
              reconnects a wallet by itself.
            </p>
          ) : null}
          {wallets.length > 0 ? (
            <ul className="flex w-full flex-col gap-2" aria-label="Wallets found">
              {wallets.map((wallet) => (
                <li key={wallet.name}>
                  <Button
                    variant="quiet"
                    block
                    loading={busy === `wallet:${wallet.name}`}
                    icon={
                      wallet.icon ? (
                        <img
                          src={wallet.icon}
                          alt=""
                          width={20}
                          height={20}
                          className="size-5 rounded-xs"
                        />
                      ) : undefined
                    }
                    trailingIcon={
                      rememberedWallet === wallet.name && !signer ? (
                        <span className="ml-1 text-ink-faint text-xs">last used</span>
                      ) : undefined
                    }
                    onClick={() =>
                      void attempt(`wallet:${wallet.name}`, () => chooseWallet(wallet))
                    }
                  >
                    {wallet.name}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink-muted text-sm" data-wallets="none">
              No wallet found in this browser. Install a Solana wallet that supports Wallet
              Standard, or use a demo key.
            </p>
          )}
          {devnet ? (
            <DevnetKeyChoice signer={signer} attempt={attempt} busy={busy} />
          ) : (
            <>
              <Button
                variant={signer ? "ghost" : "primary"}
                block={!signer}
                loading={busy === "demo"}
                onClick={() => void attempt("demo", () => chooseDemoKey())}
              >
                Use a demo key
              </Button>
              {signer?.kind === "demo" ? (
                <div>
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busy === "demo-new"}
                    onClick={() => void attempt("demo-new", () => chooseDemoKey({ fresh: true }))}
                  >
                    Make a new demo key
                  </Button>
                </div>
              ) : null}
              <p className="text-ink-faint text-xs">
                A demo key lives in this browser's simulation and holds simulated money. Only its
                address is remembered.
              </p>
            </>
          )}
          {error ? <ErrorNotice error={error} /> : null}
        </Block>
      ) : null}
    </Sheet>
  );
}
