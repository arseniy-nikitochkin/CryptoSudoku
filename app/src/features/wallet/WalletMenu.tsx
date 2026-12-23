import { type ReactNode, useState, useSyncExternalStore } from "react";
import { formatAmount } from "../../chain/amounts.ts";
import type { Address } from "../../chain/types.ts";
import { Address as AddressView } from "../../ui/Address.tsx";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { Sheet } from "../../ui/Sheet.tsx";
import { Skeleton } from "../../ui/Skeleton.tsx";
import { ErrorNotice } from "../bounty/ErrorNotice.tsx";
import { useAssets, useBalances } from "../bounty/hooks.ts";
import { useChainAction } from "../bounty/useChainAction.ts";
import { chooseDemoKey, chooseWallet, disconnectSigner, useSigner } from "./signer.ts";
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

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col items-start gap-3 border-line border-b py-5 first:pt-0 last:border-b-0">
      <h3 className="eyebrow">{title}</h3>
      {children}
    </section>
  );
}

function Balances({ owner }: { owner: Address }) {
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
 * The account menu behind the header's Connect button: who the app acts for, its
 * balances, an airdrop on the simulation, the wallets found through Wallet
 * Standard, a demo key, and disconnect. Loaded on intent, never during server rendering.
 */
export default function WalletMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const signer = useSigner();
  const wallets = useDiscoveredWallets();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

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
      description="The simulation acts for this account. A wallet is never asked to sign."
    >
      {signer ? (
        <Block title="Acting as">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Badge
              tone={signer.kind === "wallet" ? "accent" : "neutral"}
              data-signer-kind={signer.kind}
            >
              {signer.kind === "wallet" ? (signer.label ?? "Wallet") : "Demo key"}
            </Badge>
            <AddressView value={signer.address} kind="Account" chars={6} />
          </div>
          <Balances owner={signer.address} />
          <div>
            <Button
              variant="ghost"
              size="sm"
              loading={busy === "disconnect"}
              onClick={() => void attempt("disconnect", disconnectSigner)}
            >
              Disconnect
            </Button>
          </div>
        </Block>
      ) : null}

      <Block title={signer ? "Switch account" : "Choose an account"}>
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
                  onClick={() => void attempt(`wallet:${wallet.name}`, () => chooseWallet(wallet))}
                >
                  {wallet.name}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-muted text-sm" data-wallets="none">
            No wallet found in this browser. Install a Solana wallet that supports Wallet Standard,
            or use a demo key.
          </p>
        )}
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
          A demo key lives in this browser's simulation and holds simulated money. Only its address
          is remembered.
        </p>
        {error ? <ErrorNotice error={error} /> : null}
      </Block>
    </Sheet>
  );
}
