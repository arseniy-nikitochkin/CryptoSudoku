import { Suspense, useState } from "react";
import { useBalances } from "../features/bounty/hooks.ts";
import { useFunding } from "../features/devnet/funding.ts";
import { chainChunk, useGatewayIfLoaded, useNetwork } from "../features/wallet/gateway.ts";
import { useSignerState } from "../features/wallet/signer.ts";
import { cn } from "../lib/cn.ts";
import { formatUnits, shortenAddress } from "../lib/format.ts";
import { intentHandlers, lazyWithPreload, preloadable, usePreloadOnIdle } from "../lib/preload.ts";
import { Dot } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { IconWallet } from "../ui/icons.tsx";
import { Skeleton } from "../ui/Skeleton.tsx";

// The menu holds the Wallet Standard plugin, so it is its own chunk: warmed while idle,
// and at once when the pointer, a finger or focus reaches the button.
const WalletMenu = lazyWithPreload(() => import("../features/wallet/WalletMenu.tsx"));
const warmWalletMenu = preloadable(() => Promise.all([WalletMenu.preload(), chainChunk()]));

/**
 * The account button (spec 8 "Wallet"): "Connect" until an account is chosen,
 * then its short address and SOL balance. A wallet remembered from an earlier
 * visit shows as "Connect" too, until it is connected again. It opens the
 * account menu.
 *
 * The balance is cut to 4 decimals, never rounded up, so a balance just short
 * of a commit never reads as enough, with a placeholder until a read for that
 * account succeeds.
 * - Devnet: from the no-SOL warning's reads, with no read of its own. The
 *   balance and the dot take the warning tone while that warning shows.
 * - Simulation: from the simulated world, once a screen has created it. The
 *   header never creates it, so until then the address shows alone.
 *
 * In the header it fits its content, never narrower than "Connect", the
 * width the server renders (the server knows neither network nor account).
 */
export function WalletButton({ block = false }: { block?: boolean }) {
  const { signer } = useSignerState();
  const funding = useFunding();
  const network = useNetwork();
  const loaded = useGatewayIfLoaded();
  // Devnet: "off" covers every case with no balance: not devnet, no account,
  // or an endpoint not confirmed as devnet. The address check skips the
  // moment between an account change and the store following it.
  const onDevnet =
    signer !== null && funding.status !== "off" && funding.address === signer.address;
  // Simulation: only once a screen has created the world.
  const simulated =
    signer?.network === "simulation" && network === "simulation" && loaded?.network === "simulation"
      ? signer.address
      : null;
  const simulatedBalances = useBalances(simulated, { loadGateway: false });
  // Undefined: no balance shown. Null: the placeholder.
  const balance: { readonly lamports: bigint; readonly short: boolean } | null | undefined =
    onDevnet
      ? funding.status === "known"
        ? { lamports: funding.lamports, short: funding.short }
        : null
      : simulated
        ? simulatedBalances.data
          ? { lamports: simulatedBalances.data.lamports, short: false }
          : null
        : undefined;
  const short = balance?.short === true;
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  usePreloadOnIdle(warmWalletMenu);

  return (
    <>
      <Button
        variant="quiet"
        size="sm"
        block={block}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-signer={signer?.address}
        className={cn(!block && "min-w-36", signer && "px-2.5!")}
        icon={
          signer ? (
            <Dot className={short ? "bg-warning" : "bg-success"} />
          ) : (
            <IconWallet size={16} />
          )
        }
        {...intentHandlers(warmWalletMenu)}
        onClick={() => {
          setOpened(true);
          setOpen(true);
        }}
      >
        <span className={cn(signer && "tabular font-mono")}>
          {signer ? shortenAddress(signer.address, 4) : "Connect"}
        </span>
        {balance !== undefined ? (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
            <span className="sr-only">, balance </span>
            {balance ? (
              <span
                key={balance.lamports.toString()}
                className="flex animate-fade items-baseline gap-1 text-xs"
                data-wallet-balance={balance.lamports.toString()}
              >
                <span className={cn("tabular font-mono", short ? "text-warning" : "text-ink")}>
                  {formatUnits(balance.lamports, 9, 4)}
                </span>{" "}
                <span className="text-ink-faint">SOL</span>
              </span>
            ) : (
              <>
                <Skeleton className="h-3 w-10" data-wallet-balance="" />
                <span className="sr-only">loading</span>
              </>
            )}
          </>
        ) : null}
        {short ? <span className="sr-only">, needs devnet SOL</span> : null}
      </Button>
      {opened ? (
        <Suspense fallback={null}>
          <WalletMenu open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
