import { Suspense, useState } from "react";
import { useFunding } from "../features/devnet/funding.ts";
import { chainChunk } from "../features/wallet/gateway.ts";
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
 * then its short address. A wallet remembered from an earlier visit shows as
 * "Connect" too, until it is connected again. It opens the account menu.
 *
 * On devnet, with an account, it also shows the SOL balance from the no-SOL
 * warning's reads, cut to 4 decimals (never rounded up, so a balance just short
 * of a commit never reads as enough), with a placeholder until a read for that
 * account succeeds. The balance and the dot take the warning tone while that
 * warning shows.
 *
 * Its width is fixed per state: one width for "Connect" and the address alone,
 * which is all the server ever renders, and a wider one on devnet with an
 * account. The width eases between the two.
 */
export function WalletButton({ block = false }: { block?: boolean }) {
  const { signer } = useSignerState();
  const funding = useFunding();
  // "off" covers every case with no balance: not devnet, no account, or an
  // endpoint not confirmed as devnet. The address check skips the moment
  // between an account change and the store following it.
  const onDevnet =
    signer !== null && funding.status !== "off" && funding.address === signer.address;
  const known = onDevnet && funding.status === "known" ? funding : null;
  const short = known?.short === true;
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
        className={cn(
          !block && "transition-[width] duration-(--dur-gentle) ease-out",
          !block && (onDevnet ? "w-56" : "w-36"),
        )}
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
        {onDevnet ? (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
            <span className="sr-only">, balance </span>
            {known ? (
              <span
                key={known.lamports.toString()}
                className="flex min-w-0 animate-fade items-baseline gap-1 text-xs"
                data-wallet-balance={known.lamports.toString()}
              >
                <span
                  className={cn("tabular truncate font-mono", short ? "text-warning" : "text-ink")}
                >
                  {formatUnits(known.lamports, 9, 4)}
                </span>{" "}
                <span className="text-ink-faint">SOL</span>
              </span>
            ) : (
              <>
                <Skeleton className="h-3 w-14" data-wallet-balance="" />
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
