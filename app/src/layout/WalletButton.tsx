import { Suspense, useState } from "react";
import { useFunding } from "../features/devnet/funding.ts";
import { chainChunk } from "../features/wallet/gateway.ts";
import { useSignerState } from "../features/wallet/signer.ts";
import { cn } from "../lib/cn.ts";
import { shortenAddress } from "../lib/format.ts";
import { intentHandlers, lazyWithPreload, preloadable, usePreloadOnIdle } from "../lib/preload.ts";
import { Dot } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { IconWallet } from "../ui/icons.tsx";

// The menu holds the Wallet Standard plugin, so it is its own chunk: warmed while idle,
// and at once when the pointer, a finger or focus reaches the button.
const WalletMenu = lazyWithPreload(() => import("../features/wallet/WalletMenu.tsx"));
const warmWalletMenu = preloadable(() => Promise.all([WalletMenu.preload(), chainChunk()]));

/**
 * The account button (spec 8 "Wallet"): "Connect" until an account is chosen,
 * then its short address. A wallet remembered from an earlier visit shows as
 * "Connect" too, until it is connected again. On devnet its dot turns to the
 * warning tone while the account cannot pay for a commit. It opens the account
 * menu. It has one width in every state, so the server's placeholder and the
 * real button are the same size.
 */
export function WalletButton({ block = false }: { block?: boolean }) {
  const { signer } = useSignerState();
  const funding = useFunding();
  const short = funding.status === "known" && funding.short && funding.address === signer?.address;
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
        className={cn(!block && "w-36")}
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
